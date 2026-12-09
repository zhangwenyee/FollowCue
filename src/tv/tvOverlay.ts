import type { SubtitleCue } from '../shared/types';
import type { TvDisplayMode, TvFontScale } from './tvStorage';

const TV_STYLE_ID = 'followcue-tv-overlay-style';
const TV_ROOT_ID = 'followcue-tv-overlay-root';
const SMILEY_FONT_CDN =
  'https://cdn.jsdelivr.net/gh/zhangwenyee/FollowCue@feat/apple-tv/public/fonts/SmileySans-Oblique.woff2';

const FONT_SIZE_BY_SCALE: Record<TvFontScale, { en: number; zh: number }> = {
  normal: { en: 38, zh: 42 },
  large: { en: 44, zh: 48 },
  xlarge: { en: 50, zh: 56 },
};

interface PendingStatus {
  message: string;
  tone: 'info' | 'warning' | 'error';
  autoHideMs?: number;
}

/**
 * 10-foot Apple TV subtitle overlay using pure createElement/textContent (zero innerHTML)
 * and FollowCue's signature #FFCC00 Smiley Sans visual style.
 */
export class TvSubtitleOverlay {
  private rootEl: HTMLDivElement | null = null;
  private topBoxEl: HTMLDivElement | null = null;
  private bottomBoxEl: HTMLDivElement | null = null;
  private enLineEl: HTMLDivElement | null = null;
  private zhLineEl: HTMLDivElement | null = null;
  private statusEl: HTMLDivElement | null = null;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingStatus: PendingStatus | null = null;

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
    if (!this.ensureMounted() || !this.statusEl) {
      this.pendingStatus = { message, tone, autoHideMs };
      return;
    }
    this.pendingStatus = null;

    if (this.statusTimer) {
      clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }

    this.statusEl.textContent = message;
    this.statusEl.setAttribute('data-tone', tone);
    this.statusEl.style.display = message ? 'block' : 'none';

    if (autoHideMs && autoHideMs > 0) {
      this.statusTimer = setTimeout(() => {
        if (this.statusEl) {
          this.statusEl.style.display = 'none';
        }
      }, autoHideMs);
    }
  }

  public destroy(): void {
    if (this.statusTimer) {
      clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }
    if (this.rootEl?.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
    const styleEl = document.getElementById(TV_STYLE_ID);
    if (styleEl?.parentNode) {
      styleEl.parentNode.removeChild(styleEl);
    }
    this.rootEl = null;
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

    if (!document.getElementById(TV_STYLE_ID)) {
      const style = document.createElement('style');
      style.id = TV_STYLE_ID;
      style.textContent = `
@font-face {
  font-family: 'FollowCueSmiley';
  src: url('${SMILEY_FONT_CDN}') format('woff2');
  font-weight: normal;
  font-style: normal;
  font-display: swap;
}
#${TV_ROOT_ID} {
  position: fixed;
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 2147483640;
}
#${TV_ROOT_ID} .fc-tv-box {
  position: fixed;
  left: 8%;
  right: 8%;
  text-align: center;
  pointer-events: none;
  display: none;
}
#${TV_ROOT_ID} .fc-tv-box-top {
  top: 44px;
}
#${TV_ROOT_ID} .fc-tv-box-bottom {
  bottom: 52px;
}
#${TV_ROOT_ID} .fc-tv-line {
  font-family: 'FollowCueSmiley', -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif;
  color: #FFCC00;
  font-weight: 700;
  line-height: 1.28;
  letter-spacing: 0.3px;
  text-shadow:
    0 2px 6px rgba(0, 0, 0, 0.96),
    0 0 3px rgba(0, 0, 0, 0.96),
    -1px -1px 0 rgba(0, 0, 0, 0.85),
    1px -1px 0 rgba(0, 0, 0, 0.85),
    -1px 1px 0 rgba(0, 0, 0, 0.85),
    1px 1px 0 rgba(0, 0, 0, 0.85);
}
#${TV_ROOT_ID} .fc-tv-en {
  margin-bottom: 6px;
}
#${TV_ROOT_ID} .fc-tv-status {
  position: fixed;
  top: 32px;
  right: 40px;
  max-width: 660px;
  padding: 10px 18px;
  border-radius: 10px;
  background: rgba(15, 20, 30, 0.84);
  border: 1px solid rgba(255, 204, 0, 0.5);
  color: #F3F4F6;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif;
  font-size: 20px;
  line-height: 1.35;
  display: none;
}
#${TV_ROOT_ID} .fc-tv-status[data-tone="warning"] {
  border-color: rgba(251, 191, 36, 0.85);
  color: #FDE68A;
}
#${TV_ROOT_ID} .fc-tv-status[data-tone="error"] {
  border-color: rgba(248, 113, 113, 0.85);
  color: #FECACA;
}
`;
      (document.head || body).appendChild(style);
    }

    if (this.rootEl && this.rootEl.parentNode !== body) {
      body.appendChild(this.rootEl);
    }

    if (!this.rootEl || !document.getElementById(TV_ROOT_ID)) {
      const root = document.createElement('div');
      root.id = TV_ROOT_ID;

      const topBox = document.createElement('div');
      topBox.className = 'fc-tv-box fc-tv-box-top';

      const bottomBox = document.createElement('div');
      bottomBox.className = 'fc-tv-box fc-tv-box-bottom';

      const enLine = document.createElement('div');
      enLine.className = 'fc-tv-line fc-tv-en';

      const zhLine = document.createElement('div');
      zhLine.className = 'fc-tv-line fc-tv-zh';

      const status = document.createElement('div');
      status.className = 'fc-tv-status';

      root.appendChild(topBox);
      root.appendChild(bottomBox);
      root.appendChild(status);
      body.appendChild(root);

      this.rootEl = root;
      this.topBoxEl = topBox;
      this.bottomBoxEl = bottomBox;
      this.enLineEl = enLine;
      this.zhLineEl = zhLine;
      this.statusEl = status;

      this.syncLayoutDom(true);
      this.applyTypography();
      this.refreshVisibility();
    }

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
