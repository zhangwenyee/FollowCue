import { TimelineSyncController } from '../content/syncController';
import type { CaptionTrackInfo } from '../shared/types';
import {
  extractVideoIdFromTvLocation,
  TvCaptionSource,
} from './tvCaptionSource';
import { TvSubtitleOverlay } from './tvOverlay';
import { TvSettingsPanel } from './tvSettingsPanel';
import {
  cloneTvSettings,
  getActiveTvCredentials,
  loadTvSettings,
  mergeTvSettings,
  saveTvSettings,
  TvBatchCache,
  type TvSettings,
} from './tvStorage';
import { TvTranslator } from './tvTranslator';

declare global {
  interface Window {
    __FOLLOWCUE_TV_MOUNTED__?: boolean;
    FollowCueTV?: {
      openSettings: () => void;
      closeSettings: () => void;
      toggleEnabled: () => boolean;
      setConfig: (patch: Partial<TvSettings>) => TvSettings;
      getStatus: () => {
        videoId: string | null;
        trackId: string | null;
        cueCount: number;
        settings: TvSettings;
      };
    };
  }
}

class FollowCueTvApp {
  private settings: TvSettings;
  private readonly cache = new TvBatchCache();
  private readonly overlay: TvSubtitleOverlay;
  private readonly captionSource: TvCaptionSource;
  private readonly translator: TvTranslator;
  private readonly syncController: TimelineSyncController;
  private readonly settingsPanel: TvSettingsPanel;

  private currentVideoId: string | null = null;
  private currentTrack: CaptionTrackInfo | null = null;
  private currentCueCount = 0;
  private loadingSessionKey = '';
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.settings = loadTvSettings();
    this.overlay = new TvSubtitleOverlay(
      this.settings.displayMode,
      this.settings.fontScale,
    );

    this.syncController = new TimelineSyncController({
      onFrame: (nowMs, activeCue) => {
        if (!this.settings.enabled) {
          this.overlay.clearCue();
          return;
        }
        this.overlay.renderCue(activeCue);
        this.translator.onPlaybackTime(nowMs);
      },
      onSeek: (nowMs) => {
        if (this.settings.enabled) {
          this.translator.onPlaybackTime(nowMs, true);
        }
      },
    });

    this.translator = new TvTranslator({
      cache: this.cache,
      callbacks: {
        onCuesUpdated: (cues) => {
          this.currentCueCount = cues.length;
          this.syncController.setCues(cues);
        },
        onStatusChanged: (_state, msg, opts) => {
          if (this.settings.enabled) {
            this.overlay.showStatus(msg, opts?.tone ?? 'info', opts?.autoHideMs);
          }
        },
      },
    });

    this.captionSource = new TvCaptionSource({
      onContextUpdated: (ctx) => {
        if (ctx.videoId && ctx.videoId === this.currentVideoId) {
          void this.maybeStartForCurrentVideo();
        }
      },
      onJson3Captured: (videoId) => {
        if (videoId === this.currentVideoId) {
          void this.maybeStartForCurrentVideo();
        }
      },
    });

    this.settingsPanel = new TvSettingsPanel(this.settings, {
      onSettingsChanged: (next) => this.applyNewSettings(next),
      onRetranslateRequested: () => {
        if (this.currentVideoId) {
          this.cache.clear(this.currentVideoId);
        } else {
          this.cache.clear();
        }
        this.loadingSessionKey = '';
        void this.maybeStartForCurrentVideo(true);
      },
      onHint: (msg) => {
        this.overlay.showStatus(msg, 'info', 1800);
      },
    });
  }

  public start(): void {
    this.captionSource.install();
    this.captionSource.setNativeCaptionsHidden(this.settings.enabled);
    this.attachPublicApi();
    this.showInitialStatus();

    const onDomReady = () => {
      this.overlay.ensureReady();
      this.tickWatchdog();
    };
    window.addEventListener('DOMContentLoaded', onDomReady);
    window.addEventListener('load', onDomReady);
    window.addEventListener('hashchange', () => this.tickWatchdog());
    this.pollTimer = setInterval(() => this.tickWatchdog(), 600);
    this.tickWatchdog();
  }

  public destroy(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.translator.cancelActiveSession();
    this.syncController.destroy();
    this.captionSource.destroy();
    this.settingsPanel.destroy();
    this.overlay.destroy();
  }

  private showInitialStatus(): void {
    const creds = getActiveTvCredentials(this.settings);
    if (creds.apiKey.trim()) {
      this.overlay.showStatus('随声字幕已就绪 · 连按 3 次 ↑ 打开设置', 'info', 4500);
    } else {
      // Persistent subtle pill until user configures API key
      this.overlay.showStatus('随声字幕就绪 · 连按 3 次 ↑ 打开设置', 'warning');
    }
  }

  private attachPublicApi(): void {
    window.FollowCueTV = {
      openSettings: () => this.settingsPanel.open(),
      closeSettings: () => this.settingsPanel.close(),
      toggleEnabled: () => {
        const next = cloneTvSettings(this.settings);
        next.enabled = !next.enabled;
        this.applyNewSettings(next);
        return next.enabled;
      },
      setConfig: (patch) => {
        const merged = mergeTvSettings({ ...this.settings, ...patch });
        this.applyNewSettings(merged);
        return cloneTvSettings(merged);
      },
      getStatus: () => ({
        videoId: this.currentVideoId,
        trackId: this.currentTrack?.id ?? null,
        cueCount: this.currentCueCount,
        settings: cloneTvSettings(this.settings),
      }),
    };
  }

  private applyNewSettings(next: TvSettings): void {
    const prev = this.settings;
    this.settings = saveTvSettings(next);
    this.settingsPanel.updateSettings(this.settings);
    this.overlay.applyStyleConfig(this.settings.displayMode, this.settings.fontScale);
    this.captionSource.setNativeCaptionsHidden(this.settings.enabled);

    if (!this.settings.enabled) {
      this.translator.cancelActiveSession();
      this.syncController.clearCues();
      this.overlay.clearCue();
      this.overlay.showStatus('随声字幕已关闭', 'info', 2000);
      return;
    }

    const creds = getActiveTvCredentials(this.settings);
    if (creds.apiKey.trim()) {
      this.overlay.showStatus('设置已保存', 'info', 1800);
    } else {
      this.overlay.showStatus('随声字幕就绪 · 连按 3 次 ↑ 打开设置', 'warning');
    }

    const needsRestart =
      !prev.enabled ||
      prev.filterAmbientSounds !== this.settings.filterAmbientSounds ||
      prev.displayMode !== this.settings.displayMode ||
      JSON.stringify(prev.provider) !== JSON.stringify(this.settings.provider);

    if (needsRestart) {
      this.loadingSessionKey = '';
      void this.maybeStartForCurrentVideo();
    } else {
      this.syncController.forceRefresh();
    }
  }

  private tickWatchdog(): void {
    this.overlay.ensureReady();
    const videoEl = document.querySelector('video');
    this.syncController.attachVideo(videoEl);

    const urlVideoId = extractVideoIdFromTvLocation(window.location?.href ?? '');
    const hasActiveVideo = Boolean(
      videoEl &&
        (videoEl.currentSrc || videoEl.src || videoEl.readyState > 0 || videoEl.duration > 0),
    );
    const videoId =
      urlVideoId || (hasActiveVideo ? this.captionSource.getLatestVideoId() : null);
    if (videoId !== this.currentVideoId) {
      this.currentVideoId = videoId;
      this.currentTrack = null;
      this.currentCueCount = 0;
      this.loadingSessionKey = '';
      this.translator.cancelActiveSession();
      this.syncController.clearCues();
      this.overlay.clearCue();
    }

    if (videoId && this.settings.enabled) {
      void this.maybeStartForCurrentVideo();
    }
  }

  private async maybeStartForCurrentVideo(bypassCache = false): Promise<void> {
    if (!this.settings.enabled || !this.currentVideoId) return;
    const videoId = this.currentVideoId;
    const ctx = this.captionSource.getContext(videoId);
    if (!ctx || ctx.tracks.length === 0) return;

    const bestTrack = ctx.tracks[0];
    const sessionKey = `${videoId}::${bestTrack.id}`;
    if (!bypassCache && this.loadingSessionKey === sessionKey) {
      return;
    }
    this.loadingSessionKey = sessionKey;
    this.currentTrack = bestTrack;

    const json3 = await this.captionSource.loadTrackJson3(videoId, bestTrack);
    if (this.currentVideoId !== videoId || !this.settings.enabled) return;
    if (!json3) {
      this.loadingSessionKey = '';
      return;
    }

    const videoEl = document.querySelector('video');
    const nowMs = videoEl && typeof videoEl.currentTime === 'number'
      ? videoEl.currentTime * 1000
      : 0;

    this.translator.startSession({
      videoId,
      track: bestTrack,
      json3Payload: json3,
      settings: this.settings,
      currentTimeMs: nowMs,
      bypassCache,
    });
  }
}

function showBootErrorBanner(err: unknown): void {
  let shown = false;
  const show = () => {
    if (shown || !document.body) return;
    shown = true;
    const d = document.createElement('div');
    d.style.cssText =
      'position:fixed;top:32px;right:40px;z-index:2147483647;background-color:#7F1D1D;color:#FEE2E2;padding:12px 18px;border-radius:10px;font-size:20px;max-width:680px;';
    d.textContent =
      'FollowCue TV 启动异常: ' + (err instanceof Error ? err.message : String(err));
    document.body.appendChild(d);
  };
  if (document.body) {
    show();
    return;
  }
  window.addEventListener('load', show);
  let ticks = 0;
  const timer = setInterval(() => {
    ticks++;
    if (document.body) {
      clearInterval(timer);
      show();
    } else if (ticks >= 30) {
      clearInterval(timer);
    }
  }, 300);
}

function bootstrapFollowCueTv(): void {
  if (typeof window === 'undefined' || window.__FOLLOWCUE_TV_MOUNTED__) return;
  window.__FOLLOWCUE_TV_MOUNTED__ = true;
  try {
    const app = new FollowCueTvApp();
    app.start();
  } catch (err) {
    showBootErrorBanner(err);
  }
}

bootstrapFollowCueTv();
