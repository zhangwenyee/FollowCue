import type { SubtitleCue } from '../shared/types';
import { getTvUiScale, tvPx } from './tvScale';
import { clampTvFontSize, type TvDisplayMode } from './tvStorage';

const TV_TOP_BOX_ID = 'followcue-tv-top-box';
const TV_BOTTOM_BOX_ID = 'followcue-tv-bottom-box';
const TV_STATUS_ID = 'followcue-tv-status-pill';

function buildLineBaseCss(scale: number): string {
  const s2 = tvPx(2, scale);
  const s6 = tvPx(6, scale);
  const s3 = tvPx(3, scale);
  const s1 = tvPx(1, scale);
  return (
    'font-family:followcuesmiley,"FollowCueSmiley","Smiley Sans","PingFang SC",sans-serif;' +
    'color:#FFCC00;font-weight:400;font-style:normal;line-height:1.28;letter-spacing:0.4px;' +
    `text-shadow:0 ${s2} ${s6} rgba(0,0,0,0.96),0 0 ${s3} rgba(0,0,0,0.96),` +
    `-${s1} -${s1} 0 rgba(0,0,0,0.85),${s1} -${s1} 0 rgba(0,0,0,0.85),` +
    `-${s1} ${s1} 0 rgba(0,0,0,0.85),${s1} ${s1} 0 rgba(0,0,0,0.85);`
  );
}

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
  private enFontSize = 44;
  private zhFontSize = 40;
  private lastUiScale = 0;
  private lastEn = '';
  private lastZh = '';

  constructor(displayMode: TvDisplayMode, enFontSize = 44, zhFontSize = 40) {
    this.displayMode = displayMode;
    this.enFontSize = clampTvFontSize(enFontSize, 44);
    this.zhFontSize = clampTvFontSize(zhFontSize, 40);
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

  public applyStyleConfig(
    displayMode: TvDisplayMode,
    enFontSize: number,
    zhFontSize: number,
  ): void {
    const modeChanged = this.displayMode !== displayMode;
    this.displayMode = displayMode;
    this.enFontSize = clampTvFontSize(enFontSize, 44);
    this.zhFontSize = clampTvFontSize(zhFontSize, 40);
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

  public checkFontRuleCount(): number {
    return 0;
  }

  public destroy(): void {
    if (this.statusTimer) {
      clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }
    for (const el of [this.topBoxEl, this.bottomBoxEl, this.statusEl]) {
      if (el?.parentNode) el.parentNode.removeChild(el);
    }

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
    const s = getTvUiScale();
    const scaleChanged = s !== this.lastUiScale;

    if (!document.getElementById('followcue-tv-font-probe-style')) {
      const pStyle = document.createElement('style');
      pStyle.id = 'followcue-tv-font-probe-style';
      pStyle.textContent =
        '@font-face{font-family:fc-loc-norm;src:local("Smiley Sans Oblique"),local("SmileySans-Oblique");font-weight:normal;font-style:normal;}' +
        '@font-face{font-family:fc-loc-ital;src:local("Smiley Sans Oblique"),local("SmileySans-Oblique");font-weight:normal;font-style:italic;}' +
        '@font-face{font-family:fc-rem-ital;src:url("https://cdn.jsdelivr.net/gh/zhangwenyee/FollowCue@feat/apple-tv/public/fonts/SmileySans-Oblique.woff2");font-weight:normal;font-style:italic;}';
      (document.head || body).appendChild(pStyle);
    }

    if (!document.getElementById('followcue-tv-font-probe')) {
      const box = document.createElement('div');
      box.id = 'followcue-tv-font-probe';
      box.style.cssText =
        'position:fixed;top:160px;left:120px;z-index:2147483647;background-color:#101622;border:4px solid #FFCC00;padding:24px 32px;color:#FFCC00;font-size:56px;line-height:1.35;pointer-events:none;';
      const samples = [
        ['1. cursive: Hello 得意黑', 'font-family:cursive;font-style:normal;'],
        ['2. xml-norm: Hello 得意黑', 'font-family:followcuesmiley;font-style:normal;'],
        ['3. xml-ital: Hello 得意黑', 'font-family:followcuesmiley;font-style:italic;'],
        ['4. loc-norm: Hello 得意黑', 'font-family:fc-loc-norm;font-style:normal;'],
        ['5. loc-ital: Hello 得意黑', 'font-family:fc-loc-ital;font-style:italic;'],
        ['6. rem-ital: Hello 得意黑', 'font-family:fc-rem-ital;font-style:italic;'],
      ];
      for (const [label, css] of samples) {
        const line = document.createElement('div');
        line.style.cssText = css;
        line.textContent = label;
        box.appendChild(line);
      }
      body.appendChild(box);
    }

    if (!this.topBoxEl || !document.getElementById(TV_TOP_BOX_ID)) {
      const topBox = document.createElement('div');
      topBox.id = TV_TOP_BOX_ID;
      topBox.style.cssText =
        `position:fixed;left:8%;right:8%;top:${tvPx(48, s)};text-align:center;pointer-events:none;z-index:2147483647;display:none;`;
      body.appendChild(topBox);
      this.topBoxEl = topBox;
    } else {
      if (this.topBoxEl.parentNode !== body) body.appendChild(this.topBoxEl);
      if (scaleChanged) this.topBoxEl.style.top = tvPx(48, s);
    }

    if (!this.bottomBoxEl || !document.getElementById(TV_BOTTOM_BOX_ID)) {
      const bottomBox = document.createElement('div');
      bottomBox.id = TV_BOTTOM_BOX_ID;
      bottomBox.style.cssText =
        `position:fixed;left:8%;right:8%;bottom:${tvPx(56, s)};text-align:center;pointer-events:none;z-index:2147483647;display:none;`;
      body.appendChild(bottomBox);
      this.bottomBoxEl = bottomBox;
    } else {
      if (this.bottomBoxEl.parentNode !== body) body.appendChild(this.bottomBoxEl);
      if (scaleChanged) this.bottomBoxEl.style.bottom = tvPx(56, s);
    }

    let statusRemounted = false;
    if (!this.statusEl || !document.getElementById(TV_STATUS_ID)) {
      const status = document.createElement('div');
      status.id = TV_STATUS_ID;
      status.style.cssText =
        `position:fixed;top:${tvPx(32, s)};left:${tvPx(130, s)};padding:${tvPx(12, s)} ${tvPx(22, s)};border-radius:${tvPx(12, s)};background-color:#101622;border:${tvPx(2, s)} solid #FFCC00;color:#FFCC00;font-family:sans-serif;font-size:${tvPx(24, s)};font-weight:700;line-height:1.35;z-index:2147483647;pointer-events:none;display:none;`;
      body.appendChild(status);
      this.statusEl = status;
      statusRemounted = true;
    } else {
      if (this.statusEl.parentNode !== body) {
        body.appendChild(this.statusEl);
        statusRemounted = true;
      }
      if (scaleChanged) {
        this.statusEl.style.top = tvPx(32, s);
        this.statusEl.style.left = tvPx(130, s);
        this.statusEl.style.padding = `${tvPx(12, s)} ${tvPx(22, s)}`;
        this.statusEl.style.borderRadius = tvPx(12, s);
        this.statusEl.style.borderWidth = tvPx(2, s);
        this.statusEl.style.fontSize = tvPx(24, s);
      }
    }

    if (statusRemounted && this.currentStatus && !this.pendingStatus) {
      this.applyStatusVisual(this.currentStatus.message, this.currentStatus.tone);
    }

    if (!this.enLineEl) {
      const enLine = document.createElement('div');
      enLine.style.cssText = buildLineBaseCss(s) + `margin-bottom:${tvPx(8, s)};`;
      this.enLineEl = enLine;
    } else if (scaleChanged) {
      const disp = this.enLineEl.style.display;
      this.enLineEl.style.cssText = buildLineBaseCss(s) + `margin-bottom:${tvPx(8, s)};`;
      if (disp) this.enLineEl.style.display = disp;
    }

    if (!this.zhLineEl) {
      const zhLine = document.createElement('div');
      zhLine.style.cssText = buildLineBaseCss(s);
      this.zhLineEl = zhLine;
    } else if (scaleChanged) {
      const disp = this.zhLineEl.style.display;
      this.zhLineEl.style.cssText = buildLineBaseCss(s);
      if (disp) this.zhLineEl.style.display = disp;
    }

    this.lastUiScale = s;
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
    const s = getTvUiScale();
    if (this.enLineEl) {
      this.enLineEl.style.fontSize = tvPx(this.enFontSize, s);
    }
    if (this.zhLineEl) {
      this.zhLineEl.style.fontSize = tvPx(this.zhFontSize, s);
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
