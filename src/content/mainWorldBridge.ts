import {
  BRIDGE_NAMESPACE,
  type ContentToMainCommand,
  type MainToContentEvent,
} from '../shared/messages';
import type { CaptionTrackInfo, Json3Payload } from '../shared/types';

interface YouTubeMoviePlayer extends HTMLElement {
  getPlayerResponse?: () => Record<string, unknown> | null;
  getVideoData?: () => { video_id?: string } | null;
  loadModule?: (moduleName: string) => void;
  getOption?: (moduleName: string, optionName: string) => unknown;
  setOption?: (moduleName: string, optionName: string, value: unknown) => void;
}

interface CapturedEntry {
  videoId: string | null;
  languageCode: string;
  kind: string;
  vssId: string;
  name: string;
  url: string;
  payload: Json3Payload;
  capturedAt: number;
}

const INTERNAL_FETCH_PARAM = '_fc_json3';
const capturedCache = new Map<string, CapturedEntry>();
let hijackedVideoId: string | null = null;
let savedUserNativeTrack: Record<string, unknown> | null = null;

function postToContent(event: MainToContentEvent): void {
  window.postMessage(event, '*');
}

function getCurrentUrlVideoId(): string | null {
  try {
    const url = new URL(window.location.href);
    if (url.pathname === '/watch') {
      return url.searchParams.get('v');
    }
    const shortsMatch = url.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]+)/);
    return shortsMatch ? shortsMatch[1] : null;
  } catch {
    return null;
  }
}

function getMoviePlayer(): YouTubeMoviePlayer | null {
  return document.getElementById('movie_player') as YouTubeMoviePlayer | null;
}

function extractTrackName(rawName: unknown, fallbackLang: string, isAsr: boolean): string {
  if (typeof rawName === 'string' && rawName.trim()) {
    return rawName.trim();
  }
  if (rawName && typeof rawName === 'object') {
    const obj = rawName as {
      simpleText?: string;
      runs?: Array<{ text?: string }>;
    };
    if (typeof obj.simpleText === 'string' && obj.simpleText.trim()) {
      return obj.simpleText.trim();
    }
    if (Array.isArray(obj.runs)) {
      const joined = obj.runs.map((r) => r.text ?? '').join('').trim();
      if (joined) return joined;
    }
  }
  return isAsr ? `${fallbackLang} (auto-generated)` : fallbackLang;
}

function readPlayerCaptionTracks(
  expectedVideoId: string | null,
): { transitioning: boolean; tracks: CaptionTrackInfo[] } {
  const player = getMoviePlayer();
  let rawCaptionTracks: Array<Record<string, unknown>> | null = null;

  const playerResp = player?.getPlayerResponse?.() as
    | {
        videoDetails?: { videoId?: string };
        captions?: {
          playerCaptionsTracklistRenderer?: {
            captionTracks?: Array<Record<string, unknown>>;
          };
        };
      }
    | undefined
    | null;

  const liveVideoId =
    playerResp?.videoDetails?.videoId ?? player?.getVideoData?.()?.video_id ?? null;

  // Guard against SPA transition race where URL updated to new videoId but player still holds previous video
  if (expectedVideoId && liveVideoId && liveVideoId !== expectedVideoId) {
    return { transitioning: true, tracks: [] };
  }

  // Guard against ad playback temporarily replacing player state
  if (
    player?.classList.contains('ad-showing') ||
    player?.classList.contains('ad-interrupting')
  ) {
    // Still allow initial response if it matches expectedVideoId
    const initialResp = (window as unknown as { ytInitialPlayerResponse?: typeof playerResp })
      .ytInitialPlayerResponse;
    if (initialResp && initialResp.videoDetails?.videoId === expectedVideoId) {
      rawCaptionTracks =
        initialResp.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? null;
    } else if (!liveVideoId || liveVideoId !== expectedVideoId) {
      return { transitioning: true, tracks: [] };
    }
  }

  // 1. Prefer live player getPlayerResponse() matching current videoId
  if (
    !rawCaptionTracks &&
    playerResp &&
    (!expectedVideoId || playerResp.videoDetails?.videoId === expectedVideoId)
  ) {
    rawCaptionTracks =
      playerResp.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? null;
  }

  // 2. Fallback to window.ytInitialPlayerResponse if videoId matches
  if (!rawCaptionTracks) {
    const initialResp = (window as unknown as { ytInitialPlayerResponse?: typeof playerResp })
      .ytInitialPlayerResponse;
    if (
      initialResp &&
      (!expectedVideoId || initialResp.videoDetails?.videoId === expectedVideoId)
    ) {
      rawCaptionTracks =
        initialResp.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? null;
    }
  }

  // 3. Fallback to movie_player captions module tracklist only when videoId matches
  if (
    !rawCaptionTracks &&
    player?.getOption &&
    (!expectedVideoId || !liveVideoId || liveVideoId === expectedVideoId)
  ) {
    player.loadModule?.('captions');
    const moduleList = player.getOption('captions', 'tracklist');
    if (Array.isArray(moduleList) && moduleList.length > 0) {
      rawCaptionTracks = moduleList as Array<Record<string, unknown>>;
    }
  }

  if (!rawCaptionTracks || rawCaptionTracks.length === 0) {
    if (expectedVideoId && !liveVideoId) {
      return { transitioning: true, tracks: [] };
    }
    return { transitioning: false, tracks: [] };
  }

  const tracks: CaptionTrackInfo[] = [];
  for (const raw of rawCaptionTracks) {
    const languageCode = String(raw.languageCode ?? '').trim();
    if (!languageCode) continue;
    const vssId = String(raw.vssId ?? raw.vss_id ?? '').trim();
    const isAsr = raw.kind === 'asr' || vssId.startsWith('a.');
    const kind = isAsr ? 'asr' : 'manual';
    const name = extractTrackName(raw.name ?? raw.displayName, languageCode, isAsr);
    const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl : undefined;
    const id = vssId || `${languageCode}:${kind}:${name}`;

    tracks.push({
      id,
      languageCode,
      name,
      kind,
      vssId: vssId || (isAsr ? `a.${languageCode}` : `.${languageCode}`),
      isTranslatable: Boolean(raw.isTranslatable),
      baseUrl,
    });
  }

  return { transitioning: false, tracks };
}

function readCurrentNativeTrack(): Record<string, unknown> | null {
  const player = getMoviePlayer();
  if (!player?.getOption) return null;
  const raw = player.getOption('captions', 'track');
  if (raw && typeof raw === 'object' && Object.keys(raw as object).length > 0) {
    return { ...(raw as Record<string, unknown>) };
  }
  return null;
}

function makeCacheKey(videoId: string | null, lang: string, kind: string, vssId: string): string {
  return `${videoId ?? 'unknown'}|${vssId || `${lang}:${kind}`}`;
}

function handleTimedTextJsonText(rawUrl: string, responseText: string): void {
  if (!responseText || !responseText.trim()) {
    return;
  }
  try {
    const parsed = JSON.parse(responseText) as Json3Payload;
    if (!parsed || !Array.isArray(parsed.events)) {
      return;
    }

    const urlObj = new URL(rawUrl, window.location.origin);
    // Ignore auto-translated timedtext responses (tlang=...) so we always keep pure original English
    if (urlObj.searchParams.get('tlang')) {
      return;
    }

    const videoId = urlObj.searchParams.get('v') || getCurrentUrlVideoId();
    const languageCode = urlObj.searchParams.get('lang') || '';
    const kind = urlObj.searchParams.get('kind') === 'asr' ? 'asr' : 'manual';
    const vssId =
      urlObj.searchParams.get('vss_id') ||
      (kind === 'asr' ? `a.${languageCode}` : `.${languageCode}`);
    const name = urlObj.searchParams.get('name') || '';

    const entry: CapturedEntry = {
      videoId,
      languageCode,
      kind,
      vssId,
      name,
      url: rawUrl,
      payload: parsed,
      capturedAt: Date.now(),
    };

    capturedCache.set(makeCacheKey(videoId, languageCode, kind, vssId), entry);
    capturedCache.set(`${videoId ?? 'unknown'}|${languageCode}:${kind}`, entry);

    // Keep cache bounded
    if (capturedCache.size > 24) {
      const oldestKey = capturedCache.keys().next().value;
      if (oldestKey) capturedCache.delete(oldestKey);
    }

    postToContent({
      source: BRIDGE_NAMESPACE,
      direction: 'MAIN_TO_CONTENT',
      type: 'TIMEDTEXT_CAPTURED',
      videoId,
      languageCode,
      kind,
      vssId,
      name,
      url: rawUrl,
      payload: parsed,
    });
  } catch {
    // Non-JSON response; ignored here
  }
}

async function fetchJson3Sidecar(originalUrl: string): Promise<void> {
  try {
    const urlObj = new URL(originalUrl, window.location.origin);
    if (urlObj.searchParams.get(INTERNAL_FETCH_PARAM) === '1') return;
    if (urlObj.searchParams.get('tlang')) return;

    urlObj.searchParams.set('fmt', 'json3');
    urlObj.searchParams.set(INTERNAL_FETCH_PARAM, '1');

    const resp = await window.fetch(urlObj.toString(), { credentials: 'same-origin' });
    if (!resp.ok) return;
    const text = await resp.text();
    if (text && text.trim()) {
      handleTimedTextJsonText(urlObj.toString(), text);
    }
  } catch {
    // Ignore sidecar errors
  }
}

function installNetworkHooks(): void {
  const OriginalXHR = window.XMLHttpRequest;
  const origOpen = OriginalXHR.prototype.open;
  const origSend = OriginalXHR.prototype.send;

  OriginalXHR.prototype.open = function (
    this: XMLHttpRequest & { _fcTimedTextUrl?: string },
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    const urlStr = typeof url === 'string' ? url : url.toString();
    if (urlStr.includes('/api/timedtext') && !urlStr.includes(`${INTERNAL_FETCH_PARAM}=1`)) {
      this._fcTimedTextUrl = urlStr;
    }
    return (origOpen as Function).apply(this, [method, url, ...rest]);
  };

  OriginalXHR.prototype.send = function (
    this: XMLHttpRequest & { _fcTimedTextUrl?: string },
    body?: Document | XMLHttpRequestBodyInit | null,
  ) {
    const trackedUrl = this._fcTimedTextUrl;
    if (trackedUrl) {
      this.addEventListener('load', () => {
        try {
          const urlObj = new URL(trackedUrl, window.location.origin);
          const fmt = urlObj.searchParams.get('fmt');
          if (fmt === 'json3' && typeof this.responseText === 'string' && this.responseText) {
            handleTimedTextJsonText(trackedUrl, this.responseText);
          } else {
            void fetchJson3Sidecar(trackedUrl);
          }
        } catch {
          // Ignore malformed URL
        }
      });
    }
    return origSend.call(this, body);
  };

  const origFetch = window.fetch;
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const response = await origFetch.call(window, input, init);

    if (urlStr.includes('/api/timedtext') && !urlStr.includes(`${INTERNAL_FETCH_PARAM}=1`)) {
      try {
        const urlObj = new URL(urlStr, window.location.origin);
        if (urlObj.searchParams.get('fmt') === 'json3') {
          const cloned = response.clone();
          void cloned.text().then((text) => handleTimedTextJsonText(urlStr, text));
        } else {
          void fetchJson3Sidecar(urlStr);
        }
      } catch {
        // Ignore
      }
    }

    return response;
  };
}

function findCachedEntry(videoId: string | null, track: CaptionTrackInfo): CapturedEntry | null {
  const byVss = capturedCache.get(
    makeCacheKey(videoId, track.languageCode, track.kind, track.vssId),
  );
  if (byVss) return byVss;
  const byLangKind = capturedCache.get(
    `${videoId ?? 'unknown'}|${track.languageCode}:${track.kind}`,
  );
  return byLangKind ?? null;
}

function activateTrackInPlayer(track: CaptionTrackInfo): void {
  const videoId = getCurrentUrlVideoId();
  // Snapshot latest user native caption state right before FollowCue hijacks the player
  if (hijackedVideoId !== videoId) {
    savedUserNativeTrack = readCurrentNativeTrack();
    hijackedVideoId = videoId;
  }

  const cached = findCachedEntry(videoId, track);
  if (cached) {
    postToContent({
      source: BRIDGE_NAMESPACE,
      direction: 'MAIN_TO_CONTENT',
      type: 'TIMEDTEXT_CAPTURED',
      videoId: cached.videoId,
      languageCode: cached.languageCode,
      kind: cached.kind,
      vssId: cached.vssId,
      name: cached.name,
      url: cached.url,
      payload: cached.payload,
    });
    return;
  }

  const player = getMoviePlayer();
  if (player?.setOption) {
    player.loadModule?.('captions');
    // Reset first so switching between manual 'en' and ASR 'en' always triggers a fresh fetch
    player.setOption('captions', 'track', {});
    const targetTrackOption: Record<string, string> = {
      languageCode: track.languageCode,
      vss_id: track.vssId,
    };
    if (track.kind === 'asr') {
      targetTrackOption.kind = 'asr';
    }
    if (track.name) {
      targetTrackOption.name = track.name;
    }
    player.setOption('captions', 'track', targetTrackOption);
  }

  // Fallback: if player XHR did not populate cache within 1200ms, try direct baseUrl fetch from MAIN world
  window.setTimeout(async () => {
    const afterWait = findCachedEntry(videoId, track);
    if (afterWait) return;

    if (track.baseUrl) {
      await fetchJson3Sidecar(track.baseUrl);
    }

    const finalCheck = findCachedEntry(videoId, track);
    if (!finalCheck) {
      postToContent({
        source: BRIDGE_NAMESPACE,
        direction: 'MAIN_TO_CONTENT',
        type: 'TIMEDTEXT_ERROR',
        videoId,
        reason: '未能在预期时间内从播放器捕获英文字幕数据（timedtext 为空或受限）。',
      });
    }
  }, 1600);
}

function restoreNativeTrack(fallbackNativeTrack: Record<string, unknown> | null): void {
  const player = getMoviePlayer();
  const targetRestore =
    hijackedVideoId !== null ? savedUserNativeTrack : fallbackNativeTrack;
  hijackedVideoId = null;
  savedUserNativeTrack = null;

  if (!player?.setOption) return;
  player.loadModule?.('captions');
  player.setOption('captions', 'track', targetRestore ?? {});
}

function emitTracklistSnapshot(): void {
  const videoId = getCurrentUrlVideoId();
  if (hijackedVideoId && hijackedVideoId !== videoId) {
    hijackedVideoId = null;
    savedUserNativeTrack = null;
  }

  const { transitioning, tracks } = readPlayerCaptionTracks(videoId);
  if (transitioning) {
    postToContent({
      source: BRIDGE_NAMESPACE,
      direction: 'MAIN_TO_CONTENT',
      type: 'PLAYER_TRANSITIONING',
      videoId,
    });
    return;
  }

  const currentNativeTrack =
    hijackedVideoId === videoId ? savedUserNativeTrack : readCurrentNativeTrack();
  postToContent({
    source: BRIDGE_NAMESPACE,
    direction: 'MAIN_TO_CONTENT',
    type: 'TRACKLIST_SNAPSHOT',
    videoId,
    tracks,
    currentNativeTrack,
  });
}

function setupCommandListener(): void {
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source !== window || !ev.data || typeof ev.data !== 'object') return;
    const data = ev.data as Partial<ContentToMainCommand>;
    if (data.source !== BRIDGE_NAMESPACE || data.direction !== 'CONTENT_TO_MAIN') return;

    switch (data.type) {
      case 'QUERY_PLAYER_TRACKS':
        emitTracklistSnapshot();
        break;
      case 'ACTIVATE_CAPTION_TRACK':
        if (data.track) {
          activateTrackInPlayer(data.track);
        }
        break;
      case 'RESTORE_NATIVE_TRACK':
        restoreNativeTrack(data.nativeTrack ?? null);
        break;
    }
  });
}

(function bootstrapMainBridge() {
  const guardKey = '__FOLLOWCUE_MAIN_BRIDGE_INSTALLED__';
  if ((window as unknown as Record<string, boolean>)[guardKey]) {
    return;
  }
  (window as unknown as Record<string, boolean>)[guardKey] = true;

  installNetworkHooks();
  setupCommandListener();
})();
