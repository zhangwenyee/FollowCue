import { describe, expect, it } from 'vitest';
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
import { composeSegmentationSystemPrompt } from '../src/providers/promptBuilder';
import type { CaptionTrackInfo, Json3Payload } from '../src/shared/types';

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
  });
});
