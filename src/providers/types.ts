import type { RawModelSegment } from '../core/timeline/cueValidator';
import type { ProviderErrorCode } from '../shared/messages';
import type { ActiveProviderId, TranslationDirection } from '../shared/types';

export class LLMProviderException extends Error {
  public readonly code: ProviderErrorCode;
  public readonly status?: number;
  public readonly retryAfterMs?: number;

  constructor(
    message: string,
    code: ProviderErrorCode,
    opts?: { status?: number; retryAfterMs?: number },
  ) {
    super(message);
    this.name = 'LLMProviderException';
    this.code = code;
    this.status = opts?.status;
    this.retryAfterMs = opts?.retryAfterMs;
  }
}

export interface ProviderCredentials {
  apiKey: string;
  model: string;
  baseUrl?: string;
  customPrompt?: string;
}

export interface SegmentTranslateRequest {
  batchStartId: number;
  batchEndId: number;
  sourceLanguageCode?: string;
  direction?: TranslationDirection;
  contextBefore: string;
  contextAfter: string;
  targetTokens: Array<{ id: number; text: string; pauseAfterMs?: number }>;
  fallbackRanges: Array<{ startId: number; endId: number; en: string }>;
  signal?: AbortSignal;
}

export interface SegmentTranslateResult {
  segments: RawModelSegment[];
  usedFallbackRanges: boolean;
}

export interface LLMProvider {
  readonly id: ActiveProviderId;
  testConnection(
    creds: ProviderCredentials,
    signal?: AbortSignal,
  ): Promise<{ latencyMs: number; model: string }>;
  listModels(
    apiKey: string,
    opts?: { baseUrl?: string; signal?: AbortSignal },
  ): Promise<string[]>;
  segmentAndTranslate(
    req: SegmentTranslateRequest,
    creds: ProviderCredentials,
  ): Promise<SegmentTranslateResult>;
}
