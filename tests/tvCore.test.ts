import { describe, expect, it } from 'vitest';
import type { LLMProvider } from '../src/providers/types';
import type { Json3Payload, SubtitleCue } from '../src/shared/types';
import {
  buildJson3TimedTextUrl,
  extractPlayerCaptionContext,
  extractVideoIdFromTvLocation,
} from '../src/tv/tvCaptionSource';
import {
  DEFAULT_TV_SETTINGS,
  loadTvSettings,
  mergeTvSettings,
  saveTvSettings,
  TvBatchCache,
} from '../src/tv/tvStorage';
import {
  buildPrefCookieValue,
  installYouTubeLanguageStringifyHook,
  normalizeYouTubeLanguage,
} from '../src/tv/tvLanguage';
import { getTvUiScale, tvPx } from '../src/tv/tvScale';
import { TvTranslator } from '../src/tv/tvTranslator';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public get length(): number {
    return this.map.size;
  }
  public clear(): void {
    this.map.clear();
  }
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  public removeItem(key: string): void {
    this.map.delete(key);
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe('FollowCue TV Caption Source & URL helpers', () => {
  it('extracts videoId from youtube.com/tv hash and standard URLs', () => {
    expect(extractVideoIdFromTvLocation('https://www.youtube.com/tv#/watch?v=abc123XYZ')).toBe(
      'abc123XYZ',
    );
    expect(extractVideoIdFromTvLocation('https://www.youtube.com/watch?v=xyz987')).toBe(
      'xyz987',
    );
    expect(extractVideoIdFromTvLocation('https://www.youtube.com/tv#/browse')).toBeNull();
  });

  it('extracts and ranks original audio caption track ahead of dubbed/auto tracks', () => {
    const ctx = extractPlayerCaptionContext({
      videoDetails: { videoId: 'vid01', title: 'Porsche 992.2 Turbo S Review' },
      streamingData: {
        adaptiveFormats: [
          { audioTrack: { id: 'zh-Hans.10', isAutoDubbed: true } },
          { audioTrack: { id: 'en-US.4', audioIsDefault: true, isAutoDubbed: false } },
        ],
      },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [
            {
              languageCode: 'zh-Hans',
              vssId: '.zh-Hans',
              name: { simpleText: 'Chinese' },
              baseUrl: 'https://www.youtube.com/api/timedtext?v=vid01&lang=zh-Hans',
            },
            {
              languageCode: 'en',
              kind: 'asr',
              vssId: 'a.en',
              name: { simpleText: 'English (auto-generated)' },
              baseUrl: 'https://www.youtube.com/api/timedtext?v=vid01&lang=en&kind=asr',
            },
          ],
        },
      },
    });

    expect(ctx.videoId).toBe('vid01');
    expect(ctx.detectedAudioLanguage).toBe('en-US');
    expect(ctx.tracks[0]?.languageCode).toBe('en');
  });

  it('forces fmt=json3, strips tlang, and preserves captured pot parameter', () => {
    const rewritten = buildJson3TimedTextUrl(
      'https://www.youtube.com/api/timedtext?v=vid01&lang=en&tlang=zh-Hans&fmt=srv3',
      { pot: 'my_po_token', c: 'TVHTML5' },
    );
    const parsed = new URL(rewritten);
    expect(parsed.searchParams.get('fmt')).toBe('json3');
    expect(parsed.searchParams.has('tlang')).toBe(false);
    expect(parsed.searchParams.get('pot')).toBe('my_po_token');
    expect(parsed.searchParams.get('c')).toBe('TVHTML5');
  });
});

describe('FollowCue TV Storage & In-Process Translator', () => {
  it('persists and normalizes TvSettings cleanly', () => {
    const store = new MemoryStorage();
    const saved = saveTvSettings(
      mergeTvSettings({
        displayMode: 'split',
        fontScale: 'large',
        provider: {
          ...DEFAULT_TV_SETTINGS.provider,
          active: 'openai',
          openai: {
            ...DEFAULT_TV_SETTINGS.provider.openai,
            apiKey: 'sk-test-123',
            model: 'gpt-4.1-mini',
          },
        },
      }),
      store,
    );
    expect(saved.displayMode).toBe('split');
    const reloaded = loadTvSettings(store);
    expect(reloaded.provider.active).toBe('openai');
    expect(reloaded.provider.openai.apiKey).toBe('sk-test-123');
    expect(reloaded.provider.openai.model).toBe('gpt-4.1-mini');
  });

  it('segments and translates json3 cues in-process and reuses TvBatchCache', async () => {
    const store = new MemoryStorage();
    const cache = new TvBatchCache(store, 20);
    let providerCalls = 0;

    const mockProvider: LLMProvider = {
      id: 'gemini',
      async testConnection() {
        return { latencyMs: 12, model: 'gemini-2.5-flash' };
      },
      async listModels() {
        return ['gemini-2.5-flash'];
      },
      async segmentAndTranslate(req) {
        providerCalls++;
        return {
          usedFallbackRanges: false,
          segments: [
            {
              startId: req.batchStartId,
              endId: req.batchEndId,
              enPunctuated: 'Hello Apple TV world.',
              zh: '你好，Apple TV 世界。',
            },
          ],
        };
      },
    };

    let latestCues: SubtitleCue[] = [];
    const translator = new TvTranslator({
      cache,
      getProviderFn: () => mockProvider,
      callbacks: {
        onCuesUpdated: (cues) => {
          latestCues = cues;
        },
        onStatusChanged: () => {},
      },
    });

    const json3: Json3Payload = {
      events: [
        {
          tStartMs: 1000,
          dDurationMs: 2500,
          segs: [
            { utf8: 'hello' },
            { utf8: ' Apple', tOffsetMs: 400 },
            { utf8: ' TV', tOffsetMs: 900 },
            { utf8: ' world', tOffsetMs: 1300 },
          ],
        },
      ],
    };

    const settings = mergeTvSettings({
      provider: {
        ...DEFAULT_TV_SETTINGS.provider,
        gemini: {
          ...DEFAULT_TV_SETTINGS.provider.gemini,
          apiKey: 'AIzaTestKey',
        },
      },
    });

    const track = {
      id: 'a.en',
      languageCode: 'en',
      name: 'English',
      kind: 'asr' as const,
      vssId: 'a.en',
    };

    translator.startSession({
      videoId: 'vid-tv-1',
      track,
      json3Payload: json3,
      settings,
      currentTimeMs: 1200,
    });

    await new Promise((r) => setTimeout(r, 30));

    expect(providerCalls).toBe(1);
    expect(latestCues.length).toBe(1);
    expect(latestCues[0]?.en).toBe('Hello Apple TV world.');
    expect(latestCues[0]?.zh).toBe('你好，Apple TV 世界。');
    expect(latestCues[0]?.zhStatus).toBe('ready');
    expect(cache.size()).toBe(1);

    // Second run with same parameters should hit TvBatchCache without calling provider again
    translator.startSession({
      videoId: 'vid-tv-1',
      track,
      json3Payload: json3,
      settings,
      currentTimeMs: 1200,
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(providerCalls).toBe(1);
  });

  it('computes viewport UI scale cleanly in Node and custom scale values', () => {
    expect(getTvUiScale()).toBe(1);
    expect(tvPx(24)).toBe('24px');
    expect(tvPx(24, 2)).toBe('48px');
    expect(tvPx(36, 1.5)).toBe('54px');
  });

  it('persists independent en/zh font sizes, clamps bounds, and preserves PREF cookie flags', () => {
    expect(DEFAULT_TV_SETTINGS.enFontSize).toBe(44);
    expect(DEFAULT_TV_SETTINGS.zhFontSize).toBe(40);
    expect(DEFAULT_TV_SETTINGS.appLanguage).toBe('auto');

    const store = new MemoryStorage();
    const saved = saveTvSettings(
      mergeTvSettings({
        enFontSize: 120,
        zhFontSize: 12,
        appLanguage: 'zh-CN',
      }),
      store,
    );
    expect(saved.enFontSize).toBe(72);
    expect(saved.zhFontSize).toBe(24);
    expect(saved.appLanguage).toBe('zh-CN');

    const reloaded = loadTvSettings(store);
    expect(reloaded.enFontSize).toBe(72);
    expect(reloaded.zhFontSize).toBe(24);
    expect(reloaded.appLanguage).toBe('zh-CN');

    expect(normalizeYouTubeLanguage('zh_Hans')).toBe('zh-CN');
    expect(buildPrefCookieValue('VISITOR_INFO=abc; PREF=f6=40000&hl=en&tz=Asia.Shanghai', 'zh-CN')).toBe(
      'f6=40000&tz=Asia.Shanghai&hl=zh-CN',
    );
  });

  it('rewrites InnerTube context.client.hl in JSON.stringify without mutating caller object', () => {
    let targetLang: 'auto' | 'zh-CN' = 'zh-CN';
    const uninstall = installYouTubeLanguageStringifyHook(() => targetLang);
    try {
      const payload = {
        context: { client: { clientName: 'TVHTML5', hl: 'en' } },
        browseId: 'FEwhat_to_watch',
      };
      const serialized = JSON.stringify(payload);
      expect(JSON.parse(serialized).context.client.hl).toBe('zh-CN');
      expect(payload.context.client.hl).toBe('en');

      const plain = { hello: 'world' };
      expect(JSON.stringify(plain)).toBe('{"hello":"world"}');

      targetLang = 'auto';
      expect(JSON.parse(JSON.stringify(payload)).context.client.hl).toBe('en');
    } finally {
      uninstall();
    }
  });
});
