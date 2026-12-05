import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildBatchCacheKey,
  clearCache,
  getCachedBatch,
  getCacheStats,
  putCachedBatch,
} from '../src/background/cacheDb';
import { TranslationTaskQueue } from '../src/background/taskQueue';
import {
  createTokenBatches,
  findBatchIndexAtTime,
} from '../src/core/chunker/slidingWindow';
import { parseJson3ToTokens } from '../src/core/parser/json3Parser';
import { GeminiProvider } from '../src/providers/geminiProvider';
import { LLMProviderException } from '../src/providers/types';
import type { AtomicToken, Json3Payload } from '../src/shared/types';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Speaker Marker & HTML Entity Cleanup', () => {
  it('strips leading >> speaker chevrons and decodes basic entities', () => {
    const payload: Json3Payload = {
      events: [
        {
          tStartMs: 33000,
          dDurationMs: 2200,
          segs: [{ utf8: '&gt;&gt; What do you answer when you get asked that?' }],
        },
        {
          tStartMs: 36000,
          dDurationMs: 1800,
          segs: [{ utf8: '>> Rock &amp; roll!' }],
        },
      ],
    };

    const tokens = parseJson3ToTokens(payload, 'manual');
    expect(tokens.map((t) => t.text)).toEqual([
      'What do you answer when you get asked that?',
      'Rock & roll!',
    ]);
  });
});

describe('Sliding Window Batching (createTokenBatches)', () => {
  it('partitions tokens contiguously and cuts cleanly at sentence/pause boundaries', () => {
    const tokens: AtomicToken[] = [];
    for (let i = 0; i < 120; i++) {
      const isSentenceEnd = (i + 1) % 15 === 0;
      const startMs = i * 600 + Math.floor(i / 15) * 700;
      tokens.push({
        id: i,
        text: isSentenceEnd ? `word${i}.` : `word${i}`,
        startMs,
        rawEndMs: startMs + 450,
        effectiveEndMs: startMs + 450,
        precisionStart: 'word_offset',
        precisionEnd: 'word_offset',
        eventIndex: i,
      });
    }

    const batches = createTokenBatches(tokens, {
      minTokens: 20,
      targetTokens: 42,
      maxTokens: 55,
      minDurationMs: 10_000,
      targetDurationMs: 25_000,
      maxDurationMs: 38_000,
      contextTokenCount: 5,
    });

    expect(batches.length).toBeGreaterThanOrEqual(2);
    expect(batches[0].startId).toBe(0);
    expect(batches[batches.length - 1].endId).toBe(119);

    for (let i = 0; i < batches.length; i++) {
      if (i > 0) {
        expect(batches[i].startId).toBe(batches[i - 1].endId + 1);
        expect(batches[i].contextBefore.length).toBeGreaterThan(0);
      }
      if (i < batches.length - 1) {
        // Should prefer cutting right on a sentence period boundary (index 44 has 'word44.')
        expect(tokens[batches[i].endId].text.endsWith('.')).toBe(true);
        expect(batches[i].contextAfter.length).toBeGreaterThan(0);
      }
    }

    const midTime = batches[1].startMs + 500;
    expect(findBatchIndexAtTime(batches, midTime)).toBe(1);
  });
});

describe('GeminiProvider Structured Outputs, Self-Repair & Fallback', () => {
  it('ignores thought parts, passes API key via header, and repairs discontinuous IDs on retry', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];

    let callIdx = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({
          url,
          headers: (init?.headers as Record<string, string>) ?? {},
          body: String(init?.body ?? ''),
        });
        callIdx++;

        if (callIdx === 1) {
          // Attempt 1 intentionally omits token ID 2 to trigger validator retry
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      { thought: true, text: 'Internal reasoning...' },
                      {
                        text: JSON.stringify({
                          cues: [
                            { startId: 0, endId: 1, enPunctuated: 'What do', zh: '什么' },
                            { startId: 3, endId: 3, enPunctuated: 'answer?', zh: '回答？' },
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

        // Attempt 2 fixes the range to [0..3]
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
                            startId: 0,
                            endId: 3,
                            enPunctuated: 'What do you answer?',
                            zh: '你会怎么回答？',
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
      }),
    );

    const provider = new GeminiProvider();
    const res = await provider.segmentAndTranslate(
      {
        batchStartId: 0,
        batchEndId: 3,
        contextBefore: '',
        contextAfter: '',
        targetTokens: [
          { id: 0, text: 'What' },
          { id: 1, text: 'do' },
          { id: 2, text: 'you' },
          { id: 3, text: 'answer?' },
        ],
        fallbackRanges: [{ startId: 0, endId: 3, en: 'What do you answer?' }],
      },
      { apiKey: 'AIzaTestSecretKey', model: 'gemini-3.8-flash' },
    );

    expect(calls).toHaveLength(2);
    expect(calls[0].url).not.toContain('AIzaTestSecretKey');
    expect(calls[0].headers['x-goog-api-key']).toBe('AIzaTestSecretKey');
    expect(res.usedFallbackRanges).toBe(false);
    expect(res.segments).toEqual([
      {
        startId: 0,
        endId: 3,
        enPunctuated: 'What do you answer?',
        zh: '你会怎么回答？',
      },
    ]);
  });

  it('transparently retries without thinkingConfig if model returns 400 on thinking', async () => {
    let attempts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL, init?: RequestInit) => {
        attempts++;
        const parsedBody = JSON.parse(String(init?.body ?? '{}'));
        if (parsedBody.generationConfig?.thinkingConfig) {
          return new Response(
            JSON.stringify({
              error: { message: 'thinking_level is not supported for this model' },
            }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
          }),
          { status: 200 },
        );
      }),
    );

    const provider = new GeminiProvider();
    const conn = await provider.testConnection({
      apiKey: 'AIzaTestKey',
      model: 'gemini-3-custom',
    });

    expect(attempts).toBe(2);
    expect(conn.model).toBe('gemini-3-custom');
  });
});

describe('Priority Task Queue & Cache Storage', () => {
  it('executes higher-priority P0 tasks ahead of P2 and retries on 429 rate limit', async () => {
    const queue = new TranslationTaskQueue(1);
    const executionOrder: string[] = [];

    const p1 = queue.enqueue({
      sessionId: 's1',
      cacheKey: 'k1',
      priority: 1,
      execute: async () => {
        await new Promise((r) => setTimeout(r, 25));
        executionOrder.push('first-running');
        return { segments: [], usedFallbackRanges: false };
      },
    });

    const pLow = queue.enqueue({
      sessionId: 's1',
      cacheKey: 'k-low',
      priority: 2,
      execute: async () => {
        executionOrder.push('P2');
        return { segments: [], usedFallbackRanges: false };
      },
    });

    let rateLimitHits = 0;
    const pHigh = queue.enqueue({
      sessionId: 's1',
      cacheKey: 'k-high',
      priority: 0,
      execute: async () => {
        rateLimitHits++;
        if (rateLimitHits === 1) {
          throw new LLMProviderException('429', 'RATE_LIMITED', { retryAfterMs: 15 });
        }
        executionOrder.push('P0-after-retry');
        return { segments: [], usedFallbackRanges: false };
      },
    });

    await Promise.all([p1, pHigh, pLow]);
    expect(executionOrder).toEqual(['first-running', 'P0-after-retry', 'P2']);
  });

  it('stores, validates, reports stats, and clears batch cache cleanly', async () => {
    await clearCache();
    const params = {
      videoId: 'NFm2Xjx61Q8',
      trackId: 'a.en',
      tokensFingerprint: '14_abc',
      providerId: 'gemini',
      model: 'gemini-3.8-flash',
      promptHash: 'default_hash',
      batchIndex: 0,
      startId: 0,
      endId: 2,
    };

    await putCachedBatch(
      params,
      [{ startId: 0, endId: 2, enPunctuated: 'Got any hobbies?', zh: '有什么爱好吗？' }],
      false,
    );

    const key = buildBatchCacheKey(params);
    const hit = await getCachedBatch(key, 0, 2);
    expect(hit?.segments[0].zh).toBe('有什么爱好吗？');

    const stats = await getCacheStats();
    expect(stats.videoCount).toBe(1);
    expect(stats.entryCount).toBe(1);

    await clearCache('NFm2Xjx61Q8');
    expect((await getCacheStats()).entryCount).toBe(0);
  });
});
