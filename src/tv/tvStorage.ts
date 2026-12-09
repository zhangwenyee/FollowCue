import { validateModelSegments, type RawModelSegment } from '../core/timeline/cueValidator';
import {
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_STRATEGY_PROMPT,
  PROMPT_PRESETS,
  type PromptPresetId,
} from '../shared/defaults';
import type { ActiveProviderId } from '../shared/types';

export type TvDisplayMode = 'bilingual' | 'split' | 'source-only';
export type TvFontScale = 'normal' | 'large' | 'xlarge';
export type TvAppLanguage = 'auto' | 'zh-CN' | 'zh-TW' | 'en' | 'ja';

export const MIN_TV_FONT_SIZE = 24;
export const MAX_TV_FONT_SIZE = 72;

export interface TvProviderPromptConfig {
  apiKey: string;
  model: string;
  promptPresetId: PromptPresetId;
  customPrompt: string;
}

export interface TvOpenAIProviderConfig extends TvProviderPromptConfig {
  baseUrl: string;
}

export interface TvSettings {
  enabled: boolean;
  displayMode: TvDisplayMode;
  fontScale: TvFontScale;
  enFontSize: number;
  zhFontSize: number;
  appLanguage: TvAppLanguage;
  filterAmbientSounds: boolean;
  provider: {
    active: ActiveProviderId;
    gemini: TvProviderPromptConfig;
    openai: TvOpenAIProviderConfig;
  };
}

export const TV_SETTINGS_STORAGE_KEY = 'followcue_tv_settings_v1';
export const TV_CACHE_STORAGE_KEY = 'followcue_tv_cache_v1';
const MAX_TV_CACHE_ENTRIES = 60;

export const DEFAULT_TV_SETTINGS: TvSettings = {
  enabled: true,
  displayMode: 'bilingual',
  fontScale: 'normal',
  enFontSize: 44,
  zhFontSize: 40,
  appLanguage: 'auto',
  filterAmbientSounds: true,
  provider: {
    active: 'gemini',
    gemini: {
      apiKey: '',
      model: 'gemini-2.5-flash',
      promptPresetId: 'cinema',
      customPrompt: DEFAULT_STRATEGY_PROMPT,
    },
    openai: {
      apiKey: '',
      baseUrl: DEFAULT_OPENAI_BASE_URL,
      model: 'gpt-5.4-mini',
      promptPresetId: 'cinema',
      customPrompt: DEFAULT_STRATEGY_PROMPT,
    },
  },
};

export function clampTvFontSize(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.max(MIN_TV_FONT_SIZE, Math.min(MAX_TV_FONT_SIZE, Math.round(raw)));
}

export function cloneTvSettings(src: TvSettings): TvSettings {
  return {
    enabled: src.enabled,
    displayMode: src.displayMode,
    fontScale: src.fontScale,
    enFontSize: src.enFontSize,
    zhFontSize: src.zhFontSize,
    appLanguage: src.appLanguage,
    filterAmbientSounds: src.filterAmbientSounds,
    provider: {
      active: src.provider.active,
      gemini: { ...src.provider.gemini },
      openai: { ...src.provider.openai },
    },
  };
}

function resolvePromptByPreset(
  presetId: PromptPresetId | undefined,
  rawCustomPrompt: string | undefined,
): { promptPresetId: PromptPresetId; customPrompt: string } {
  if (presetId && presetId !== 'custom') {
    const matched = PROMPT_PRESETS.find((p) => p.id === presetId);
    if (matched) {
      return { promptPresetId: matched.id, customPrompt: matched.prompt };
    }
  }
  const trimmed = rawCustomPrompt?.trim() ?? '';
  if (!trimmed) {
    return { promptPresetId: 'cinema', customPrompt: DEFAULT_STRATEGY_PROMPT };
  }
  const matchedByText = PROMPT_PRESETS.find((p) => p.prompt.trim() === trimmed);
  if (matchedByText) {
    return { promptPresetId: matchedByText.id, customPrompt: matchedByText.prompt };
  }
  return { promptPresetId: 'custom', customPrompt: trimmed };
}

export function mergeTvSettings(partial?: Partial<TvSettings> | null): TvSettings {
  const base = cloneTvSettings(DEFAULT_TV_SETTINGS);
  if (!partial) return base;

  const geminiPrompt = resolvePromptByPreset(
    partial.provider?.gemini?.promptPresetId,
    partial.provider?.gemini?.customPrompt,
  );
  const openaiPrompt = resolvePromptByPreset(
    partial.provider?.openai?.promptPresetId,
    partial.provider?.openai?.customPrompt,
  );

  const displayMode: TvDisplayMode =
    partial.displayMode === 'bilingual' ||
    partial.displayMode === 'split' ||
    partial.displayMode === 'source-only'
      ? partial.displayMode
      : base.displayMode;

  const fontScale: TvFontScale =
    partial.fontScale === 'normal' ||
    partial.fontScale === 'large' ||
    partial.fontScale === 'xlarge'
      ? partial.fontScale
      : base.fontScale;

  const legacySizes =
    fontScale === 'xlarge'
      ? { en: 60, zh: 56 }
      : fontScale === 'large'
        ? { en: 52, zh: 48 }
        : { en: base.enFontSize, zh: base.zhFontSize };

  const enFontSize = clampTvFontSize(partial.enFontSize, legacySizes.en);
  const zhFontSize = clampTvFontSize(partial.zhFontSize, legacySizes.zh);

  const appLanguage: TvAppLanguage =
    partial.appLanguage === 'auto' ||
    partial.appLanguage === 'zh-CN' ||
    partial.appLanguage === 'zh-TW' ||
    partial.appLanguage === 'en' ||
    partial.appLanguage === 'ja'
      ? partial.appLanguage
      : base.appLanguage;

  const activeProvider: ActiveProviderId =
    partial.provider?.active === 'openai' ? 'openai' : 'gemini';

  return {
    enabled: partial.enabled ?? base.enabled,
    displayMode,
    fontScale,
    enFontSize,
    zhFontSize,
    appLanguage,
    filterAmbientSounds: partial.filterAmbientSounds ?? base.filterAmbientSounds,
    provider: {
      active: activeProvider,
      gemini: {
        apiKey: partial.provider?.gemini?.apiKey ?? base.provider.gemini.apiKey,
        model: partial.provider?.gemini?.model?.trim() || base.provider.gemini.model,
        promptPresetId: geminiPrompt.promptPresetId,
        customPrompt: geminiPrompt.customPrompt,
      },
      openai: {
        apiKey: partial.provider?.openai?.apiKey ?? base.provider.openai.apiKey,
        baseUrl:
          partial.provider?.openai?.baseUrl?.trim() || base.provider.openai.baseUrl,
        model: partial.provider?.openai?.model?.trim() || base.provider.openai.model,
        promptPresetId: openaiPrompt.promptPresetId,
        customPrompt: openaiPrompt.customPrompt,
      },
    },
  };
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage
      ? window.localStorage
      : null;
  } catch {
    return null;
  }
}

export function loadTvSettings(storage?: Storage | null): TvSettings {
  const store = storage ?? getDefaultStorage();
  if (!store) return cloneTvSettings(DEFAULT_TV_SETTINGS);
  try {
    const raw = store.getItem(TV_SETTINGS_STORAGE_KEY);
    if (!raw) return cloneTvSettings(DEFAULT_TV_SETTINGS);
    const parsed = JSON.parse(raw) as Partial<TvSettings>;
    return mergeTvSettings(parsed);
  } catch {
    return cloneTvSettings(DEFAULT_TV_SETTINGS);
  }
}

export function saveTvSettings(
  settings: TvSettings,
  storage?: Storage | null,
): TvSettings {
  const normalized = mergeTvSettings(settings);
  const store = storage ?? getDefaultStorage();
  if (store) {
    try {
      store.setItem(TV_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota / restricted storage errors on Cobalt
    }
  }
  return normalized;
}

export function getActiveTvCredentials(settings: TvSettings): {
  providerId: ActiveProviderId;
  providerLabel: string;
  apiKey: string;
  model: string;
  baseUrl?: string;
  customPrompt: string;
} {
  if (settings.provider.active === 'openai') {
    const o = settings.provider.openai;
    return {
      providerId: 'openai',
      providerLabel: 'OpenAI',
      apiKey: o.apiKey,
      model: o.model,
      baseUrl: o.baseUrl || DEFAULT_OPENAI_BASE_URL,
      customPrompt: o.customPrompt.trim() || DEFAULT_STRATEGY_PROMPT,
    };
  }
  const g = settings.provider.gemini;
  return {
    providerId: 'gemini',
    providerLabel: 'Gemini',
    apiKey: g.apiKey,
    model: g.model,
    customPrompt: g.customPrompt.trim() || DEFAULT_STRATEGY_PROMPT,
  };
}

export interface TvCachedBatch {
  cacheKey: string;
  startId: number;
  endId: number;
  segments: RawModelSegment[];
  usedFallbackRanges: boolean;
  lastAccessedAt: number;
}

/**
 * Lightweight LRU batch translation cache backed by in-memory Map + localStorage.
 */
export class TvBatchCache {
  private entries = new Map<string, TvCachedBatch>();
  private readonly storage: Storage | null;
  private readonly maxEntries: number;

  constructor(storage?: Storage | null, maxEntries = MAX_TV_CACHE_ENTRIES) {
    this.storage = storage === undefined ? getDefaultStorage() : storage;
    this.maxEntries = maxEntries;
    this.hydrate();
  }

  private hydrate(): void {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(TV_CACHE_STORAGE_KEY);
      if (!raw) return;
      const list = JSON.parse(raw) as TvCachedBatch[];
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (
          item &&
          typeof item.cacheKey === 'string' &&
          typeof item.startId === 'number' &&
          typeof item.endId === 'number' &&
          Array.isArray(item.segments)
        ) {
          this.entries.set(item.cacheKey, item);
        }
      }
      this.enforceLimit();
    } catch {
      this.entries.clear();
    }
  }

  private persist(): void {
    if (!this.storage) return;
    const serialize = () => JSON.stringify([...this.entries.values()]);
    try {
      this.storage.setItem(TV_CACHE_STORAGE_KEY, serialize());
    } catch {
      // Evict oldest half on storage quota pressure and retry once
      this.evictFraction(0.5);
      try {
        this.storage.setItem(TV_CACHE_STORAGE_KEY, serialize());
      } catch {
        // Ignore if storage remains full
      }
    }
  }

  private enforceLimit(): void {
    while (this.entries.size > this.maxEntries) {
      let oldestKey: string | null = null;
      let oldestAt = Infinity;
      for (const [key, val] of this.entries.entries()) {
        if (val.lastAccessedAt < oldestAt) {
          oldestAt = val.lastAccessedAt;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      this.entries.delete(oldestKey);
    }
  }

  private evictFraction(fraction: number): void {
    const sorted = [...this.entries.values()].sort(
      (a, b) => a.lastAccessedAt - b.lastAccessedAt,
    );
    const removeCount = Math.max(1, Math.floor(sorted.length * fraction));
    for (let i = 0; i < removeCount && i < sorted.length; i++) {
      this.entries.delete(sorted[i].cacheKey);
    }
  }

  public get(
    cacheKey: string,
    startId: number,
    endId: number,
  ): TvCachedBatch | null {
    const hit = this.entries.get(cacheKey);
    if (!hit) return null;
    if (hit.startId !== startId || hit.endId !== endId) return null;

    const validation = validateModelSegments(startId, endId, hit.segments);
    if (!validation.valid) {
      this.entries.delete(cacheKey);
      this.persist();
      return null;
    }

    hit.lastAccessedAt = Date.now();
    return hit;
  }

  public set(
    cacheKey: string,
    startId: number,
    endId: number,
    segments: RawModelSegment[],
    usedFallbackRanges: boolean,
  ): void {
    this.entries.set(cacheKey, {
      cacheKey,
      startId,
      endId,
      segments,
      usedFallbackRanges,
      lastAccessedAt: Date.now(),
    });
    this.enforceLimit();
    this.persist();
  }

  public clear(videoId?: string): void {
    if (!videoId) {
      this.entries.clear();
    } else {
      const prefix = `${videoId}::`;
      for (const key of this.entries.keys()) {
        if (key.startsWith(prefix)) {
          this.entries.delete(key);
        }
      }
    }
    this.persist();
  }

  public size(): number {
    return this.entries.size;
  }
}
