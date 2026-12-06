import {
  autoSplitMultiSentenceSegments,
  type RawModelSegment,
  validateModelSegments,
} from '../core/timeline/cueValidator';
import { DEFAULT_OPENAI_BASE_URL } from '../shared/defaults';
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

const OPENAI_SEGMENTATION_SCHEMA = {
  name: 'subtitle_cues_response',
  strict: true,
  schema: {
    type: 'object',
    properties: {
      cues: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            startId: { type: 'integer' },
            endId: { type: 'integer' },
            enPunctuated: { type: 'string' },
            zh: { type: 'string' },
          },
          required: ['startId', 'endId', 'enPunctuated', 'zh'],
          additionalProperties: false,
        },
      },
    },
    required: ['cues'],
    additionalProperties: false,
  },
};

const OPENAI_FALLBACK_SCHEMA = {
  name: 'subtitle_fallback_response',
  strict: true,
  schema: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            index: { type: 'integer' },
            enPunctuated: { type: 'string' },
            zh: { type: 'string' },
          },
          required: ['index', 'enPunctuated', 'zh'],
          additionalProperties: false,
        },
      },
    },
    required: ['items'],
    additionalProperties: false,
  },
};

export function normalizeOpenAIBaseUrl(baseUrl?: string): string {
  const raw = (baseUrl ?? '').trim() || DEFAULT_OPENAI_BASE_URL;
  return raw.replace(/\/+$/, '');
}

function isReasoningModel(model: string): boolean {
  const lower = model.trim().toLowerCase();
  return /^o\d/.test(lower) || /^gpt-5/.test(lower);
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

function mapOpenAIHttpError(
  status: number,
  bodyText: string,
  retryAfterMs?: number,
): LLMProviderException {
  let cleanDetail = '';
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string; code?: string } };
    cleanDetail = parsed.error?.message ?? '';
  } catch {
    cleanDetail = bodyText.slice(0, 160);
  }

  if (
    status === 401 ||
    status === 403 ||
    /invalid_api_key|incorrect api key/i.test(cleanDetail)
  ) {
    return new LLMProviderException(
      'OpenAI API Key 无效或无权访问该模型，请检查设置。',
      'INVALID_KEY',
      { status },
    );
  }

  if (status === 429) {
    return new LLMProviderException(
      'OpenAI API 请求触发配额或频率限制 (429)。',
      'RATE_LIMITED',
      { status, retryAfterMs },
    );
  }

  if (status >= 500) {
    return new LLMProviderException(
      `OpenAI 服务端暂时繁忙 (${status})。`,
      'RATE_LIMITED',
      { status, retryAfterMs },
    );
  }

  return new LLMProviderException(
    cleanDetail ? `OpenAI 请求失败 (${status}): ${cleanDetail}` : `OpenAI 请求失败 (${status})`,
    'API_ERROR',
    { status },
  );
}

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      refusal?: string | null;
    };
  }>;
}

async function callOpenAIStructured<T>(params: {
  apiKey: string;
  baseUrl?: string;
  model: string;
  systemPrompt?: string;
  userPrompt: string;
  jsonSchema: Record<string, unknown>;
  signal?: AbortSignal;
  compatMode?: boolean;
}): Promise<T> {
  const cleanKey = params.apiKey.trim();
  const cleanModel = params.model.trim();
  const baseUrl = normalizeOpenAIBaseUrl(params.baseUrl);

  if (!cleanKey) {
    throw new LLMProviderException('尚未配置 OpenAI API Key。', 'MISSING_KEY');
  }
  if (!cleanModel) {
    throw new LLMProviderException('尚未选择 OpenAI 模型。', 'API_ERROR');
  }

  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (params.systemPrompt) {
    messages.push({ role: 'system', content: params.systemPrompt });
  }
  messages.push({ role: 'user', content: params.userPrompt });

  const body: Record<string, unknown> = {
    model: cleanModel,
    messages,
    response_format: params.compatMode
      ? { type: 'json_object' }
      : { type: 'json_schema', json_schema: params.jsonSchema },
  };

  if (!params.compatMode) {
    if (isReasoningModel(cleanModel)) {
      body.reasoning_effort = 'low';
    } else {
      body.temperature = 0.2;
    }
  }

  let resp: Response;
  try {
    resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cleanKey}`,
      },
      body: JSON.stringify(body),
      signal: params.signal,
    });
  } catch (err) {
    if (params.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new LLMProviderException('请求已取消。', 'ABORTED');
    }
    throw new LLMProviderException(
      '无法连接 OpenAI 接口，请检查网络环境或 Base URL 配置。',
      'NETWORK_ERROR',
    );
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    // Fallback once in compatibility mode if model/gateway rejects temperature, reasoning_effort, or json_schema
    if (
      resp.status === 400 &&
      !params.compatMode &&
      /(temperature|reasoning_effort|response_format|json_schema|unsupported)/i.test(errText)
    ) {
      return callOpenAIStructured<T>({
        ...params,
        compatMode: true,
      });
    }
    throw mapOpenAIHttpError(resp.status, errText, parseRetryAfterMs(resp));
  }

  const data = (await resp.json()) as OpenAIChatCompletionResponse;
  const msg = data.choices?.[0]?.message;
  if (msg?.refusal) {
    throw new LLMProviderException(`模型拒绝响应: ${msg.refusal}`, 'API_ERROR');
  }

  const rawText = (msg?.content ?? '').trim();
  if (!rawText) {
    throw new LLMProviderException('OpenAI 返回了空内容。', 'SCHEMA_INVALID');
  }

  const cleanedJson = rawText
    .replace(/^```json\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  try {
    return JSON.parse(cleanedJson) as T;
  } catch {
    throw new LLMProviderException('OpenAI 返回的 JSON 格式无法解析。', 'SCHEMA_INVALID');
  }
}

async function translateFallbackRanges(
  req: SegmentTranslateRequest,
  creds: ProviderCredentials,
): Promise<RawModelSegment[]> {
  const res = await callOpenAIStructured<{
    items: Array<{ index: number; enPunctuated: string; zh: string }>;
  }>({
    apiKey: creds.apiKey,
    baseUrl: creds.baseUrl,
    model: creds.model,
    userPrompt: composeFallbackTranslationPrompt(req, creds.customPrompt),
    jsonSchema: OPENAI_FALLBACK_SCHEMA,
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

export class OpenAIProvider implements LLMProvider {
  public readonly id = 'openai' as const;

  public async testConnection(
    creds: ProviderCredentials,
    signal?: AbortSignal,
  ): Promise<{ latencyMs: number; model: string }> {
    const start = performance.now();
    await callOpenAIStructured<{ ok: boolean }>({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl,
      model: creds.model,
      userPrompt: 'Return JSON {"ok": true}.',
      jsonSchema: {
        name: 'ping_check',
        strict: true,
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
          additionalProperties: false,
        },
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
      throw new LLMProviderException('请先填写 OpenAI API Key。', 'MISSING_KEY');
    }

    const baseUrl = normalizeOpenAIBaseUrl(opts?.baseUrl);
    let resp: Response;
    try {
      resp = await fetch(`${baseUrl}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cleanKey}`,
        },
        signal: opts?.signal,
      });
    } catch {
      throw new LLMProviderException(
        '无法连接 OpenAI 接口获取模型列表，请检查网络或 Base URL。',
        'NETWORK_ERROR',
      );
    }

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw mapOpenAIHttpError(resp.status, errText);
    }

    const data = (await resp.json()) as {
      data?: Array<{ id?: string }>;
    };

    const excludedRe =
      /(instruct|realtime|audio|tts|whisper|dall-e|embedding|moderation|transcribe|search|babbage|davinci|image)/i;

    const models = (data.data ?? [])
      .map((m) => (m.id ?? '').trim())
      .filter((id) => Boolean(id) && /^(gpt-|o\d)/i.test(id) && !excludedRe.test(id));

    const unique = Array.from(new Set(models));
    return unique.sort((a, b) => {
      const aFast = /(mini|nano)/i.test(a) ? 0 : 1;
      const bFast = /(mini|nano)/i.test(b) ? 0 : 1;
      if (aFast !== bFast) return aFast - bFast;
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

    const firstAttempt = await callOpenAIStructured<{ cues: RawModelSegment[] }>({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl,
      model: creds.model,
      systemPrompt,
      userPrompt: buildSegmentationUserPrompt(req),
      jsonSchema: OPENAI_SEGMENTATION_SCHEMA,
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

    const retryAttempt = await callOpenAIStructured<{ cues: RawModelSegment[] }>({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl,
      model: creds.model,
      systemPrompt,
      userPrompt: buildSegmentationUserPrompt(req, firstCheck.error),
      jsonSchema: OPENAI_SEGMENTATION_SCHEMA,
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
