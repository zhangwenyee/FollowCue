import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  rankAvailableSourceTracks,
  resolveTranslationDirection,
} from '../src/content/captionSource';
import { detectSpokenAudioLanguageFromData } from '../src/content/mainWorldBridge';
import { createTokenBatches } from '../src/core/chunker/slidingWindow';
import {
  parseJson3ToTokens,
  splitManualSegmentBySentence,
} from '../src/core/parser/json3Parser';
import { buildSegmentedCues } from '../src/core/timeline/cueBuilder';
import { findActiveCue } from '../src/core/timeline/cueLookup';
import {
  autoSplitMultiSentenceSegments,
  validateModelSegments,
} from '../src/core/timeline/cueValidator';
import { GeminiProvider } from '../src/providers/geminiProvider';
import {
  buildSegmentationUserPrompt,
  composeSegmentationSystemPrompt,
} from '../src/providers/promptBuilder';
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

    // On multi-ASR auto-dubbed videos like zbkq2na9fHY (where a.ar is index 0 and a.en is index 2),
    // must detect original English via defaultCaptionTrackIndex / .4 audioTrack instead of picking first ASR track a.ar!
    const multiAsrDubbedTracks: CaptionTrackInfo[] = [
      { id: 'a.ar', languageCode: 'ar', name: 'Arabic (auto)', kind: 'asr', vssId: 'a.ar' },
      { id: 'a.de-DE', languageCode: 'de-DE', name: 'German (auto)', kind: 'asr', vssId: 'a.de-DE' },
      { id: 'a.en', languageCode: 'en', name: 'English (auto)', kind: 'asr', vssId: 'a.en' },
    ];
    const detectedMultiAsr = detectSpokenAudioLanguageFromData(
      null,
      {
        captions: {
          playerCaptionsTracklistRenderer: {
            defaultAudioTrackIndex: 0,
            audioTracks: [
              { audioTrackId: 'es-US.10', defaultCaptionTrackIndex: 2 },
            ],
          },
        },
      },
      multiAsrDubbedTracks,
    );
    expect(detectedMultiAsr).toBe('en');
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
    expect(frToZhPrompt).toContain('Strict Granularity, Length Cap & Acoustic Pause Boundaries');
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

describe('Silence Clearing & Cross-Pause Isolation (zbkq2na9fHY 4:22 regression)', () => {
  it('cuts batch BEFORE scenic silence, injects <PAUSE>, and clears screen at 4:22 even if LLM attaches "Okay,"', () => {
    // Model exact 4:15 - 4:28 timeline on zbkq2na9fHY:
    // 255.0s - 257.1s (4:15 - 4:17.1): "It's going to be spectacular, I think."
    // 257.7s - 268.0s (4:17.7 - 4:28.0, including 4:22 = 262,000ms!): 10+ seconds of silent lake B-roll!
    // 268.0s (4:28.0): Speaker resumes with "Okay," followed by next scene dialogue
    const asrPayload: Json3Payload = {
      events: [
        {
          tStartMs: 255000,
          dDurationMs: 6000, // Rolling ASR window tries to linger to 261s
          segs: [
            { utf8: "it's" },
            { utf8: ' going', tOffsetMs: 220 },
            { utf8: ' to', tOffsetMs: 480 },
            { utf8: ' be', tOffsetMs: 650 },
            { utf8: ' spectacular', tOffsetMs: 920 },
            { utf8: ' i', tOffsetMs: 1750 },
            { utf8: ' think', tOffsetMs: 1980 }, // starts at 256,980ms
          ],
        },
        {
          tStartMs: 268000, // 4:28.0 (11 seconds later!)
          dDurationMs: 4500,
          segs: [
            { utf8: 'okay' },
            { utf8: ' let', tOffsetMs: 920 }, // 0.92s hesitation after "okay"
            { utf8: ' us', tOffsetMs: 1150 },
            { utf8: ' head', tOffsetMs: 1380 },
            { utf8: ' down', tOffsetMs: 1650 },
          ],
        },
      ],
    };

    const tokens = parseJson3ToTokens(asrPayload, 'asr');
    // 1) Tail clamper clamps "think" (token 6) well before 258s
    expect(tokens[6].text).toBe('think');
    expect(tokens[6].effectiveEndMs).toBeLessThan(258000);

    // 2) Sliding window cuts right inside the 10s silence (after token 6 "think"), NOT stranding token 7 "okay"
    const batches = createTokenBatches(tokens, {
      minTokens: 5,
      targetTokens: 8,
      maxTokens: 10,
      minDurationMs: 5000,
      targetDurationMs: 15000,
      maxDurationMs: 30000,
    });
    expect(batches[0].endId).toBe(6);
    expect(batches[1].startId).toBe(7);

    // 3) Prompt builder injects explicit <PAUSE 10.Xs> marker when silence occurs inside a batch
    const userPrompt = buildSegmentationUserPrompt({
      batchStartId: 0,
      batchEndId: 7,
      contextBefore: '',
      contextAfter: '',
      targetTokens: tokens.slice(0, 8).map((t) => ({
        id: t.id,
        text: t.text,
        pauseAfterMs:
          t.id < 7 ? Math.max(0, tokens[t.id + 1].startMs - t.effectiveEndMs) : 0,
      })),
      fallbackRanges: [],
    });
    expect(userPrompt).toMatch(/\[6\] think <PAUSE 10\.\ds> \[7\] okay/);

    // 4) Validator rejects any raw unsplit segment that bridges across the 10s silence
    const silenceValidation = validateModelSegments(
      0,
      7,
      [
        {
          startId: 0,
          endId: 7,
          enPunctuated: "It's going to be spectacular, I think, okay,",
          zh: '我觉得景色一定会壮观极了，好，',
        },
      ],
      {
        targetTokens: tokens.slice(0, 8).map((t) => ({
          id: t.id,
          text: t.text,
          pauseAfterMs:
            t.id < 7 ? Math.max(0, tokens[t.id + 1].startMs - t.effectiveEndMs) : 0,
        })),
      },
    );
    expect(silenceValidation.valid).toBe(false);
    expect(silenceValidation.error).toContain('silence gap after token 6');

    // 5) Even if LLM outputs the EXACT screenshot text ("It's going to be spectacular, I think. Okay,"
    //    with untranslated "Okay," in zh), both autoSplitMultiSentenceSegments AND buildSegmentedCues
    //    split it cleanly so at 4:22 (262,000ms) the screen is 100% BLANK!
    const exactScreenshotSegment = [
      {
        startId: 0,
        endId: 7,
        enPunctuated: "It's going to be spectacular, I think. Okay,",
        zh: '我觉得景色一定会壮观极了。',
      },
    ];

    const cues = buildSegmentedCues(tokens, 0, 7, exactScreenshotSegment);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({
      startId: 0,
      endId: 6,
      en: "It's going to be spectacular, I think.",
      zh: '我觉得景色一定会壮观极了。',
    });
    expect(cues[0].endMs).toBeLessThan(258000);

    expect(cues[1]).toMatchObject({
      startId: 7,
      endId: 7,
      en: 'Okay,',
      zh: '好，',
      startMs: 268000,
    });

    // At 4:16 (256,000ms): Cue 0 is visible
    expect(findActiveCue(cues, 256000)?.en).toBe("It's going to be spectacular, I think.");
    // At 4:22 (262,000ms, during silent mountain lake shot): MUST be completely cleared (null)!
    expect(findActiveCue(cues, 262000)).toBeNull();
    // Even if LLM had used a comma instead of a period ("..., I think, okay,"), hard silence firewall STILL clears 4:22!
    const commaMergedCues = buildSegmentedCues(tokens, 0, 7, [
      {
        startId: 0,
        endId: 7,
        enPunctuated: "It's going to be spectacular, I think, okay,",
        zh: '我觉得景色一定会壮观极了。',
      },
    ]);
    expect(commaMergedCues).toHaveLength(2);
    expect(findActiveCue(commaMergedCues, 262000)).toBeNull();
  });
});
