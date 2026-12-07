import { parseJson3ToTokens } from '../core/parser/json3Parser';
import { isExtensionContextValid } from '../platform/runtime';
import { getSettings, subscribeSettings, updateSettings } from '../platform/storage';
import {
  DEFAULT_SETTINGS,
  getActiveProviderCredentials,
} from '../shared/defaults';
import type { RuntimeRequest, RuntimeResponse } from '../shared/messages';
import type {
  AtomicToken,
  CaptionTrackInfo,
  Json3Payload,
  PlayerRuntimeState,
  PlayerSessionStatus,
  SubtitleCue,
  UserSettings,
} from '../shared/types';
import { CaptionSourceManager } from './captionSource';
import { ControlBarButton } from './playerUi/controlBarBtn';
import { ensureBundledFontInjected } from './playerUi/fontInjector';
import { PlayerQuickPanel } from './playerUi/quickPanel';
import { StatusBadge } from './playerUi/statusBadge';
import { SubtitleOverlay } from './playerUi/subtitleOverlay';
import { TimelineSyncController } from './syncController';
import { TranslationCoordinator } from './translationCoordinator';

function extractWatchVideoId(urlStr = window.location.href): string | null {
  try {
    const url = new URL(urlStr);
    if (url.pathname === '/watch') {
      return url.searchParams.get('v');
    }
    return null;
  } catch {
    return null;
  }
}

function serializeProviderSignature(s: UserSettings): string {
  const c = getActiveProviderCredentials(s);
  return `${c.providerId}|${c.apiKey}|${c.model}|${c.baseUrl ?? ''}|${c.customPrompt}`;
}

class FollowCuePageController {
  private settings: UserSettings = structuredClone(DEFAULT_SETTINGS);
  private overlay: SubtitleOverlay;
  private controlBtn: ControlBarButton;
  private quickPanel: PlayerQuickPanel;
  private badge: StatusBadge;
  private syncController: TimelineSyncController;
  private captionSource: CaptionSourceManager;
  private coordinator: TranslationCoordinator;

  private currentVideoId: string | null = null;
  private rawPayload: Json3Payload | null = null;
  private runtimeState: PlayerRuntimeState = 'idle';
  private statusMessage = '';
  private tokens: AtomicToken[] = [];
  private cues: SubtitleCue[] = [];
  private preferredTrackByVideo = new Map<string, string>();
  private trackRetryTimer: number | null = null;
  private domObserver: MutationObserver | null = null;
  private lastCoordinatorTickMs = -1;

  constructor() {
    this.overlay = new SubtitleOverlay(this.settings);
    this.controlBtn = new ControlBarButton({
      onClickMain: () => {
        this.quickPanel.toggle();
      },
      onAltQuickToggle: () => {
        void this.toggleEnabled();
      },
    });
    this.quickPanel = new PlayerQuickPanel(
      this.settings,
      () => this.controlBtn.getElement(),
      (open) => this.controlBtn.setPanelOpen(open),
    );
    this.badge = new StatusBadge();

    this.coordinator = new TranslationCoordinator({
      onCuesUpdated: (cues) => {
        this.cues = cues;
        this.syncController.setCues(cues);
      },
      onStateChanged: (state, message, opts) => {
        this.runtimeState = state;
        this.statusMessage = message;
        if (this.settings.enabled && opts) {
          const clickAction = opts.actionSection
            ? () => {
                if (!isExtensionContextValid()) return;
                try {
                  void chrome.runtime.sendMessage({
                    type: 'OPEN_OPTIONS_PAGE',
                    section: opts.actionSection,
                  } satisfies RuntimeRequest);
                } catch {
                  // Ignore invalidated context
                }
              }
            : undefined;
          this.badge.show(
            message,
            opts.tone ?? 'info',
            opts.autoHideMs,
            clickAction,
          );
        }
      },
    });

    this.syncController = new TimelineSyncController({
      onFrame: (nowMs, activeCue) => {
        this.overlay.renderCue(activeCue);
        this.overlay.renderDiagnostics(
          nowMs,
          activeCue,
          this.captionSource?.getActiveTrack()?.kind ?? null,
        );
        if (
          this.settings.enabled &&
          Math.abs(nowMs - this.lastCoordinatorTickMs) >= 500
        ) {
          const jumped = Math.abs(nowMs - this.lastCoordinatorTickMs) >= 2000;
          this.lastCoordinatorTickMs = nowMs;
          this.coordinator.onPlaybackTime(nowMs, jumped);
        }
      },
      onSeek: (nowMs) => {
        if (this.settings.enabled) {
          this.lastCoordinatorTickMs = nowMs;
          this.coordinator.onPlaybackTime(nowMs, true);
        }
      },
    });

    this.captionSource = new CaptionSourceManager({
      onPlayerTransitioning: () => {
        // Player is still swapping video data during SPA navigation
      },
      onTracksUpdated: (videoId, rankedTracks) => {
        this.handleTracksUpdated(videoId, rankedTracks);
      },
      onTimedTextLoaded: (videoId, track, payload) => {
        this.handleTimedTextLoaded(videoId, track, payload);
      },
      onTimedTextError: (videoId, reason) => {
        this.handleTimedTextError(videoId, reason);
      },
    });
  }

  public async init(): Promise<void> {
    ensureBundledFontInjected();
    this.settings = await getSettings();
    this.overlay.updateSettings(this.settings);
    this.quickPanel.updateSettings(this.settings);
    this.controlBtn.setEnabled(this.settings.enabled);

    subscribeSettings((nextSettings) => {
      const prevEnabled = this.settings.enabled;
      const prevProviderSig = serializeProviderSignature(this.settings);
      const prevFilterAmbient = this.settings.filterAmbientSounds;

      this.settings = nextSettings;
      this.overlay.updateSettings(nextSettings);
      this.quickPanel.updateSettings(nextSettings);
      this.controlBtn.setEnabled(nextSettings.enabled);
      this.syncController.forceRefresh();

      if (prevEnabled !== nextSettings.enabled) {
        this.applyEnabledTransition(nextSettings.enabled);
        return;
      }

      if (!nextSettings.enabled || !this.currentVideoId) {
        return;
      }

      // Re-parse raw payload if ambient sound filtering toggle changed
      if (prevFilterAmbient !== nextSettings.filterAmbientSounds && this.rawPayload) {
        const activeTrack = this.captionSource.getActiveTrack();
        if (activeTrack) {
          this.handleTimedTextLoaded(this.currentVideoId, activeTrack, this.rawPayload);
          return;
        }
      }

      // Restart translation coordinator if active provider, API key, model, Base URL, or custom prompt changed
      if (
        this.tokens.length > 0 &&
        prevProviderSig !== serializeProviderSignature(nextSettings)
      ) {
        const activeTrack = this.captionSource.getActiveTrack();
        if (activeTrack) {
          this.startCoordinatorForCurrentTokens(activeTrack, false);
        }
      }
    });

    this.setupNavigationListeners();
    this.setupRuntimeMessageListener();
    this.observePlayerDom();
    this.checkRouteAndMount();
  }

  private getCurrentVideoTimeMs(): number {
    const videoEl = document.querySelector(
      '#movie_player video.html5-main-video',
    ) as HTMLVideoElement | null;
    return videoEl ? Math.max(0, videoEl.currentTime * 1000) : 0;
  }

  private setupNavigationListeners(): void {
    document.addEventListener('yt-navigate-start', () => {
      const nextId = extractWatchVideoId();
      if (nextId !== this.currentVideoId) {
        this.clearCurrentVideoSession();
      }
    });

    document.addEventListener('yt-navigate-finish', () => {
      this.checkRouteAndMount();
    });

    window.addEventListener('popstate', () => {
      this.checkRouteAndMount();
    });
  }

  private observePlayerDom(): void {
    this.domObserver = new MutationObserver(() => {
      if (!isExtensionContextValid()) {
        this.disposeInvalidatedContext();
        return;
      }
      const videoId = extractWatchVideoId();
      if (videoId !== this.currentVideoId) {
        this.checkRouteAndMount();
        return;
      }
      if (!videoId) return;

      const playerEl = document.getElementById('movie_player');
      if (playerEl) {
        this.overlay.mount(playerEl);
        this.controlBtn.mount(playerEl);
        this.quickPanel.mount(playerEl);
        this.badge.mount(playerEl);
        this.captionSource.syncPlayerDomMount();
        const videoEl = playerEl.querySelector(
          'video.html5-main-video',
        ) as HTMLVideoElement | null;
        this.syncController.attachVideo(videoEl);
      }
    });

    this.domObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  private checkRouteAndMount(): void {
    ensureBundledFontInjected();
    const videoId = extractWatchVideoId();

    if (!videoId) {
      this.clearCurrentVideoSession();
      this.currentVideoId = null;
      return;
    }

    const playerEl = document.getElementById('movie_player');
    if (playerEl) {
      this.overlay.mount(playerEl);
      this.controlBtn.mount(playerEl);
      this.quickPanel.mount(playerEl);
      this.badge.mount(playerEl);
      const videoEl = playerEl.querySelector(
        'video.html5-main-video',
      ) as HTMLVideoElement | null;
      this.syncController.attachVideo(videoEl);
    }

    if (videoId !== this.currentVideoId) {
      this.clearCurrentVideoSession();
      this.currentVideoId = videoId;
      this.captionSource.resetForVideo(videoId);
      this.startTrackDiscoveryWithRetry();
    }
  }

  private clearCurrentVideoSession(): void {
    if (this.trackRetryTimer !== null) {
      window.clearTimeout(this.trackRetryTimer);
      this.trackRetryTimer = null;
    }
    this.quickPanel.close();
    this.coordinator.cancelActiveSession();
    this.rawPayload = null;
    this.tokens = [];
    this.cues = [];
    this.lastCoordinatorTickMs = -1;
    this.syncController.clearCues();
    this.overlay.clear();
    this.badge.hide();
    this.runtimeState = 'idle';
    this.statusMessage = '';
  }

  private startTrackDiscoveryWithRetry(attempt = 0): void {
    if (!this.currentVideoId) return;
    if (this.settings.enabled) {
      this.runtimeState = 'loading_track';
      this.statusMessage = '正在读取原声字幕轨…';
    }
    this.captionSource.queryTracks();

    if (attempt < 10) {
      this.trackRetryTimer = window.setTimeout(() => {
        if (
          this.currentVideoId &&
          this.captionSource.getAvailableTracks().length === 0 &&
          this.tokens.length === 0
        ) {
          this.startTrackDiscoveryWithRetry(attempt + 1);
        }
      }, 550);
    }
  }

  private handleTracksUpdated(
    videoId: string | null,
    availableTracks: CaptionTrackInfo[],
  ): void {
    if (!this.currentVideoId || (videoId && videoId !== this.currentVideoId)) {
      return;
    }

    if (availableTracks.length === 0) {
      this.runtimeState = 'no_english_track';
      this.statusMessage = '当前视频无可用字幕轨';
      if (this.settings.enabled) {
        this.captionSource.setNativeCaptionsHidden(false);
        this.badge.show(this.statusMessage, 'warning', 4500);
      }
      return;
    }

    if (!this.settings.enabled) {
      this.runtimeState = 'idle';
      this.statusMessage = '双语字幕已关闭';
      return;
    }

    if (this.tokens.length === 0 && !this.captionSource.getActiveTrack()) {
      const preferred = this.preferredTrackByVideo.get(this.currentVideoId) ?? null;
      this.runtimeState = 'loading_track';
      this.statusMessage = '正在加载原声字幕…';
      this.badge.show('正在加载原声字幕…', 'info');
      this.captionSource.enableAndLoadTrack(preferred);
    }
  }

  private handleTimedTextLoaded(
    videoId: string | null,
    track: CaptionTrackInfo,
    payload: Json3Payload,
  ): void {
    if (!this.currentVideoId || (videoId && videoId !== this.currentVideoId)) {
      return;
    }

    this.badge.hide();
    this.rawPayload = payload;
    const parsedTokens = parseJson3ToTokens(payload, track.kind, {
      filterAmbientSounds: this.settings.filterAmbientSounds,
    });
    if (parsedTokens.length === 0) {
      this.runtimeState = 'track_error';
      this.statusMessage = '英文字幕轨无有效说话内容';
      this.badge.show(this.statusMessage, 'warning', 4000);
      return;
    }

    this.tokens = parsedTokens;
    if (this.settings.enabled) {
      this.captionSource.setNativeCaptionsHidden(true);
    }

    this.startCoordinatorForCurrentTokens(track, false);
  }

  private startCoordinatorForCurrentTokens(
    track: CaptionTrackInfo,
    bypassCache: boolean,
  ): void {
    if (!this.currentVideoId || this.tokens.length === 0) return;

    const creds = getActiveProviderCredentials(this.settings);
    const providerLabel = creds.providerId === 'openai' ? 'OpenAI' : 'Gemini';

    this.lastCoordinatorTickMs = this.getCurrentVideoTimeMs();
    this.coordinator.startSession({
      videoId: this.currentVideoId,
      track,
      tokens: this.tokens,
      currentTimeMs: this.lastCoordinatorTickMs,
      hasApiKey: Boolean(creds.apiKey.trim()),
      providerLabel,
      filterAmbientSounds: this.settings.filterAmbientSounds,
      bypassCache,
    });
  }

  private handleTimedTextError(videoId: string | null, reason: string): void {
    if (!this.currentVideoId || (videoId && videoId !== this.currentVideoId)) {
      return;
    }
    if (this.tokens.length > 0) return;

    this.runtimeState = 'track_error';
    this.statusMessage = reason;
    if (this.settings.enabled) {
      this.captionSource.setNativeCaptionsHidden(false);
      this.badge.show(reason, 'error', 5000);
    }
  }

  private async toggleEnabled(): Promise<void> {
    await updateSettings({ enabled: !this.settings.enabled });
  }

  private applyEnabledTransition(enabled: boolean): void {
    if (!this.currentVideoId) return;

    if (!enabled) {
      this.coordinator.cancelActiveSession();
      this.overlay.clear();
      this.captionSource.disableAndRestoreNative();
      this.runtimeState = 'idle';
      this.statusMessage = '已关闭并恢复原生字幕';
      this.badge.show('已关闭（恢复原字幕状态）', 'info', 1800);
      return;
    }

    if (this.tokens.length > 0) {
      const activeTrack =
        this.captionSource.getActiveTrack() ?? this.captionSource.getAvailableTracks()[0];
      this.captionSource.setNativeCaptionsHidden(true);
      if (activeTrack) {
        this.startCoordinatorForCurrentTokens(activeTrack, false);
      }
      this.syncController.forceRefresh();
      return;
    }

    const tracks = this.captionSource.getAvailableTracks();
    if (tracks.length > 0) {
      const preferred = this.preferredTrackByVideo.get(this.currentVideoId) ?? null;
      this.runtimeState = 'loading_track';
      this.badge.show('正在加载原声字幕…', 'info');
      this.captionSource.enableAndLoadTrack(preferred);
    } else {
      this.startTrackDiscoveryWithRetry();
    }
  }

  private switchTrack(trackId: string): void {
    if (!this.currentVideoId) return;
    this.preferredTrackByVideo.set(this.currentVideoId, trackId);
    this.coordinator.cancelActiveSession();
    this.rawPayload = null;
    this.tokens = [];
    this.cues = [];
    this.syncController.clearCues();
    this.runtimeState = 'loading_track';
    this.statusMessage = '正在切换字幕轨…';
    this.badge.show('正在切换字幕轨…', 'info');
    this.captionSource.enableAndLoadTrack(trackId);
  }

  private disposeInvalidatedContext(): void {
    this.domObserver?.disconnect();
    this.domObserver = null;
    if (this.trackRetryTimer !== null) {
      window.clearTimeout(this.trackRetryTimer);
      this.trackRetryTimer = null;
    }
    this.syncController.destroy();
    this.quickPanel.destroy();
  }

  private async retranslateCurrentVideo(): Promise<void> {
    if (!this.currentVideoId || this.tokens.length === 0 || !isExtensionContextValid()) {
      return;
    }
    try {
      await chrome.runtime.sendMessage({
        type: 'CLEAR_CACHE',
        videoId: this.currentVideoId,
      } satisfies RuntimeRequest);
    } catch {
      return;
    }

    const activeTrack = this.captionSource.getActiveTrack();
    if (activeTrack) {
      this.badge.show('已清空本视频缓存，正在重新分句翻译…', 'info');
      this.startCoordinatorForCurrentTokens(activeTrack, true);
    }
  }

  private buildSessionStatus(): PlayerSessionStatus {
    const activeTrack = this.captionSource.getActiveTrack();
    return {
      videoId: this.currentVideoId,
      enabled: this.settings.enabled,
      state: this.runtimeState,
      message: this.statusMessage,
      detectedAudioLanguage: this.captionSource.getDetectedAudioLanguage(),
      direction: this.coordinator.getDirection(),
      availableTracks: this.captionSource.getAvailableTracks(),
      activeTrackId: activeTrack?.id ?? null,
      activeTrackKind: activeTrack?.kind ?? null,
      tokenCount: this.tokens.length,
      cueCount: this.cues.length,
      translatedBatches: this.coordinator.getTranslatedBatchCount(),
      totalBatches: this.coordinator.getTotalBatchCount(),
    };
  }

  private exportDiagnosticsMarkdown(): string {
    const activeTrack = this.captionSource.getActiveTrack();
    const creds = getActiveProviderCredentials(this.settings);
    const header = [
      `# FollowCue 时间轴实测导出 (${this.currentVideoId ?? 'unknown'})`,
      `- 轨道: ${activeTrack?.name ?? '无'} (${activeTrack?.kind ?? 'none'})`,
      `- 服务商与模型: ${creds.providerId} / ${creds.model} | 已翻译段: ${this.coordinator.getTranslatedBatchCount()}/${this.coordinator.getTotalBatchCount()}`,
      `- 原子 Token 数: ${this.tokens.length} | 字幕段数: ${this.cues.length}`,
      '',
      '| # | startMs | endMs | rawEndMs | 提前清屏(ms) | 来源 | end精度 | 英文原文 | 中文译文 |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ];

    const rows = this.cues.map((c) => {
      const diff = c.rawEndMs - c.endMs;
      const safeEn = c.en.replace(/\|/g, '\\|');
      const safeZh = (c.zh ?? '').replace(/\|/g, '\\|');
      return `| ${c.index + 1} | ${c.startMs} | ${c.endMs} | ${c.rawEndMs} | ${diff} | ${c.source} | ${c.precisionEnd} | ${safeEn} | ${safeZh} |`;
    });

    return [...header, ...rows].join('\n');
  }

  private setupRuntimeMessageListener(): void {
    if (!isExtensionContextValid() || !chrome.runtime?.onMessage) return;

    try {
      chrome.runtime.onMessage.addListener(
        (
          msg: RuntimeRequest,
          _sender,
          sendResponse: (resp: RuntimeResponse) => void,
        ) => {
          if (!isExtensionContextValid() || !msg || typeof msg !== 'object') return false;

        switch (msg.type) {
          case 'GET_TAB_STATUS':
            sendResponse({ ok: true, status: this.buildSessionStatus() });
            return false;
          case 'SELECT_TRACK':
            this.switchTrack(msg.trackId);
            sendResponse({ ok: true, status: this.buildSessionStatus() });
            return false;
          case 'RETRANSLATE_CURRENT_VIDEO':
            void this.retranslateCurrentVideo().then(() => {
              sendResponse({ ok: true, status: this.buildSessionStatus() });
            });
            return true;
          case 'EXPORT_DIAGNOSTICS':
            sendResponse({ ok: true, markdown: this.exportDiagnosticsMarkdown() });
            return false;
          default:
            return false;
        }
      },
      );
    } catch {
      // Ignore invalidated context
    }
  }
}

const controller = new FollowCuePageController();
void controller.init();
