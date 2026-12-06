import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { getSettings, subscribeSettings, updateSettings } from '../../platform/storage';
import {
  DEFAULT_SETTINGS,
  detectPromptPresetId,
  getActiveProviderCredentials,
  getPromptPresetById,
  PROMPT_PRESETS,
  type PromptPresetId,
  RECOMMENDED_GEMINI_MODELS,
  RECOMMENDED_OPENAI_MODELS,
} from '../../shared/defaults';
import type { RuntimeRequest, RuntimeResponse } from '../../shared/messages';
import type {
  ActiveProviderId,
  PlayerSessionStatus,
  SubtitleLayout,
  UserSettings,
  ZhVisibilityMode,
} from '../../shared/types';
import './popup.css';

async function sendToActiveYouTubeTab(req: RuntimeRequest): Promise<RuntimeResponse | null> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url?.startsWith('https://www.youtube.com/')) {
      return null;
    }
    return (await chrome.tabs.sendMessage(tab.id, req)) as RuntimeResponse;
  } catch {
    return null;
  }
}

function openOptionsSection(section: 'style' | 'model' | 'cache' = 'style'): void {
  const url = chrome.runtime.getURL(`options.html#${section}`);
  void chrome.tabs.create({ url });
}

function PopupApp() {
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [tabStatus, setTabStatus] = useState<PlayerSessionStatus | null>(null);
  const [copiedHint, setCopiedHint] = useState('');

  const refreshStatus = async () => {
    const resp = await sendToActiveYouTubeTab({ type: 'GET_TAB_STATUS' });
    if (resp && resp.ok && 'status' in resp) {
      setTabStatus(resp.status);
    } else {
      setTabStatus(null);
    }
  };

  useEffect(() => {
    void getSettings().then(setSettings);
    void refreshStatus();
    const unsub = subscribeSettings(setSettings);
    const timer = window.setInterval(refreshStatus, 1000);
    return () => {
      unsub();
      window.clearInterval(timer);
    };
  }, []);

  const handleToggleEnabled = async () => {
    await updateSettings({ enabled: !settings.enabled });
    window.setTimeout(refreshStatus, 200);
  };

  const handleLayoutChange = async (layout: SubtitleLayout) => {
    await updateSettings({ layout });
  };

  const handleZhVisibilityChange = async (zhVisibility: ZhVisibilityMode) => {
    await updateSettings({ zhVisibility });
  };

  const handleTrackSelect = async (trackId: string) => {
    const resp = await sendToActiveYouTubeTab({ type: 'SELECT_TRACK', trackId });
    if (resp && resp.ok && 'status' in resp) {
      setTabStatus(resp.status);
    }
  };

  const handleProviderSwitch = async (nextActive: ActiveProviderId) => {
    await updateSettings({
      provider: {
        ...settings.provider,
        active: nextActive,
      },
    });
  };

  const handleModelSelect = async (model: string) => {
    if (settings.provider.active === 'openai') {
      await updateSettings({
        provider: {
          ...settings.provider,
          openai: {
            ...settings.provider.openai,
            model,
          },
        },
      });
    } else {
      await updateSettings({
        provider: {
          ...settings.provider,
          gemini: {
            ...settings.provider.gemini,
            model,
          },
        },
      });
    }
  };

  const handlePromptPresetChange = async (value: string) => {
    if (value === '__edit_custom__') {
      openOptionsSection('model');
      return;
    }
    if (value === 'custom') {
      return;
    }
    const preset = getPromptPresetById(value as Exclude<PromptPresetId, 'custom'>);
    if (settings.provider.active === 'openai') {
      await updateSettings({
        provider: {
          ...settings.provider,
          openai: {
            ...settings.provider.openai,
            customPrompt: preset.prompt,
          },
        },
      });
    } else {
      await updateSettings({
        provider: {
          ...settings.provider,
          gemini: {
            ...settings.provider.gemini,
            customPrompt: preset.prompt,
          },
        },
      });
    }
  };

  const handleRetranslateVideo = async () => {
    await sendToActiveYouTubeTab({ type: 'RETRANSLATE_CURRENT_VIDEO' });
    window.setTimeout(refreshStatus, 250);
  };

  const handleCopyDiagnostics = async () => {
    const resp = await sendToActiveYouTubeTab({ type: 'EXPORT_DIAGNOSTICS' });
    if (resp && resp.ok && 'markdown' in resp) {
      await navigator.clipboard.writeText(resp.markdown);
      setCopiedHint('已复制报告');
      window.setTimeout(() => setCopiedHint(''), 1800);
    }
  };

  const activeCreds = getActiveProviderCredentials(settings);
  const activePromptPresetId = detectPromptPresetId(activeCreds.customPrompt);
  const providerLabel = activeCreds.providerId === 'openai' ? 'OpenAI' : 'Gemini';
  const hasApiKey = Boolean(activeCreds.apiKey.trim());
  const modelChoices =
    activeCreds.providerId === 'openai'
      ? Array.from(new Set([activeCreds.model, ...RECOMMENDED_OPENAI_MODELS]))
      : Array.from(new Set([activeCreds.model, ...RECOMMENDED_GEMINI_MODELS]));

  const statusText = !tabStatus
    ? '请在 YouTube 视频播放页打开面板'
    : !tabStatus.videoId
      ? '当前页面不是视频播放页'
      : tabStatus.message || `状态：${tabStatus.state}`;

  return (
    <div class="popup-wrap">
      <div class="header">
        <div class="brand">
          <span class="brand-dot" />
          <span>随声字幕 · FollowCue</span>
        </div>
        <button
          type="button"
          class="icon-btn"
          onClick={() => openOptionsSection('style')}
        >
          设置
        </button>
      </div>

      {!hasApiKey && (
        <div
          class="section-card"
          style={{
            borderColor: 'rgba(255, 204, 0, 0.5)',
            background: 'rgba(255, 204, 0, 0.1)',
          }}
        >
          <div class="row">
            <span style={{ fontSize: '12px', color: '#fde68a' }}>
              尚未填写 {providerLabel} Key（目前仅显示原声字幕）
            </span>
            <button
              type="button"
              class="icon-btn"
              style={{ borderColor: 'rgba(255,204,0,0.6)', color: '#ffcc00' }}
              onClick={() => openOptionsSection('model')}
            >
              去配置
            </button>
          </div>
        </div>
      )}

      <div class="section-card">
        <div class="row">
          <div>
            <div style={{ fontWeight: 600 }}>启用随声字幕</div>
            <div class="status-sub">{statusText}</div>
          </div>
          <button
            type="button"
            class="switch"
            data-on={String(settings.enabled)}
            onClick={handleToggleEnabled}
            aria-label="切换随声字幕开关"
          >
            <span class="switch-knob" />
          </button>
        </div>

        {tabStatus && tabStatus.availableTracks.length > 0 && (
          <div class="row">
            <span>原声字幕轨</span>
            <select
              class="select-input"
              value={tabStatus.activeTrackId ?? tabStatus.availableTracks[0].id}
              onChange={(e) => handleTrackSelect((e.target as HTMLSelectElement).value)}
            >
              {tabStatus.availableTracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div class="row">
          <span>模型服务</span>
          <div class="seg-group" style={{ width: '195px' }}>
            <button
              type="button"
              class="seg-btn"
              data-active={String(activeCreds.providerId === 'gemini')}
              onClick={() => handleProviderSwitch('gemini')}
            >
              Gemini
            </button>
            <button
              type="button"
              class="seg-btn"
              data-active={String(activeCreds.providerId === 'openai')}
              onClick={() => handleProviderSwitch('openai')}
            >
              OpenAI
            </button>
          </div>
        </div>

        <div class="row">
          <span>翻译模型</span>
          <select
            class="select-input"
            value={activeCreds.model}
            onChange={(e) => handleModelSelect((e.target as HTMLSelectElement).value)}
          >
            {modelChoices.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>

        <div class="row">
          <span>译风预设</span>
          <select
            class="select-input"
            value={activePromptPresetId}
            onChange={(e) =>
              void handlePromptPresetChange((e.target as HTMLSelectElement).value)
            }
          >
            {PROMPT_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.shortLabel}
              </option>
            ))}
            {activePromptPresetId === 'custom' && (
              <option value="custom">自定义 Prompt（生效中）</option>
            )}
            <option value="__edit_custom__">自定义输入 / 编辑…</option>
          </select>
        </div>
      </div>

      <div class="section-card">
        <div class="row">
          <span>位置布局</span>
          <div class="seg-group" style={{ width: '195px' }}>
            <button
              type="button"
              class="seg-btn"
              data-active={String(settings.layout === 'bottom-stack')}
              onClick={() => handleLayoutChange('bottom-stack')}
            >
              底部双语
            </button>
            <button
              type="button"
              class="seg-btn"
              data-active={String(settings.layout === 'split-learning')}
              onClick={() => handleLayoutChange('split-learning')}
            >
              上下分离
            </button>
          </div>
        </div>

        <div class="row">
          <span>译文显示</span>
          <div class="seg-group" style={{ width: '195px' }}>
            <button
              type="button"
              class="seg-btn"
              data-active={String(settings.zhVisibility === 'always')}
              onClick={() => handleZhVisibilityChange('always')}
            >
              始终显示
            </button>
            <button
              type="button"
              class="seg-btn"
              data-active={String(settings.zhVisibility === 'hover')}
              onClick={() => handleZhVisibilityChange('hover')}
            >
              悬停显译
            </button>
          </div>
        </div>

        <div class="row" style={{ paddingTop: '2px' }}>
          <span class="status-sub">过滤环境音字幕 (呼噜/打雷/音乐)</span>
          <button
            type="button"
            class="switch"
            data-on={String(settings.filterAmbientSounds)}
            onClick={() =>
              updateSettings({ filterAmbientSounds: !settings.filterAmbientSounds })
            }
          >
            <span class="switch-knob" />
          </button>
        </div>
      </div>

      <div class="footer-actions">
        {tabStatus && tabStatus.tokenCount > 0 && hasApiKey && (
          <button type="button" class="action-btn" onClick={handleRetranslateVideo}>
            重跑本片翻译
          </button>
        )}
        {tabStatus && tabStatus.cueCount > 0 && (
          <button type="button" class="action-btn" onClick={handleCopyDiagnostics}>
            {copiedHint || '复制时间轴表'}
          </button>
        )}
      </div>
    </div>
  );
}

render(<PopupApp />, document.getElementById('app')!);
