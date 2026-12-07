import type { RawModelSegment } from '../core/timeline/cueValidator';
import type {
  ActiveProviderId,
  CacheStats,
  CaptionTrackInfo,
  Json3Payload,
  PlayerSessionStatus,
  TrackKind,
  TranslationDirection,
} from './types';

export const BRIDGE_NAMESPACE = 'FOLLOWCUE_BRIDGE_V1';

export type MainToContentEvent =
  | {
      source: typeof BRIDGE_NAMESPACE;
      direction: 'MAIN_TO_CONTENT';
      type: 'TRACKLIST_SNAPSHOT';
      videoId: string | null;
      detectedAudioLanguage: string | null;
      tracks: CaptionTrackInfo[];
      currentNativeTrack: Record<string, unknown> | null;
    }
  | {
      source: typeof BRIDGE_NAMESPACE;
      direction: 'MAIN_TO_CONTENT';
      type: 'TIMEDTEXT_CAPTURED';
      videoId: string | null;
      languageCode: string;
      kind: string;
      vssId: string;
      name: string;
      url: string;
      payload: Json3Payload;
    }
  | {
      source: typeof BRIDGE_NAMESPACE;
      direction: 'MAIN_TO_CONTENT';
      type: 'PLAYER_TRANSITIONING';
      videoId: string | null;
    }
  | {
      source: typeof BRIDGE_NAMESPACE;
      direction: 'MAIN_TO_CONTENT';
      type: 'TIMEDTEXT_ERROR';
      videoId: string | null;
      reason: string;
    };

export type ContentToMainCommand =
  | {
      source: typeof BRIDGE_NAMESPACE;
      direction: 'CONTENT_TO_MAIN';
      type: 'QUERY_PLAYER_TRACKS';
    }
  | {
      source: typeof BRIDGE_NAMESPACE;
      direction: 'CONTENT_TO_MAIN';
      type: 'ACTIVATE_CAPTION_TRACK';
      track: CaptionTrackInfo;
    }
  | {
      source: typeof BRIDGE_NAMESPACE;
      direction: 'CONTENT_TO_MAIN';
      type: 'RESTORE_NATIVE_TRACK';
      nativeTrack: Record<string, unknown> | null;
    };

export interface TranslateBatchPayload {
  sessionId: string;
  videoId: string;
  trackId: string;
  trackKind: TrackKind;
  sourceLanguageCode: string;
  direction: TranslationDirection;
  tokensFingerprint: string;
  batchIndex: number;
  priority: number; // 0 = immediate P0, 1 = next lookahead P1, 2 = background P2
  startId: number;
  endId: number;
  contextBefore: string;
  contextAfter: string;
  targetTokens: Array<{ id: number; text: string; pauseAfterMs?: number }>;
  fallbackRanges: Array<{ startId: number; endId: number; en: string }>;
  bypassCache?: boolean;
}

export type RuntimeRequest =
  | { type: 'GET_TAB_STATUS' }
  | { type: 'SELECT_TRACK'; trackId: string }
  | { type: 'RETRANSLATE_CURRENT_VIDEO' }
  | { type: 'EXPORT_DIAGNOSTICS' }
  | { type: 'PING_BACKGROUND' }
  | { type: 'TRANSLATE_BATCH'; payload: TranslateBatchPayload }
  | { type: 'CANCEL_SESSION_TASKS'; sessionId: string }
  | {
      type: 'TEST_PROVIDER_CONNECTION';
      providerId: ActiveProviderId;
      apiKey: string;
      model: string;
      baseUrl?: string;
    }
  | {
      type: 'LIST_PROVIDER_MODELS';
      providerId: ActiveProviderId;
      apiKey: string;
      baseUrl?: string;
    }
  | { type: 'GET_CACHE_STATS' }
  | { type: 'CLEAR_CACHE'; videoId?: string }
  | { type: 'OPEN_OPTIONS_PAGE'; section?: 'style' | 'model' | 'cache' };

export type ProviderErrorCode =
  | 'MISSING_KEY'
  | 'INVALID_KEY'
  | 'RATE_LIMITED'
  | 'NETWORK_ERROR'
  | 'SCHEMA_INVALID'
  | 'ABORTED'
  | 'API_ERROR';

export type RuntimeResponse =
  | { ok: true; status: PlayerSessionStatus }
  | { ok: true; markdown: string }
  | { ok: true; version: string }
  | {
      ok: true;
      segments: RawModelSegment[];
      fromCache: boolean;
      usedFallbackRanges?: boolean;
    }
  | { ok: true; latencyMs: number; model: string }
  | { ok: true; models: string[] }
  | { ok: true; stats: CacheStats }
  | { ok: true; cleared: true }
  | {
      ok: false;
      error: string;
      errorCode?: ProviderErrorCode;
    };
