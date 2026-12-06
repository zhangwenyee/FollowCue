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

export type PromptPresetId = 'cinema' | 'listening' | 'tech_auto' | 'custom';

export interface PromptPresetOption {
  id: Exclude<PromptPresetId, 'custom'>;
  label: string;
  shortLabel: string;
  description: string;
  prompt: string;
}

export const PROMPT_PRESET_CINEMA = `请以“顶级流媒体人工精校字幕组”的标准完成断句与双语翻译：
1. 呼吸感断句：严格贴合说话人的自然停顿与换气点切分，宁短勿长。英文控制在 6~14 词，中文控制在 8~20 字；遇到并列从句（and / but / because / so / which）在语义完整处果断切开。
2. 去翻译腔（外译中）：用自然、干脆、地道的现代中文口语表达，少用“的、了、进行、一个、我们所看到的”等累赘虚词。像真人在镜头前聊天一样译出语气（如反问、调侃、感叹），不要字字死译。
3. 地道母语语感（中译英）：当原视频为中文时，英文译文用简洁地道的母语口语（Vlog / Reviewer 自然口吻），避免中式长难句。
4. 专有名词保留：品牌、车型代号（如 992.2 Turbo S、PDK、iX3）、地名缩写、软件/AI/工程术语（如 API、OTA、Token）直接保留英文原词或行业通用叫法，切勿生硬意译；中英文与数字之间保留自然观感。
5. 严格本句对齐：每条译文只翻译当前片段本身的意思，绝不提前透支后半句或回填前半句的语义。`;

export const PROMPT_PRESET_LISTENING = `请以“服务英语听力进阶与母语语感习得”为目标进行断句与翻译：
1. 意群级精细切分：按母语者真实的意群（Sense Group）断句，单条英文优先控制在 5~13 词，一屏一眼即可扫完。
2. 顺句驱动翻译：在保证中文自然通顺的前提下，尽量贴合原句的信息出场顺序翻译，不要大幅颠倒前后半句语序，方便听原声时快速建立“声音—词组—语义”的直觉映射。
3. 地道口语还原：准确译出俚语、习语、连读弱读口头禅（如 kinda, gonna, figure out, spot on）在当前语境下的真实含义，而不是词典死板释义。
4. 专有名词与型号（车型、地名、技术名词）保留英文原文；严禁把相邻片段的意思串入当前句。`;

export const PROMPT_PRESET_TECH_AUTO = `你是一位精通汽车工程、自驾旅行与数码科技的资深双语字幕译者：
1. 节奏利落：按说话人自然换气与单句边界切分，单条英文 6~15 词、中文 8~20 字，绝不堆砌多句。
2. 行业行话精准：遇到汽车与机械术语（如底盘调校、转向手感、涡轮迟滞、直营模式 Direct-to-consumer、经销商 Dealership、马力/扭矩单位）及科技软硬件术语时，一律采用国内资深车评人与科技博主的纯正行话，拒绝外行机翻感。
3. 保留核心代号：车型底盘代号、性能套件名、赛道名、芯片与软件名保留英文原文。
4. 口吻鲜活：还原测评人真实的驾驶情绪、吐槽与赞叹，译文干净简练，严格逐条对齐当前片段时间轴。`;

export const PROMPT_PRESETS: readonly PromptPresetOption[] = [
  {
    id: 'cinema',
    label: '主力全能 · 影视级精校（推荐）',
    shortLabel: '影视级全能精校',
    description: '去翻译腔、贴合自然换气断句、保留车型与技术代号原文，适合日常常驻',
    prompt: PROMPT_PRESET_CINEMA,
  },
  {
    id: 'listening',
    label: '英语听力进阶 · 语序贴合',
    shortLabel: '英语听力进阶',
    description: '意群精细切分、顺着原句语序自然直译，适合配合「悬停显译」练听力',
    prompt: PROMPT_PRESET_LISTENING,
  },
  {
    id: 'tech_auto',
    label: '汽车 / 数码科技测评专精',
    shortLabel: '汽车·数码测评',
    description: '深度车评、自驾旅行与软硬件测评纯正行话还原，保留核心代号与驾驶情绪',
    prompt: PROMPT_PRESET_TECH_AUTO,
  },
] as const;

const LEGACY_DEFAULT_PROMPTS = new Set([
  `1. 断句原则：按完整、自然的口语语义与呼吸停顿断句。每条英文字幕建议控制在 5~18 个词，过长的复合句请在从句连接词（when/because/which/and/but 等）或停顿处合理拆成多条，绝不把句尾残留的 1~2 个词单独留在下一条。
2. 译文风格：翻译为自然、地道、口语化的简体中文，准确贴合视频上下文语境。每条中文只翻译当前这一条英文片段对应的意思，不要把前后相邻句子的含义串入本句，也不要输出（呼噜声）、（掌声）等环境音括号注释。`.trim(),
  `1. 断句原则：严格一意一句、短促易读。严禁将句号、问号、感叹号分隔的多句话合并到同一条字幕！英文/外语每条严格控制在 16 词以内（理想 6~14 词），中文每条控制在 24 字以内；遇到超过该长度的长句或口语流水句，必须在从句连接词（如 because / cuz / when / where / if / so / and / but / which / that）或自然停顿处切分为多条短字幕。
2. 译文风格：翻译为自然、地道、口语化的译文，准确贴合视频上下文语境。每条译文只对应当前这一小段原文的含义，不要把前后句的意思串入本句，也不要输出（呼噜声）、（掌声）等环境音括号注释。`.trim(),
]);

export const DEFAULT_STRATEGY_PROMPT = PROMPT_PRESET_CINEMA;

export function detectPromptPresetId(promptText: string): PromptPresetId {
  const normalized = promptText.trim();
  for (const preset of PROMPT_PRESETS) {
    if (preset.prompt.trim() === normalized) {
      return preset.id;
    }
  }
  return 'custom';
}

export function getPromptPresetById(
  id: Exclude<PromptPresetId, 'custom'>,
): PromptPresetOption {
  return PROMPT_PRESETS.find((p) => p.id === id) ?? PROMPT_PRESETS[0];
}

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

function resolveStoredPrompt(rawPrompt?: string): string {
  const trimmed = rawPrompt?.trim() ?? '';
  if (!trimmed || LEGACY_DEFAULT_PROMPTS.has(trimmed)) {
    return DEFAULT_STRATEGY_PROMPT;
  }
  return rawPrompt!;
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
        customPrompt: resolveStoredPrompt(partial.provider?.gemini?.customPrompt),
      },
      openai: {
        ...DEFAULT_SETTINGS.provider.openai,
        ...(partial.provider?.openai ?? {}),
        baseUrl:
          partial.provider?.openai?.baseUrl?.trim() ||
          DEFAULT_SETTINGS.provider.openai.baseUrl,
        customPrompt: resolveStoredPrompt(partial.provider?.openai?.customPrompt),
      },
    },
    diagnosticsOverlay: partial.diagnosticsOverlay ?? DEFAULT_SETTINGS.diagnosticsOverlay,
    layoutPreviewPlaceholderZh:
      partial.layoutPreviewPlaceholderZh ?? DEFAULT_SETTINGS.layoutPreviewPlaceholderZh,
  };
}
