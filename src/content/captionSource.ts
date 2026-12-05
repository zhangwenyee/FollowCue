import {
  BRIDGE_NAMESPACE,
  type ContentToMainCommand,
  type MainToContentEvent,
} from '../shared/messages';
import type { CaptionTrackInfo, Json3Payload } from '../shared/types';

const HIDE_NATIVE_CLASS = 'fc-hide-native-captions';
const HIDE_NATIVE_STYLE_ID = 'followcue-native-caption-style';

export function isEnglishLanguageCode(lang: string): boolean {
  const normalized = lang.trim().toLowerCase();
  return normalized === 'en' || normalized.startsWith('en-');
}

function scoreEnglishTrack(track: CaptionTrackInfo): number {
  let score = track.kind === 'manual' ? 100 : 10;
  const lang = track.languageCode.toLowerCase();
  if (lang === 'en') score += 8;
  else if (lang === 'en-us' || lang === 'en-gb') score += 6;
  else score += 3;
  return score;
}

export function filterAndSortEnglishTracks(allTracks: CaptionTrackInfo[]): CaptionTrackInfo[] {
  const seen = new Set<string>();
  const english: CaptionTrackInfo[] = [];

  for (const track of allTracks) {
    if (!isEnglishLanguageCode(track.languageCode)) continue;
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    english.push({
      ...track,
      name: formatEnglishTrackLabel(track),
    });
  }

  return english.sort((a, b) => scoreEnglishTrack(b) - scoreEnglishTrack(a));
}

export function formatEnglishTrackLabel(track: CaptionTrackInfo): string {
  if (track.kind === 'asr') {
    return `英文 · 自动生成 (${track.languageCode})`;
  }
  const cleanName = track.name.replace(/\s*\(auto-generated\)\s*/i, '').trim();
  return cleanName
    ? `英文 · 创作者 (${cleanName})`
    : `英文 · 创作者 (${track.languageCode})`;
}

export interface CaptionSourceCallbacks {
  onPlayerTransitioning?: (videoId: string | null) => void;
  onTracksUpdated: (videoId: string | null, englishTracks: CaptionTrackInfo[]) => void;
  onTimedTextLoaded: (
    videoId: string | null,
    track: CaptionTrackInfo,
    payload: Json3Payload,
  ) => void;
  onTimedTextError: (videoId: string | null, reason: string) => void;
}

export class CaptionSourceManager {
  private callbacks: CaptionSourceCallbacks;
  private englishTracks: CaptionTrackInfo[] = [];
  private activeTrack: CaptionTrackInfo | null = null;
  private savedNativeTrack: Record<string, unknown> | null = null;
  private hasSavedNativeState = false;
  private isHijackingNative = false;
  private currentVideoId: string | null = null;

  constructor(callbacks: CaptionSourceCallbacks) {
    this.callbacks = callbacks;
    this.ensureHideStyleElement();
    window.addEventListener('message', this.handleWindowMessage);
  }

  private ensureHideStyleElement(): void {
    if (document.getElementById(HIDE_NATIVE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = HIDE_NATIVE_STYLE_ID;
    style.textContent = `
      #movie_player.${HIDE_NATIVE_CLASS} .ytp-caption-window-container {
        opacity: 0 !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  private postToMain(cmd: ContentToMainCommand): void {
    window.postMessage(cmd, '*');
  }

  private handleWindowMessage = (ev: MessageEvent): void => {
    if (ev.source !== window || !ev.data || typeof ev.data !== 'object') return;
    const data = ev.data as Partial<MainToContentEvent>;
    if (data.source !== BRIDGE_NAMESPACE || data.direction !== 'MAIN_TO_CONTENT') return;

    if (data.type === 'PLAYER_TRANSITIONING') {
      this.callbacks.onPlayerTransitioning?.(data.videoId ?? this.currentVideoId);
      return;
    }

    if (data.type === 'TRACKLIST_SNAPSHOT') {
      if (data.videoId && this.currentVideoId && data.videoId !== this.currentVideoId) {
        return;
      }
      if (!this.hasSavedNativeState) {
        this.savedNativeTrack = data.currentNativeTrack ?? null;
        this.hasSavedNativeState = true;
      }
      this.englishTracks = filterAndSortEnglishTracks(data.tracks ?? []);
      this.callbacks.onTracksUpdated(data.videoId ?? this.currentVideoId, this.englishTracks);
      return;
    }

    if (data.type === 'TIMEDTEXT_CAPTURED') {
      if (data.videoId && this.currentVideoId && data.videoId !== this.currentVideoId) {
        return;
      }
      const lang = data.languageCode ?? '';
      if (!isEnglishLanguageCode(lang)) return;

      const matched =
        (this.activeTrack &&
          (this.activeTrack.vssId === data.vssId ||
            (this.activeTrack.languageCode === lang && this.activeTrack.kind === data.kind)))
          ? this.activeTrack
          : this.englishTracks.find(
              (t) => t.vssId === data.vssId || (t.languageCode === lang && t.kind === data.kind),
            ) ?? {
              id: data.vssId || `${lang}:${data.kind}`,
              languageCode: lang,
              name: formatEnglishTrackLabel({
                id: '',
                languageCode: lang,
                name: data.name ?? '',
                kind: data.kind === 'asr' ? 'asr' : 'manual',
                vssId: data.vssId ?? '',
              }),
              kind: data.kind === 'asr' ? 'asr' : 'manual',
              vssId: data.vssId ?? '',
            };

      if (this.activeTrack && matched.id !== this.activeTrack.id) {
        // Ignore non-selected English track if user explicitly chose another one
        return;
      }

      this.activeTrack = matched;
      this.callbacks.onTimedTextLoaded(
        data.videoId ?? this.currentVideoId,
        matched,
        data.payload!,
      );
      return;
    }

    if (data.type === 'TIMEDTEXT_ERROR') {
      if (data.videoId && this.currentVideoId && data.videoId !== this.currentVideoId) {
        return;
      }
      this.callbacks.onTimedTextError(
        data.videoId ?? this.currentVideoId,
        data.reason ?? '字幕加载失败',
      );
    }
  };

  public resetForVideo(videoId: string | null): void {
    this.currentVideoId = videoId;
    this.englishTracks = [];
    this.activeTrack = null;
    this.savedNativeTrack = null;
    this.hasSavedNativeState = false;
  }

  public queryTracks(): void {
    this.postToMain({
      source: BRIDGE_NAMESPACE,
      direction: 'CONTENT_TO_MAIN',
      type: 'QUERY_PLAYER_TRACKS',
    });
  }

  public getEnglishTracks(): CaptionTrackInfo[] {
    return this.englishTracks;
  }

  public getActiveTrack(): CaptionTrackInfo | null {
    return this.activeTrack;
  }

  public enableAndLoadTrack(preferredTrackId?: string | null): CaptionTrackInfo | null {
    this.setNativeCaptionsHidden(true);
    if (this.englishTracks.length === 0) {
      return null;
    }

    const chosen =
      (preferredTrackId
        ? this.englishTracks.find((t) => t.id === preferredTrackId)
        : null) ?? this.englishTracks[0];

    this.activeTrack = chosen;
    this.postToMain({
      source: BRIDGE_NAMESPACE,
      direction: 'CONTENT_TO_MAIN',
      type: 'ACTIVATE_CAPTION_TRACK',
      track: chosen,
    });
    return chosen;
  }

  public disableAndRestoreNative(): void {
    this.setNativeCaptionsHidden(false);
    if (this.hasSavedNativeState) {
      this.postToMain({
        source: BRIDGE_NAMESPACE,
        direction: 'CONTENT_TO_MAIN',
        type: 'RESTORE_NATIVE_TRACK',
        nativeTrack: this.savedNativeTrack,
      });
    }
    this.activeTrack = null;
  }

  public setNativeCaptionsHidden(hidden: boolean): void {
    this.isHijackingNative = hidden;
    const player = document.getElementById('movie_player');
    if (!player) return;
    if (hidden) {
      player.classList.add(HIDE_NATIVE_CLASS);
    } else {
      player.classList.remove(HIDE_NATIVE_CLASS);
    }
  }

  public syncPlayerDomMount(): void {
    this.setNativeCaptionsHidden(this.isHijackingNative);
  }

  public destroy(): void {
    window.removeEventListener('message', this.handleWindowMessage);
    this.setNativeCaptionsHidden(false);
  }
}
