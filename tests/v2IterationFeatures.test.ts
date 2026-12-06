import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBatchCacheKey } from '../src/background/cacheDb';
import { parseJson3ToTokens } from '../src/core/parser/json3Parser';
import { filterNonSpeechText } from '../src/core/parser/nonSpeechFilter';
import { OpenAIProvider } from '../src/providers/openaiProvider';
import { composeSegmentationSystemPrompt } from '../src/providers/promptBuilder';
import {
  computePromptHash,
  DEFAULT_STRATEGY_PROMPT,
  detectPromptPresetId,
  getPromptPresetById,
  mergeWithDefaults,
  PROMPT_PRESETS,
} from '../src/shared/defaults';
import type { Json3Payload } from '../src/shared/types';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Ambient Sound & Non-Speech Filtering (过滤环境音字幕)', () => {
  it('filters standalone sound cues, Chinese sound cues, and musical lyric lines', () => {
    expect(filterNonSpeechText('(snoring)')).toBe('');
    expect(filterNonSpeechText('(thunder rumbling)')).toBe('');
    expect(filterNonSpeechText('[upbeat music playing]')).toBe('');
    expect(filterNonSpeechText('(呼噜声)')).toBe('');
    expect(filterNonSpeechText('（打雷声）')).toBe('');
    expect(filterNonSpeechText('♪ Never gonna give you up ♪')).toBe('');
    expect(filterNonSpeechText('*heavy sigh*')).toBe('');
  });

  it('strips inline sound/stage tags while keeping real spoken words, numbers, and acronyms', () => {
    expect(
      filterNonSpeechText('(sighs) What do you answer when you get asked that?'),
    ).toBe('What do you answer when you get asked that?');
    expect(filterNonSpeechText('Wait for me! [thunder crashes]')).toBe('Wait for me!');
    expect(filterNonSpeechText('NARRATOR: Welcome back.')).toBe('Welcome back.');

    // Spoken parenthetical clarifications with numbers or acronyms must be preserved
    expect(filterNonSpeechText('It costs $50 (50 USD) today.')).toBe(
      'It costs $50 (50 USD) today.',
    );
    expect(filterNonSpeechText('We build REST (API) services.')).toBe(
      'We build REST (API) services.',
    );
  });

  it('strips multi-token split brackets in ASR word streams and shifts speech startMs accurately', () => {
    const asrPayload: Json3Payload = {
      events: [
        {
          tStartMs: 1000,
          dDurationMs: 1500,
          segs: [
            { utf8: '(thunder' },
            { utf8: ' rumbling)', tOffsetMs: 350 },
          ],
        },
        {
          tStartMs: 2800,
          dDurationMs: 2500,
          segs: [
            { utf8: '[heavy' },
            { utf8: ' snoring]', tOffsetMs: 250 },
            { utf8: ' Wake', tOffsetMs: 900 }, // actual speech starts at 3700ms!
            { utf8: ' up!', tOffsetMs: 1200 },
          ],
        },
      ],
    };

    const filtered = parseJson3ToTokens(asrPayload, 'asr', {
      filterAmbientSounds: true,
    });
    expect(filtered.map((t) => t.text)).toEqual(['Wake', 'up!']);
    expect(filtered[0].startMs).toBe(3700);

    // When disabled, raw sound tokens remain
    const unfiltered = parseJson3ToTokens(asrPayload, 'asr', {
      filterAmbientSounds: false,
    });
    expect(unfiltered.length).toBe(6);
  });
});

describe('Per-Provider Custom Prompts & Cache Key Linkage', () => {
  it('locks structural ID contract while injecting provider-specific custom strategy prompt', () => {
    const custom = '请采用偏直译风格，保留专业计算机术语英文。';
    const fullSystem = composeSegmentationSystemPrompt(custom);

    expect(fullSystem).toContain('cues[0].startId MUST equal first_id');
    expect(fullSystem).toContain('NEVER skip, duplicate, or reorder any token ID');
    expect(fullSystem).toContain(custom);
  });

  it('migrates v1 settings cleanly, keeps Gemini/OpenAI prompts independent, and updates cacheKey hash', () => {
    const migrated = mergeWithDefaults({
      enabled: true,
      provider: {
        active: 'gemini',
        gemini: {
          apiKey: 'AIzaLegacyKey',
          model: 'gemini-3.8-flash',
          customPrompt: '',
        },
      } as never,
    });

    expect(migrated.provider.gemini.apiKey).toBe('AIzaLegacyKey');
    expect(migrated.provider.gemini.customPrompt).toBe(DEFAULT_STRATEGY_PROMPT);
    expect(migrated.provider.openai.customPrompt).toBe(DEFAULT_STRATEGY_PROMPT);
    expect(migrated.zhVisibility).toBe('always');
    expect(migrated.filterAmbientSounds).toBe(true);

    const hashDefault = computePromptHash(DEFAULT_STRATEGY_PROMPT);
    const hashCustom = computePromptHash('简短意译风格，每句不超过12个词。');
    expect(hashDefault).not.toBe(hashCustom);

    const keyA = buildBatchCacheKey({
      videoId: 'v1',
      trackId: '.en',
      tokensFingerprint: '10_x',
      providerId: 'openai',
      model: 'gpt-5.4-mini',
      promptHash: hashDefault,
      batchIndex: 0,
      startId: 0,
      endId: 9,
    });
    const keyB = buildBatchCacheKey({
      videoId: 'v1',
      trackId: '.en',
      tokensFingerprint: '10_x',
      providerId: 'openai',
      model: 'gpt-5.4-mini',
      promptHash: hashCustom,
      batchIndex: 0,
      startId: 0,
      endId: 9,
    });
    expect(keyA).not.toBe(keyB);
  });

  it('recognizes all 3 built-in prompt presets and switches cleanly to custom on user edits', () => {
    expect(PROMPT_PRESETS.map((p) => p.id)).toEqual(['cinema', 'listening', 'tech_auto']);
    expect(detectPromptPresetId(DEFAULT_STRATEGY_PROMPT)).toBe('cinema');

    const hashes = new Set<string>();
    for (const preset of PROMPT_PRESETS) {
      expect(detectPromptPresetId(preset.prompt)).toBe(preset.id);
      expect(getPromptPresetById(preset.id).prompt).toBe(preset.prompt);
      hashes.add(computePromptHash(preset.prompt));
    }
    // Each built-in preset produces a distinct cache hash
    expect(hashes.size).toBe(3);

    // Custom user prompt is detected as 'custom' and preserved verbatim across settings merge
    const userCustom = '请使用纪录片旁白口吻翻译，保留拉丁学名原文。';
    expect(detectPromptPresetId(userCustom)).toBe('custom');

    const merged = mergeWithDefaults({
      provider: {
        active: 'gemini',
        gemini: {
          apiKey: 'AIzaKey',
          model: 'gemini-3.8-flash',
          customPrompt: userCustom,
        },
        openai: {
          apiKey: 'sk-key',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-5.4-mini',
          customPrompt: getPromptPresetById('tech_auto').prompt,
        },
      },
    });
    expect(detectPromptPresetId(merged.provider.gemini.customPrompt)).toBe('custom');
    expect(merged.provider.gemini.customPrompt).toBe(userCustom);
    expect(detectPromptPresetId(merged.provider.openai.customPrompt)).toBe('tech_auto');
  });
});

describe('OpenAIProvider Structured Outputs, Custom Base URL & Compat Fallback', () => {
  it('sends Bearer header to custom Base URL with strict json_schema and custom prompt', async () => {
    const requests: Array<{ url: string; auth: string; body: Record<string, unknown> }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        requests.push({
          url: String(input),
          auth: headers.Authorization ?? '',
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        });

        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    cues: [
                      {
                        startId: 0,
                        endId: 2,
                        enPunctuated: 'Got any hobbies?',
                        zh: '你有什么爱好吗？',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }),
    );

    const provider = new OpenAIProvider();
    const res = await provider.segmentAndTranslate(
      {
        batchStartId: 0,
        batchEndId: 2,
        contextBefore: '',
        contextAfter: '',
        targetTokens: [
          { id: 0, text: 'Got' },
          { id: 1, text: 'any' },
          { id: 2, text: 'hobbies?' },
        ],
        fallbackRanges: [{ startId: 0, endId: 2, en: 'Got any hobbies?' }],
      },
      {
        apiKey: 'sk-test-openai-123',
        baseUrl: 'https://my-gateway.example.com/v1/',
        model: 'gpt-5.4-mini',
        customPrompt: '使用轻松自然的播客口吻翻译。',
      },
    );

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('https://my-gateway.example.com/v1/chat/completions');
    expect(requests[0].auth).toBe('Bearer sk-test-openai-123');
    expect(requests[0].body.reasoning_effort).toBe('low');

    const messages = requests[0].body.messages as Array<{ role: string; content: string }>;
    expect(messages[0].content).toContain('使用轻松自然的播客口吻翻译。');
    expect(res.segments[0].zh).toBe('你有什么爱好吗？');
  });

  it('falls back to json_object compat mode if gateway rejects json_schema/reasoning_effort with 400', async () => {
    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL, init?: RequestInit) => {
        callCount++;
        const parsed = JSON.parse(String(init?.body ?? '{}'));
        if (parsed.response_format?.type === 'json_schema') {
          return new Response(
            JSON.stringify({
              error: { message: 'response_format json_schema is unsupported' },
            }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"ok":true}' } }],
          }),
          { status: 200 },
        );
      }),
    );

    const provider = new OpenAIProvider();
    const ping = await provider.testConnection({
      apiKey: 'sk-compat',
      baseUrl: 'https://compat.example.com/v1',
      model: 'gpt-4.1-mini',
    });

    expect(callCount).toBe(2);
    expect(ping.model).toBe('gpt-4.1-mini');
  });
});
