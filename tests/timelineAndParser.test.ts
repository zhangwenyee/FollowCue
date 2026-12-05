import { describe, expect, it } from 'vitest';
import { filterAndSortEnglishTracks } from '../src/content/captionSource';
import {
  parseJson3ToTokens,
  splitManualSegmentBySentence,
} from '../src/core/parser/json3Parser';
import {
  buildRawFallbackCues,
  buildSegmentedCues,
} from '../src/core/timeline/cueBuilder';
import { findActiveCue } from '../src/core/timeline/cueLookup';
import { validateModelSegments } from '../src/core/timeline/cueValidator';
import type { CaptionTrackInfo, Json3Payload, SubtitleCue } from '../src/shared/types';

function makeDeterministicCue(
  index: number,
  startMs: number,
  endMs: number,
  en: string,
  zh?: string,
): SubtitleCue {
  return {
    id: `test-${index}`,
    index,
    startId: index,
    endId: index,
    startMs,
    endMs,
    rawEndMs: endMs,
    en,
    zh,
    zhStatus: zh ? 'ready' : 'none',
    precisionStart: 'exact_segment',
    precisionEnd: 'exact_segment',
    source: 'raw_track',
  };
}

describe('Repeatable Timeline Lookup (可重复的时间轴测试)', () => {
  it('shows cues at exact startMs and clears to null across silent gaps', () => {
    const cues = [
      makeDeterministicCue(0, 1000, 2500, 'First sentence.', '第一句。'),
      makeDeterministicCue(1, 4000, 5500, 'Second sentence.', '第二句。'),
    ];

    expect(findActiveCue(cues, 0)).toBeNull();
    expect(findActiveCue(cues, 999)).toBeNull();

    // Exact start of Cue 1
    expect(findActiveCue(cues, 1000)?.id).toBe('test-0');
    expect(findActiveCue(cues, 1800)?.id).toBe('test-0');
    expect(findActiveCue(cues, 2499.9)?.id).toBe('test-0');

    // Exact end of Cue 1 -> cleared immediately during gap [2500..4000)
    expect(findActiveCue(cues, 2500)).toBeNull();
    expect(findActiveCue(cues, 3250)).toBeNull();
    expect(findActiveCue(cues, 3999.9)).toBeNull();

    // Exact start of Cue 2
    expect(findActiveCue(cues, 4000)?.id).toBe('test-1');
    expect(findActiveCue(cues, 5499)?.id).toBe('test-1');

    // Cleared after Cue 2 ends
    expect(findActiveCue(cues, 5500)).toBeNull();
  });

  it('switches seamlessly between back-to-back continuous dialogue cues without overlap', () => {
    const cues = [
      makeDeterministicCue(0, 1000, 2500, 'Continuous line one.'),
      makeDeterministicCue(1, 2500, 4200, 'Continuous line two.'),
    ];

    expect(findActiveCue(cues, 2499.5)?.id).toBe('test-0');
    expect(findActiveCue(cues, 2500)?.id).toBe('test-1');
    expect(findActiveCue(cues, 2500.5)?.id).toBe('test-1');
  });
});

describe('ASR json3 Parsing & Pause Tail Clamping (NFm2Xjx61Q8 0:33-0:37 场景建模)', () => {
  it('computes word-level startMs, skips rolling newlines/duplicates, and clamps pause tail', () => {
    const asrPayload: Json3Payload = {
      events: [
        {
          tStartMs: 33100,
          dDurationMs: 4800, // Rolling window drags past the real question end (35.1s) into 37.9s
          segs: [
            { utf8: 'What' },
            { utf8: ' do', tOffsetMs: 180 },
            { utf8: ' you', tOffsetMs: 340 },
            { utf8: ' answer', tOffsetMs: 520 },
            { utf8: ' when', tOffsetMs: 920 },
            { utf8: ' you', tOffsetMs: 1120 },
            { utf8: ' get', tOffsetMs: 1280 },
            { utf8: ' asked', tOffsetMs: 1480 },
            { utf8: ' that?', tOffsetMs: 1820 }, // word starts at 34920ms
          ],
        },
        {
          tStartMs: 35000,
          dDurationMs: 2900,
          aAppend: 1,
          segs: [{ utf8: '\n' }], // Rolling newline artifact
        },
        {
          tStartMs: 37150, // Speaker pauses ~1.7s, then starts next sentence at 37.15s
          dDurationMs: 3200,
          segs: [
            { utf8: 'See,' },
            { utf8: ' when', tOffsetMs: 320 },
            { utf8: " you're", tOffsetMs: 540 },
            { utf8: ' a', tOffsetMs: 740 },
            { utf8: ' kid', tOffsetMs: 880 },
          ],
        },
      ],
    };

    const tokens = parseJson3ToTokens(asrPayload, 'asr');
    expect(tokens.map((t) => t.text)).toEqual([
      'What',
      'do',
      'you',
      'answer',
      'when',
      'you',
      'get',
      'asked',
      'that?',
      'See,',
      'when',
      "you're",
      'a',
      'kid',
    ]);

    const thatToken = tokens[8];
    expect(thatToken.text).toBe('that?');
    expect(thatToken.startMs).toBe(34920);
    // Raw ASR window would have stretched until next word at 37150ms
    expect(thatToken.rawEndMs).toBe(37150);
    // Tail clamper bounds 'that?' so there is a real silent blank gap before 37150ms
    expect(thatToken.precisionEnd).toBe('tail_clamped');
    expect(thatToken.effectiveEndMs).toBeLessThan(36000);

    const fallbackCues = buildRawFallbackCues(tokens, 'asr');
    expect(fallbackCues.length).toBe(2);
    expect(fallbackCues[0].en).toBe('What do you answer when you get asked that?');
    expect(fallbackCues[0].startMs).toBe(33100);
    expect(fallbackCues[1].en).toBe("See, when you're a kid");
    expect(fallbackCues[1].startMs).toBe(37150);

    // During the pause at 36.3s, screen is completely cleared
    expect(findActiveCue(fallbackCues, 36300)).toBeNull();
  });
});

describe('Manual Track Sentence Splitting & Track Priority', () => {
  it('splits multi-sentence manual segments while respecting abbreviations', () => {
    expect(
      splitManualSegmentBySentence(
        "Dr. Smith asked that? See, when you're a kid it's easy.",
      ),
    ).toEqual(["Dr. Smith asked that?", "See, when you're a kid it's easy."]);

    const payload: Json3Payload = {
      events: [
        {
          tStartMs: 33000,
          dDurationMs: 4000,
          segs: [{ utf8: "What do you answer? See, when you're a kid..." }],
        },
      ],
    };

    const tokens = parseJson3ToTokens(payload, 'manual');
    expect(tokens).toHaveLength(2);
    expect(tokens[0].precisionStart).toBe('exact_segment');
    expect(tokens[0].precisionEnd).toBe('interpolated');
    expect(tokens[1].precisionStart).toBe('interpolated');
    expect(tokens[1].precisionEnd).toBe('exact_segment');
    expect(tokens[0].effectiveEndMs).toBe(tokens[1].startMs);
  });

  it('prioritizes creator manual English tracks ahead of YouTube ASR tracks', () => {
    const tracks: CaptionTrackInfo[] = [
      { id: 'a.en', languageCode: 'en', name: 'English (auto)', kind: 'asr', vssId: 'a.en' },
      { id: '.fr', languageCode: 'fr', name: 'French', kind: 'manual', vssId: '.fr' },
      { id: '.en-US', languageCode: 'en-US', name: 'English (US)', kind: 'manual', vssId: '.en-US' },
    ];

    const sorted = filterAndSortEnglishTracks(tracks);
    expect(sorted.map((t) => t.id)).toEqual(['.en-US', 'a.en']);
  });
});

describe('Model Segment Validator & Safe Wording Guard', () => {
  it('enforces contiguous coverage and guards against altered English words', () => {
    const payload: Json3Payload = {
      events: [
        {
          tStartMs: 1000,
          dDurationMs: 2000,
          segs: [
            { utf8: 'what' },
            { utf8: ' do', tOffsetMs: 200 },
            { utf8: ' you', tOffsetMs: 400 },
            { utf8: ' think', tOffsetMs: 650 },
          ],
        },
      ],
    };
    const tokens = parseJson3ToTokens(payload, 'asr');

    // Discontinuous gap (missing token 1) must fail validation
    expect(
      validateModelSegments(0, 3, [
        { startId: 0, endId: 0, zh: '什么' },
        { startId: 2, endId: 3, zh: '你想' },
      ]).valid,
    ).toBe(false);

    // Valid casing/punctuation restoration is accepted
    const validCues = buildSegmentedCues(tokens, 0, 3, [
      {
        startId: 0,
        endId: 3,
        enPunctuated: 'What do you think?',
        zh: '你怎么看？',
      },
    ]);
    expect(validCues[0].en).toBe('What do you think?');

    // Altered wording ("What would you think?") is rejected in favor of raw verbatim tokens
    const guardedCues = buildSegmentedCues(tokens, 0, 3, [
      {
        startId: 0,
        endId: 3,
        enPunctuated: 'What would you think?',
        zh: '你会怎么想？',
      },
    ]);
    expect(guardedCues[0].en).toBe('what do you think');
  });
});
