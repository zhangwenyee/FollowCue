import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  rankAvailableSourceTracks,
  resolveTranslationDirection,
} from '../src/content/captionSource';
import { detectSpokenAudioLanguageFromData } from '../src/content/mainWorldBridge';
import {
  parseJson3ToTokens,
  splitManualSegmentBySentence,
} from '../src/core/parser/json3Parser';
import { buildSegmentedCues } from '../src/core/timeline/cueBuilder';
import {
  autoSplitMultiSentenceSegments,
  validateModelSegments,
} from '../src/core/timeline/cueValidator';
import { GeminiProvider } from '../src/providers/geminiProvider';
import { composeSegmentationSystemPrompt } from '../src/providers/promptBuilder';
import type { AtomicToken, CaptionTrackInfo, Json3Payload } from '../src/shared/types';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Original Audio Language Track Selection (防二次回译)', () => {
  it('selects original Chinese track (.zh) ahead of translated English (.en-US) on Chinese videos (URFHS6sKDCc)', () => {
    const tracks: CaptionTrackInfo[] = [
      {
        id: '.en-US',
        languageCode: 'en-US',
        name: '英语（美国）',
        kind: 'manual',
        vssId: '.en-US',
      },
      {
        id: '.zh',
        languageCode: 'zh',
        name: '中文',
        kind: 'manual',
        vssId: '.zh',
      },
    ];

    const ranked = rankAvailableSourceTracks(tracks, 'zh-Hant');
    expect(ranked[0].id).toBe('.zh');
    expect(ranked[0].rawName).toBe('中文');
    expect(ranked[0].isOriginalLanguage).toBe(true);
    expect(resolveTranslationDirection(ranked[0].languageCode)).toBe('zh-to-en');

    // Verify detectSpokenAudioLanguageFromData against exact URFHS6sKDCc metadata (even when en-US.10 is marked audioIsDefault in en-US locale!)
    const detected = detectSpokenAudioLanguageFromData(
      null,
      {
        videoDetails: {
          videoId: 'URFHS6sKDCc',
          title: '宝马 iX3 提车日记：我的第一台宝马☝️',
        },
        streamingData: {
          adaptiveFormats: [
            {
              audioTrack: {
                displayName: 'English (US)',
                id: 'en-US.10',
                audioIsDefault: true,
                isAutoDubbed: true,
              },
            },
            {
              audioTrack: {
                displayName: 'Chinese (Traditional) original',
                id: 'zh-Hant.4',
                audioIsDefault: false,
              },
            },
          ],
        },
        captions: {
          playerCaptionsTracklistRenderer: {
            defaultAudioTrackIndex: 0,
            audioTracks: [
              { audioTrackId: 'en-US.10', defaultCaptionTrackIndex: 1 },
              { audioTrackId: 'zh-Hant.4', defaultCaptionTrackIndex: 1 },
            ],
          },
        },
      },
      tracks,
    );
    expect(detected).toBe('zh-Hant');

    // Even if liveAudioTrack exposes placeholder "und.4", must NOT short-circuit before zh-Hant.4 / Chinese title!
    const detectedWithUndLive = detectSpokenAudioLanguageFromData(
      { id: 'und.4' },
      {
        videoDetails: {
          videoId: 'URFHS6sKDCc',
          title: '宝马 iX3 提车日记：我的第一台宝马☝️',
        },
        captions: {
          playerCaptionsTracklistRenderer: {
            audioTracks: [{ audioTrackId: 'zh-Hant.4' }],
          },
        },
      },
      tracks,
    );
    expect(detectedWithUndLive).toBe('zh-Hant');
  });

  it('selects native French/Japanese tracks ahead of translated English tracks for non-Chinese videos', () => {
    const jaTracks: CaptionTrackInfo[] = [
      { id: '.en', languageCode: 'en', name: 'English', kind: 'manual', vssId: '.en' },
      { id: 'a.ja', languageCode: 'ja', name: 'Japanese (auto)', kind: 'asr', vssId: 'a.ja' },
    ];

    const rankedJa = rankAvailableSourceTracks(jaTracks, 'ja');
    expect(rankedJa[0].id).toBe('a.ja');
    expect(resolveTranslationDirection(rankedJa[0].languageCode)).toBe('to-zh');

    const frTracks: CaptionTrackInfo[] = [
      { id: '.en', languageCode: 'en', name: 'English', kind: 'manual', vssId: '.en' },
      { id: 'a.fr', languageCode: 'fr', name: 'French (auto)', kind: 'asr', vssId: 'a.fr' },
      { id: '.fr', languageCode: 'fr', name: 'Français', kind: 'manual', vssId: '.fr' },
    ];

    const rankedFr = rankAvailableSourceTracks(frTracks, 'fr-FR');
    expect(rankedFr.map((t) => t.id)).toEqual(['.fr', 'a.fr', '.en']);
    expect(resolveTranslationDirection(rankedFr[0].languageCode)).toBe('to-zh');
  });
});

describe('Unicode CJK & Multilingual Wording Guard + Bidirectional Prompts', () => {
  it('preserves verbatim Chinese speaker wording while translating Chinese -> English', () => {
    const zhPayload: Json3Payload = {
      events: [
        {
          tStartMs: 1200,
          dDurationMs: 2800,
          segs: [{ utf8: '这是我的第一台宝马 iX3' }],
        },
      ],
    };

    const tokens = parseJson3ToTokens(zhPayload, 'manual');
    expect(tokens).toHaveLength(1);

    // Valid Chinese punctuation addition is accepted; English translation stored cleanly
    const valid = buildSegmentedCues(
      tokens,
      0,
      0,
      [
        {
          startId: 0,
          endId: 0,
          enPunctuated: '这是我的第一台宝马 iX3！',
          zh: 'This is my very first BMW iX3!',
        },
      ],
      true,
      'zh-to-en',
    );
    expect(valid[0].en).toBe('这是我的第一台宝马 iX3！');
    expect(valid[0].zh).toBe('This is my very first BMW iX3!');
    expect(valid[0].direction).toBe('zh-to-en');

    // If LLM alters UP主原话 ("第一台" -> "第一辆"), validator rejects alteration and restores verbatim Chinese
    const guarded = buildSegmentedCues(
      tokens,
      0,
      0,
      [
        {
          startId: 0,
          endId: 0,
          enPunctuated: '这是我的第一辆宝马 iX3！',
          zh: 'This is my very first BMW iX3!',
        },
      ],
      true,
      'zh-to-en',
    );
    expect(guarded[0].en).toBe('这是我的第一台宝马 iX3');
  });

  it('splits multi-sentence Chinese blocks and joins CJK ASR tokens without artificial spaces', () => {
    expect(splitManualSegmentBySentence('大家好！今天来提我的新车。')).toEqual([
      '大家好！',
      '今天来提我的新车。',
    ]);

    const cjkAsr: Json3Payload = {
      events: [
        {
          tStartMs: 1000,
          dDurationMs: 2000,
          segs: [
            { utf8: '今天' },
            { utf8: '天气', tOffsetMs: 300 },
            { utf8: '真好', tOffsetMs: 600 },
          ],
        },
      ],
    };
    const tokens = parseJson3ToTokens(cjkAsr, 'asr');
    const cues = buildSegmentedCues(
      tokens,
      0,
      2,
      [{ startId: 0, endId: 2, enPunctuated: '今天天气真好。', zh: 'The weather is great today.' }],
      true,
      'zh-to-en',
    );
    expect(cues[0].en).toBe('今天天气真好。');
  });

  it('generates distinct directional system prompts for zh-to-en vs foreign-to-zh', () => {
    const zhToEnPrompt = composeSegmentationSystemPrompt(undefined, 'zh-to-en', 'zh');
    expect(zhToEnPrompt).toContain('ENGLISH translation');
    expect(zhToEnPrompt).toContain('VERBATIM original Chinese');

    const frToZhPrompt = composeSegmentationSystemPrompt(undefined, 'to-zh', 'fr');
    expect(frToZhPrompt).toContain('source spoken language: fr');
    expect(frToZhPrompt).toContain('Simplified Chinese');
    expect(frToZhPrompt).toContain('Strict Granularity & Length Cap');
  });
});

describe('Anti-Lumping & Multi-Sentence Auto-Split (ql4UDfCATTo 2:46 regression)', () => {
  it('deterministically splits lumped 7-sentence 56-word ASR cue into 7 exact word-aligned cues', () => {
    const asrWords = [
      'we', 'got', 'the', 'parking',
      'we', 'always', 'do', 'that', "don't", 'we',
      'we', 'did', 'it', 'in', 'salt', 'lake', 'city',
      'we', 'literally', 'drove', 'to', 'salt', 'lake', 'city', 'from', 'montana',
      'and', 'we', 'just', 'found', 'a', 'hotel', 'on', 'the', 'way',
      'we', 'just', 'booked', 'it', 'on', 'the', 'app', 'cuz', 'we', 'never', 'know', 'where', "we're", 'going', 'to', 'be',
      "it's", 'just', 'easy', 'that', 'way',
    ];

    // Simulate non-zero batch offset (e.g. Batch #4 starting at token ID 200)
    const offset = 200;
    const allTokens: AtomicToken[] = Array.from({ length: offset + asrWords.length }, (_, idx) => {
      const startMs = idx * 320;
      const text = idx >= offset ? asrWords[idx - offset] : 'filler';
      return {
        id: idx,
        text,
        startMs,
        rawEndMs: startMs + 280,
        effectiveEndMs: startMs + 280,
        precisionStart: 'word_offset',
        precisionEnd: 'word_offset',
        eventIndex: idx,
      };
    });

    const lumpedSegment = {
      startId: 200,
      endId: 255,
      enPunctuated:
        "We got the parking. We always do that, don't we? We did it in Salt Lake City. We literally drove to Salt Lake City from Montana. And we just found a hotel on the way. We just booked it on the app cuz we never know where we're going to be. It's just easy that way.",
      zh: '我们连停车位也解决了。我们一直都这样，不是吗？我们在盐湖城就这样干过。我们真的是从蒙大拿开到了盐湖城。我们在路上随便找了家酒店。直接在软件上订的，因为我们根本不知道自己会开到哪。那样比较省事。',
    };

    const batchSlice = allTokens.slice(200, 256).map((t) => ({ id: t.id, text: t.text }));
    const split = autoSplitMultiSentenceSegments(batchSlice, [lumpedSegment]);

    expect(split).toHaveLength(7);
    expect(split.map((s) => [s.startId, s.endId, s.enPunctuated, s.zh])).toEqual([
      [200, 203, 'We got the parking.', '我们连停车位也解决了。'],
      [204, 209, "We always do that, don't we?", '我们一直都这样，不是吗？'],
      [210, 216, 'We did it in Salt Lake City.', '我们在盐湖城就这样干过。'],
      [217, 225, 'We literally drove to Salt Lake City from Montana.', '我们真的是从蒙大拿开到了盐湖城。'],
      [226, 234, 'And we just found a hotel on the way.', '我们在路上随便找了家酒店。'],
      [
        235,
        250,
        "We just booked it on the app cuz we never know where we're going to be.",
        '直接在软件上订的，因为我们根本不知道自己会开到哪。',
      ],
      [251, 255, "It's just easy that way.", '那样比较省事。'],
    ]);

    const check = validateModelSegments(200, 255, split, { targetTokens: batchSlice });
    expect(check.valid).toBe(true);

    const builtCues = buildSegmentedCues(allTokens, 200, 255, [lumpedSegment]);
    expect(builtCues).toHaveLength(7);
    expect(builtCues[0].startMs).toBe(200 * 320);
    expect(builtCues[6].endMs).toBe(255 * 320 + 280);
  });

  it('rejects unpunctuated >24-word run-on segments and triggers LLM repair / concise fallback', async () => {
    const words = Array.from({ length: 30 }, (_, i) => ({
      id: 100 + i,
      text: `word${i}`,
    }));

    const oversizedCheck = validateModelSegments(
      100,
      129,
      [
        {
          startId: 100,
          endId: 129,
          enPunctuated: words.map((w) => w.text).join(' ') + ',',
          zh: '这是一段完全没有句号切分的超长三十词合并字幕片段，阅读体验会非常拥挤。',
        },
      ],
      { targetTokens: words },
    );
    expect(oversizedCheck.valid).toBe(false);
    expect(oversizedCheck.error).toContain('too long (30 words > max 24)');

    // Verify GeminiProvider rejects oversized Attempt 1 & 2 and falls back to <=15-word pre-sliced ranges
    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        callCount++;
        if (callCount <= 2) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          cues: [
                            {
                              startId: 100,
                              endId: 129,
                              enPunctuated: words.map((w) => w.text).join(' '),
                              zh: '依然合并在一起没有拆分',
                            },
                          ],
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }

        // Call 3: fallback translation for concise pre-sliced 15-word ranges
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        items: [
                          { index: 0, enPunctuated: 'First half.', zh: '前半句。' },
                          { index: 1, enPunctuated: 'Second half.', zh: '后半句。' },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }),
    );

    const provider = new GeminiProvider();
    const res = await provider.segmentAndTranslate(
      {
        batchStartId: 100,
        batchEndId: 129,
        contextBefore: '',
        contextAfter: '',
        targetTokens: words,
        fallbackRanges: [
          { startId: 100, endId: 114, en: 'First half' },
          { startId: 115, endId: 129, en: 'Second half' },
        ],
      },
      { apiKey: 'AIzaTestKey', model: 'gemini-3.8-flash' },
    );

    expect(callCount).toBe(3);
    expect(res.usedFallbackRanges).toBe(true);
    expect(res.segments).toHaveLength(2);
    expect(res.segments[0]).toMatchObject({ startId: 100, endId: 114, zh: '前半句。' });
    expect(res.segments[1]).toMatchObject({ startId: 115, endId: 129, zh: '后半句。' });
  });
});
