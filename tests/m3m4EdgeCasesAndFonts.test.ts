import { afterEach, describe, expect, it, vi } from 'vitest';
import { TranslationCoordinator } from '../src/content/translationCoordinator';
import { parseJson3ToTokens } from '../src/core/parser/json3Parser';
import { findActiveCue } from '../src/core/timeline/cueLookup';
import { buildLanguageFontStack } from '../src/platform/fontAccess';
import { isExtensionContextValid } from '../src/platform/runtime';
import { resetSettingsToDefault, updateSettings } from '../src/platform/storage';
import { DEFAULT_SETTINGS, SMILEY_SANS_FAMILY } from '../src/shared/defaults';
import type { RuntimeRequest, RuntimeResponse } from '../src/shared/messages';
import type { CaptionTrackInfo, Json3Payload, SubtitleCue } from '../src/shared/types';

afterEach(() => {
  vi.unstubAllGlobals();
});

const SAMPLE_TRACK: CaptionTrackInfo = {
  id: '.en',
  languageCode: 'en',
  name: '英文 · 创作者 (English)',
  kind: 'manual',
  vssId: '.en',
};

const TWO_SENTENCE_PAYLOAD: Json3Payload = {
  events: [
    {
      tStartMs: 1000,
      dDurationMs: 1500, // [1000..2500)
      segs: [{ utf8: 'What do you answer when you get asked that?' }],
    },
    {
      tStartMs: 3800,
      dDurationMs: 1700, // [3800..5500)
      segs: [{ utf8: "See, when you're a kid, it's simple." }],
    },
  ],
};

describe('Font Stack & Language-Aware System Fallback', () => {
  it('uses Smiley Sans for default preset and system language fonts for custom fonts', () => {
    const defaultZh = buildLanguageFontStack(SMILEY_SANS_FAMILY, true);
    expect(defaultZh.startsWith(`'${SMILEY_SANS_FAMILY}'`)).toBe(true);
    expect(defaultZh).toContain('PingFang SC');

    // Custom font must fall back directly to system fonts rather than Smiley Sans
    const customZh = buildLanguageFontStack('LXGW WenKai', true);
    expect(customZh).toContain('"LXGW WenKai"');
    expect(customZh).not.toContain(SMILEY_SANS_FAMILY);
    expect(customZh).toContain('PingFang SC');

    const customEn = buildLanguageFontStack('Inter', false);
    expect(customEn).toContain('"Inter"');
    expect(customEn).not.toContain(SMILEY_SANS_FAMILY);
    expect(customEn).toContain('-apple-system');
  });
});

describe('Default Preset & Non-Destructive Style Reset', () => {
  it('matches default visual spec and preserves API credentials upon style reset', async () => {
    expect(DEFAULT_SETTINGS.enStyle.fontFamily).toBe('Smiley Sans');
    expect(DEFAULT_SETTINGS.enStyle.color).toBe('#FFCC00');
    expect(DEFAULT_SETTINGS.enStyle.edgeStyle).toBe('shadow');
    expect(DEFAULT_SETTINGS.layout).toBe('bottom-stack');
    expect(DEFAULT_SETTINGS.background.enabled).toBe(false);

    // Mock chrome.storage.local in memory
    const store: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: async (k: string) => ({ [k]: store[k] }),
          set: async (obj: Record<string, unknown>) => Object.assign(store, obj),
        },
      },
    });

    await updateSettings({
      layout: 'split-learning',
      enStyle: { ...DEFAULT_SETTINGS.enStyle, color: '#FFFFFF', fontSizePx: 34 },
      provider: {
        ...DEFAULT_SETTINGS.provider,
        active: 'gemini',
        gemini: {
          ...DEFAULT_SETTINGS.provider.gemini,
          apiKey: 'AIzaSavedUserKey',
          model: 'gemini-3.5-flash-lite',
        },
      },
    });

    const afterReset = await resetSettingsToDefault();
    expect(afterReset.layout).toBe('bottom-stack');
    expect(afterReset.enStyle.color).toBe('#FFCC00');
    expect(afterReset.enStyle.fontSizePx).toBe(DEFAULT_SETTINGS.enStyle.fontSizePx);
    // API key & chosen model must remain intact
    expect(afterReset.provider.gemini.apiKey).toBe('AIzaSavedUserKey');
    expect(afterReset.provider.gemini.model).toBe('gemini-3.5-flash-lite');

    // Simulate invalidated extension context (chrome.runtime.id === undefined) -> must not throw!
    vi.stubGlobal('chrome', {
      runtime: { id: undefined },
      storage: {
        local: {
          get: () => {
            throw new Error('Extension context invalidated.');
          },
        },
      },
    });
    expect(isExtensionContextValid()).toBe(false);
    await expect(updateSettings({ enabled: false })).resolves.toBeDefined();
  });
});

describe('Coordinator Edge Cases: Missing Key, Late Translation & Video Switch Isolation', () => {
  it('displays English fallback cues immediately without calling API when key is missing', () => {
    const sendSpy = vi.fn();
    vi.stubGlobal('chrome', {
      runtime: { sendMessage: sendSpy },
    });

    let latestCues: SubtitleCue[] = [];
    let latestState = '';

    const coordinator = new TranslationCoordinator({
      onCuesUpdated: (cues) => {
        latestCues = cues;
      },
      onStateChanged: (state) => {
        latestState = state;
      },
    });

    const tokens = parseJson3ToTokens(TWO_SENTENCE_PAYLOAD, 'manual');
    coordinator.startSession({
      videoId: 'vid-no-key',
      track: SAMPLE_TRACK,
      tokens,
      currentTimeMs: 1200,
      hasApiKey: false,
    });

    expect(latestState).toBe('missing_key');
    expect(latestCues).toHaveLength(2);
    expect(latestCues[0].en).toBe('What do you answer when you get asked that?');
    expect(latestCues[0].zhStatus).toBe('none');
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('prevents expired late translations from flashing while upgrading active cue and caching for rewind', async () => {
    let resolveTranslation!: (resp: RuntimeResponse) => void;
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn((req: RuntimeRequest) => {
          if (req.type === 'TRANSLATE_BATCH') {
            return new Promise<RuntimeResponse>((resolve) => {
              resolveTranslation = resolve;
            });
          }
          return Promise.resolve({ ok: true, cleared: true } satisfies RuntimeResponse);
        }),
      },
    });

    let timelineCues: SubtitleCue[] = [];
    const coordinator = new TranslationCoordinator({
      onCuesUpdated: (cues) => {
        timelineCues = cues;
      },
      onStateChanged: () => {},
    });

    const tokens = parseJson3ToTokens(TWO_SENTENCE_PAYLOAD, 'manual');
    coordinator.startSession({
      videoId: 'vid-late',
      track: SAMPLE_TRACK,
      tokens,
      currentTimeMs: 1100,
      hasApiKey: true,
    });

    // Initially at t = 1100ms: English fallback is already shown
    expect(findActiveCue(timelineCues, 1100)?.en).toBe(
      'What do you answer when you get asked that?',
    );
    expect(findActiveCue(timelineCues, 1100)?.zh).toBeUndefined();

    // Playback advances to t = 4200ms (Cue 0 [1000..2500) is now in the past; Cue 1 [3800..5500) is active)
    // Now Gemini responds late for the batch!
    resolveTranslation({
      ok: true,
      fromCache: false,
      segments: [
        {
          startId: 0,
          endId: 0,
          enPunctuated: 'What do you answer when you get asked that?',
          zh: '被问到这个问题时，你会怎么回答？',
        },
        {
          startId: 1,
          endId: 1,
          enPunctuated: "See, when you're a kid, it's simple.",
          zh: '你看，小的时候这很简单。',
        },
      ],
    });

    await new Promise((r) => setTimeout(r, 10));

    // At current time 4200ms: ONLY Cue 1 is active (upgraded with Chinese); expired Cue 0 does NOT flash
    const activeAt4200 = findActiveCue(timelineCues, 4200);
    expect(activeAt4200?.startId).toBe(1);
    expect(activeAt4200?.zh).toBe('你看，小的时候这很简单。');

    // During silent gap 3000ms: screen remains completely empty
    expect(findActiveCue(timelineCues, 3000)).toBeNull();

    // If user rewinds back to 1500ms: Cue 0's cached bilingual subtitle is immediately available
    expect(findActiveCue(timelineCues, 1500)?.zh).toBe('被问到这个问题时，你会怎么回答？');
  });

  it('ignores stale batch responses from previous video after SPA video switch', async () => {
    const pendingResolvers: Array<(resp: RuntimeResponse) => void> = [];
    const sentMessages: RuntimeRequest[] = [];

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn((req: RuntimeRequest) => {
          sentMessages.push(req);
          if (req.type === 'TRANSLATE_BATCH') {
            return new Promise<RuntimeResponse>((resolve) => {
              pendingResolvers.push(resolve);
            });
          }
          return Promise.resolve({ ok: true, cleared: true } satisfies RuntimeResponse);
        }),
      },
    });

    let timelineCues: SubtitleCue[] = [];
    const coordinator = new TranslationCoordinator({
      onCuesUpdated: (cues) => {
        timelineCues = cues;
      },
      onStateChanged: () => {},
    });

    const tokensA = parseJson3ToTokens(TWO_SENTENCE_PAYLOAD, 'manual');
    coordinator.startSession({
      videoId: 'video-A',
      track: SAMPLE_TRACK,
      tokens: tokensA,
      currentTimeMs: 1000,
      hasApiKey: true,
    });

    // User clicks into Video B before Video A's translation returns
    const payloadB: Json3Payload = {
      events: [{ tStartMs: 500, dDurationMs: 2000, segs: [{ utf8: 'Welcome to Video B.' }] }],
    };
    const tokensB = parseJson3ToTokens(payloadB, 'manual');
    coordinator.startSession({
      videoId: 'video-B',
      track: SAMPLE_TRACK,
      tokens: tokensB,
      currentTimeMs: 600,
      hasApiKey: true,
    });

    expect(sentMessages.some((m) => m.type === 'CANCEL_SESSION_TASKS')).toBe(true);

    // Stale Video A response arrives late -> must NOT overwrite Video B's cues!
    pendingResolvers[0]({
      ok: true,
      fromCache: false,
      segments: [
        { startId: 0, endId: 0, enPunctuated: 'Old A1', zh: '旧视频字幕1' },
        { startId: 1, endId: 1, enPunctuated: 'Old A2', zh: '旧视频字幕2' },
      ],
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(timelineCues).toHaveLength(1);
    expect(timelineCues[0].en).toBe('Welcome to Video B.');
  });
});
