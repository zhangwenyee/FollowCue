import type { SubtitleCue } from '../shared/types';
import type { TvDisplayMode, TvFontScale } from './tvStorage';

const TV_FONT_STYLE_ID = 'followcue-tv-font-style';
const TV_TOP_BOX_ID = 'followcue-tv-top-box';
const TV_BOTTOM_BOX_ID = 'followcue-tv-bottom-box';
const TV_STATUS_ID = 'followcue-tv-status-pill';
const SMILEY_FONT_CDN =
  'https://cdn.jsdelivr.net/gh/zhangwenyee/FollowCue@feat/apple-tv/public/fonts/SmileySans-Oblique.woff2';

const FONT_SIZE_BY_SCALE: Record<TvFontScale, { en: number; zh: number }> = {
  normal: { en: 38, zh: 42 },
  large: { en: 44, zh: 48 },
  xlarge: { en: 50, zh: 56 },
};

const LINE_BASE_CSS =
  "font-family:'FollowCueSmiley',-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;" +
  'color:#FFCC00;font-weight:700;line-height:1.28;letter-spacing:0.3px;' +
  'text-shadow:0 2px 6px rgba(0,0,0,0.96),0 0 3px rgba(0,0,0,0.96),' +
  '-1px -1px 0 rgba(0,0,0,0.85),1px -1px 0 rgba(0,0,0,0.85),' +
  '-1px 1px 0 rgba(0,0,0,0.85),1px 1px 0 rgba(0,0,0,0.85);';

interface PendingStatus {
  message: string;
  tone: 'info' | 'warning' | 'error';
  autoHideMs?: number;
}

/**
 * 10-foot Apple TV subtitle overlay mounted directly into document.body with explicit
 * inline styles (zero innerHTML, zero nested fixed containers, Cobalt CSS safe).
 */
export class TvSubtitleOverlay {
  private topBoxEl: HTMLDivElement | null = null;
  private bottomBoxEl: HTMLDivElement | null = null;
  private enLineEl: HTMLDivElement | null = null;
  private zhLineEl: HTMLDivElement | null = null;
  private statusEl: HTMLDivElement | null = null;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingStatus: PendingStatus | null = null;
  private currentStatus: PendingStatus | null = null;

  private displayMode: TvDisplayMode = 'bilingual';
  private fontScale: TvFontScale = 'normal';
  private lastEn = '';
  private lastZh = '';

  constructor(displayMode: TvDisplayMode, fontScale: TvFontScale) {
    this.displayMode = displayMode;
    this.fontScale = fontScale;
    this.ensureReady();
  }

  public ensureReady(): boolean {
    const mounted = this.ensureMounted();
    if (mounted && this.pendingStatus) {
      const pending = this.pendingStatus;
      this.pendingStatus = null;
      this.showStatus(pending.message, pending.tone, pending.autoHideMs);
    }
    return mounted;
  }

  public applyStyleConfig(displayMode: TvDisplayMode, fontScale: TvFontScale): void {
    const modeChanged = this.displayMode !== displayMode;
    this.displayMode = displayMode;
    this.fontScale = fontScale;
    this.ensureReady();
    this.syncLayoutDom(modeChanged);
    this.applyTypography();
    this.refreshVisibility();
  }

  public renderCue(cue: SubtitleCue | null): void {
    this.ensureReady();
    const nextEn = cue?.en?.trim() ?? '';
    const nextZh =
      this.displayMode !== 'source-only' && cue?.zhStatus === 'ready'
        ? (cue.zh?.trim() ?? '')
        : '';

    if (nextEn === this.lastEn && nextZh === this.lastZh) {
      return;
    }

    this.lastEn = nextEn;
    this.lastZh = nextZh;

    if (this.enLineEl) this.enLineEl.textContent = nextEn;
    if (this.zhLineEl) this.zhLineEl.textContent = nextZh;
    this.refreshVisibility();
  }

  public clearCue(): void {
    this.renderCue(null);
  }

  public showStatus(
    message: string,
    tone: 'info' | 'warning' | 'error' = 'info',
    autoHideMs?: number,
  ): void {
    this.currentStatus = message ? { message, tone, autoHideMs } : null;
    if (!this.ensureMounted() || !this.statusEl) {
      this.pendingStatus = { message, tone, autoHideMs };
      return;
    }
    this.pendingStatus = null;

    if (this.statusTimer) {
      clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }

    this.applyStatusVisual(message, tone);

    if (autoHideMs && autoHideMs > 0) {
      this.statusTimer = setTimeout(() => {
        this.currentStatus = null;
        if (this.statusEl) {
          this.statusEl.style.display = 'none';
        }
      }, autoHideMs);
    }
  }

  private applyStatusVisual(
    message: string,
    tone: 'info' | 'warning' | 'error',
  ): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = message;
    if (tone === 'warning') {
      this.statusEl.style.borderColor = '#FFCC00';
      this.statusEl.style.color = '#FFCC00';
    } else if (tone === 'error') {
      this.statusEl.style.borderColor = '#F87171';
      this.statusEl.style.color = '#FECACA';
    } else {
      this.statusEl.style.borderColor = '#FACC15';
      this.statusEl.style.color = '#F3F4F6';
    }
    this.statusEl.style.display = message ? 'block' : 'none';
  }

  public destroy(): void {
    if (this.statusTimer) {
      clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }
    for (const el of [this.topBoxEl, this.bottomBoxEl, this.statusEl]) {
      if (el?.parentNode) el.parentNode.removeChild(el);
    }
    const styleEl = document.getElementById(TV_FONT_STYLE_ID);
    if (styleEl?.parentNode) styleEl.parentNode.removeChild(styleEl);

    this.topBoxEl = null;
    this.bottomBoxEl = null;
    this.enLineEl = null;
    this.zhLineEl = null;
    this.statusEl = null;
  }

  private ensureMounted(): boolean {
    if (typeof document === 'undefined') return false;
    const body = document.body;
    if (!body) return false;

    if (!document.getElementById(TV_FONT_STYLE_ID)) {
      const style = document.createElement('style');
      style.id = TV_FONT_STYLE_ID;
      style.textContent =
        "@font-face{font-family:'FollowCueSmiley';src:url('" +
        SMILEY_FONT_CDN +
        "') format('woff2');font-weight:normal;font-style:normal;font-display:swap;}";
      (document.head || body).appendChild(style);
    }

    if (!this.topBoxEl || !document.getElementById(TV_TOP_BOX_ID)) {
      const topBox = document.createElement('div');
      topBox.id = TV_TOP_BOX_ID;
      topBox.style.cssText =
        'position:fixed;left:8%;right:8%;top:44px;text-align:center;pointer-events:none;z-index:2147483647;display:none;';
      body.appendChild(topBox);
      this.topBoxEl = topBox;
    } else if (this.topBoxEl.parentNode !== body) {
      body.appendChild(this.topBoxEl);
    }

    if (!this.bottomBoxEl || !document.getElementById(TV_BOTTOM_BOX_ID)) {
      const bottomBox = document.createElement('div');
      bottomBox.id = TV_BOTTOM_BOX_ID;
      bottomBox.style.cssText =
        'position:fixed;left:8%;right:8%;bottom:52px;text-align:center;pointer-events:none;z-index:2147483647;display:none;';
      body.appendChild(bottomBox);
      this.bottomBoxEl = bottomBox;
    } else if (this.bottomBoxEl.parentNode !== body) {
      body.appendChild(this.bottomBoxEl);
    }

    let statusRemounted = false;
    if (!this.statusEl || !document.getElementById(TV_STATUS_ID)) {
      const status = document.createElement('div');
      status.id = TV_STATUS_ID;
      status.style.cssText =
        'position:fixed;top:28px;left:120px;padding:10px 18px;border-radius:10px;background-color:#101622;border:2px solid #FFCC00;color:#FFCC00;font-family:sans-serif;font-size:22px;font-weight:700;line-height:1.35;z-index:2147483647;pointer-events:none;display:none;';
      body.appendChild(status);
      this.statusEl = status;
      statusRemounted = true;
    } else if (this.statusEl.parentNode !== body) {
      body.appendChild(this.statusEl);
      statusRemounted = true;
    }

    if (statusRemounted && this.currentStatus && !this.pendingStatus) {
      this.applyStatusVisual(this.currentStatus.message, this.currentStatus.tone);
    }

    if (!this.enLineEl) {
      const enLine = document.createElement('div');
      enLine.style.cssText = LINE_BASE_CSS + 'margin-bottom:6px;';
      this.enLineEl = enLine;
    }
    if (!this.zhLineEl) {
      const zhLine = document.createElement('div');
      zhLine.style.cssText = LINE_BASE_CSS;
      this.zhLineEl = zhLine;
    }

    this.syncLayoutDom(false);
    this.applyTypography();
    this.refreshVisibility();
    return true;
  }

  private syncLayoutDom(forceReparent: boolean): void {
    if (!this.topBoxEl || !this.bottomBoxEl || !this.enLineEl || !this.zhLineEl) {
      return;
    }
    if (!forceReparent && this.enLineEl.parentNode) return;

    if (this.displayMode === 'split') {
      this.topBoxEl.appendChild(this.zhLineEl);
      this.bottomBoxEl.appendChild(this.enLineEl);
    } else {
      this.bottomBoxEl.appendChild(this.enLineEl);
      this.bottomBoxEl.appendChild(this.zhLineEl);
    }
  }

  private applyTypography(): void {
    const sizes = FONT_SIZE_BY_SCALE[this.fontScale];
    if (this.enLineEl) {
      this.enLineEl.style.fontSize = `${sizes.en}px`;
    }
    if (this.zhLineEl) {
      this.zhLineEl.style.fontSize = `${sizes.zh}px`;
    }
  }

  private refreshVisibility(): void {
    if (!this.topBoxEl || !this.bottomBoxEl || !this.enLineEl || !this.zhLineEl) {
      return;
    }
    const showEn = Boolean(this.lastEn);
    const showZh = this.displayMode !== 'source-only' && Boolean(this.lastZh);

    this.enLineEl.style.display = showEn ? 'block' : 'none';
    this.zhLineEl.style.display = showZh ? 'block' : 'none';

    if (this.displayMode === 'split') {
      this.topBoxEl.style.display = showZh ? 'block' : 'none';
      this.bottomBoxEl.style.display = showEn ? 'block' : 'none';
    } else {
      this.topBoxEl.style.display = 'none';
      this.bottomBoxEl.style.display = showEn || showZh ? 'block' : 'none';
    }
  }
}
