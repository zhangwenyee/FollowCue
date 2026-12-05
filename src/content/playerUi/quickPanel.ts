import {
  buildLanguageFontStack,
  getCachedLocalFonts,
  PRESET_MAC_FONTS,
  subscribeLocalFonts,
} from '../../platform/fontAccess';
import { isExtensionContextValid } from '../../platform/runtime';
import { updateSettings } from '../../platform/storage';
import type { RuntimeRequest } from '../../shared/messages';
import type {
  LineStyleConfig,
  SubtitleLayout,
  TextEdgeStyle,
  UserSettings,
  ZhVisibilityMode,
} from '../../shared/types';

const PANEL_HOST_ID = 'followcue-quick-panel-host';

const QUICK_SWATCHES = [
  { hex: '#FFCC00', label: '经典金黄' },
  { hex: '#FFFFFF', label: '纯白' },
  { hex: '#FEF08A', label: '柔和淡黄' },
  { hex: '#86EFAC', label: '护眼浅绿' },
  { hex: '#93C5FD', label: '清爽浅蓝' },
];

export class PlayerQuickPanel {
  private hostEl: HTMLDivElement | null = null;
  private panelEl: HTMLDivElement | null = null;
  private playerEl: HTMLElement | null = null;
  private anchorBtnGetter: () => HTMLElement | null;

  private settings: UserSettings;
  private localFonts: string[] = [];
  private unsubFonts: (() => void) | null = null;

  private isOpen = false;
  private activeLineTab: 'enStyle' | 'zhStyle' = 'enStyle';
  private fontDropdownOpen = false;
  private onOpenChange?: (open: boolean) => void;

  private readonly handleDocumentPointerDown = (e: PointerEvent) => {
    if (!this.isOpen) return;
    const path = e.composedPath();
    if (this.hostEl && path.includes(this.hostEl)) {
      return;
    }
    const btn = this.anchorBtnGetter();
    if (btn && path.includes(btn)) {
      return;
    }
    this.close();
  };

  private readonly handleDocumentKeyDown = (e: KeyboardEvent) => {
    if (this.isOpen && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  };

  constructor(
    initialSettings: UserSettings,
    anchorBtnGetter: () => HTMLElement | null,
    onOpenChange?: (open: boolean) => void,
  ) {
    this.settings = initialSettings;
    this.anchorBtnGetter = anchorBtnGetter;
    this.onOpenChange = onOpenChange;

    void getCachedLocalFonts().then((fonts) => {
      this.localFonts = fonts;
      if (this.isOpen) this.renderContent();
    });

    this.unsubFonts = subscribeLocalFonts((fonts) => {
      this.localFonts = fonts;
      if (this.isOpen) this.renderContent();
    });

    document.addEventListener('pointerdown', this.handleDocumentPointerDown, true);
    document.addEventListener('keydown', this.handleDocumentKeyDown, true);
  }

  public mount(playerEl: HTMLElement): void {
    if (this.playerEl === playerEl && this.hostEl && playerEl.contains(this.hostEl)) {
      return;
    }
    this.unmountDomOnly();
    this.playerEl = playerEl;

    const existing = playerEl.querySelector(`#${PANEL_HOST_ID}`);
    if (existing) existing.remove();

    const host = document.createElement('div');
    host.id = PANEL_HOST_ID;
    host.style.cssText =
      'position:absolute;inset:0;pointer-events:none;z-index:72;overflow:hidden;';

    const shadow = host.attachShadow({ mode: 'open' });
    const styleEl = document.createElement('style');
    styleEl.textContent = this.getStyles();

    const panel = document.createElement('div');
    panel.className = 'fc-qp';
    panel.hidden = !this.isOpen;

    // Isolate all mouse/pointer/wheel/keyboard events from bubbling to YouTube #movie_player
    const stopMouseEvents = [
      'click',
      'dblclick',
      'mousedown',
      'mouseup',
      'pointerdown',
      'pointerup',
      'wheel',
      'contextmenu',
    ];
    for (const evtName of stopMouseEvents) {
      panel.addEventListener(evtName, (ev) => {
        ev.stopPropagation();
      });
    }

    const stopKeyEvents = ['keydown', 'keyup', 'keypress'];
    for (const evtName of stopKeyEvents) {
      panel.addEventListener(evtName, (ev) => {
        if ((ev as KeyboardEvent).key === 'Escape') {
          this.close();
        }
        ev.stopPropagation();
      });
    }

    shadow.append(styleEl, panel);
    playerEl.appendChild(host);

    this.hostEl = host;
    this.panelEl = panel;

    if (this.isOpen) {
      this.renderContent();
    }
  }

  public updateSettings(nextSettings: UserSettings): void {
    this.settings = nextSettings;
    if (this.isOpen) {
      this.renderContent();
    }
  }

  public toggle(): void {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  public open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.fontDropdownOpen = false;
    if (this.panelEl) {
      this.panelEl.hidden = false;
      this.renderContent();
    }
    this.onOpenChange?.(true);
  }

  public close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.fontDropdownOpen = false;
    if (this.panelEl) {
      this.panelEl.hidden = true;
    }
    this.onOpenChange?.(false);
  }

  public getIsOpen(): boolean {
    return this.isOpen;
  }

  private openFullOptions(section: 'style' | 'model' | 'cache' = 'style'): void {
    this.close();
    if (!isExtensionContextValid()) return;
    try {
      void chrome.runtime.sendMessage({
        type: 'OPEN_OPTIONS_PAGE',
        section,
      } satisfies RuntimeRequest);
    } catch {
      // Ignore invalidated context
    }
  }

  private patchActiveLine(patch: Partial<LineStyleConfig>): void {
    const target = this.activeLineTab;
    void updateSettings({
      [target]: {
        ...this.settings[target],
        ...patch,
      },
    });
  }

  private renderContent(): void {
    if (!this.panelEl) return;
    const s = this.settings;
    const isZhTab = this.activeLineTab === 'zhStyle';
    const line = s[this.activeLineTab];

    const presetSet = new Set(PRESET_MAC_FONTS.map((p) => p.family));
    const extraFonts = this.localFonts.filter((f) => !presetSet.has(f));
    const currentPresetLabel =
      PRESET_MAC_FONTS.find((p) => p.family === line.fontFamily)?.label ?? line.fontFamily;

    this.panelEl.innerHTML = '';

    // 1. Header: Brand + More Settings + Master Switch
    const header = document.createElement('div');
    header.className = 'qp-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'qp-title';
    titleWrap.innerHTML = `<span class="qp-dot"></span><span>随声字幕</span>`;

    const headerRight = document.createElement('div');
    headerRight.className = 'qp-header-actions';

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'qp-link-btn';
    moreBtn.textContent = '更多设置 ↗';
    moreBtn.addEventListener('click', () => this.openFullOptions('style'));

    const masterSwitch = document.createElement('button');
    masterSwitch.type = 'button';
    masterSwitch.className = 'qp-switch';
    masterSwitch.dataset.on = String(s.enabled);
    masterSwitch.title = s.enabled ? '点击关闭随声字幕' : '点击开启随声字幕';
    masterSwitch.innerHTML = `<span class="qp-switch-knob"></span>`;
    masterSwitch.addEventListener('click', () => {
      void updateSettings({ enabled: !s.enabled });
    });

    headerRight.append(moreBtn, masterSwitch);
    header.append(titleWrap, headerRight);
    this.panelEl.appendChild(header);

    // 2. Mode & Layout Section
    const modeSection = document.createElement('div');
    modeSection.className = 'qp-section';

    modeSection.append(
      this.createSegmentedRow<SubtitleLayout>(
        '位置布局',
        s.layout,
        [
          { value: 'bottom-stack', label: '底部双语' },
          { value: 'split-learning', label: '上下分离' },
        ],
        (layout) => void updateSettings({ layout }),
      ),
      this.createSegmentedRow<ZhVisibilityMode>(
        '译文显示',
        s.zhVisibility,
        [
          { value: 'always', label: '始终显示' },
          { value: 'hover', label: '悬停显译' },
        ],
        (zhVisibility) => void updateSettings({ zhVisibility }),
      ),
    );
    this.panelEl.appendChild(modeSection);

    // 3. Font & Typography Quick Section
    const fontSection = document.createElement('div');
    fontSection.className = 'qp-section';

    // Target Language Tab ([英文字幕 | 中文字幕])
    const langTabs = document.createElement('div');
    langTabs.className = 'qp-tabs';
    for (const item of [
      { key: 'enStyle' as const, label: '英文字体样式' },
      { key: 'zhStyle' as const, label: '中文字体样式' },
    ]) {
      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.className = 'qp-tab-btn';
      tabBtn.dataset.active = String(this.activeLineTab === item.key);
      tabBtn.textContent = item.label;
      tabBtn.addEventListener('click', () => {
        this.activeLineTab = item.key;
        this.fontDropdownOpen = false;
        this.renderContent();
      });
      langTabs.appendChild(tabBtn);
    }
    fontSection.appendChild(langTabs);

    // Custom Fullscreen-Compatible Font Selector
    const fontRow = document.createElement('div');
    fontRow.className = 'qp-font-picker';

    const fontTrigger = document.createElement('button');
    fontTrigger.type = 'button';
    fontTrigger.className = 'qp-font-trigger';
    fontTrigger.style.fontFamily = buildLanguageFontStack(line.fontFamily, isZhTab);
    fontTrigger.innerHTML = `<span class="qp-font-name">${this.escapeHtml(currentPresetLabel)}</span><span class="qp-caret">${this.fontDropdownOpen ? '▴' : '▾'}</span>`;
    fontTrigger.addEventListener('click', () => {
      this.fontDropdownOpen = !this.fontDropdownOpen;
      this.renderContent();
    });
    fontRow.appendChild(fontTrigger);

    if (this.fontDropdownOpen) {
      const menu = document.createElement('div');
      menu.className = 'qp-font-menu';

      const appendFontOption = (family: string, label: string) => {
        const opt = document.createElement('button');
        opt.type = 'button';
        opt.className = 'qp-font-opt';
        opt.dataset.selected = String(line.fontFamily === family);
        opt.style.fontFamily = buildLanguageFontStack(family, isZhTab);
        opt.textContent = label;
        opt.addEventListener('click', () => {
          this.fontDropdownOpen = false;
          this.patchActiveLine({ fontFamily: family });
        });
        menu.appendChild(opt);
      };

      for (const p of PRESET_MAC_FONTS) {
        appendFontOption(p.family, p.label);
      }
      for (const f of extraFonts) {
        appendFontOption(f, f);
      }

      const loadMoreBtn = document.createElement('button');
      loadMoreBtn.type = 'button';
      loadMoreBtn.className = 'qp-font-load-more';
      loadMoreBtn.textContent =
        extraFonts.length > 0
          ? `↻ 在设置页刷新本机字体 (${extraFonts.length} 款)…`
          : '➕ 在设置页授权读取本机全部字体…';
      loadMoreBtn.addEventListener('click', () => this.openFullOptions('style'));
      menu.appendChild(loadMoreBtn);

      fontRow.appendChild(menu);
    }
    fontSection.appendChild(fontRow);

    // Font Size Row ([A-] slider 26px [A+])
    const sizeRow = document.createElement('div');
    sizeRow.className = 'qp-row';

    const sizeLabel = document.createElement('span');
    sizeLabel.className = 'qp-label';
    sizeLabel.textContent = `字号 ${line.fontSizePx}px`;

    const sizeControls = document.createElement('div');
    sizeControls.className = 'qp-size-controls';

    const decBtn = document.createElement('button');
    decBtn.type = 'button';
    decBtn.className = 'qp-step-btn';
    decBtn.textContent = 'A-';
    decBtn.addEventListener('click', () => {
      this.patchActiveLine({ fontSizePx: Math.max(16, line.fontSizePx - 2) });
    });

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'qp-slider';
    slider.min = '16';
    slider.max = '46';
    slider.step = '1';
    slider.value = String(line.fontSizePx);
    slider.addEventListener('input', () => {
      const nextPx = Number(slider.value);
      sizeLabel.textContent = `字号 ${nextPx}px`;
      this.patchActiveLine({ fontSizePx: nextPx });
    });

    const incBtn = document.createElement('button');
    incBtn.type = 'button';
    incBtn.className = 'qp-step-btn';
    incBtn.textContent = 'A+';
    incBtn.addEventListener('click', () => {
      this.patchActiveLine({ fontSizePx: Math.min(46, line.fontSizePx + 2) });
    });

    sizeControls.append(decBtn, slider, incBtn);
    sizeRow.append(sizeLabel, sizeControls);
    fontSection.appendChild(sizeRow);

    // Color Swatches Row
    const colorRow = document.createElement('div');
    colorRow.className = 'qp-row';
    const colorLabel = document.createElement('span');
    colorLabel.className = 'qp-label';
    colorLabel.textContent = '文字颜色';

    const swatchWrap = document.createElement('div');
    swatchWrap.className = 'qp-swatches';
    for (const sw of QUICK_SWATCHES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'qp-swatch';
      b.title = sw.label;
      b.style.background = sw.hex;
      b.dataset.active = String(line.color.toUpperCase() === sw.hex);
      b.addEventListener('click', () => this.patchActiveLine({ color: sw.hex }));
      swatchWrap.appendChild(b);
    }

    const colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.className = 'qp-color-input';
    colorInput.value = line.color;
    colorInput.title = '自定义颜色';
    colorInput.addEventListener('input', () => {
      this.patchActiveLine({ color: colorInput.value.toUpperCase() });
    });
    swatchWrap.appendChild(colorInput);

    colorRow.append(colorLabel, swatchWrap);
    fontSection.appendChild(colorRow);

    // Edge Style & Dark Background Row
    const bottomStyleRow = document.createElement('div');
    bottomStyleRow.className = 'qp-row';

    const edgeGroup = document.createElement('div');
    edgeGroup.className = 'qp-mini-segs';
    for (const opt of [
      { value: 'shadow' as TextEdgeStyle, label: '阴影' },
      { value: 'stroke' as TextEdgeStyle, label: '描边' },
      { value: 'none' as TextEdgeStyle, label: '无轮廓' },
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'qp-mini-seg';
      b.dataset.active = String(line.edgeStyle === opt.value);
      b.textContent = opt.label;
      b.addEventListener('click', () => this.patchActiveLine({ edgeStyle: opt.value }));
      edgeGroup.appendChild(b);
    }

    const bgToggleBtn = document.createElement('button');
    bgToggleBtn.type = 'button';
    bgToggleBtn.className = 'qp-mini-seg';
    bgToggleBtn.dataset.active = String(s.background.enabled);
    bgToggleBtn.textContent = '深色底衬';
    bgToggleBtn.addEventListener('click', () => {
      void updateSettings({
        background: {
          ...s.background,
          enabled: !s.background.enabled,
        },
      });
    });

    bottomStyleRow.append(edgeGroup, bgToggleBtn);
    fontSection.appendChild(bottomStyleRow);

    this.panelEl.appendChild(fontSection);
  }

  private createSegmentedRow<T extends string>(
    label: string,
    currentValue: T,
    options: Array<{ value: T; label: string }>,
    onSelect: (val: T) => void,
  ): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'qp-row';

    const labelEl = document.createElement('span');
    labelEl.className = 'qp-label';
    labelEl.textContent = label;

    const group = document.createElement('div');
    group.className = 'qp-seg-group';
    for (const opt of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qp-seg-btn';
      btn.dataset.active = String(currentValue === opt.value);
      btn.textContent = opt.label;
      btn.addEventListener('click', () => onSelect(opt.value));
      group.appendChild(btn);
    }

    row.append(labelEl, group);
    return row;
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private getStyles(): string {
    return `
      :host {
        all: initial;
      }
      .fc-qp {
        position: absolute;
        right: 14px;
        bottom: 62px;
        width: 304px;
        background: rgba(20, 22, 28, 0.94);
        backdrop-filter: blur(12px);
        color: #f3f4f6;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 12px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
        padding: 12px 13px;
        font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif;
        font-size: 12.5px;
        line-height: 1.4;
        pointer-events: auto;
        user-select: none;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .fc-qp[hidden] {
        display: none !important;
      }
      .qp-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding-bottom: 8px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
      }
      .qp-title {
        display: flex;
        align-items: center;
        gap: 7px;
        font-weight: 600;
        font-size: 13.5px;
      }
      .qp-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #ffcc00;
      }
      .qp-header-actions {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .qp-link-btn {
        background: transparent;
        color: #d1d5db;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 6px;
        padding: 3px 7px;
        font-size: 11.5px;
        cursor: pointer;
      }
      .qp-link-btn:hover {
        color: #ffcc00;
        border-color: rgba(255, 204, 0, 0.5);
      }
      .qp-switch {
        position: relative;
        width: 36px;
        height: 20px;
        border-radius: 999px;
        background: #374151;
        border: none;
        cursor: pointer;
        transition: background 140ms;
      }
      .qp-switch[data-on="true"] {
        background: #ffcc00;
      }
      .qp-switch-knob {
        position: absolute;
        top: 2px;
        left: 2.5px;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: #ffffff;
        transition: transform 140ms;
      }
      .qp-switch[data-on="true"] .qp-switch-knob {
        transform: translateX(15px);
        background: #111827;
      }
      .qp-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.07);
        border-radius: 9px;
        padding: 9px 10px;
      }
      .qp-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .qp-label {
        color: #d1d5db;
        font-size: 12px;
        white-space: nowrap;
      }
      .qp-seg-group {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 5px;
        width: 176px;
      }
      .qp-seg-btn, .qp-tab-btn, .qp-mini-seg {
        background: rgba(15, 17, 22, 0.85);
        color: #9ca3af;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 6px;
        padding: 4px 7px;
        font-size: 11.5px;
        cursor: pointer;
      }
      .qp-seg-btn[data-active="true"],
      .qp-tab-btn[data-active="true"],
      .qp-mini-seg[data-active="true"] {
        background: rgba(255, 204, 0, 0.16);
        color: #ffcc00;
        border-color: rgba(255, 204, 0, 0.55);
        font-weight: 600;
      }
      .qp-tabs {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }
      .qp-font-picker {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .qp-font-trigger {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
        background: rgba(15, 17, 22, 0.9);
        color: #f3f4f6;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 6px;
        padding: 5px 9px;
        font-size: 12.5px;
        cursor: pointer;
        text-align: left;
      }
      .qp-font-trigger:hover {
        border-color: rgba(255, 204, 0, 0.5);
      }
      .qp-font-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 225px;
      }
      .qp-font-menu {
        max-height: 156px;
        overflow-y: auto;
        background: #12141a;
        border: 1px solid rgba(255, 204, 0, 0.35);
        border-radius: 7px;
        padding: 4px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .qp-font-opt {
        text-align: left;
        background: transparent;
        color: #e5e7eb;
        border: none;
        border-radius: 5px;
        padding: 5px 8px;
        font-size: 12.5px;
        cursor: pointer;
      }
      .qp-font-opt:hover {
        background: rgba(255, 255, 255, 0.08);
      }
      .qp-font-opt[data-selected="true"] {
        background: rgba(255, 204, 0, 0.18);
        color: #ffcc00;
      }
      .qp-font-load-more {
        text-align: left;
        background: rgba(255, 204, 0, 0.08);
        color: #fde68a;
        border: none;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 4px;
        padding: 6px 8px;
        margin-top: 2px;
        font-size: 11.5px;
        cursor: pointer;
      }
      .qp-size-controls {
        display: flex;
        align-items: center;
        gap: 5px;
        width: 176px;
      }
      .qp-step-btn {
        background: rgba(15, 17, 22, 0.9);
        color: #e5e7eb;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 5px;
        padding: 2px 6px;
        font-size: 11.5px;
        cursor: pointer;
      }
      .qp-step-btn:hover {
        border-color: rgba(255, 204, 0, 0.5);
      }
      .qp-slider {
        flex: 1;
        min-width: 0;
        accent-color: #ffcc00;
        cursor: pointer;
      }
      .qp-swatches {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .qp-swatch {
        width: 18px;
        height: 18px;
        border-radius: 50%;
        border: 1.5px solid rgba(255, 255, 255, 0.35);
        cursor: pointer;
      }
      .qp-swatch[data-active="true"] {
        outline: 2px solid #ffcc00;
        outline-offset: 1.5px;
      }
      .qp-color-input {
        width: 22px;
        height: 20px;
        padding: 0;
        border: none;
        background: transparent;
        cursor: pointer;
      }
      .qp-mini-segs {
        display: flex;
        gap: 4px;
      }
    `;
  }

  private unmountDomOnly(): void {
    this.hostEl?.remove();
    this.hostEl = null;
    this.panelEl = null;
    this.playerEl = null;
  }

  public destroy(): void {
    document.removeEventListener('pointerdown', this.handleDocumentPointerDown, true);
    document.removeEventListener('keydown', this.handleDocumentKeyDown, true);
    this.unsubFonts?.();
    this.unsubFonts = null;
    this.unmountDomOnly();
  }
}
