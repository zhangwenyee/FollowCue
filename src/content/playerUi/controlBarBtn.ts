const BUTTON_ID = 'followcue-player-toggle-btn';

export interface ControlBarButtonHandlers {
  onClickMain: () => void;
  onAltQuickToggle: () => void;
}

export class ControlBarButton {
  private btnEl: HTMLButtonElement | null = null;
  private handlers: ControlBarButtonHandlers;
  private enabled = true;
  private panelOpen = false;

  constructor(handlers: ControlBarButtonHandlers) {
    this.handlers = handlers;
  }

  public mount(playerEl: HTMLElement): void {
    const rightControls = playerEl.querySelector('.ytp-right-controls');
    if (!rightControls) return;

    const existing = rightControls.querySelector(`#${BUTTON_ID}`) as HTMLButtonElement | null;
    if (existing) {
      this.btnEl = existing;
      this.syncVisualState();
      return;
    }

    const btn = document.createElement('button');
    btn.id = BUTTON_ID;
    btn.type = 'button';
    btn.className = 'ytp-button';
    btn.style.cssText =
      'display:inline-flex;align-items:center;justify-content:center;vertical-align:top;position:relative;';

    btn.innerHTML = `
      <svg viewBox="0 0 36 36" width="100%" height="100%" aria-hidden="true">
        <rect x="6" y="8" width="24" height="20" rx="3.5" fill="none" stroke="currentColor" stroke-width="2.1"/>
        <rect class="fc-icon-line-en" x="10" y="13.2" width="16" height="2.6" rx="1.2" fill="currentColor"/>
        <rect class="fc-icon-line-zh" x="12" y="19.5" width="12" height="2.6" rx="1.2" fill="currentColor"/>
        <circle class="fc-icon-dot" cx="27.5" cy="9.5" r="3.2" fill="#FFCC00" stroke="#111" stroke-width="1"/>
      </svg>
    `;

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.altKey) {
        this.handlers.onAltQuickToggle();
      } else {
        this.handlers.onClickMain();
      }
    });

    const nativeSubBtn = rightControls.querySelector('.ytp-subtitles-button');
    if (nativeSubBtn && nativeSubBtn.parentNode === rightControls) {
      rightControls.insertBefore(btn, nativeSubBtn);
    } else {
      rightControls.prepend(btn);
    }

    this.btnEl = btn;
    this.syncVisualState();
  }

  public getElement(): HTMLElement | null {
    return this.btnEl;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.syncVisualState();
  }

  public setPanelOpen(open: boolean): void {
    this.panelOpen = open;
    this.syncVisualState();
  }

  private syncVisualState(): void {
    if (!this.btnEl) return;
    const stateDesc = this.enabled ? '已开启' : '已关闭';
    const title = `随声字幕（${stateDesc}）：点击展开快捷字体与模式设置（Option+点击快速开关）`;
    this.btnEl.title = title;
    this.btnEl.setAttribute('aria-label', title);
    this.btnEl.setAttribute('aria-expanded', String(this.panelOpen));
    this.btnEl.style.color = this.enabled ? '#FFCC00' : 'rgba(255, 255, 255, 0.82)';

    const dot = this.btnEl.querySelector('.fc-icon-dot') as SVGElement | null;
    if (dot) {
      dot.style.display = this.enabled ? 'block' : 'none';
    }
  }

  public unmount(): void {
    this.btnEl?.remove();
    this.btnEl = null;
  }
}
