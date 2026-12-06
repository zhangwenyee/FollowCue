import {
  autoSplitMultiSentenceSegments,
  type RawModelSegment,
  validateModelSegments,
} from '../core/timeline/cueValidator';
import {
  buildSegmentationUserPrompt,
  composeFallbackTranslationPrompt,
  composeSegmentationSystemPrompt,
} from './promptBuilder';
import {
  type LLMProvider,
  LLMProviderException,
  type ProviderCredentials,
  type SegmentTranslateRequest,
  type SegmentTranslateResult,
} from './types';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

const SEGMENTATION_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    cues: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          startId: { type: 'INTEGER' },
          endId: { type: 'INTEGER' },
          enPunctuated: { type: 'STRING' },
          zh: { type: 'STRING' },
        },
        required: ['startId', 'endId', 'enPunctuated', 'zh'],
      },
    },
  },
  required: ['cues'],
};

const FALLBACK_TRANSLATION_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          index: { type: 'INTEGER' },
          enPunctuated: { type: 'STRING' },
          zh: { type: 'STRING' },
        },
        required: ['index', 'enPunctuated', 'zh'],
      },
    },
  },
  required: ['items'],
};

function buildThinkingConfig(model: string): Record<string, unknown> | undefined {
  const lower = model.trim().toLowerCase();
  if (lower.startsWith('gemini-3')) {
    return { thinkingLevel: 'LOW' };
  }
  if (lower.startsWith('gemini-2.5-flash')) {
    return { thinkingBudget: 0 };
  }
  return undefined;
}

function parseRetryAfterMs(resp: Response): number | undefined {
  const header = resp.headers.get('retry-after');
  if (!header) return undefined;
  const seconds = Number.parseFloat(header);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(30_000, Math.round(seconds * 1000));
  }
  return undefined;
}

function mapHttpError(
  status: number,
  bodyText: string,
  retryAfterMs?: number,
): LLMProviderException {
  let cleanDetail = '';
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string } };
    cleanDetail = parsed.error?.message ?? '';
  } catch {
    cleanDetail = bodyText.slice(0, 160);
  }

  if (
    status === 401 ||
    status === 403 ||
    (status === 400 && /api[_ ]?key|key not valid|invalid key/i.test(cleanDetail))
  ) {
    return new LLMProviderException(
      'Gemini API Key 无效或无权访问该模型，请检查设置。',
      'INVALID_KEY',
      { status },
    );
  }

  if (status === 429) {
    return new LLMProviderException(
      'Gemini API 请求触发配额或频率限制 (429)。',
      'RATE_LIMITED',
      { status, retryAfterMs },
    );
  }

  if (status >= 500) {
    return new LLMProviderException(
      `Gemini 服务端暂时繁忙 (${status})。`,
      'RATE_LIMITED',
      { status, retryAfterMs },
    );
  }

  return new LLMProviderException(
    cleanDetail ? `Gemini 请求失败 (${status}): ${cleanDetail}` : `Gemini 请求失败 (${status})`,
    'API_ERROR',
    { status },
  );
}

interface GeminiResponsePayload {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        thought?: boolean;
      }>;
    };
  }>;
}

async function callGeminiStructured<T>(params: {
  apiKey: string;
  model: string;
  systemPrompt?: string;
  userPrompt: string;
  responseSchema: Record<string, unknown>;
  signal?: AbortSignal;
  omitThinkingConfig?: boolean;
}): Promise<T> {
  const cleanKey = params.apiKey.trim();
  const cleanModel = params.model.trim();

  if (!cleanKey) {
    throw new LLMProviderException('尚未配置 Gemini API Key。', 'MISSING_KEY');
  }
  if (!cleanModel) {
    throw new LLMProviderException('尚未选择 Gemini 模型。', 'API_ERROR');
  }

  const thinkingConfig = params.omitThinkingConfig
    ? undefined
    : buildThinkingConfig(cleanModel);

  const generationConfig: Record<string, unknown> = {
    responseMimeType: 'application/json',
    responseSchema: params.responseSchema,
    temperature: 0.2,
  };
  if (thinkingConfig) {
    generationConfig.thinkingConfig = thinkingConfig;
  }

  const requestBody: Record<string, unknown> = {
    contents: [
      {
        role: 'user',
        parts: [{ text: params.userPrompt }],
      },
    ],
    generationConfig,
  };

  if (params.systemPrompt) {
    requestBody.systemInstruction = {
      parts: [{ text: params.systemPrompt }],
    };
  }

  const endpoint = `${GEMINI_API_BASE}/models/${encodeURIComponent(cleanModel)}:generateContent`;

  let resp: Response;
  try {
    resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cleanKey,
      },
      body: JSON.stringify(requestBody),
      signal: params.signal,
    });
  } catch (err) {
    if (params.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new LLMProviderException('请求已取消。', 'ABORTED');
    }
    throw new LLMProviderException('无法连接 Gemini 服务，请检查网络环境。', 'NETWORK_ERROR');
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    if (
      resp.status === 400 &&
      !params.omitThinkingConfig &&
      thinkingConfig &&
      /thinking/i.test(errText)
    ) {
      return callGeminiStructured<T>({
        ...params,
        omitThinkingConfig: true,
      });
    }
    throw mapHttpError(resp.status, errText, parseRetryAfterMs(resp));
  }

  const data = (await resp.json()) as GeminiResponsePayload;
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const textParts = parts.filter((p) => !p.thought && typeof p.text === 'string');
  const jsonText = (textParts[textParts.length - 1]?.text ?? '').trim();

  if (!jsonText) {
    throw new LLMProviderException('Gemini 返回了空内容。', 'SCHEMA_INVALID');
  }

  try {
    return JSON.parse(jsonText) as T;
  } catch {
    throw new LLMProviderException('Gemini 返回的 JSON 格式无法解析。', 'SCHEMA_INVALID');
  }
}

async function translateFallbackRanges(
  req: SegmentTranslateRequest,
  creds: ProviderCredentials,
): Promise<RawModelSegment[]> {
  const res = await callGeminiStructured<{
    items: Array<{ index: number; enPunctuated: string; zh: string }>;
  }>({
    apiKey: creds.apiKey,
    model: creds.model,
    userPrompt: composeFallbackTranslationPrompt(req, creds.customPrompt),
    responseSchema: FALLBACK_TRANSLATION_SCHEMA,
    signal: req.signal,
  });

  const byIndex = new Map<number, { enPunctuated: string; zh: string }>();
  for (const item of res.items ?? []) {
    byIndex.set(item.index, item);
  }

  return req.fallbackRanges.map((range, idx) => {
    const matched = byIndex.get(idx);
    return {
      startId: range.startId,
      endId: range.endId,
      enPunctuated: matched?.enPunctuated || range.en,
      zh: matched?.zh?.trim() || '',
    };
  });
}

export class GeminiProvider implements LLMProvider {
  public readonly id = 'gemini' as const;

  public async testConnection(
    creds: ProviderCredentials,
    signal?: AbortSignal,
  ): Promise<{ latencyMs: number; model: string }> {
    const start = performance.now();
    await callGeminiStructured<{ ok: boolean }>({
      apiKey: creds.apiKey,
      model: creds.model,
      userPrompt: 'Return {"ok": true}.',
      responseSchema: {
        type: 'OBJECT',
        properties: { ok: { type: 'BOOLEAN' } },
        required: ['ok'],
      },
      signal,
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - start));
    return { latencyMs, model: creds.model.trim() };
  }

  public async listModels(
    apiKey: string,
    opts?: { baseUrl?: string; signal?: AbortSignal },
  ): Promise<string[]> {
    const cleanKey = apiKey.trim();
    if (!cleanKey) {
      throw new LLMProviderException('请先填写 Gemini API Key。', 'MISSING_KEY');
    }

    let resp: Response;
    try {
      resp = await fetch(`${GEMINI_API_BASE}/models?pageSize=100`, {
        method: 'GET',
        headers: {
          'x-goog-api-key': cleanKey,
        },
        signal: opts?.signal,
      });
    } catch {
      throw new LLMProviderException('无法连接 Gemini 服务获取模型列表。', 'NETWORK_ERROR');
    }

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw mapHttpError(resp.status, errText);
    }

    const data = (await resp.json()) as {
      models?: Array<{
        name?: string;
        supportedGenerationMethods?: string[];
      }>;
    };

    const excludedRe = /(embedding|imagen|veo|tts|audio|whisper|aqa|learnlm|robotics)/i;
    const models = (data.models ?? [])
      .filter(
        (m) =>
          m.name?.startsWith('models/gemini-') &&
          m.supportedGenerationMethods?.includes('generateContent') &&
          !excludedRe.test(m.name),
      )
      .map((m) => m.name!.replace(/^models\//, ''));

    return models.sort((a, b) => {
      const aFlash = a.includes('flash') ? 0 : 1;
      const bFlash = b.includes('flash') ? 0 : 1;
      if (aFlash !== bFlash) return aFlash - bFlash;
      return b.localeCompare(a);
    });
  }

  public async segmentAndTranslate(
    req: SegmentTranslateRequest,
    creds: ProviderCredentials,
  ): Promise<SegmentTranslateResult> {
    const systemPrompt = composeSegmentationSystemPrompt(
      creds.customPrompt,
      req.direction ?? 'to-zh',
      req.sourceLanguageCode ?? 'en',
    );

    const firstAttempt = await callGeminiStructured<{ cues: RawModelSegment[] }>({
      apiKey: creds.apiKey,
      model: creds.model,
      systemPrompt,
      userPrompt: buildSegmentationUserPrompt(req),
      responseSchema: SEGMENTATION_RESPONSE_SCHEMA,
      signal: req.signal,
    });

    const firstCues = autoSplitMultiSentenceSegments(
      req.targetTokens,
      firstAttempt.cues,
    );
    const firstCheck = validateModelSegments(
      req.batchStartId,
      req.batchEndId,
      firstCues,
      { targetTokens: req.targetTokens },
    );
    if (firstCheck.valid) {
      return {
        segments: firstCues,
        usedFallbackRanges: false,
      };
    }

    const retryAttempt = await callGeminiStructured<{ cues: RawModelSegment[] }>({
      apiKey: creds.apiKey,
      model: creds.model,
      systemPrompt,
      userPrompt: buildSegmentationUserPrompt(req, firstCheck.error),
      responseSchema: SEGMENTATION_RESPONSE_SCHEMA,
      signal: req.signal,
    });

    const retryCues = autoSplitMultiSentenceSegments(
      req.targetTokens,
      retryAttempt.cues,
    );
    const retryCheck = validateModelSegments(
      req.batchStartId,
      req.batchEndId,
      retryCues,
      { targetTokens: req.targetTokens },
    );
    if (retryCheck.valid) {
      return {
        segments: retryCues,
        usedFallbackRanges: false,
      };
    }

    const fallbackSegments = await translateFallbackRanges(req, creds);
    return {
      segments: fallbackSegments,
      usedFallbackRanges: true,
    };
  }
}
