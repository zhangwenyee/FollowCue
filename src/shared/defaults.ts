import type { ActiveProviderId, UserSettings } from './types';

export const SMILEY_SANS_FAMILY = 'Smiley Sans';

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

export const RECOMMENDED_GEMINI_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
] as const;

export const RECOMMENDED_OPENAI_MODELS = [
  'gpt-5.4-mini',
  'gpt-5.4-nano',
  'gpt-4.1-mini',
  'gpt-4.1-nano',
  'gpt-4o-mini',
] as const;

export const DEFAULT_STRATEGY_PROMPT = `1. 断句原则：严格一意一句、短促易读。严禁将句号、问号、感叹号分隔的多句话合并到同一条字幕！英文/外语每条严格控制在 16 词以内（理想 6~14 词），中文每条控制在 24 字以内；遇到超过该长度的长句或口语流水句，必须在从句连接词（如 because / cuz / when / where / if / so / and / but / which / that）或自然停顿处切分为多条短字幕。
2. 译文风格：翻译为自然、地道、口语化的译文，准确贴合视频上下文语境。每条译文只对应当前这一小段原文的含义，不要把前后句的意思串入本句，也不要输出（呼噜声）、（掌声）等环境音括号注释。`;

export const DEFAULT_SETTINGS: UserSettings = {
  enabled: true,
  layout: 'bottom-stack',
  zhVisibility: 'always',
  filterAmbientSounds: true,
  background: {
    enabled: false,
    color: '#000000',
    opacity: 0.65,
  },
  enStyle: {
    fontFamily: SMILEY_SANS_FAMILY,
    fontSizePx: 26,
    color: '#FFCC00',
    edgeStyle: 'shadow',
  },
  zhStyle: {
    fontFamily: SMILEY_SANS_FAMILY,
    fontSizePx: 24,
    color: '#FFCC00',
    edgeStyle: 'shadow',
  },
  provider: {
    active: 'gemini',
    gemini: {
      apiKey: '',
      model: 'gemini-3.8-flash',
      customPrompt: DEFAULT_STRATEGY_PROMPT,
    },
    openai: {
      apiKey: '',
      baseUrl: DEFAULT_OPENAI_BASE_URL,
      model: 'gpt-5.4-mini',
      customPrompt: DEFAULT_STRATEGY_PROMPT,
    },
  },
  diagnosticsOverlay: false,
  layoutPreviewPlaceholderZh: false,
};

export function getDefaultPromptForProvider(_providerId: ActiveProviderId): string {
  return DEFAULT_STRATEGY_PROMPT;
}

export function computePromptHash(promptText: string): string {
  const normalized = promptText.replace(/\s+/g, ' ').trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function getActiveProviderCredentials(settings: UserSettings): {
  providerId: ActiveProviderId;
  apiKey: string;
  model: string;
  baseUrl?: string;
  customPrompt: string;
} {
  const active = settings.provider.active;
  if (active === 'openai') {
    const o = settings.provider.openai;
    return {
      providerId: 'openai',
      apiKey: o.apiKey,
      model: o.model,
      baseUrl: o.baseUrl || DEFAULT_OPENAI_BASE_URL,
      customPrompt: o.customPrompt.trim() || DEFAULT_STRATEGY_PROMPT,
    };
  }
  const g = settings.provider.gemini;
  return {
    providerId: 'gemini',
    apiKey: g.apiKey,
    model: g.model,
    customPrompt: g.customPrompt.trim() || DEFAULT_STRATEGY_PROMPT,
  };
}

export function mergeWithDefaults(partial?: Partial<UserSettings> | null): UserSettings {
  if (!partial) {
    return structuredClone(DEFAULT_SETTINGS);
  }
  return {
    enabled: partial.enabled ?? DEFAULT_SETTINGS.enabled,
    layout: partial.layout ?? DEFAULT_SETTINGS.layout,
    zhVisibility: partial.zhVisibility ?? DEFAULT_SETTINGS.zhVisibility,
    filterAmbientSounds:
      partial.filterAmbientSounds ?? DEFAULT_SETTINGS.filterAmbientSounds,
    background: {
      ...DEFAULT_SETTINGS.background,
      ...(partial.background ?? {}),
    },
    enStyle: {
      ...DEFAULT_SETTINGS.enStyle,
      ...(partial.enStyle ?? {}),
    },
    zhStyle: {
      ...DEFAULT_SETTINGS.zhStyle,
      ...(partial.zhStyle ?? {}),
    },
    provider: {
      active: partial.provider?.active ?? DEFAULT_SETTINGS.provider.active,
      gemini: {
        ...DEFAULT_SETTINGS.provider.gemini,
        ...(partial.provider?.gemini ?? {}),
        customPrompt:
          partial.provider?.gemini?.customPrompt?.trim()
            ? partial.provider.gemini.customPrompt
            : DEFAULT_SETTINGS.provider.gemini.customPrompt,
      },
      openai: {
        ...DEFAULT_SETTINGS.provider.openai,
        ...(partial.provider?.openai ?? {}),
        baseUrl:
          partial.provider?.openai?.baseUrl?.trim() ||
          DEFAULT_SETTINGS.provider.openai.baseUrl,
        customPrompt:
          partial.provider?.openai?.customPrompt?.trim()
            ? partial.provider.openai.customPrompt
            : DEFAULT_SETTINGS.provider.openai.customPrompt,
      },
    },
    diagnosticsOverlay: partial.diagnosticsOverlay ?? DEFAULT_SETTINGS.diagnosticsOverlay,
    layoutPreviewPlaceholderZh:
      partial.layoutPreviewPlaceholderZh ?? DEFAULT_SETTINGS.layoutPreviewPlaceholderZh,
  };
}
