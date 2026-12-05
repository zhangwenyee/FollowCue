import { getSettings, updateSettings } from '../platform/storage';
import { getProvider } from '../providers/registry';
import { LLMProviderException } from '../providers/types';
import {
  computePromptHash,
  getActiveProviderCredentials,
} from '../shared/defaults';
import type {
  RuntimeRequest,
  RuntimeResponse,
  TranslateBatchPayload,
} from '../shared/messages';
import {
  buildBatchCacheKey,
  clearCache,
  getCachedBatch,
  getCacheStats,
  putCachedBatch,
} from './cacheDb';
import { TranslationTaskQueue } from './taskQueue';

const taskQueue = new TranslationTaskQueue(2);

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await getSettings();
  await updateSettings(existing);
});

function formatErrorResponse(err: unknown): RuntimeResponse {
  if (err instanceof LLMProviderException) {
    return {
      ok: false,
      error: err.message,
      errorCode: err.code,
    };
  }
  const msg = err instanceof Error ? err.message : '未知后台错误';
  return {
    ok: false,
    error: msg,
    errorCode: 'API_ERROR',
  };
}

async function handleTranslateBatch(payload: TranslateBatchPayload): Promise<RuntimeResponse> {
  const settings = await getSettings();
  const activeCreds = getActiveProviderCredentials(settings);
  const providerLabel = activeCreds.providerId === 'openai' ? 'OpenAI' : 'Gemini';

  if (!activeCreds.apiKey.trim()) {
    return {
      ok: false,
      error: `尚未配置 ${providerLabel} API Key，请在随声字幕设置页填写。`,
      errorCode: 'MISSING_KEY',
    };
  }

  const promptHash = computePromptHash(activeCreds.customPrompt);

  const keyParams = {
    videoId: payload.videoId,
    trackId: payload.trackId,
    direction: payload.direction,
    tokensFingerprint: payload.tokensFingerprint,
    providerId: activeCreds.providerId,
    model: activeCreds.model,
    promptHash,
    batchIndex: payload.batchIndex,
    startId: payload.startId,
    endId: payload.endId,
  };

  const cacheKey = buildBatchCacheKey(keyParams);

  if (!payload.bypassCache) {
    const cached = await getCachedBatch(cacheKey, payload.startId, payload.endId);
    if (cached) {
      return {
        ok: true,
        segments: cached.segments,
        fromCache: true,
        usedFallbackRanges: cached.usedFallbackRanges,
      };
    }
  }

  const provider = getProvider(activeCreds.providerId);
  const result = await taskQueue.enqueue({
    sessionId: payload.sessionId,
    cacheKey,
    priority: payload.priority,
    execute: (signal) =>
      provider.segmentAndTranslate(
        {
          batchStartId: payload.startId,
          batchEndId: payload.endId,
          sourceLanguageCode: payload.sourceLanguageCode,
          direction: payload.direction,
          contextBefore: payload.contextBefore,
          contextAfter: payload.contextAfter,
          targetTokens: payload.targetTokens,
          fallbackRanges: payload.fallbackRanges,
          signal,
        },
        activeCreds,
      ),
  });

  await putCachedBatch(keyParams, result.segments, result.usedFallbackRanges);

  return {
    ok: true,
    segments: result.segments,
    fromCache: false,
    usedFallbackRanges: result.usedFallbackRanges,
  };
}

chrome.runtime.onMessage.addListener(
  (
    msg: RuntimeRequest,
    _sender,
    sendResponse: (resp: RuntimeResponse) => void,
  ) => {
    if (!msg || typeof msg !== 'object') return false;

    switch (msg.type) {
      case 'PING_BACKGROUND':
        sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
        return false;

      case 'CANCEL_SESSION_TASKS':
        taskQueue.cancelSession(msg.sessionId);
        sendResponse({ ok: true, cleared: true });
        return false;

      case 'TRANSLATE_BATCH':
        void handleTranslateBatch(msg.payload)
          .then(sendResponse)
          .catch((err) => sendResponse(formatErrorResponse(err)));
        return true;

      case 'TEST_PROVIDER_CONNECTION': {
        const provider = getProvider(msg.providerId);
        void provider
          .testConnection({
            apiKey: msg.apiKey,
            model: msg.model,
            baseUrl: msg.baseUrl,
          })
          .then((res) =>
            sendResponse({ ok: true, latencyMs: res.latencyMs, model: res.model }),
          )
          .catch((err) => sendResponse(formatErrorResponse(err)));
        return true;
      }

      case 'LIST_PROVIDER_MODELS': {
        const provider = getProvider(msg.providerId);
        void provider
          .listModels(msg.apiKey, { baseUrl: msg.baseUrl })
          .then((models) => sendResponse({ ok: true, models }))
          .catch((err) => sendResponse(formatErrorResponse(err)));
        return true;
      }

      case 'GET_CACHE_STATS':
        void getCacheStats()
          .then((stats) => sendResponse({ ok: true, stats }))
          .catch((err) => sendResponse(formatErrorResponse(err)));
        return true;

      case 'CLEAR_CACHE':
        void clearCache(msg.videoId)
          .then(() => sendResponse({ ok: true, cleared: true }))
          .catch((err) => sendResponse(formatErrorResponse(err)));
        return true;

      case 'OPEN_OPTIONS_PAGE': {
        const hash = msg.section ? `#${msg.section}` : '';
        const url = chrome.runtime.getURL(`options.html${hash}`);
        void chrome.tabs.create({ url });
        sendResponse({ ok: true, cleared: true });
        return false;
      }

      default:
        return false;
    }
  },
);
