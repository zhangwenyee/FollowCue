import {
  BRIDGE_NAMESPACE,
  type ContentToMainCommand,
  type MainToContentEvent,
} from '../shared/messages';
import type {
  CaptionTrackInfo,
  Json3Payload,
  TranslationDirection,
} from '../shared/types';

const HIDE_NATIVE_CLASS = 'fc-hide-native-captions';
const HIDE_NATIVE_STYLE_ID = 'followcue-native-caption-style';

const LANGUAGE_NAMES_ZH: Record<string, string> = {
  en: '英语',
  zh: '中文',
  ja: '日语',
  ko: '韩语',
  fr: '法语',
  de: '德语',
  es: '西班牙语',
  pt: '葡萄牙语',
  ru: '俄语',
  it: '意大利语',
  ar: '阿拉伯语',
  hi: '印地语',
  th: '泰语',
  vi: '越南语',
  id: '印尼语',
};

export function getPrimaryLanguageSubtag(lang: string): string {
  const lower = lang.trim().toLowerCase();
  if (!lower) return '';
  if (lower === 'yue' || lower.startsWith('zh')) {
    return 'zh';
  }
  return lower.split('-')[0];
}

export function isChineseLanguageCode(lang: string): boolean {
  return getPrimaryLanguageSubtag(lang) === 'zh';
}

export function isEnglishLanguageCode(lang: string): boolean {
  return getPrimaryLanguageSubtag(lang) === 'en';
}

export function resolveTranslationDirection(sourceTrackLang: string): TranslationDirection {
  return isChineseLanguageCode(sourceTrackLang) ? 'zh-to-en' : 'to-zh';
}

function scoreSourceTrack(
  track: CaptionTrackInfo,
  primaryAudioSubtag: string | null,
): number {
  let score = 0;
  const subtag = getPrimaryLanguageSubtag(track.languageCode);
  const lower = track.languageCode.trim().toLowerCase();

  if (primaryAudioSubtag && subtag === primaryAudioSubtag) {
    score += 1000;
  } else if (!primaryAudioSubtag && subtag === 'en') {
    score += 500;
  } else if (subtag === 'en') {
    // Useful fallback when a foreign video has no native track and only provides English subtitles
    score += 200;
  }

  // Prefer creator manual track over ASR within the same language tier
  score += track.kind === 'manual' ? 100 : 20;

  // Within Chinese tracks, prefer Simplified Chinese slightly ahead of Traditional if both exist
  if (subtag === 'zh') {
    if (lower === 'zh-hans' || lower === 'zh-cn' || lower === 'zh') {
      score += 8;
    } else {
      score += 4;
    }
  } else if (subtag === 'en') {
    if (lower === 'en' || lower === 'en-us' || lower === 'en-gb') {
      score += 6;
    }
  }

  return score;
}

export function formatTrackDisplayLabel(
  track: CaptionTrackInfo,
  isOriginalLang: boolean,
): string {
  const subtag = getPrimaryLanguageSubtag(track.languageCode);
  const langZh = LANGUAGE_NAMES_ZH[subtag] ?? track.languageCode;
  const originTag = isOriginalLang ? '原声 · ' : '';
  const kindTag = track.kind === 'asr' ? '自动生成' : '创作者';
  return `${originTag}${langZh} · ${kindTag} (${track.languageCode})`;
}

/**
 * Ranks all available caption tracks so the video's true original spoken language
 * track comes first (preventing back-translation of translated English tracks on Chinese/foreign videos).
 */
export function rankAvailableSourceTracks(
  allTracks: CaptionTrackInfo[],
  detectedAudioLanguage?: string | null,
): CaptionTrackInfo[] {
  const seen = new Set<string>();
  const primaryAudioSubtag = detectedAudioLanguage
    ? getPrimaryLanguageSubtag(detectedAudioLanguage)
    : null;

  const list: CaptionTrackInfo[] = [];
  for (const track of allTracks) {
    if (!track.languageCode.trim()) continue;
    if (seen.has(track.id)) continue;
    seen.add(track.id);

    const subtag = getPrimaryLanguageSubtag(track.languageCode);
    const isOrig = Boolean(primaryAudioSubtag && subtag === primaryAudioSubtag);

    list.push({
      ...track,
      rawName: track.rawName ?? track.name,
      isOriginalLanguage: isOrig,
      name: formatTrackDisplayLabel(track, isOrig),
    });
  }

  return list.sort(
    (a, b) =>
      scoreSourceTrack(b, primaryAudioSubtag) - scoreSourceTrack(a, primaryAudioSubtag),
  );
}

// Backward-compatible export alias used by earlier unit tests when no audio language is specified
export function filterAndSortEnglishTracks(allTracks: CaptionTrackInfo[]): CaptionTrackInfo[] {
  return rankAvailableSourceTracks(
    allTracks.filter((t) => isEnglishLanguageCode(t.languageCode)),
    'en',
  );
}

export interface CaptionSourceCallbacks {
  onPlayerTransitioning?: (videoId: string | null) => void;
  onTracksUpdated: (
    videoId: string | null,
    rankedTracks: CaptionTrackInfo[],
    detectedAudioLanguage: string | null,
  ) => void;
  onTimedTextLoaded: (
    videoId: string | null,
    track: CaptionTrackInfo,
    payload: Json3Payload,
  ) => void;
  onTimedTextError: (videoId: string | null, reason: string) => void;
}

export class CaptionSourceManager {
  private callbacks: CaptionSourceCallbacks;
  private availableTracks: CaptionTrackInfo[] = [];
  private detectedAudioLanguage: string | null = null;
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
      this.detectedAudioLanguage = data.detectedAudioLanguage ?? null;
      this.availableTracks = rankAvailableSourceTracks(
        data.tracks ?? [],
        this.detectedAudioLanguage,
      );
      this.callbacks.onTracksUpdated(
        data.videoId ?? this.currentVideoId,
        this.availableTracks,
        this.detectedAudioLanguage,
      );
      return;
    }

    if (data.type === 'TIMEDTEXT_CAPTURED') {
      if (data.videoId && this.currentVideoId && data.videoId !== this.currentVideoId) {
        return;
      }
      const lang = (data.languageCode ?? '').trim();
      if (!lang) return;

      const matched =
        (this.activeTrack &&
          (this.activeTrack.vssId === data.vssId ||
            (this.activeTrack.languageCode === lang && this.activeTrack.kind === data.kind)))
          ? this.activeTrack
          : this.availableTracks.find(
              (t) => t.vssId === data.vssId || (t.languageCode === lang && t.kind === data.kind),
            ) ?? null;

      // Only accept timedtext matching our active selected track (so incidental preloaded translated tracks are ignored!)
      if (!this.activeTrack || !matched || matched.id !== this.activeTrack.id) {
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
    this.availableTracks = [];
    this.detectedAudioLanguage = null;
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

  public getAvailableTracks(): CaptionTrackInfo[] {
    return this.availableTracks;
  }

  public getDetectedAudioLanguage(): string | null {
    return this.detectedAudioLanguage;
  }

  public getActiveTrack(): CaptionTrackInfo | null {
    return this.activeTrack;
  }

  public enableAndLoadTrack(preferredTrackId?: string | null): CaptionTrackInfo | null {
    this.setNativeCaptionsHidden(true);
    if (this.availableTracks.length === 0) {
      return null;
    }

    const chosen =
      (preferredTrackId
        ? this.availableTracks.find((t) => t.id === preferredTrackId)
        : null) ?? this.availableTracks[0];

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
