import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  buildLanguageFontStack,
  getCachedLocalFonts,
  isFontAvailableOnSystem,
  PRESET_MAC_FONTS,
  queryAndCacheLocalFonts,
  supportsQueryLocalFonts,
} from '../../platform/fontAccess';
import {
  getSettings,
  resetSettingsToDefault,
  subscribeSettings,
  updateSettings,
} from '../../platform/storage';
import {
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_SETTINGS,
  detectPromptPresetId,
  getDefaultPromptForProvider,
  getPromptPresetById,
  PROMPT_PRESETS,
  type PromptPresetId,
  RECOMMENDED_GEMINI_MODELS,
  RECOMMENDED_OPENAI_MODELS,
} from '../../shared/defaults';
import type { RuntimeRequest, RuntimeResponse } from '../../shared/messages';
import type {
  ActiveProviderId,
  CacheStats,
  LineStyleConfig,
  TextEdgeStyle,
  UserSettings,
  ZhVisibilityMode,
} from '../../shared/types';
import './options.css';

const QUICK_COLOR_SWATCHES = [
  { hex: '#FFCC00', label: '经典金黄' },
  { hex: '#FFFFFF', label: '纯白' },
  { hex: '#FEF08A', label: '柔和淡黄' },
  { hex: '#86EFAC', label: '护眼浅绿' },
  { hex: '#93C5FD', label: '清爽浅蓝' },
];

type OptionsTab = 'style' | 'model' | 'cache';

function getInitialTabFromHash(): OptionsTab {
  const hash = window.location.hash.replace('#', '').trim();
  if (hash === 'model' || hash === 'cache' || hash === 'style') {
    return hash;
  }
  return 'style';
}

function edgeCssObject(edge: TextEdgeStyle): Record<string, string> {
  if (edge === 'shadow') {
    return {
      textShadow:
        '0 2px 5px rgba(0, 0, 0, 0.95), 0 0 3px rgba(0, 0, 0, 0.95), 0 1px 2px rgba(0, 0, 0, 0.9)',
    };
  }
  if (edge === 'stroke') {
    return {
      WebkitTextStroke: '1.1px rgba(0, 0, 0, 0.95)',
      textShadow: '0 1px 3px rgba(0, 0, 0, 0.8)',
    };
  }
  return {};
}

function hexToRgba(hex: string, opacity: number): string {
  const clean = hex.replace('#', '');
  const n = Number.parseInt(clean, 16);
  if (Number.isNaN(n)) return `rgba(0,0,0,${opacity})`;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${opacity})`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function callBackground(req: RuntimeRequest): Promise<RuntimeResponse | null> {
  try {
    return (await chrome.runtime.sendMessage(req)) as RuntimeResponse;
  } catch {
    return null;
  }
}

async function ensureCustomEndpointPermission(baseUrl?: string): Promise<boolean> {
  const clean = (baseUrl ?? '').trim();
  if (!clean) return true;
  if (
    clean.startsWith('https://api.openai.com') ||
    clean.startsWith('https://generativelanguage.googleapis.com')
  ) {
    return true;
  }
  if (typeof chrome === 'undefined' || !chrome.permissions?.request) {
    return true;
  }
  try {
    const parsed = new URL(clean);
    const originPattern = `${parsed.origin}/*`;
    const alreadyGranted = await chrome.permissions.contains({
      origins: [originPattern],
    });
    if (alreadyGranted) return true;
    return await chrome.permissions.request({ origins: [originPattern] });
  } catch {
    return false;
  }
}

function OptionsApp() {
  const [tab, setTab] = useState<OptionsTab>(getInitialTabFromHash);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [scene, setScene] = useState<'dark' | 'bright'>('dark');
  const [previewLongSentence, setPreviewLongSentence] = useState(false);
  const [previewHovered, setPreviewHovered] = useState(false);

  // Local fonts state
  const [localFonts, setLocalFonts] = useState<string[]>([]);
  const [loadingFonts, setLoadingFonts] = useState(false);
  const [fontNotice, setFontNotice] = useState<{
    tone: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Provider configuration drafts (independent per provider)
  const [geminiDraft, setGeminiDraft] = useState(DEFAULT_SETTINGS.provider.gemini);
  const [openaiDraft, setOpenaiDraft] = useState(DEFAULT_SETTINGS.provider.openai);
  const [showKey, setShowKey] = useState(false);
  const [forceCustomMode, setForceCustomMode] = useState<Record<ActiveProviderId, boolean>>({
    gemini: false,
    openai: false,
  });
  const [promptFeedback, setPromptFeedback] = useState('');
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [geminiModels, setGeminiModels] = useState<string[]>([
    ...RECOMMENDED_GEMINI_MODELS,
  ]);
  const [openaiModels, setOpenaiModels] = useState<string[]>([
    ...RECOMMENDED_OPENAI_MODELS,
  ]);

  const [testingConn, setTestingConn] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [connFeedback, setConnFeedback] = useState<{
    tone: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Cache tab state
  const [cacheStats, setCacheStats] = useState<CacheStats>({
    entryCount: 0,
    videoCount: 0,
    approxBytes: 0,
  });
  const [cacheNotice, setCacheNotice] = useState('');

  const refreshCacheStats = async () => {
    const resp = await callBackground({ type: 'GET_CACHE_STATS' });
    if (resp && resp.ok && 'stats' in resp) {
      setCacheStats(resp.stats);
    }
  };

  useEffect(() => {
    void getSettings().then((loaded) => {
      setSettings(loaded);
      setGeminiDraft(loaded.provider.gemini);
      setOpenaiDraft(loaded.provider.openai);
    });
    void getCachedLocalFonts().then(setLocalFonts);
    void refreshCacheStats();

    const unsub = subscribeSettings((next) => {
      setSettings(next);
      if (!document.hasFocus()) {
        setGeminiDraft(next.provider.gemini);
        setOpenaiDraft(next.provider.openai);
      }
    });
    const onHash = () => setTab(getInitialTabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => {
      unsub();
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  useEffect(() => {
    if (tab === 'cache') {
      void refreshCacheStats();
    }
  }, [tab]);

  const switchTab = (next: OptionsTab) => {
    window.location.hash = next;
    setTab(next);
  };

  const patchLine = async (
    target: 'enStyle' | 'zhStyle',
    patch: Partial<LineStyleConfig>,
  ) => {
    await updateSettings({
      [target]: {
        ...settings[target],
        ...patch,
      },
    });
  };

  const handleLoadLocalFonts = async () => {
    setLoadingFonts(true);
    setFontNotice(null);
    const res = await queryAndCacheLocalFonts();
    setLoadingFonts(false);

    if (res.ok) {
      setLocalFonts(res.fonts);
      setFontNotice({
        tone: 'ok',
        text: `已成功读取本机已安装的 ${res.fonts.length} 款字体，设置页与播放页快捷面板均已同步可用。`,
      });
    } else {
      setFontNotice({
        tone: 'err',
        text: res.error ?? '读取本机字体失败。',
      });
    }
  };

  const activeProvider: ActiveProviderId = settings.provider.active;

  const handleSelectActiveProvider = async (nextProvider: ActiveProviderId) => {
    setConnFeedback(null);
    await updateSettings({
      provider: {
        ...settings.provider,
        active: nextProvider,
        gemini: geminiDraft,
        openai: openaiDraft,
      },
    });
  };

  const persistCurrentProviderDrafts = async (
    nextGemini = geminiDraft,
    nextOpenai = openaiDraft,
  ) => {
    const cleanGemini = {
      apiKey: nextGemini.apiKey.trim(),
      model: nextGemini.model.trim() || DEFAULT_SETTINGS.provider.gemini.model,
      customPrompt:
        nextGemini.customPrompt.trim() || getDefaultPromptForProvider('gemini'),
    };
    const cleanOpenai = {
      apiKey: nextOpenai.apiKey.trim(),
      baseUrl: nextOpenai.baseUrl.trim() || DEFAULT_OPENAI_BASE_URL,
      model: nextOpenai.model.trim() || DEFAULT_SETTINGS.provider.openai.model,
      customPrompt:
        nextOpenai.customPrompt.trim() || getDefaultPromptForProvider('openai'),
    };

    setGeminiDraft(cleanGemini);
    setOpenaiDraft(cleanOpenai);

    await updateSettings({
      provider: {
        active: activeProvider,
        gemini: cleanGemini,
        openai: cleanOpenai,
      },
    });

    return { cleanGemini, cleanOpenai };
  };

  const showBriefPromptFeedback = (msg: string) => {
    setPromptFeedback(msg);
    window.setTimeout(() => {
      setPromptFeedback((prev) => (prev === msg ? '' : prev));
    }, 2200);
  };

  const handleSelectPromptPreset = async (presetId: PromptPresetId) => {
    const providerTitle = activeProvider === 'openai' ? 'OpenAI' : 'Gemini';

    if (presetId === 'custom') {
      setForceCustomMode((prev) => ({ ...prev, [activeProvider]: true }));
      window.setTimeout(() => {
        promptTextareaRef.current?.focus();
      }, 20);
      return;
    }

    const preset = getPromptPresetById(presetId);
    setForceCustomMode((prev) => ({ ...prev, [activeProvider]: false }));

    if (activeProvider === 'gemini') {
      const next = { ...geminiDraft, customPrompt: preset.prompt };
      setGeminiDraft(next);
      await persistCurrentProviderDrafts(next, openaiDraft);
    } else {
      const next = { ...openaiDraft, customPrompt: preset.prompt };
      setOpenaiDraft(next);
      await persistCurrentProviderDrafts(geminiDraft, next);
    }

    showBriefPromptFeedback(`已切换 ${providerTitle} 为「${preset.shortLabel}」预设`);
  };

  const handlePromptTextareaInput = (nextValue: string) => {
    const detected = detectPromptPresetId(nextValue);
    setForceCustomMode((prev) => ({
      ...prev,
      [activeProvider]: detected === 'custom',
    }));

    if (activeProvider === 'gemini') {
      setGeminiDraft({ ...geminiDraft, customPrompt: nextValue });
    } else {
      setOpenaiDraft({ ...openaiDraft, customPrompt: nextValue });
    }
  };

  const handlePromptTextareaBlur = async () => {
    const currentText =
      activeProvider === 'gemini' ? geminiDraft.customPrompt : openaiDraft.customPrompt;
    // If user cleared textarea to paste their own custom prompt across tabs, don't snap back to default on blur
    if (!currentText.trim()) {
      return;
    }
    await persistCurrentProviderDrafts();
  };

  const handleSaveCustomPrompt = async () => {
    const currentText =
      activeProvider === 'gemini' ? geminiDraft.customPrompt : openaiDraft.customPrompt;
    if (!currentText.trim()) {
      showBriefPromptFeedback('请先输入自定义 Prompt 内容，或点选上方推荐预设');
      promptTextareaRef.current?.focus();
      return;
    }
    await persistCurrentProviderDrafts();
    showBriefPromptFeedback(
      `已保存 ${activeProvider === 'openai' ? 'OpenAI' : 'Gemini'} 的自定义 Prompt`,
    );
  };

  const handleClearPromptForCustomInput = () => {
    setForceCustomMode((prev) => ({ ...prev, [activeProvider]: true }));
    if (activeProvider === 'gemini') {
      setGeminiDraft({ ...geminiDraft, customPrompt: '' });
    } else {
      setOpenaiDraft({ ...openaiDraft, customPrompt: '' });
    }
    window.setTimeout(() => {
      promptTextareaRef.current?.focus();
    }, 20);
  };

  const handleResetProviderPrompt = async () => {
    const defaultPrompt = getDefaultPromptForProvider(activeProvider);
    setForceCustomMode((prev) => ({ ...prev, [activeProvider]: false }));
    if (activeProvider === 'gemini') {
      const next = { ...geminiDraft, customPrompt: defaultPrompt };
      setGeminiDraft(next);
      await persistCurrentProviderDrafts(next, openaiDraft);
    } else {
      const next = { ...openaiDraft, customPrompt: defaultPrompt };
      setOpenaiDraft(next);
      await persistCurrentProviderDrafts(geminiDraft, next);
    }
    showBriefPromptFeedback(
      `已恢复 ${activeProvider === 'openai' ? 'OpenAI' : 'Gemini'} 为默认推荐预设`,
    );
  };

  const handleTestConnection = async () => {
    const { cleanGemini, cleanOpenai } = await persistCurrentProviderDrafts();

    if (activeProvider === 'openai') {
      const granted = await ensureCustomEndpointPermission(cleanOpenai.baseUrl);
      if (!granted) {
        setConnFeedback({
          tone: 'err',
          text: '未授予自定义 Base URL 域名访问权限，或 URL 格式无效。',
        });
        return;
      }
    }

    setTestingConn(true);
    setConnFeedback(null);

    const resp =
      activeProvider === 'openai'
        ? await callBackground({
            type: 'TEST_PROVIDER_CONNECTION',
            providerId: 'openai',
            apiKey: cleanOpenai.apiKey,
            model: cleanOpenai.model,
            baseUrl: cleanOpenai.baseUrl,
          })
        : await callBackground({
            type: 'TEST_PROVIDER_CONNECTION',
            providerId: 'gemini',
            apiKey: cleanGemini.apiKey,
            model: cleanGemini.model,
          });

    setTestingConn(false);

    if (resp && resp.ok && 'latencyMs' in resp) {
      setConnFeedback({
        tone: 'ok',
        text: `连接成功 · ${activeProvider === 'openai' ? 'OpenAI' : 'Gemini'} (${resp.model}) 响应耗时 ${resp.latencyMs} ms（配置已保存）`,
      });
    } else {
      setConnFeedback({
        tone: 'err',
        text: resp && !resp.ok ? resp.error : '连接测试失败，请检查网络或配置。',
      });
    }
  };

  const handleRefreshModels = async () => {
    const isOpenAI = activeProvider === 'openai';
    const key = isOpenAI ? openaiDraft.apiKey.trim() : geminiDraft.apiKey.trim();
    const baseUrl = isOpenAI ? openaiDraft.baseUrl.trim() : undefined;

    if (!key) {
      setConnFeedback({
        tone: 'err',
        text: `请先输入 ${isOpenAI ? 'OpenAI' : 'Gemini'} API Key 再拉取可用模型。`,
      });
      return;
    }

    if (isOpenAI) {
      const granted = await ensureCustomEndpointPermission(baseUrl);
      if (!granted) {
        setConnFeedback({
          tone: 'err',
          text: '未授予自定义 Base URL 域名访问权限，或 URL 格式无效。',
        });
        return;
      }
    }

    setLoadingModels(true);
    setConnFeedback(null);
    const resp = await callBackground({
      type: 'LIST_PROVIDER_MODELS',
      providerId: activeProvider,
      apiKey: key,
      baseUrl,
    });
    setLoadingModels(false);

    if (resp && resp.ok && 'models' in resp && resp.models.length > 0) {
      if (isOpenAI) {
        setOpenaiModels(
          Array.from(new Set([...resp.models, ...RECOMMENDED_OPENAI_MODELS])),
        );
      } else {
        setGeminiModels(
          Array.from(new Set([...resp.models, ...RECOMMENDED_GEMINI_MODELS])),
        );
      }
      setConnFeedback({
        tone: 'ok',
        text: `已拉取 ${resp.models.length} 个可用 ${isOpenAI ? 'OpenAI' : 'Gemini'} 模型。`,
      });
    } else {
      setConnFeedback({
        tone: 'err',
        text: resp && !resp.ok ? resp.error : '未能获取到可用模型列表。',
      });
    }
  };

  const handleClearAllCache = async () => {
    await callBackground({ type: 'CLEAR_CACHE' });
    await refreshCacheStats();
    setCacheNotice('已清空全部分句与翻译缓存');
    window.setTimeout(() => setCacheNotice(''), 2500);
  };

  const isHoverMode = settings.zhVisibility === 'hover';
  const showPreviewZh = !isHoverMode || previewHovered;

  const bgRgba = hexToRgba(settings.background.color, settings.background.opacity);
  const zoneBgStyle =
    settings.background.enabled && !isHoverMode
      ? {
          background: bgRgba,
          padding: '6px 14px',
          borderRadius: '8px',
        }
      : {};

  const perLineBgStyle =
    settings.background.enabled && isHoverMode
      ? {
          background: bgRgba,
          padding: '4px 12px',
          borderRadius: '7px',
        }
      : {};

  const sampleEn = previewLongSentence
    ? 'When you spend enough quiet evenings building something purely for the joy of it, it stops being just a pastime.'
    : 'What do you answer when you get asked that?';
  const sampleZh = previewLongSentence
    ? '当你花足够多安静的夜晚纯粹为了乐趣去创造某样东西时，它就不再只是一种消遣。'
    : '被问到这个问题时，你会怎么回答？';

  const currentModelList =
    activeProvider === 'openai'
      ? Array.from(new Set([openaiDraft.model, ...openaiModels]))
      : Array.from(new Set([geminiDraft.model, ...geminiModels]));

  const presetFamilySet = new Set(PRESET_MAC_FONTS.map((p) => p.family));
  const extraLocalFonts = localFonts.filter((f) => !presetFamilySet.has(f));

  return (
    <div class="layout-shell">
      <aside class="sidebar">
        <div class="sidebar-title">
          <span
            style={{
              width: '10px',
              height: '10px',
              borderRadius: '50%',
              background: '#ffcc00',
            }}
          />
          <span>随声字幕设置</span>
        </div>
        <button
          type="button"
          class="nav-item"
          data-active={String(tab === 'style')}
          onClick={() => switchTab('style')}
        >
          字幕样式与学习模式
        </button>
        <button
          type="button"
          class="nav-item"
          data-active={String(tab === 'model')}
          onClick={() => switchTab('model')}
        >
          模型服务与 Prompt
        </button>
        <button
          type="button"
          class="nav-item"
          data-active={String(tab === 'cache')}
          onClick={() => switchTab('cache')}
        >
          缓存与验收诊断
        </button>
      </aside>

      <main class="main-col">
        {tab === 'style' && (
          <>
            <section class="card">
              <div class="card-header">
                <span class="card-title">
                  实时字幕预览（{isHoverMode ? '当前为悬停显译模式：请把鼠标移到下方英文上查看中文' : '修改即时应用并保存，复用已缓存字幕'}）
                </span>
                <div style={{ display: 'flex', gap: '8px' }}>
                  {supportsQueryLocalFonts() && (
                    <button
                      type="button"
                      class="btn"
                      disabled={loadingFonts}
                      onClick={handleLoadLocalFonts}
                    >
                      {loadingFonts
                        ? '正在读取…'
                        : localFonts.length > 0
                          ? `刷新本机字体 (${localFonts.length})`
                          : '读取本机已安装字体'}
                    </button>
                  )}
                  <button
                    type="button"
                    class="btn"
                    onClick={() => resetSettingsToDefault()}
                  >
                    恢复默认预设
                  </button>
                </div>
              </div>

              {fontNotice && (
                <div class="status-banner" data-tone={fontNotice.tone}>
                  {fontNotice.text}
                </div>
              )}

              <div class="preview-stage" data-scene={scene}>
                <div class="preview-toolbar">
                  <button
                    type="button"
                    class="preview-scene-btn"
                    onClick={() => setPreviewLongSentence(!previewLongSentence)}
                  >
                    {previewLongSentence ? '切换：短句示例' : '切换：长句换行示例'}
                  </button>
                  <button
                    type="button"
                    class="preview-scene-btn"
                    onClick={() => setScene(scene === 'dark' ? 'bright' : 'dark')}
                  >
                    背景：{scene === 'dark' ? '暗色画面' : '亮色画面'}
                  </button>
                </div>

                {settings.layout === 'split-learning' && (
                  <div
                    class="preview-zone preview-zone-top"
                    style={{
                      ...zoneBgStyle,
                      opacity: showPreviewZh ? 1 : 0,
                      visibility: showPreviewZh ? 'visible' : 'hidden',
                      transition: 'opacity 130ms ease',
                    }}
                  >
                    <div
                      style={{
                        fontFamily: buildLanguageFontStack(
                          settings.zhStyle.fontFamily,
                          true,
                        ),
                        fontSize: `${settings.zhStyle.fontSizePx * 0.84}px`,
                        color: settings.zhStyle.color,
                        lineHeight: '1.35',
                        ...perLineBgStyle,
                        ...edgeCssObject(settings.zhStyle.edgeStyle),
                      }}
                    >
                      {sampleZh}
                    </div>
                  </div>
                )}

                <div
                  class="preview-zone preview-zone-bottom"
                  style={{
                    ...zoneBgStyle,
                    cursor: isHoverMode ? 'pointer' : 'default',
                  }}
                  onMouseEnter={() => setPreviewHovered(true)}
                  onMouseLeave={() => setPreviewHovered(false)}
                >
                  <div
                    style={{
                      fontFamily: buildLanguageFontStack(
                        settings.enStyle.fontFamily,
                        false,
                      ),
                      fontSize: `${settings.enStyle.fontSizePx * 0.84}px`,
                      color: settings.enStyle.color,
                      lineHeight: '1.35',
                      ...perLineBgStyle,
                      ...edgeCssObject(settings.enStyle.edgeStyle),
                    }}
                  >
                    {sampleEn}
                  </div>
                  {settings.layout === 'bottom-stack' && (
                    <div
                      style={{
                        fontFamily: buildLanguageFontStack(
                          settings.zhStyle.fontFamily,
                          true,
                        ),
                        fontSize: `${settings.zhStyle.fontSizePx * 0.84}px`,
                        color: settings.zhStyle.color,
                        lineHeight: '1.35',
                        opacity: showPreviewZh ? 1 : 0,
                        visibility: showPreviewZh ? 'visible' : 'hidden',
                        transition: 'opacity 130ms ease',
                        ...perLineBgStyle,
                        ...edgeCssObject(settings.zhStyle.edgeStyle),
                      }}
                    >
                      {sampleZh}
                    </div>
                  )}
                </div>
              </div>

              <div class="field-row">
                <span>位置布局</span>
                <select
                  class="select"
                  value={settings.layout}
                  onChange={(e) =>
                    updateSettings({
                      layout: (e.target as HTMLSelectElement).value as UserSettings['layout'],
                    })
                  }
                >
                  <option value="bottom-stack">默认底部布局：英文在上、中文在下（居中底部）</option>
                  <option value="split-learning">学习布局 1（上下分离）：中文居中顶部、英文留在底部</option>
                </select>
              </div>

              <div class="field-row">
                <span>中文译文显示（学习模式 2）</span>
                <select
                  class="select"
                  value={settings.zhVisibility}
                  onChange={(e) =>
                    updateSettings({
                      zhVisibility: (e.target as HTMLSelectElement)
                        .value as ZhVisibilityMode,
                    })
                  }
                >
                  <option value="always">始终显示中文译文</option>
                  <option value="hover">学习模式 2：默认隐藏译文，鼠标悬停字幕时显示</option>
                </select>
              </div>

              <div class="field-row">
                <div>
                  <div>过滤环境音与非人声字幕</div>
                  <div class="hint-text">
                    自动滤除 (呼噜声)、(打雷声)、[Music] 等环境声描述，仅保留说话者语音内容
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.filterAmbientSounds}
                  onChange={(e) =>
                    updateSettings({
                      filterAmbientSounds: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
              </div>

              <div class="field-row">
                <span>字幕背景底衬（无字幕时自动清掉）</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <input
                      type="checkbox"
                      checked={settings.background.enabled}
                      onChange={(e) =>
                        updateSettings({
                          background: {
                            ...settings.background,
                            enabled: (e.target as HTMLInputElement).checked,
                          },
                        })
                      }
                    />
                    启用深色背景
                  </label>
                  {settings.background.enabled && (
                    <>
                      <input
                        type="color"
                        value={settings.background.color}
                        title="背景颜色"
                        onInput={(e) =>
                          updateSettings({
                            background: {
                              ...settings.background,
                              color: (e.target as HTMLInputElement).value.toUpperCase(),
                            },
                          })
                        }
                      />
                      <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span>透明度 {Math.round(settings.background.opacity * 100)}%</span>
                        <input
                          type="range"
                          min="0.15"
                          max="0.95"
                          step="0.05"
                          value={settings.background.opacity}
                          onInput={(e) =>
                            updateSettings({
                              background: {
                                ...settings.background,
                                opacity: Number((e.target as HTMLInputElement).value),
                              },
                            })
                          }
                        />
                      </label>
                    </>
                  )}
                </div>
              </div>
            </section>

            <div class="style-grid">
              {(['enStyle', 'zhStyle'] as const).map((key) => {
                const line = settings[key];
                const isChinese = key === 'zhStyle';
                const title = isChinese ? '中文字幕样式' : '英文字幕样式';
                const fontAvailable = isFontAvailableOnSystem(line.fontFamily);
                const inKnownOptions =
                  presetFamilySet.has(line.fontFamily) ||
                  extraLocalFonts.includes(line.fontFamily);

                return (
                  <section class="card" key={key}>
                    <div class="card-title">{title}</div>

                    <div class="field-row">
                      <span>选择字体</span>
                      <select
                        class="select"
                        style={{ maxWidth: '240px', width: '100%' }}
                        value={inKnownOptions ? line.fontFamily : '__custom__'}
                        onChange={(e) => {
                          const val = (e.target as HTMLSelectElement).value;
                          if (val !== '__custom__') {
                            void patchLine(key, { fontFamily: val });
                          }
                        }}
                      >
                        <optgroup label="推荐预设">
                          {PRESET_MAC_FONTS.map((p) => (
                            <option key={p.family} value={p.family}>
                              {p.label}
                            </option>
                          ))}
                        </optgroup>
                        {extraLocalFonts.length > 0 && (
                          <optgroup label={`本机已安装字体 (${extraLocalFonts.length})`}>
                            {extraLocalFonts.map((f) => (
                              <option key={f} value={f}>
                                {f}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {!inKnownOptions && (
                          <option value="__custom__">
                            自定义：{line.fontFamily}
                          </option>
                        )}
                      </select>
                    </div>

                    <div class="field-row">
                      <span class="hint-text">自定义字体名</span>
                      <input
                        type="text"
                        class="input"
                        style={{ maxWidth: '240px', width: '100%' }}
                        placeholder="输入任意本机字体族名"
                        value={line.fontFamily}
                        onInput={(e) =>
                          patchLine(key, {
                            fontFamily: (e.target as HTMLInputElement).value,
                          })
                        }
                      />
                    </div>

                    {!fontAvailable && (
                      <div class="warn-inline">
                        本机未检测到「{line.fontFamily}」，已自动使用可显示{isChinese ? '中文' : '英文'}的系统字体回退渲染。
                      </div>
                    )}

                    <div class="field-row">
                      <span>基准字号 ({line.fontSizePx}px)</span>
                      <input
                        type="range"
                        min="16"
                        max="46"
                        step="1"
                        value={line.fontSizePx}
                        onInput={(e) =>
                          patchLine(key, {
                            fontSizePx: Number((e.target as HTMLInputElement).value),
                          })
                        }
                      />
                    </div>

                    <div class="field-row">
                      <span>文字颜色</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div class="swatch-group">
                          {QUICK_COLOR_SWATCHES.map((sw) => (
                            <button
                              key={sw.hex}
                              type="button"
                              class="swatch-btn"
                              title={sw.label}
                              style={{ background: sw.hex }}
                              data-active={String(line.color.toUpperCase() === sw.hex)}
                              onClick={() => patchLine(key, { color: sw.hex })}
                            />
                          ))}
                        </div>
                        <input
                          type="color"
                          value={line.color}
                          onInput={(e) =>
                            patchLine(key, {
                              color: (e.target as HTMLInputElement).value.toUpperCase(),
                            })
                          }
                        />
                        <code>{line.color}</code>
                      </div>
                    </div>

                    <div class="field-row">
                      <span>轮廓增强</span>
                      <select
                        class="select"
                        value={line.edgeStyle}
                        onChange={(e) =>
                          patchLine(key, {
                            edgeStyle: (e.target as HTMLSelectElement).value as TextEdgeStyle,
                          })
                        }
                      >
                        <option value="shadow">黑色文字阴影（默认）</option>
                        <option value="stroke">黑色描边</option>
                        <option value="none">无阴影/描边</option>
                      </select>
                    </div>
                  </section>
                );
              })}
            </div>
          </>
        )}

        {tab === 'model' && (
          <>
            <section class="card">
              <div class="card-header">
                <div>
                  <div class="card-title">当前使用的模型服务</div>
                  <div class="hint-text">
                    切换服务后，将自动应用对应服务商独立保存的 API Key、模型与专属 Prompt
                  </div>
                </div>
                <div class="provider-tabs">
                  <button
                    type="button"
                    class="provider-tab-btn"
                    data-active={String(activeProvider === 'gemini')}
                    onClick={() => void handleSelectActiveProvider('gemini')}
                  >
                    Google Gemini
                  </button>
                  <button
                    type="button"
                    class="provider-tab-btn"
                    data-active={String(activeProvider === 'openai')}
                    onClick={() => void handleSelectActiveProvider('openai')}
                  >
                    OpenAI
                  </button>
                </div>
              </div>

              <p class="hint-text">
                API Key 仅保存在本机扩展存储中，由后台 Service Worker 通过请求头直接发送，不会注入网页或写入日志。
              </p>

              {activeProvider === 'gemini' ? (
                <>
                  <div class="field-row">
                    <span>Gemini API Key</span>
                    <div style={{ display: 'flex', gap: '8px', flex: 1, maxWidth: '520px' }}>
                      <input
                        type={showKey ? 'text' : 'password'}
                        class="input"
                        style={{ flex: 1 }}
                        placeholder="粘贴您的 AIzaSy... 密钥"
                        value={geminiDraft.apiKey}
                        onInput={(e) =>
                          setGeminiDraft({
                            ...geminiDraft,
                            apiKey: (e.target as HTMLInputElement).value,
                          })
                        }
                        onBlur={() => void persistCurrentProviderDrafts()}
                      />
                      <button
                        type="button"
                        class="btn"
                        onClick={() => setShowKey(!showKey)}
                      >
                        {showKey ? '隐藏' : '显示'}
                      </button>
                    </div>
                  </div>

                  <div class="field-row">
                    <span>选择 Gemini 模型</span>
                    <div style={{ display: 'flex', gap: '8px', flex: 1, maxWidth: '520px' }}>
                      <select
                        class="select"
                        style={{ flex: 1 }}
                        value={geminiDraft.model}
                        onChange={(e) => {
                          const next = {
                            ...geminiDraft,
                            model: (e.target as HTMLSelectElement).value,
                          };
                          setGeminiDraft(next);
                          void persistCurrentProviderDrafts(next, openaiDraft);
                        }}
                      >
                        {currentModelList.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        class="btn"
                        disabled={loadingModels}
                        onClick={handleRefreshModels}
                      >
                        {loadingModels ? '拉取中…' : '刷新可用模型'}
                      </button>
                    </div>
                  </div>

                  <div class="field-row">
                    <span>自定义模型 ID（可选）</span>
                    <input
                      type="text"
                      class="input"
                      style={{ width: '100%', maxWidth: '520px' }}
                      placeholder="例如 gemini-3.8-flash"
                      value={geminiDraft.model}
                      onInput={(e) =>
                        setGeminiDraft({
                          ...geminiDraft,
                          model: (e.target as HTMLInputElement).value,
                        })
                      }
                      onBlur={() => void persistCurrentProviderDrafts()}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div class="field-row">
                    <span>OpenAI API Key</span>
                    <div style={{ display: 'flex', gap: '8px', flex: 1, maxWidth: '520px' }}>
                      <input
                        type={showKey ? 'text' : 'password'}
                        class="input"
                        style={{ flex: 1 }}
                        placeholder="粘贴您的 sk-... 密钥"
                        value={openaiDraft.apiKey}
                        onInput={(e) =>
                          setOpenaiDraft({
                            ...openaiDraft,
                            apiKey: (e.target as HTMLInputElement).value,
                          })
                        }
                        onBlur={() => void persistCurrentProviderDrafts()}
                      />
                      <button
                        type="button"
                        class="btn"
                        onClick={() => setShowKey(!showKey)}
                      >
                        {showKey ? '隐藏' : '显示'}
                      </button>
                    </div>
                  </div>

                  <div class="field-row">
                    <span>API Base URL（可选）</span>
                    <input
                      type="text"
                      class="input"
                      style={{ width: '100%', maxWidth: '520px' }}
                      placeholder={DEFAULT_OPENAI_BASE_URL}
                      value={openaiDraft.baseUrl}
                      onInput={(e) =>
                        setOpenaiDraft({
                          ...openaiDraft,
                          baseUrl: (e.target as HTMLInputElement).value,
                        })
                      }
                      onBlur={() => void persistCurrentProviderDrafts()}
                    />
                  </div>

                  <div class="field-row">
                    <span>选择 OpenAI 模型</span>
                    <div style={{ display: 'flex', gap: '8px', flex: 1, maxWidth: '520px' }}>
                      <select
                        class="select"
                        style={{ flex: 1 }}
                        value={openaiDraft.model}
                        onChange={(e) => {
                          const next = {
                            ...openaiDraft,
                            model: (e.target as HTMLSelectElement).value,
                          };
                          setOpenaiDraft(next);
                          void persistCurrentProviderDrafts(geminiDraft, next);
                        }}
                      >
                        {currentModelList.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        class="btn"
                        disabled={loadingModels}
                        onClick={handleRefreshModels}
                      >
                        {loadingModels ? '拉取中…' : '刷新可用模型'}
                      </button>
                    </div>
                  </div>

                  <div class="field-row">
                    <span>自定义模型 ID（可选）</span>
                    <input
                      type="text"
                      class="input"
                      style={{ width: '100%', maxWidth: '520px' }}
                      placeholder="例如 gpt-5.4-mini 或 gpt-4.1-mini"
                      value={openaiDraft.model}
                      onInput={(e) =>
                        setOpenaiDraft({
                          ...openaiDraft,
                          model: (e.target as HTMLInputElement).value,
                        })
                      }
                      onBlur={() => void persistCurrentProviderDrafts()}
                    />
                  </div>
                </>
              )}

              <div style={{ display: 'flex', gap: '10px', paddingTop: '4px' }}>
                <button
                  type="button"
                  class="btn btn-primary"
                  disabled={testingConn}
                  onClick={handleTestConnection}
                >
                  {testingConn ? '正在测试连接…' : '保存并测试连接'}
                </button>
              </div>

              {connFeedback && (
                <div class="status-banner" data-tone={connFeedback.tone}>
                  {connFeedback.text}
                </div>
              )}
            </section>

            <section class="card">
              {(() => {
                const currentPromptText =
                  activeProvider === 'gemini'
                    ? geminiDraft.customPrompt
                    : openaiDraft.customPrompt;
                const detectedPresetId = detectPromptPresetId(currentPromptText);
                const activePresetId: PromptPresetId = forceCustomMode[activeProvider]
                  ? 'custom'
                  : detectedPresetId;

                return (
                  <>
                    <div class="card-header">
                      <div>
                        <div class="card-title">
                          断句与翻译风格 Prompt（当前跟随：
                          {activeProvider === 'openai' ? 'OpenAI' : 'Google Gemini'}）
                        </div>
                        <div class="hint-text">
                          可直接点选内置的三套精选预设，也可选择「自定义输入」或在下方编辑框自由修改。底层 JSON 结构、词号连续性与单句长度上限均由系统自动锁定保护。
                        </div>
                      </div>
                      <button
                        type="button"
                        class="btn"
                        onClick={handleResetProviderPrompt}
                      >
                        恢复默认预设
                      </button>
                    </div>

                    <div class="prompt-preset-grid">
                      {PROMPT_PRESETS.map((preset) => {
                        const isSelected = activePresetId === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            class="prompt-preset-card"
                            data-active={String(isSelected)}
                            onClick={() => void handleSelectPromptPreset(preset.id)}
                          >
                            <div class="prompt-preset-head">
                              <span class="prompt-preset-title">{preset.label}</span>
                              <span class="prompt-preset-badge">
                                {isSelected ? '当前使用' : '点选应用'}
                              </span>
                            </div>
                            <div class="prompt-preset-desc">{preset.description}</div>
                          </button>
                        );
                      })}

                      <button
                        type="button"
                        class="prompt-preset-card"
                        data-active={String(activePresetId === 'custom')}
                        onClick={() => void handleSelectPromptPreset('custom')}
                      >
                        <div class="prompt-preset-head">
                          <span class="prompt-preset-title">自定义输入</span>
                          <span class="prompt-preset-badge">
                            {activePresetId === 'custom' ? '当前编辑中' : '自由编写'}
                          </span>
                        </div>
                        <div class="prompt-preset-desc">
                          三套预设不满足诉求时，可基于任意预设微调，或清空完全按个人偏好编写专属指令
                        </div>
                      </button>
                    </div>

                    <div class="prompt-editor-bar">
                      <span class="hint-text">
                        {activePresetId === 'custom'
                          ? '自定义输入模式：支持直接编辑或粘贴您的专属 Prompt（失焦或点击保存即刻生效）'
                          : '当前展示所选预设内容；您也可以直接在下方文本框中增删字句，修改后将自动切换为「自定义输入」'}
                      </span>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <button
                          type="button"
                          class="btn"
                          onClick={handleClearPromptForCustomInput}
                        >
                          清空重写
                        </button>
                        {activePresetId === 'custom' && (
                          <button
                            type="button"
                            class="btn btn-primary"
                            onClick={() => void handleSaveCustomPrompt()}
                          >
                            保存自定义 Prompt
                          </button>
                        )}
                      </div>
                    </div>

                    <textarea
                      ref={promptTextareaRef}
                      class="textarea"
                      placeholder="在此输入您的自定义断句与翻译风格要求（例如：偏学术直译、保留特定领域术语、语气偏好等）…"
                      value={currentPromptText}
                      onInput={(e) =>
                        handlePromptTextareaInput((e.target as HTMLTextAreaElement).value)
                      }
                      onBlur={() => void handlePromptTextareaBlur()}
                    />

                    {promptFeedback && (
                      <div class="status-banner" data-tone="ok">
                        {promptFeedback}
                      </div>
                    )}
                  </>
                );
              })()}
            </section>
          </>
        )}

        {tab === 'cache' && (
          <>
            <section class="card">
              <div class="card-header">
                <span class="card-title">本地字幕与译文缓存（IndexedDB）</span>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button type="button" class="btn" onClick={refreshCacheStats}>
                    刷新统计
                  </button>
                  <button type="button" class="btn" onClick={handleClearAllCache}>
                    清空全部缓存
                  </button>
                </div>
              </div>

              <p class="hint-text">
                分句与翻译结果按「视频 ID + 轨道 + 服务商 + 模型 + 自定义 Prompt 指纹」自动持久化缓存。重播、拖动进度、切换样式或改回历史 Prompt 时均可直接复用缓存。
              </p>

              <div class="stat-grid">
                <div class="stat-box">
                  <div class="stat-val">{cacheStats.videoCount}</div>
                  <div class="stat-label">已缓存视频数</div>
                </div>
                <div class="stat-box">
                  <div class="stat-val">{cacheStats.entryCount}</div>
                  <div class="stat-label">已缓存字幕批次</div>
                </div>
                <div class="stat-box">
                  <div class="stat-val">{formatBytes(cacheStats.approxBytes)}</div>
                  <div class="stat-label">估算占用空间</div>
                </div>
              </div>

              {cacheNotice && (
                <div class="status-banner" data-tone="ok">
                  {cacheNotice}
                </div>
              )}
            </section>

            <section class="card">
              <div class="card-title">验收测试与诊断辅助</div>

              <div class="field-row">
                <div>
                  <div>画面左上角显示时间轴诊断浮层</div>
                  <div class="hint-text">
                    实时展示毫秒级 currentTime、句尾提前清屏差值及时间精度来源标记
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.diagnosticsOverlay}
                  onChange={(e) =>
                    updateSettings({
                      diagnosticsOverlay: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
              </div>

              <div class="field-row">
                <div>
                  <div>未配置译文时显示中文行占位预览</div>
                  <div class="hint-text">仅在未就绪或无 Key 时生成占位行辅助调样式</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.layoutPreviewPlaceholderZh}
                  onChange={(e) =>
                    updateSettings({
                      layoutPreviewPlaceholderZh: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}

render(<OptionsApp />, document.getElementById('app')!);
