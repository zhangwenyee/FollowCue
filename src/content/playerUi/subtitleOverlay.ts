import { buildLanguageFontStack } from '../../platform/fontAccess';
import type {
  LineStyleConfig,
  SubtitleCue,
  TrackKind,
  UserSettings,
} from '../../shared/types';

const HOST_ID = 'followcue-subtitle-host';

function buildTextEdgeCss(edgeStyle: LineStyleConfig['edgeStyle']): string {
  switch (edgeStyle) {
    case 'shadow':
      return 'text-shadow: 0 2px 5px rgba(0, 0, 0, 0.95), 0 0 3px rgba(0, 0, 0, 0.95), 0 1px 2px rgba(0, 0, 0, 0.9); -webkit-text-stroke: 0 transparent;';
    case 'stroke':
      return '-webkit-text-stroke: 1.2px rgba(0, 0, 0, 0.95); paint-order: stroke fill; text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85);';
    case 'none':
      return 'text-shadow: none; -webkit-text-stroke: 0 transparent;';
  }
}

function hexToRgba(hex: string, opacity: number): string {
  const clean = hex.replace('#', '').trim();
  const num = Number.parseInt(
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean,
    16,
  );
  if (Number.isNaN(num)) {
    return `rgba(0, 0, 0, ${opacity})`;
  }
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, opacity))})`;
}

function formatMsTimestamp(ms: number): string {
  const totalSec = Math.max(0, ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(3).padStart(6, '0');
  return `${String(mins).padStart(2, '0')}:${secs}`;
}

export class SubtitleOverlay {
  private hostEl: HTMLDivElement | null = null;
  private styleEl: HTMLStyleElement | null = null;
  private rootEl: HTMLDivElement | null = null;
  private topZoneEl: HTMLDivElement | null = null;
  private bottomZoneEl: HTMLDivElement | null = null;
  private topZhEl: HTMLDivElement | null = null;
  private bottomEnEl: HTMLDivElement | null = null;
  private bottomZhEl: HTMLDivElement | null = null;
  private diagEl: HTMLDivElement | null = null;

  private settings: UserSettings;
  private playerEl: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private classObserver: MutationObserver | null = null;
  private scaleFactor = 1;
  private lastRenderedKey = '';

  constructor(initialSettings: UserSettings) {
    this.settings = initialSettings;
  }

  public mount(playerEl: HTMLElement): void {
    if (this.playerEl === playerEl && this.hostEl && playerEl.contains(this.hostEl)) {
      return;
    }
    this.unmount();
    this.playerEl = playerEl;

    const existing = playerEl.querySelector(`#${HOST_ID}`);
    if (existing) existing.remove();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText =
      'position:absolute;inset:0;pointer-events:none;z-index:59;overflow:hidden;';

    const shadow = host.attachShadow({ mode: 'open' });
    const styleEl = document.createElement('style');
    const rootEl = document.createElement('div');
    rootEl.className = 'fc-root';
    rootEl.dataset.hovered = 'false';

    const topZone = document.createElement('div');
    topZone.className = 'fc-zone fc-zone-top';
    topZone.hidden = true;

    const topZh = document.createElement('div');
    topZh.className = 'fc-line fc-line-zh';
    topZone.appendChild(topZh);

    const bottomZone = document.createElement('div');
    bottomZone.className = 'fc-zone fc-zone-bottom';
    bottomZone.hidden = true;

    // Consistent visual order across all videos: Foreign/English above, Chinese below
    const bottomEn = document.createElement('div');
    bottomEn.className = 'fc-line fc-line-en';
    const bottomZh = document.createElement('div');
    bottomZh.className = 'fc-line fc-line-zh';
    bottomZone.append(bottomEn, bottomZh);

    bottomZone.addEventListener('mouseenter', () => {
      this.setHovered(true);
    });
    bottomZone.addEventListener('mouseleave', () => {
      this.setHovered(false);
    });

    const diagEl = document.createElement('div');
    diagEl.className = 'fc-diag';
    diagEl.hidden = true;

    rootEl.append(topZone, bottomZone, diagEl);
    shadow.append(styleEl, rootEl);
    playerEl.appendChild(host);

    this.hostEl = host;
    this.styleEl = styleEl;
    this.rootEl = rootEl;
    this.topZoneEl = topZone;
    this.bottomZoneEl = bottomZone;
    this.topZhEl = topZh;
    this.bottomEnEl = bottomEn;
    this.bottomZhEl = bottomZh;
    this.diagEl = diagEl;
    this.lastRenderedKey = '';

    this.observePlayerMetrics(playerEl);
    this.applyStyles();
    this.updateControlBarOffsets();
  }

  private setHovered(hovered: boolean): void {
    if (!this.rootEl) return;
    this.rootEl.dataset.hovered = hovered ? 'true' : 'false';
  }

  private observePlayerMetrics(playerEl: HTMLElement): void {
    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = entry.contentRect.width || playerEl.clientWidth || 960;
        const nextScale = Math.max(0.68, Math.min(1.85, width / 960));
        if (Math.abs(nextScale - this.scaleFactor) > 0.02) {
          this.scaleFactor = nextScale;
          this.applyStyles();
        }
        this.updateControlBarOffsets();
      }
    });
    this.resizeObserver.observe(playerEl);

    this.classObserver = new MutationObserver(() => {
      this.updateControlBarOffsets();
    });
    this.classObserver.observe(playerEl, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  private updateControlBarOffsets(): void {
    if (!this.playerEl || !this.rootEl) return;
    const isAutohide = this.playerEl.classList.contains('ytp-autohide');
    const isFullscreen =
      Boolean(document.fullscreenElement) ||
      this.playerEl.classList.contains('ytp-fullscreen');

    let bottomPx = isFullscreen ? 40 : 26;
    let topPx = isFullscreen ? 34 : 20;

    if (!isAutohide) {
      const chromeBottom = this.playerEl.querySelector(
        '.ytp-chrome-bottom',
      ) as HTMLElement | null;
      const barHeight = chromeBottom?.offsetHeight || (isFullscreen ? 68 : 54);
      bottomPx = barHeight + (isFullscreen ? 30 : 24);

      if (isFullscreen) {
        const chromeTop = this.playerEl.querySelector(
          '.ytp-chrome-top',
        ) as HTMLElement | null;
        const topBarHeight = chromeTop?.offsetHeight || 56;
        topPx = Math.max(topPx, topBarHeight + 14);
      }
    }

    this.rootEl.style.setProperty('--fc-bottom-offset', `${bottomPx}px`);
    this.rootEl.style.setProperty('--fc-top-offset', `${topPx}px`);
  }

  public updateSettings(nextSettings: UserSettings): void {
    this.settings = nextSettings;
    this.lastRenderedKey = '';
    if (nextSettings.zhVisibility !== 'hover') {
      this.setHovered(false);
    }
    this.applyStyles();
    if (!nextSettings.diagnosticsOverlay && this.diagEl) {
      this.diagEl.hidden = true;
    }
  }

  private applyStyles(): void {
    if (!this.styleEl) return;
    const { enStyle, zhStyle, background, zhVisibility } = this.settings;
    const enPx = Math.max(14, Math.round(enStyle.fontSizePx * this.scaleFactor * 10) / 10);
    const zhPx = Math.max(13, Math.round(zhStyle.fontSizePx * this.scaleFactor * 10) / 10);
    const maxWidthPct = this.scaleFactor < 0.78 ? 92 : 86;
    const isHoverMode = zhVisibility === 'hover';

    const bgRgba = hexToRgba(background.color, background.opacity);
    const zoneBgCss =
      background.enabled && !isHoverMode
        ? `background: ${bgRgba}; padding: 6px 14px; border-radius: 8px; backdrop-filter: blur(2px);`
        : isHoverMode
          ? 'background: transparent; padding: 4px 8px; border-radius: 8px;'
          : 'background: transparent; padding: 0; border-radius: 0;';

    const perLineBgCss =
      background.enabled && isHoverMode
        ? `background: ${bgRgba}; padding: 4px 12px; border-radius: 7px; backdrop-filter: blur(2px);`
        : '';

    this.styleEl.textContent = `
      :host {
        all: initial;
      }
      .fc-root {
        position: absolute;
        inset: 0;
        pointer-events: none;
        user-select: none;
        --fc-bottom-offset: 28px;
        --fc-top-offset: 22px;
      }
      .fc-zone {
        position: absolute;
        left: 50%;
        transform: translateX(-50%);
        max-width: ${maxWidthPct}%;
        width: max-content;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 4px;
        text-align: center;
        transition: bottom 150ms ease-out, top 150ms ease-out, opacity 130ms ease;
        ${zoneBgCss}
      }
      .fc-zone[hidden] {
        display: none !important;
      }
      .fc-zone-bottom {
        bottom: var(--fc-bottom-offset);
        pointer-events: ${isHoverMode ? 'auto' : 'none'};
        cursor: ${isHoverMode ? 'pointer' : 'default'};
      }
      .fc-zone-top {
        top: var(--fc-top-offset);
        pointer-events: none;
      }
      .fc-line {
        max-width: 100%;
        line-height: 1.32;
        letter-spacing: 0.01em;
        white-space: pre-wrap;
        overflow-wrap: break-word;
        word-break: break-word;
        text-wrap: balance;
        transition: opacity 130ms ease;
        ${perLineBgCss}
      }
      .fc-line[hidden] {
        display: none !important;
      }
      .fc-line-en {
        font-family: ${buildLanguageFontStack(enStyle.fontFamily, false)};
        font-size: ${enPx}px;
        color: ${enStyle.color};
        ${buildTextEdgeCss(enStyle.edgeStyle)}
      }
      .fc-line-zh {
        font-family: ${buildLanguageFontStack(zhStyle.fontFamily, true)};
        font-size: ${zhPx}px;
        color: ${zhStyle.color};
        ${buildTextEdgeCss(zhStyle.edgeStyle)}
      }
      /* Learning Mode 2: Hide translation line until bottom subtitle zone is hovered */
      .fc-root[data-zh-mode="hover"][data-hovered="false"] .fc-zone-bottom .fc-line[data-is-translation="true"] {
        opacity: 0 !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }
      .fc-root[data-zh-mode="hover"][data-hovered="true"] .fc-zone-bottom .fc-line[data-is-translation="true"] {
        opacity: 1 !important;
        visibility: visible !important;
      }
      .fc-root[data-zh-mode="hover"][data-hovered="false"] .fc-zone-top[data-is-translation="true"] {
        opacity: 0 !important;
        visibility: hidden !important;
      }
      .fc-root[data-zh-mode="hover"][data-hovered="true"] .fc-zone-top[data-is-translation="true"] {
        opacity: 1 !important;
        visibility: visible !important;
      }
      .fc-diag {
        position: absolute;
        left: 14px;
        top: 14px;
        max-width: 68%;
        background: rgba(15, 17, 22, 0.82);
        color: #e5e7eb;
        border: 1px solid rgba(255, 204, 0, 0.4);
        border-radius: 6px;
        padding: 6px 10px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11.5px;
        line-height: 1.45;
        white-space: pre-wrap;
      }
      .fc-diag[hidden] {
        display: none !important;
      }
    `;
  }

  public renderCue(cue: SubtitleCue | null): void {
    if (
      !this.rootEl ||
      !this.topZoneEl ||
      !this.bottomZoneEl ||
      !this.topZhEl ||
      !this.bottomEnEl ||
      !this.bottomZhEl
    ) {
      return;
    }

    this.rootEl.dataset.zhMode = this.settings.zhVisibility;

    if (!this.settings.enabled || !cue) {
      if (this.lastRenderedKey !== '__EMPTY__') {
        this.topZoneEl.hidden = true;
        this.bottomZoneEl.hidden = true;
        this.topZhEl.textContent = '';
        this.bottomEnEl.textContent = '';
        this.bottomZhEl.textContent = '';
        this.setHovered(false);
        this.lastRenderedKey = '__EMPTY__';
      }
      return;
    }

    const isZhOriginal = cue.direction === 'zh-to-en';
    const rawPrimary = cue.en.trim();
    const rawSecondary =
      cue.zhStatus === 'ready' && cue.zh
        ? cue.zh.trim()
        : this.settings.layoutPreviewPlaceholderZh
          ? isZhOriginal
            ? `[Layout Preview] ${rawPrimary.slice(0, 30)}…`
            : `【双语布局预览】${rawPrimary.slice(0, 30)}…`
          : '';

    // Always place Foreign/English text in `foreignLineText` (top of bottom-stack / bottom of split-learning)
    // and Chinese text in `chineseLineText` (bottom of bottom-stack / top of split-learning)!
    const foreignLineText = isZhOriginal ? rawSecondary : rawPrimary;
    const chineseLineText = isZhOriginal ? rawPrimary : rawSecondary;

    const key = `${this.settings.layout}|${this.settings.zhVisibility}|${cue.direction ?? 'to-zh'}|${cue.id}|${foreignLineText}|${chineseLineText}`;
    if (key === this.lastRenderedKey) {
      return;
    }
    this.lastRenderedKey = key;

    // Mark whichever line is the translated output so Learning Mode 2 (hover-to-reveal) hides the translation
    this.bottomEnEl.dataset.isTranslation = String(isZhOriginal);
    this.bottomZhEl.dataset.isTranslation = String(!isZhOriginal);
    this.topZoneEl.dataset.isTranslation = String(!isZhOriginal);

    if (this.settings.layout === 'split-learning') {
      // Chinese centered at top; Foreign/English centered at bottom
      if (chineseLineText) {
        this.topZhEl.textContent = chineseLineText;
        this.topZhEl.hidden = false;
        this.topZoneEl.hidden = false;
      } else {
        this.topZhEl.textContent = '';
        this.topZoneEl.hidden = true;
      }

      if (foreignLineText) {
        this.bottomEnEl.textContent = foreignLineText;
        this.bottomEnEl.hidden = false;
        this.bottomZhEl.textContent = '';
        this.bottomZhEl.hidden = true;
        this.bottomZoneEl.hidden = false;
      } else {
        this.bottomZoneEl.hidden = true;
      }
    } else {
      // Default bottom-stack: Foreign/English ALWAYS on top, Chinese ALWAYS below
      this.topZhEl.textContent = '';
      this.topZoneEl.hidden = true;

      if (!foreignLineText && !chineseLineText) {
        this.bottomZoneEl.hidden = true;
        return;
      }

      this.bottomEnEl.textContent = foreignLineText;
      this.bottomEnEl.hidden = !foreignLineText;

      this.bottomZhEl.textContent = chineseLineText;
      this.bottomZhEl.hidden = !chineseLineText;

      this.bottomZoneEl.hidden = false;
    }
  }

  public renderDiagnostics(
    nowMs: number,
    cue: SubtitleCue | null,
    trackKind: TrackKind | null,
  ): void {
    if (!this.diagEl) return;
    if (!this.settings.enabled || !this.settings.diagnosticsOverlay) {
      this.diagEl.hidden = true;
      return;
    }

    this.diagEl.hidden = false;
    const timeLabel = `t = ${formatMsTimestamp(nowMs)} (${Math.round(nowMs)} ms) | 轨道: ${trackKind ?? 'none'}`;
    if (!cue) {
      this.diagEl.textContent = `${timeLabel}\n状态: [清屏空档 / 无激活字幕]`;
      return;
    }

    const tailDiff = cue.rawEndMs - cue.endMs;
    const diffNote =
      tailDiff > 0 ? ` (较原轨 rawEnd 提前 ${tailDiff}ms 清屏)` : '';
    this.diagEl.textContent =
      `${timeLabel} | 方向: ${cue.direction ?? 'to-zh'}\n` +
      `字幕 #${cue.index + 1} [tokens ${cue.startId}..${cue.endId}] | ${cue.startMs}ms → ${cue.endMs}ms${diffNote}\n` +
      `精度: start=${cue.precisionStart}, end=${cue.precisionEnd}, src=${cue.source}`;
  }

  public clear(): void {
    this.renderCue(null);
    if (this.diagEl) {
      this.diagEl.hidden = true;
    }
  }

  public unmount(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.classObserver?.disconnect();
    this.classObserver = null;
    this.hostEl?.remove();
    this.hostEl = null;
    this.styleEl = null;
    this.rootEl = null;
    this.playerEl = null;
    this.lastRenderedKey = '';
  }
}
