const BADGE_ID = 'followcue-status-badge';

export type BadgeTone = 'info' | 'warning' | 'error';

export class StatusBadge {
  private el: HTMLDivElement | null = null;
  private hideTimer: number | null = null;
  private currentClickHandler: (() => void) | null = null;

  public mount(playerEl: HTMLElement): void {
    const existing = playerEl.querySelector(`#${BADGE_ID}`) as HTMLDivElement | null;
    if (existing) {
      this.el = existing;
      return;
    }

    const badge = document.createElement('div');
    badge.id = BADGE_ID;
    badge.hidden = true;
    badge.style.cssText = [
      'position:absolute',
      'top:16px',
      'right:16px',
      'z-index:60',
      'max-width:360px',
      'padding:6px 13px',
      'border-radius:999px',
      'font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif',
      'font-size:12.5px',
      'line-height:1.35',
      'color:#f9fafb',
      'background:rgba(20,22,28,0.88)',
      'border:1px solid rgba(255,255,255,0.16)',
      'box-shadow:0 4px 12px rgba(0,0,0,0.35)',
      'backdrop-filter:blur(4px)',
      'pointer-events:none',
      'transition:opacity 180ms ease',
    ].join(';');

    badge.addEventListener('click', (e) => {
      if (this.currentClickHandler) {
        e.preventDefault();
        e.stopPropagation();
        this.currentClickHandler();
      }
    });

    playerEl.appendChild(badge);
    this.el = badge;
  }

  public show(
    text: string,
    tone: BadgeTone = 'info',
    autoHideMs?: number,
    onClick?: () => void,
  ): void {
    if (!this.el) return;
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }

    const borderColors: Record<BadgeTone, string> = {
      info: 'rgba(255, 204, 0, 0.5)',
      warning: 'rgba(251, 191, 36, 0.78)',
      error: 'rgba(248, 113, 113, 0.85)',
    };

    this.currentClickHandler = onClick ?? null;
    this.el.textContent = `随声字幕 · ${text}`;
    this.el.style.borderColor = borderColors[tone];
    this.el.style.pointerEvents = onClick ? 'auto' : 'none';
    this.el.style.cursor = onClick ? 'pointer' : 'default';
    this.el.hidden = false;

    if (autoHideMs && autoHideMs > 0) {
      this.hideTimer = window.setTimeout(() => {
        this.hide();
      }, autoHideMs);
    }
  }

  public hide(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    this.currentClickHandler = null;
    if (this.el) {
      this.el.hidden = true;
      this.el.style.pointerEvents = 'none';
    }
  }

  public unmount(): void {
    this.hide();
    this.el?.remove();
    this.el = null;
  }
}
