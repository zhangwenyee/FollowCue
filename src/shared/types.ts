export type TimingPrecision =
  | 'exact_segment'
  | 'word_offset'
  | 'tail_clamped'
  | 'interpolated';

export type TrackKind = 'manual' | 'asr';
export type TranslationDirection = 'to-zh' | 'zh-to-en';

export interface CaptionTrackInfo {
  id: string;
  languageCode: string;
  name: string;
  rawName?: string;
  kind: TrackKind;
  vssId: string;
  isTranslatable?: boolean;
  baseUrl?: string;
  isOriginalLanguage?: boolean;
}

export interface Json3Segment {
  utf8?: string;
  tOffsetMs?: number;
  acAsrConf?: number;
}

export interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  aAppend?: number;
  wWinId?: number;
  segs?: Json3Segment[];
}

export interface Json3Payload {
  events?: Json3Event[];
}

export interface AtomicToken {
  id: number;
  text: string;
  startMs: number;
  rawEndMs: number;
  effectiveEndMs: number;
  precisionStart: TimingPrecision;
  precisionEnd: TimingPrecision;
  eventIndex: number;
}

export interface SubtitleCue {
  id: string;
  index: number;
  startId: number;
  endId: number;
  startMs: number;
  endMs: number;
  rawEndMs: number;
  en: string; // Primary source-language text (kept named `en` for backward compat; holds original language text)
  zh?: string; // Translated target-language text (Chinese when direction='to-zh', English when direction='zh-to-en')
  direction?: TranslationDirection;
  zhStatus: 'none' | 'pending' | 'ready' | 'error';
  precisionStart: TimingPrecision;
  precisionEnd: TimingPrecision;
  source: 'raw_track' | 'llm_segmented';
}

export type SubtitleLayout = 'bottom-stack' | 'split-learning';
export type ZhVisibilityMode = 'always' | 'hover';
export type TextEdgeStyle = 'shadow' | 'stroke' | 'none';
export type ActiveProviderId = 'gemini' | 'openai';

export interface LineStyleConfig {
  fontFamily: string;
  fontSizePx: number;
  color: string;
  edgeStyle: TextEdgeStyle;
}

export interface GeminiProviderSettings {
  apiKey: string;
  model: string;
  customPrompt: string;
}

export interface OpenAIProviderSettings {
  apiKey: string;
  baseUrl: string;
  model: string;
  customPrompt: string;
}

export interface UserSettings {
  enabled: boolean;
  layout: SubtitleLayout;
  zhVisibility: ZhVisibilityMode;
  filterAmbientSounds: boolean;
  background: {
    enabled: boolean;
    color: string;
    opacity: number;
  };
  enStyle: LineStyleConfig;
  zhStyle: LineStyleConfig;
  provider: {
    active: ActiveProviderId;
    gemini: GeminiProviderSettings;
    openai: OpenAIProviderSettings;
  };
  diagnosticsOverlay: boolean;
  layoutPreviewPlaceholderZh: boolean;
}

export type PlayerRuntimeState =
  | 'idle'
  | 'loading_track'
  | 'ready'
  | 'no_english_track'
  | 'track_error'
  | 'translating'
  | 'missing_key'
  | 'rate_limited';

export interface PlayerSessionStatus {
  videoId: string | null;
  enabled: boolean;
  state: PlayerRuntimeState;
  message?: string;
  detectedAudioLanguage?: string | null;
  direction?: TranslationDirection;
  availableTracks: CaptionTrackInfo[];
  activeTrackId: string | null;
  activeTrackKind: TrackKind | null;
  tokenCount: number;
  cueCount: number;
  translatedBatches?: number;
  totalBatches?: number;
}

export interface CacheStats {
  entryCount: number;
  videoCount: number;
  approxBytes: number;
}
