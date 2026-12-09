import { getProvider } from '../providers/registry';
import {
  PROMPT_PRESETS,
  RECOMMENDED_GEMINI_MODELS,
  RECOMMENDED_OPENAI_MODELS,
  type PromptPresetId,
} from '../shared/defaults';
import {
  cloneTvSettings,
  getActiveTvCredentials,
  type TvDisplayMode,
  type TvFontScale,
  type TvSettings,
} from './tvStorage';

const PANEL_STYLE_ID = 'followcue-tv-settings-style';
const PANEL_ROOT_ID = 'followcue-tv-settings-root';
const TRIPLE_UP_WINDOW_MS = 2500;
const KEY_BOUNCE_MS = 40;

const DISPLAY_MODES: readonly { id: TvDisplayMode; label: string }[] = [
  { id: 'bilingual', label: '底部双语（外语在上 / 中文在下）' },
  { id: 'split', label: '上下分离（中文顶部 / 外语底部）' },
  { id: 'source-only', label: '仅原声字幕' },
];

const FONT_SCALES: readonly { id: TvFontScale; label: string }[] = [
  { id: 'normal', label: '标准 (38/42px)' },
  { id: 'large', label: '偏大 (44/48px)' },
  { id: 'xlarge', label: '超大 (50/56px)' },
];

function cycleIndex(current: number, length: number, delta: number): number {
  return (current + delta + length) % length;
}

function maskKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '未填写（按确认输入）';
  if (trimmed.length <= 10) return '••••••••（已填写）';
  return `${trimmed.slice(0, 4)}••••••${trimmed.slice(-4)}`;
}

function isUpKey(ev: KeyboardEvent): boolean {
  return ev.key === 'ArrowUp' || ev.key === 'Up' || ev.keyCode === 38;
}

function isDownKey(ev: KeyboardEvent): boolean {
  return ev.key === 'ArrowDown' || ev.key === 'Down' || ev.keyCode === 40;
}

function isLeftKey(ev: KeyboardEvent): boolean {
  return ev.key === 'ArrowLeft' || ev.key === 'Left' || ev.keyCode === 37;
}

function isRightKey(ev: KeyboardEvent): boolean {
  return ev.key === 'ArrowRight' || ev.key === 'Right' || ev.keyCode === 39;
}

function isEnterKey(ev: KeyboardEvent): boolean {
  return (
    ev.key === 'Enter' ||
    ev.key === 'Select' ||
    ev.key === ' ' ||
    ev.keyCode === 13
  );
}

function isBackKey(ev: KeyboardEvent): boolean {
  return (
    ev.key === 'Escape' ||
    ev.key === 'Backspace' ||
    ev.key === 'GoBack' ||
    ev.key === 'BrowserBack' ||
    ev.keyCode === 27 ||
    ev.keyCode === 8 ||
    ev.keyCode === 461
  );
}

export interface TvSettingsPanelCallbacks {
  onSettingsChanged: (next: TvSettings) => void;
  onRetranslateRequested: () => void;
  onOpenChanged?: (open: boolean) => void;
  onHint?: (message: string) => void;
}

interface PanelRowSpec {
  id: string;
  label: string;
  getValue: (s: TvSettings) => string;
  onStep?: (s: TvSettings, delta: number) => void;
  onActivate?: (s: TvSettings) => void;
  isInputRow?: boolean;
}

/**
 * Siri Remote friendly settings overlay for Apple TV Cobalt.
 * Triggered via triple-ArrowUp within 2.5s or `window.FollowCueTV.openSettings()`.
 */
export class TvSettingsPanel {
  private settings: TvSettings;
  private readonly callbacks: TvSettingsPanelCallbacks;

  private rootEl: HTMLDivElement | null = null;
  private listEl: HTMLDivElement | null = null;
  private testStatusEl: HTMLDivElement | null = null;
  private keyInputEl: HTMLInputElement | null = null;
  private rowElements: HTMLDivElement[] = [];
  private rowValueElements: HTMLSpanElement[] = [];

  private openState = false;
  private focusedIndex = 0;
  private testStatusText = '';
  private upKeyTimes: number[] = [];
  private lastUpTs = 0;

  private readonly rows: PanelRowSpec[] = [
    {
      id: 'enabled',
      label: '随声字幕开关',
      getValue: (s) => (s.enabled ? '已开启' : '已关闭'),
      onStep: (s) => {
        s.enabled = !s.enabled;
      },
      onActivate: (s) => {
        s.enabled = !s.enabled;
      },
    },
    {
      id: 'displayMode',
      label: '字幕布局模式',
      getValue: (s) =>
        DISPLAY_MODES.find((m) => m.id === s.displayMode)?.label ?? s.displayMode,
      onStep: (s, delta) => {
        const idx = DISPLAY_MODES.findIndex((m) => m.id === s.displayMode);
        s.displayMode =
          DISPLAY_MODES[cycleIndex(Math.max(0, idx), DISPLAY_MODES.length, delta)].id;
      },
      onActivate: (s) => {
        const idx = DISPLAY_MODES.findIndex((m) => m.id === s.displayMode);
        s.displayMode =
          DISPLAY_MODES[cycleIndex(Math.max(0, idx), DISPLAY_MODES.length, 1)].id;
      },
    },
    {
      id: 'fontScale',
      label: '电视端字号',
      getValue: (s) =>
        FONT_SCALES.find((f) => f.id === s.fontScale)?.label ?? s.fontScale,
      onStep: (s, delta) => {
        const idx = FONT_SCALES.findIndex((f) => f.id === s.fontScale);
        s.fontScale =
          FONT_SCALES[cycleIndex(Math.max(0, idx), FONT_SCALES.length, delta)].id;
      },
      onActivate: (s) => {
        const idx = FONT_SCALES.findIndex((f) => f.id === s.fontScale);
        s.fontScale =
          FONT_SCALES[cycleIndex(Math.max(0, idx), FONT_SCALES.length, 1)].id;
      },
    },
    {
      id: 'filterAmbient',
      label: '过滤环境音标注',
      getValue: (s) => (s.filterAmbientSounds ? '开启（推荐）' : '关闭'),
      onStep: (s) => {
        s.filterAmbientSounds = !s.filterAmbientSounds;
      },
      onActivate: (s) => {
        s.filterAmbientSounds = !s.filterAmbientSounds;
      },
    },
    {
      id: 'provider',
      label: '翻译模型服务',
      getValue: (s) =>
        s.provider.active === 'openai' ? 'OpenAI' : 'Google Gemini',
      onStep: (s) => {
        s.provider.active = s.provider.active === 'gemini' ? 'openai' : 'gemini';
      },
      onActivate: (s) => {
        s.provider.active = s.provider.active === 'gemini' ? 'openai' : 'gemini';
      },
    },
    {
      id: 'model',
      label: '模型选择',
      getValue: (s) =>
        s.provider.active === 'openai' ? s.provider.openai.model : s.provider.gemini.model,
      onStep: (s, delta) => this.stepModel(s, delta),
      onActivate: (s) => this.stepModel(s, 1),
    },
    {
      id: 'preset',
      label: '译风与断句预设',
      getValue: (s) => {
        const pid =
          s.provider.active === 'openai'
            ? s.provider.openai.promptPresetId
            : s.provider.gemini.promptPresetId;
        if (pid === 'custom') return '自定义 Prompt';
        return PROMPT_PRESETS.find((p) => p.id === pid)?.shortLabel ?? pid;
      },
      onStep: (s, delta) => this.stepPromptPreset(s, delta),
      onActivate: (s) => this.stepPromptPreset(s, 1),
    },
    {
      id: 'apiKey',
      label: 'API Key',
      isInputRow: true,
      getValue: (s) => {
        const key =
          s.provider.active === 'openai'
            ? s.provider.openai.apiKey
            : s.provider.gemini.apiKey;
        return maskKey(key);
      },
      onActivate: () => {
        if (this.keyInputEl) {
          this.keyInputEl.style.display = 'block';
          this.keyInputEl.focus();
        }
      },
    },
    {
      id: 'testConn',
      label: '测试模型连接',
      getValue: () => this.testStatusText || '按确认键测试当前服务',
      onActivate: () => {
        void this.runConnectionTest();
      },
    },
    {
      id: 'retranslate',
      label: '清缓存并重译本片',
      getValue: () => '按确认键立即重译',
      onActivate: () => {
        this.callbacks.onRetranslateRequested();
        this.close();
      },
    },
    {
      id: 'close',
      label: '保存并关闭面板',
      getValue: () => '按确认或返回键关闭',
      onActivate: () => this.close(),
    },
  ];

  private readonly boundKeyHandler = (ev: KeyboardEvent) => {
    this.handleKeyDown(ev);
  };

  constructor(initialSettings: TvSettings, callbacks: TvSettingsPanelCallbacks) {
    this.settings = cloneTvSettings(initialSettings);
    this.callbacks = callbacks;
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', this.boundKeyHandler, true);
    }
  }

  public updateSettings(next: TvSettings): void {
    this.settings = cloneTvSettings(next);
    this.renderRows();
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public open(): void {
    if (!this.ensureMounted()) return;
    this.openState = true;
    this.testStatusText = '';
    if (this.rootEl) {
      this.rootEl.style.display = 'flex';
    }
    this.renderRows();
    this.callbacks.onOpenChanged?.(true);
  }

  public close(): void {
    if (!this.openState) return;
    this.openState = false;
    if (this.keyInputEl) {
      this.commitApiKeyInput();
      this.keyInputEl.blur();
    }
    if (this.rootEl) {
      this.rootEl.style.display = 'none';
    }
    this.callbacks.onOpenChanged?.(false);
  }

  public destroy(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.boundKeyHandler, true);
    }
    if (this.rootEl?.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
    const styleEl = document.getElementById(PANEL_STYLE_ID);
    if (styleEl?.parentNode) {
      styleEl.parentNode.removeChild(styleEl);
    }
    this.rootEl = null;
  }

  private stepModel(s: TvSettings, delta: number): void {
    if (s.provider.active === 'openai') {
      const idx = RECOMMENDED_OPENAI_MODELS.indexOf(
        s.provider.openai.model as (typeof RECOMMENDED_OPENAI_MODELS)[number],
      );
      s.provider.openai.model =
        RECOMMENDED_OPENAI_MODELS[
          cycleIndex(Math.max(0, idx), RECOMMENDED_OPENAI_MODELS.length, delta)
        ];
    } else {
      const idx = RECOMMENDED_GEMINI_MODELS.indexOf(
        s.provider.gemini.model as (typeof RECOMMENDED_GEMINI_MODELS)[number],
      );
      s.provider.gemini.model =
        RECOMMENDED_GEMINI_MODELS[
          cycleIndex(Math.max(0, idx), RECOMMENDED_GEMINI_MODELS.length, delta)
        ];
    }
  }

  private stepPromptPreset(s: TvSettings, delta: number): void {
    const target =
      s.provider.active === 'openai' ? s.provider.openai : s.provider.gemini;
    const idx = PROMPT_PRESETS.findIndex((p) => p.id === target.promptPresetId);
    const nextPreset =
      PROMPT_PRESETS[cycleIndex(Math.max(0, idx), PROMPT_PRESETS.length, delta)];
    target.promptPresetId = nextPreset.id as PromptPresetId;
    target.customPrompt = nextPreset.prompt;
  }

  private commitApiKeyInput(): void {
    if (!this.keyInputEl) return;
    const nextVal = this.keyInputEl.value.trim();
    const target =
      this.settings.provider.active === 'openai'
        ? this.settings.provider.openai
        : this.settings.provider.gemini;
    if (target.apiKey !== nextVal) {
      target.apiKey = nextVal;
      this.callbacks.onSettingsChanged(cloneTvSettings(this.settings));
    }
    this.keyInputEl.style.display = 'none';
    this.renderRows();
  }

  private async runConnectionTest(): Promise<void> {
    const creds = getActiveTvCredentials(this.settings);
    if (!creds.apiKey.trim()) {
      this.testStatusText = `请先填写 ${creds.providerLabel} API Key`;
      this.renderRows();
      return;
    }
    this.testStatusText = `正在测试 ${creds.providerLabel} (${creds.model})…`;
    this.renderRows();
    try {
      const provider = getProvider(creds.providerId);
      const res = await provider.testConnection(creds);
      this.testStatusText = `连接成功 · ${res.model} (${res.latencyMs}ms)`;
    } catch (err) {
      this.testStatusText =
        err instanceof Error ? `失败: ${err.message}` : '连接测试失败';
    }
    this.renderRows();
  }

  private handleKeyDown(ev: KeyboardEvent): void {
    const up = isUpKey(ev);

    if (!this.openState) {
      if (!up) return;
      const now = Date.now();
      if (this.lastUpTs && now - this.lastUpTs < KEY_BOUNCE_MS) {
        return;
      }
      this.lastUpTs = now;
      this.upKeyTimes.push(now);
      this.upKeyTimes = this.upKeyTimes.filter((t) => now - t <= TRIPLE_UP_WINDOW_MS);
      if (this.upKeyTimes.length === 2) {
        this.callbacks.onHint?.('再按 1 次「上方向键」打开随声字幕设置');
      } else if (this.upKeyTimes.length >= 3) {
        this.upKeyTimes = [];
        ev.preventDefault();
        ev.stopPropagation();
        this.open();
      }
      return;
    }

    if (this.keyInputEl && document.activeElement === this.keyInputEl) {
      if (isEnterKey(ev) || ev.key === 'Escape' || ev.keyCode === 27) {
        ev.preventDefault();
        ev.stopPropagation();
        this.commitApiKeyInput();
        this.keyInputEl.blur();
      }
      return;
    }

    if (isBackKey(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      this.close();
      return;
    }

    if (up) {
      ev.preventDefault();
      ev.stopPropagation();
      this.focusedIndex = cycleIndex(this.focusedIndex, this.rows.length, -1);
      this.renderRows();
      return;
    }

    if (isDownKey(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      this.focusedIndex = cycleIndex(this.focusedIndex, this.rows.length, 1);
      this.renderRows();
      return;
    }

    const activeRow = this.rows[this.focusedIndex];
    if (!activeRow) return;

    if (isLeftKey(ev) || isRightKey(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      if (activeRow.onStep) {
        const delta = isLeftKey(ev) ? -1 : 1;
        activeRow.onStep(this.settings, delta);
        this.callbacks.onSettingsChanged(cloneTvSettings(this.settings));
        this.renderRows();
      }
      return;
    }

    if (isEnterKey(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      if (activeRow.onActivate) {
        const before = JSON.stringify(this.settings);
        activeRow.onActivate(this.settings);
        if (JSON.stringify(this.settings) !== before) {
          this.callbacks.onSettingsChanged(cloneTvSettings(this.settings));
        }
        this.renderRows();
      }
    }
  }

  private ensureMounted(): boolean {
    if (typeof document === 'undefined') return false;
    const body = document.body;
    if (!body) return false;

    if (!document.getElementById(PANEL_STYLE_ID)) {
      const style = document.createElement('style');
      style.id = PANEL_STYLE_ID;
      style.textContent = `
#${PANEL_ROOT_ID} {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  z-index: 2147483645;
  background: rgba(6, 10, 18, 0.78);
  display: none;
  align-items: center;
  justify-content: center;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif;
}
#${PANEL_ROOT_ID} .fc-tv-dialog {
  width: 920px;
  max-width: 90%;
  background: rgba(18, 24, 36, 0.96);
  border: 2px solid rgba(255, 204, 0, 0.55);
  border-radius: 18px;
  padding: 26px 30px;
  color: #F3F4F6;
}
#${PANEL_ROOT_ID} .fc-tv-title {
  font-size: 30px;
  font-weight: 700;
  color: #FFCC00;
  margin-bottom: 6px;
}
#${PANEL_ROOT_ID} .fc-tv-hint {
  font-size: 18px;
  color: #9CA3AF;
  margin-bottom: 18px;
}
#${PANEL_ROOT_ID} .fc-tv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-radius: 10px;
  margin-bottom: 6px;
  background: rgba(255, 255, 255, 0.04);
  border: 2px solid transparent;
  font-size: 21px;
}
#${PANEL_ROOT_ID} .fc-tv-row[data-focused="true"] {
  background: rgba(255, 204, 0, 0.22);
  border: 2px solid #FFCC00;
}
#${PANEL_ROOT_ID} .fc-tv-val {
  color: #FDE68A;
  font-weight: 600;
}
#${PANEL_ROOT_ID} .fc-tv-input {
  width: 100%;
  margin: 8px 0 10px 0;
  padding: 10px 14px;
  font-size: 20px;
  border-radius: 8px;
  border: 1px solid #FFCC00;
  background: #0B101B;
  color: #FFF;
  display: none;
  box-sizing: border-box;
}
#${PANEL_ROOT_ID} .fc-tv-test-status {
  margin-top: 8px;
  font-size: 19px;
  color: #93C5FD;
  min-height: 24px;
}
`;
      (document.head || body).appendChild(style);
    }

    if (this.rootEl && this.rootEl.parentNode !== body) {
      body.appendChild(this.rootEl);
    }

    if (!this.rootEl || !document.getElementById(PANEL_ROOT_ID)) {
      const root = document.createElement('div');
      root.id = PANEL_ROOT_ID;

      const dialog = document.createElement('div');
      dialog.className = 'fc-tv-dialog';

      const title = document.createElement('div');
      title.className = 'fc-tv-title';
      title.textContent = '随声字幕 · FollowCue TV 设置';

      const hint = document.createElement('div');
      hint.className = 'fc-tv-hint';
      hint.textContent = '遥控器 ↑/↓ 切换项目 · ←/→ 调整选项 · 确认键编辑或执行 · 返回键保存退出';

      const list = document.createElement('div');
      this.rowElements = [];
      this.rowValueElements = [];

      for (const spec of this.rows) {
        const row = document.createElement('div');
        row.className = 'fc-tv-row';
        const labelSpan = document.createElement('span');
        labelSpan.textContent = spec.label;
        const valSpan = document.createElement('span');
        valSpan.className = 'fc-tv-val';
        row.appendChild(labelSpan);
        row.appendChild(valSpan);
        list.appendChild(row);
        this.rowElements.push(row);
        this.rowValueElements.push(valSpan);

        if (spec.isInputRow) {
          const input = document.createElement('input');
          input.type = 'text';
          input.className = 'fc-tv-input';
          input.placeholder = '输入 API Key 后按确认保存';
          input.addEventListener('blur', () => this.commitApiKeyInput());
          list.appendChild(input);
          this.keyInputEl = input;
        }
      }

      const testStatus = document.createElement('div');
      testStatus.className = 'fc-tv-test-status';

      dialog.appendChild(title);
      dialog.appendChild(hint);
      dialog.appendChild(list);
      dialog.appendChild(testStatus);
      root.appendChild(dialog);
      body.appendChild(root);

      this.rootEl = root;
      this.listEl = list;
      this.testStatusEl = testStatus;
    }

    return true;
  }

  private renderRows(): void {
    if (!this.listEl) return;
    for (let i = 0; i < this.rows.length; i++) {
      const spec = this.rows[i];
      const rowEl = this.rowElements[i];
      const valEl = this.rowValueElements[i];
      if (!rowEl || !valEl) continue;
      rowEl.setAttribute('data-focused', i === this.focusedIndex ? 'true' : 'false');
      valEl.textContent = spec.getValue(this.settings);
    }
    if (this.keyInputEl) {
      const activeKey =
        this.settings.provider.active === 'openai'
          ? this.settings.provider.openai.apiKey
          : this.settings.provider.gemini.apiKey;
      if (document.activeElement !== this.keyInputEl) {
        this.keyInputEl.value = activeKey;
      }
    }
    if (this.testStatusEl) {
      this.testStatusEl.textContent = this.testStatusText;
    }
  }
}
