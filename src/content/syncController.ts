import { findActiveCue } from '../core/timeline/cueLookup';
import type { SubtitleCue } from '../shared/types';

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export interface SyncTickHandler {
  onFrame: (nowMs: number, activeCue: SubtitleCue | null) => void;
  onSeek?: (nowMs: number) => void;
}

/**
 * Drives frame-accurate subtitle appearance & clearing strictly from video.currentTime.
 * Combines requestVideoFrameCallback + requestAnimationFrame while playing, and
 * reacts synchronously to seek/pause/ratechange/fullscreen events.
 */
export class TimelineSyncController {
  private videoEl: VideoWithFrameCallback | null = null;
  private cues: SubtitleCue[] = [];
  private handler: SyncTickHandler;
  private rafId: number | null = null;
  private vfcId: number | null = null;
  private isLoopActive = false;

  private readonly boundImmediateTick = () => {
    this.evaluateNow();
  };

  private readonly boundSeekTick = () => {
    this.evaluateNow();
    if (this.videoEl) {
      this.handler.onSeek?.(this.videoEl.currentTime * 1000);
    }
  };

  private readonly boundPlayStateChange = () => {
    this.evaluateNow();
    this.updateLoopState();
  };

  constructor(handler: SyncTickHandler) {
    this.handler = handler;
    document.addEventListener('fullscreenchange', this.boundImmediateTick);
  }

  public attachVideo(videoEl: HTMLVideoElement | null): void {
    if (this.videoEl === videoEl) {
      return;
    }
    this.detachVideo();
    if (!videoEl) return;

    this.videoEl = videoEl as VideoWithFrameCallback;
    const events: Array<keyof HTMLMediaElementEventMap> = [
      'timeupdate',
      'ratechange',
      'loadedmetadata',
      'emptied',
    ];
    for (const evt of events) {
      videoEl.addEventListener(evt, this.boundImmediateTick);
    }
    videoEl.addEventListener('seeking', this.boundSeekTick);
    videoEl.addEventListener('seeked', this.boundSeekTick);
    videoEl.addEventListener('play', this.boundPlayStateChange);
    videoEl.addEventListener('playing', this.boundPlayStateChange);
    videoEl.addEventListener('pause', this.boundPlayStateChange);
    videoEl.addEventListener('ended', this.boundPlayStateChange);

    this.evaluateNow();
    this.updateLoopState();
  }

  public detachVideo(): void {
    this.stopLoops();
    if (!this.videoEl) return;

    const events: Array<keyof HTMLMediaElementEventMap> = [
      'timeupdate',
      'ratechange',
      'loadedmetadata',
      'emptied',
    ];
    for (const evt of events) {
      this.videoEl.removeEventListener(evt, this.boundImmediateTick);
    }
    this.videoEl.removeEventListener('seeking', this.boundSeekTick);
    this.videoEl.removeEventListener('seeked', this.boundSeekTick);
    this.videoEl.removeEventListener('play', this.boundPlayStateChange);
    this.videoEl.removeEventListener('playing', this.boundPlayStateChange);
    this.videoEl.removeEventListener('pause', this.boundPlayStateChange);
    this.videoEl.removeEventListener('ended', this.boundPlayStateChange);
    this.videoEl = null;
  }

  public setCues(cues: SubtitleCue[]): void {
    this.cues = cues;
    this.evaluateNow();
  }

  public clearCues(): void {
    this.cues = [];
    this.evaluateNow();
  }

  public forceRefresh(): void {
    this.evaluateNow();
  }

  private evaluateNow(): void {
    if (!this.videoEl) {
      this.handler.onFrame(0, null);
      return;
    }
    const playerEl =
      typeof this.videoEl.closest === 'function'
        ? this.videoEl.closest('#movie_player')
        : null;
    if (
      playerEl &&
      (playerEl.classList.contains('ad-showing') ||
        playerEl.classList.contains('ad-interrupting'))
    ) {
      this.handler.onFrame(0, null);
      return;
    }
    const nowMs = this.videoEl.currentTime * 1000;
    const activeCue = findActiveCue(this.cues, nowMs);
    this.handler.onFrame(nowMs, activeCue);
  }

  private updateLoopState(): void {
    if (!this.videoEl || this.videoEl.paused || this.videoEl.ended) {
      this.stopLoops();
      return;
    }
    if (this.isLoopActive) return;

    this.isLoopActive = true;
    this.scheduleNextRaf();
    this.scheduleNextVfc();
  }

  private scheduleNextRaf(): void {
    if (!this.isLoopActive) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.evaluateNow();
      if (this.videoEl && !this.videoEl.paused && !this.videoEl.ended) {
        this.scheduleNextRaf();
      } else {
        this.stopLoops();
      }
    });
  }

  private scheduleNextVfc(): void {
    if (!this.isLoopActive || !this.videoEl?.requestVideoFrameCallback) return;
    this.vfcId = this.videoEl.requestVideoFrameCallback(() => {
      this.evaluateNow();
      if (this.videoEl && !this.videoEl.paused && !this.videoEl.ended) {
        this.scheduleNextVfc();
      }
    });
  }

  private stopLoops(): void {
    this.isLoopActive = false;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.vfcId !== null && this.videoEl?.cancelVideoFrameCallback) {
      this.videoEl.cancelVideoFrameCallback(this.vfcId);
      this.vfcId = null;
    }
  }

  public destroy(): void {
    document.removeEventListener('fullscreenchange', this.boundImmediateTick);
    this.detachVideo();
  }
}
