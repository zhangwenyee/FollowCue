import { getProvider } from '../providers/registry';
import {
  PROMPT_PRESETS,
  RECOMMENDED_GEMINI_MODELS,
  RECOMMENDED_OPENAI_MODELS,
  type PromptPresetId,
} from '../shared/defaults';
import { getTvUiScale, tvPx } from './tvScale';
import {
  clampTvFontSize,
  cloneTvSettings,
  getActiveTvCredentials,
  MAX_TV_FONT_SIZE,
  MIN_TV_FONT_SIZE,
  type TvAppLanguage,
  type TvDisplayMode,
  type TvSettings,
} from './tvStorage';

const PANEL_ROOT_ID = 'followcue-tv-settings-root';
const TRIPLE_UP_WINDOW_MS = 2500;
const KEY_BOUNCE_MS = 40;

interface CobaltOnScreenKeyboard {
  shown?: boolean;
  data?: string;
  keepFocus?: boolean;
  show?: () => Promise<void> | void;
  hide?: () => Promise<void> | void;
  focus?: () => Promise<void> | void;
  blur?: () => Promise<void> | void;
  addEventListener?: (
    type: string,
    listener: (ev: { data?: string; isComposing?: boolean }) => void,
  ) => void;
  removeEventListener?: (
    type: string,
    listener: (ev: { data?: string; isComposing?: boolean }) => void,
  ) => void;
  oninput?: ((ev: { data?: string; isComposing?: boolean }) => void) | null;
  onhide?: ((ev: unknown) => void) | null;
  onblur?: ((ev: unknown) => void) | null;
}

function buildRowCss(scale: number, focused: boolean): string {
  const base =
    `display:flex;align-items:center;justify-content:space-between;` +
    `padding:${tvPx(7, scale)} ${tvPx(18, scale)};` +
    `border-radius:${tvPx(10, scale)};margin-bottom:${tvPx(5, scale)};` +
    `font-size:${tvPx(22, scale)};`;
  const borderW = tvPx(2, scale);
  return focused
    ? `${base}background-color:#3B3314;border:${borderW} solid #FFCC00;color:#FFFFFF;`
    : `${base}background-color:#1F2937;border:${borderW} solid transparent;color:#F3F4F6;`;
}

function buildKeyButtonCss(scale: number, focused: boolean, wide = false): string {
  const base =
    `display:inline-flex;align-items:center;justify-content:center;` +
    `min-width:${tvPx(wide ? 120 : 54, scale)};height:${tvPx(54, scale)};` +
    `padding:0 ${tvPx(wide ? 18 : 10, scale)};border-radius:${tvPx(10, scale)};` +
    `font-size:${tvPx(24, scale)};font-weight:700;margin:${tvPx(4, scale)};`;
  const borderW = tvPx(3, scale);
  return focused
    ? `${base}background-color:#FFCC00;border:${borderW} solid #FFFFFF;color:#111827;`
    : `${base}background-color:#1F2937;border:${borderW} solid #374151;color:#F9FAFB;`;
}

const DISPLAY_MODES: readonly { id: TvDisplayMode; label: string }[] = [
  { id: 'bilingual', label: '底部双语（外语在上 / 中文在下）' },
  { id: 'split', label: '上下分离（中文顶部 / 外语底部）' },
  { id: 'source-only', label: '仅原声字幕' },
];

const APP_LANGUAGES: readonly { id: TvAppLanguage; label: string }[] = [
  { id: 'auto', label: '跟随默认' },
  { id: 'zh-CN', label: '简体中文' },
  { id: 'zh-TW', label: '繁體中文' },
  { id: 'en', label: 'English' },
  { id: 'ja', label: '日本語' },
];

const VK_LOWER_ROWS: readonly string[][] = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '_'],
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', '.', ':'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', '/', '@', '+'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm', '=', '?', '&', '!', '*'],
];

const VK_ACTION_ROW: readonly string[] = ['大小写', '退格', '清空', '完成保存', '取消'];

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

function isCancelBackKey(ev: KeyboardEvent): boolean {
  return (
    ev.key === 'Escape' ||
    ev.key === 'GoBack' ||
    ev.key === 'BrowserBack' ||
    ev.keyCode === 27 ||
    ev.keyCode === 461
  );
}

export interface TvSettingsPanelCallbacks {
  onSettingsChanged: (next: TvSettings) => void;
  onRetranslateRequested: () => void;
  onApplyAppLanguage?: (lang: TvAppLanguage) => void;
  onOpenChanged?: (open: boolean) => void;
  onHint?: (message: string) => void;
}

interface PanelRowSpec {
  id: string;
  label: string;
  getValue: (s: TvSettings) => string;
  onStep?: (s: TvSettings, delta: number) => void;
  onActivate?: (s: TvSettings) => void;
}

/**
 * Siri Remote friendly settings overlay for Apple TV Cobalt using 4K-scaled explicit inline styles
 * mounted directly onto document.body. Triggered via triple-ArrowUp within 2.5s.
 */
export class TvSettingsPanel {
  private settings: TvSettings;
  private readonly callbacks: TvSettingsPanelCallbacks;

  private rootEl: HTMLDivElement | null = null;
  private dialogEl: HTMLDivElement | null = null;
  private listEl: HTMLDivElement | null = null;
  private testStatusEl: HTMLDivElement | null = null;
  private rowElements: HTMLDivElement[] = [];
  private rowValueElements: HTMLSpanElement[] = [];
  private mountedScale = 0;

  private openState = false;
  private openedAppLanguage: TvAppLanguage = 'auto';
  private focusedIndex = 0;
  private testStatusText = '';
  private upKeyTimes: number[] = [];
  private lastUpTs = 0;

  // Native Cobalt onScreenKeyboard state
  private oskActive = false;
  private oskCleanup: (() => void) | null = null;

  // Built-in D-pad virtual keyboard fallback state
  private vkOverlayEl: HTMLDivElement | null = null;
  private vkPreviewEl: HTMLDivElement | null = null;
  private vkKeyButtons: HTMLDivElement[][] = [];
  private vkOpen = false;
  private vkValue = '';
  private vkUpper = false;
  private vkRow = 0;
  private vkCol = 0;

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
      id: 'enFontSize',
      label: '外文字幕字号',
      getValue: (s) => `${s.enFontSize}px（←/→ 调节）`,
      onStep: (s, delta) => {
        s.enFontSize = clampTvFontSize(s.enFontSize + delta * 2, s.enFontSize);
      },
      onActivate: (s) => {
        const next = s.enFontSize + 4;
        s.enFontSize =
          next > MAX_TV_FONT_SIZE
            ? MIN_TV_FONT_SIZE
            : clampTvFontSize(next, s.enFontSize);
      },
    },
    {
      id: 'zhFontSize',
      label: '中文字幕字号',
      getValue: (s) => `${s.zhFontSize}px（←/→ 调节）`,
      onStep: (s, delta) => {
        s.zhFontSize = clampTvFontSize(s.zhFontSize + delta * 2, s.zhFontSize);
      },
      onActivate: (s) => {
        const next = s.zhFontSize + 4;
        s.zhFontSize =
          next > MAX_TV_FONT_SIZE
            ? MIN_TV_FONT_SIZE
            : clampTvFontSize(next, s.zhFontSize);
      },
    },
    {
      id: 'appLanguage',
      label: 'YouTube 界面语言',
      getValue: (s) =>
        APP_LANGUAGES.find((l) => l.id === s.appLanguage)?.label ?? s.appLanguage,
      onStep: (s, delta) => {
        const idx = APP_LANGUAGES.findIndex((l) => l.id === s.appLanguage);
        s.appLanguage =
          APP_LANGUAGES[cycleIndex(Math.max(0, idx), APP_LANGUAGES.length, delta)].id;
      },
      onActivate: (s) => {
        this.testStatusText = '正在应用界面语言并刷新 YouTube…';
        this.renderRows();
        this.callbacks.onApplyAppLanguage?.(s.appLanguage);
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
      getValue: (s) => maskKey(this.getActiveApiKey(s)),
      onActivate: () => {
        this.activateApiKeyInput();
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
    this.openedAppLanguage = this.settings.appLanguage;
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
    this.cleanupOsk();
    this.closeVirtualKeyboard();
    if (this.rootEl) {
      this.rootEl.style.display = 'none';
    }
    const langChanged = this.settings.appLanguage !== this.openedAppLanguage;
    this.callbacks.onOpenChanged?.(false);
    if (langChanged) {
      this.callbacks.onApplyAppLanguage?.(this.settings.appLanguage);
    }
  }

  public destroy(): void {
    this.cleanupOsk();
    this.closeVirtualKeyboard();
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.boundKeyHandler, true);
    }
    if (this.rootEl?.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
    this.rootEl = null;
    this.dialogEl = null;
  }

  private getActiveApiKey(s = this.settings): string {
    return s.provider.active === 'openai'
      ? s.provider.openai.apiKey
      : s.provider.gemini.apiKey;
  }

  private saveApiKey(rawVal: string): void {
    const nextVal = rawVal.trim();
    const target =
      this.settings.provider.active === 'openai'
        ? this.settings.provider.openai
        : this.settings.provider.gemini;
    if (target.apiKey !== nextVal) {
      target.apiKey = nextVal;
      this.callbacks.onSettingsChanged(cloneTvSettings(this.settings));
    }
    this.renderRows();
  }

  private cleanupOsk(): void {
    if (this.oskCleanup) {
      this.oskCleanup();
      this.oskCleanup = null;
    }
    this.oskActive = false;
  }

  private activateApiKeyInput(): void {
    const currentKey = this.getActiveApiKey();
    const osk = (
      typeof window !== 'undefined'
        ? (window as unknown as { onScreenKeyboard?: CobaltOnScreenKeyboard }).onScreenKeyboard
        : undefined
    );

    if (osk && typeof osk.show === 'function') {
      this.cleanupOsk();
      try {
        osk.data = currentKey;
      } catch {
        // Ignore read-only data fallback
      }
      try {
        osk.keepFocus = false;
      } catch {
        // Ignore
      }

      let didInput = false;
      let latestValue = currentKey;

      const onInput = (ev?: { data?: string; isComposing?: boolean }) => {
        didInput = true;
        const nextStr =
          typeof ev?.data === 'string'
            ? ev.data
            : typeof osk.data === 'string'
              ? osk.data
              : latestValue;
        latestValue = nextStr;
        const trimmed = nextStr.trim();
        this.saveApiKey(trimmed);

        if (ev?.isComposing !== true) {
          this.testStatusText = trimmed
            ? 'API Key 已自动保存，请下移按「测试模型连接」'
            : 'API Key 已清空';
          this.cleanupOsk();
          try {
            osk.blur?.();
            osk.hide?.();
          } catch {
            // Ignore dismiss errors
          }
          this.renderRows();
        } else {
          this.testStatusText = `正在输入 API Key: ${maskKey(nextStr)}`;
          this.renderRows();
        }
      };

      const finishDismiss = () => {
        if (!this.oskActive) return;
        const finalCandidate =
          didInput
            ? latestValue
            : typeof osk.data === 'string'
              ? osk.data
              : latestValue;
        const trimmed = finalCandidate.trim();
        if (didInput || trimmed !== currentKey.trim()) {
          this.saveApiKey(trimmed);
          this.testStatusText = trimmed
            ? 'API Key 已保存，请下移按「测试模型连接」'
            : '';
        } else {
          this.testStatusText = '';
        }
        try {
          osk.hide?.();
        } catch {
          // Ignore dismiss errors
        }
        this.cleanupOsk();
        this.renderRows();
      };

      if (typeof osk.addEventListener === 'function' && typeof osk.removeEventListener === 'function') {
        osk.addEventListener('input', onInput);
        osk.addEventListener('hide', finishDismiss);
        osk.addEventListener('blur', finishDismiss);
        this.oskCleanup = () => {
          try {
            osk.removeEventListener?.('input', onInput);
            osk.removeEventListener?.('hide', finishDismiss);
            osk.removeEventListener?.('blur', finishDismiss);
          } catch {
            // Ignore cleanup errors
          }
        };
      } else {
        const prevOnInput = osk.oninput ?? null;
        const prevOnHide = osk.onhide ?? null;
        const prevOnBlur = osk.onblur ?? null;
        osk.oninput = onInput;
        osk.onhide = finishDismiss;
        osk.onblur = finishDismiss;
        this.oskCleanup = () => {
          osk.oninput = prevOnInput;
          osk.onhide = prevOnHide;
          osk.onblur = prevOnBlur;
        };
      }

      this.oskActive = true;
      this.testStatusText = '已唤起 Apple TV 键盘（可用 iPhone 快捷粘贴）';
      this.renderRows();

      try {
        Promise.resolve(osk.show())
          .then(() => {
            try {
              osk.focus?.();
            } catch {
              // Ignore focus errors
            }
          })
          .catch(() => {
            this.cleanupOsk();
            this.openVirtualKeyboard(currentKey);
          });
      } catch {
        this.cleanupOsk();
        this.openVirtualKeyboard(currentKey);
      }
      return;
    }

    this.openVirtualKeyboard(currentKey);
  }

  private getVkRows(): string[][] {
    const charRows = VK_LOWER_ROWS.map((row) =>
      row.map((ch) => (this.vkUpper ? ch.toUpperCase() : ch)),
    );
    return [...charRows, [...VK_ACTION_ROW]];
  }

  private openVirtualKeyboard(initialValue: string): void {
    if (!this.dialogEl) return;
    this.vkValue = initialValue;
    this.vkUpper = false;
    this.vkRow = 0;
    this.vkCol = 0;
    this.vkOpen = true;
    this.renderVirtualKeyboard();
  }

  private closeVirtualKeyboard(): void {
    this.vkOpen = false;
    if (this.vkOverlayEl?.parentNode) {
      this.vkOverlayEl.parentNode.removeChild(this.vkOverlayEl);
    }
    this.vkOverlayEl = null;
    this.vkPreviewEl = null;
    this.vkKeyButtons = [];
  }

  private renderVirtualKeyboard(): void {
    if (!this.dialogEl || !this.vkOpen) return;
    const s = getTvUiScale();
    const rows = this.getVkRows();

    if (!this.vkOverlayEl) {
      const overlay = document.createElement('div');
      overlay.style.cssText =
        `margin-top:${tvPx(14, s)};padding:${tvPx(18, s)} ${tvPx(22, s)};` +
        `border-radius:${tvPx(14, s)};background-color:#0B1120;border:${tvPx(2, s)} solid #FFCC00;`;

      const heading = document.createElement('div');
      heading.style.cssText = `font-size:${tvPx(22, s)};color:#FFCC00;font-weight:700;margin-bottom:${tvPx(10, s)};`;
      heading.textContent = '遥控器输入 API Key（支持外接键盘直接按键）';

      const preview = document.createElement('div');
      preview.style.cssText =
        `padding:${tvPx(10, s)} ${tvPx(16, s)};margin-bottom:${tvPx(12, s)};` +
        `border-radius:${tvPx(8, s)};background-color:#111827;border:${tvPx(1, s)} solid #4B5563;` +
        `font-size:${tvPx(22, s)};color:#F9FAFB;word-break:break-all;min-height:${tvPx(32, s)};`;

      overlay.appendChild(heading);
      overlay.appendChild(preview);

      const keyGrid = document.createElement('div');
      this.vkKeyButtons = [];
      for (let r = 0; r < rows.length; r++) {
        const rowDiv = document.createElement('div');
        rowDiv.style.cssText = 'display:flex;flex-wrap:wrap;justify-content:center;';
        const btnRow: HTMLDivElement[] = [];
        const isActionRow = r === rows.length - 1;
        for (let c = 0; c < rows[r].length; c++) {
          const btn = document.createElement('div');
          btn.textContent = rows[r][c];
          btn.style.cssText = buildKeyButtonCss(s, false, isActionRow);
          rowDiv.appendChild(btn);
          btnRow.push(btn);
        }
        keyGrid.appendChild(rowDiv);
        this.vkKeyButtons.push(btnRow);
      }
      overlay.appendChild(keyGrid);

      if (this.listEl) {
        this.listEl.style.display = 'none';
      }
      this.dialogEl.appendChild(overlay);
      this.vkOverlayEl = overlay;
      this.vkPreviewEl = preview;
    }

    if (this.vkPreviewEl) {
      this.vkPreviewEl.textContent = this.vkValue || '（当前为空）';
    }

    for (let r = 0; r < rows.length; r++) {
      const isActionRow = r === rows.length - 1;
      for (let c = 0; c < rows[r].length; c++) {
        const btn = this.vkKeyButtons[r]?.[c];
        if (!btn) continue;
        btn.textContent = rows[r][c];
        btn.style.cssText = buildKeyButtonCss(
          s,
          r === this.vkRow && c === this.vkCol,
          isActionRow,
        );
      }
    }
  }

  private handleVirtualKeyboardKey(ev: KeyboardEvent): void {
    const rows = this.getVkRows();

    if (isCancelBackKey(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      this.closeVirtualKeyboard();
      if (this.listEl) this.listEl.style.display = 'block';
      this.renderRows();
      return;
    }

    if (ev.key === 'Backspace' || ev.keyCode === 8) {
      ev.preventDefault();
      ev.stopPropagation();
      this.vkValue = this.vkValue.slice(0, -1);
      this.renderVirtualKeyboard();
      return;
    }

    if (isUpKey(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      this.vkRow = cycleIndex(this.vkRow, rows.length, -1);
      this.vkCol = Math.min(this.vkCol, rows[this.vkRow].length - 1);
      this.renderVirtualKeyboard();
      return;
    }

    if (isDownKey(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      this.vkRow = cycleIndex(this.vkRow, rows.length, 1);
      this.vkCol = Math.min(this.vkCol, rows[this.vkRow].length - 1);
      this.renderVirtualKeyboard();
      return;
    }

    if (isLeftKey(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      this.vkCol = cycleIndex(this.vkCol, rows[this.vkRow].length, -1);
      this.renderVirtualKeyboard();
      return;
    }

    if (isRightKey(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      this.vkCol = cycleIndex(this.vkCol, rows[this.vkRow].length, 1);
      this.renderVirtualKeyboard();
      return;
    }

    if (isEnterKey(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      const token = rows[this.vkRow]?.[this.vkCol];
      if (!token) return;
      if (token === '大小写') {
        this.vkUpper = !this.vkUpper;
      } else if (token === '退格') {
        this.vkValue = this.vkValue.slice(0, -1);
      } else if (token === '清空') {
        this.vkValue = '';
      } else if (token === '完成保存') {
        const saved = this.vkValue.trim();
        this.closeVirtualKeyboard();
        if (this.listEl) this.listEl.style.display = 'block';
        this.saveApiKey(saved);
        this.testStatusText = saved
          ? 'API Key 已保存，可按「测试模型连接」验证'
          : 'API Key 已清空';
        this.renderRows();
        return;
      } else if (token === '取消') {
        this.closeVirtualKeyboard();
        if (this.listEl) this.listEl.style.display = 'block';
        this.renderRows();
        return;
      } else {
        this.vkValue += token;
      }
      this.renderVirtualKeyboard();
      return;
    }

    if (typeof ev.key === 'string' && ev.key.length === 1 && !ev.metaKey && !ev.ctrlKey) {
      ev.preventDefault();
      ev.stopPropagation();
      this.vkValue += ev.key;
      this.renderVirtualKeyboard();
    }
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
    if (this.oskActive) {
      const osk = (
        typeof window !== 'undefined'
          ? (window as unknown as { onScreenKeyboard?: CobaltOnScreenKeyboard }).onScreenKeyboard
          : undefined
      );
      if (osk?.shown === false) {
        this.cleanupOsk();
      } else if (isCancelBackKey(ev)) {
        try {
          osk?.hide?.();
        } catch {
          // Ignore hide error
        }
        this.cleanupOsk();
        ev.preventDefault();
        ev.stopPropagation();
        this.renderRows();
        return;
      } else {
        return;
      }
    }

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

    if (this.vkOpen) {
      this.handleVirtualKeyboardKey(ev);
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

    const s = getTvUiScale();
    if (this.rootEl && s !== this.mountedScale) {
      if (this.rootEl.parentNode) {
        this.rootEl.parentNode.removeChild(this.rootEl);
      }
      this.rootEl = null;
      this.dialogEl = null;
      this.listEl = null;
      this.testStatusEl = null;
      this.closeVirtualKeyboard();
    }

    if (this.rootEl && this.rootEl.parentNode !== body) {
      body.appendChild(this.rootEl);
    }

    if (!this.rootEl || !document.getElementById(PANEL_ROOT_ID)) {
      const root = document.createElement('div');
      root.id = PANEL_ROOT_ID;
      root.style.cssText =
        "position:fixed;top:0;left:0;width:100%;height:100%;z-index:2147483647;background:rgba(6,10,18,0.82);display:none;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;";

      const dialog = document.createElement('div');
      dialog.style.cssText =
        `width:${tvPx(1320, s)};max-width:88%;background-color:#111827;` +
        `border:${tvPx(3, s)} solid #FFCC00;border-radius:${tvPx(22, s)};` +
        `padding:${tvPx(20, s)} ${tvPx(36, s)};color:#F3F4F6;`;

      const title = document.createElement('div');
      title.style.cssText =
        `font-size:${tvPx(32, s)};font-weight:700;color:#FFCC00;margin-bottom:${tvPx(6, s)};`;
      title.textContent = '随声字幕 · FollowCue TV 设置';

      const hint = document.createElement('div');
      hint.style.cssText =
        `font-size:${tvPx(19, s)};color:#D1D5DB;margin-bottom:${tvPx(14, s)};`;
      hint.textContent = '遥控器 ↑/↓ 切换项目 · ←/→ 调整选项 · 确认键编辑或执行 · 返回键保存退出';

      const list = document.createElement('div');
      this.rowElements = [];
      this.rowValueElements = [];

      for (const spec of this.rows) {
        const row = document.createElement('div');
        row.style.cssText = buildRowCss(s, false);
        const labelSpan = document.createElement('span');
        labelSpan.textContent = spec.label;
        const valSpan = document.createElement('span');
        valSpan.style.cssText = 'color:#FFCC00;font-weight:700;';
        row.appendChild(labelSpan);
        row.appendChild(valSpan);
        list.appendChild(row);
        this.rowElements.push(row);
        this.rowValueElements.push(valSpan);
      }

      const testStatus = document.createElement('div');
      testStatus.style.cssText =
        `margin-top:${tvPx(8, s)};font-size:${tvPx(20, s)};color:#93C5FD;min-height:${tvPx(24, s)};`;

      dialog.appendChild(title);
      dialog.appendChild(hint);
      dialog.appendChild(list);
      dialog.appendChild(testStatus);
      root.appendChild(dialog);
      body.appendChild(root);

      this.rootEl = root;
      this.dialogEl = dialog;
      this.listEl = list;
      this.testStatusEl = testStatus;
      this.mountedScale = s;
    }

    return true;
  }

  private renderRows(): void {
    if (!this.listEl) return;
    const s = this.mountedScale || getTvUiScale();
    for (let i = 0; i < this.rows.length; i++) {
      const spec = this.rows[i];
      const rowEl = this.rowElements[i];
      const valEl = this.rowValueElements[i];
      if (!rowEl || !valEl) continue;
      rowEl.style.cssText = buildRowCss(s, i === this.focusedIndex);
      valEl.textContent = spec.getValue(this.settings);
    }
    if (this.testStatusEl) {
      this.testStatusEl.textContent = this.testStatusText;
    }
  }
}
