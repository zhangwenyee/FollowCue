import {
  BRIDGE_NAMESPACE,
  type ContentToMainCommand,
  type MainToContentEvent,
} from '../shared/messages';
import type { CaptionTrackInfo, Json3Payload } from '../shared/types';

interface YouTubeMoviePlayer extends HTMLElement {
  getPlayerResponse?: () => Record<string, unknown> | null;
  getVideoData?: () => { video_id?: string; title?: string } | null;
  getAudioTrack?: () => unknown;
  loadModule?: (moduleName: string) => void;
  toggleSubtitlesOn?: () => void;
  toggleSubtitles?: () => void;
  getOption?: (moduleName: string, optionName: string) => unknown;
  setOption?: (moduleName: string, optionName: string, value: unknown) => void;
}

interface PlayerResponseData {
  videoDetails?: {
    videoId?: string;
    title?: string;
  };
  microformat?: {
    playerMicroformatRenderer?: {
      defaultAudioLanguage?: string;
    };
  };
  streamingData?: {
    adaptiveFormats?: Array<{
      audioTrack?: {
        id?: string;
        displayName?: string;
        audioIsDefault?: boolean;
        isAutoDubbed?: boolean;
      };
    }>;
  };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: Array<Record<string, unknown>>;
      audioTracks?: Array<{
        audioTrackId?: string;
        defaultCaptionTrackIndex?: number;
      }>;
      defaultAudioTrackIndex?: number;
    };
  };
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

const PLACEHOLDER_LANG_CODES = new Set(['und', 'zxx', 'mul', 'mis', 'root']);

function parseLangFromAudioTrackId(audioTrackId: unknown): string | null {
  if (typeof audioTrackId !== 'string' || !audioTrackId.trim()) return null;
  // Format examples: "zh-Hant.4", "en-US.4", "ja.4", "en-US.10;..."
  const [langPart] = audioTrackId.trim().split(/[.;]/);
  if (!langPart) return null;
  const lower = langPart.toLowerCase();
  if (PLACEHOLDER_LANG_CODES.has(lower)) return null;
  if (/^[a-z]{2,3}(-[a-zA-Z0-9]+)*$/.test(langPart)) {
    return langPart;
  }
  return null;
}

export function detectSpokenAudioLanguageFromData(
  liveAudioTrack: unknown,
  resp: PlayerResponseData | null,
  tracks: CaptionTrackInfo[],
  fallbackTitle = '',
): string | null {
  // 1. Authoritative original spoken language from streamingData.adaptiveFormats ('!isAutoDubbed' & '.4')
  const adaptiveFormats = resp?.streamingData?.adaptiveFormats;
  let originalAudioLang: string | null = null;
  if (Array.isArray(adaptiveFormats)) {
    for (const fmt of adaptiveFormats) {
      const at = fmt.audioTrack;
      if (!at?.id || at.isAutoDubbed === true) continue;
      const parsed = parseLangFromAudioTrackId(at.id);
      if (parsed && (at.id.includes('.4') || at.audioIsDefault)) {
        originalAudioLang = parsed;
        break;
      }
    }
  }

  const renderer = resp?.captions?.playerCaptionsTracklistRenderer;
  const audioTracks = renderer?.audioTracks;

  // 2. Original '.4' audioTrackId from captions.audioTracks
  if (!originalAudioLang && Array.isArray(audioTracks) && audioTracks.length > 0) {
    const origAudio = audioTracks.find(
      (a) => typeof a.audioTrackId === 'string' && a.audioTrackId.includes('.4'),
    );
    if (origAudio) {
      originalAudioLang = parseLangFromAudioTrackId(origAudio.audioTrackId);
    }
    if (!originalAudioLang) {
      const defIdx =
        typeof renderer?.defaultAudioTrackIndex === 'number'
          ? renderer.defaultAudioTrackIndex
          : -1;
      if (defIdx >= 0 && defIdx < audioTracks.length) {
        originalAudioLang = parseLangFromAudioTrackId(audioTracks[defIdx].audioTrackId);
      }
    }
  }

  // 3. Check if user explicitly switched live audio track to a different dubbed language
  if (liveAudioTrack && typeof liveAudioTrack === 'object') {
    const trackObj = liveAudioTrack as {
      id?: unknown;
      audioTrackId?: unknown;
      getLanguageInfo?: () => { id?: unknown; name?: unknown } | null;
    };
    let liveLangInfoId: unknown = trackObj.id ?? trackObj.audioTrackId;
    try {
      const info = trackObj.getLanguageInfo?.();
      if (info?.id) liveLangInfoId = info.id;
    } catch {
      // Ignore
    }
    const fromLive = parseLangFromAudioTrackId(liveLangInfoId);
    // Only override originalAudioLang if fromLive actually matches a valid caption track language
    if (
      fromLive &&
      tracks.some(
        (t) =>
          t.languageCode.toLowerCase().split('-')[0] ===
          fromLive.toLowerCase().split('-')[0],
      )
    ) {
      return fromLive;
    }
  }

  if (originalAudioLang) {
    return originalAudioLang;
  }

  // 4. YouTube ASR auto-generated track only exists for the video's true spoken language
  const asrTrack = tracks.find((t) => t.kind === 'asr');
  if (asrTrack) {
    return asrTrack.languageCode;
  }

  // 5. Microformat defaultAudioLanguage set by creator
  const microLang = resp?.microformat?.playerMicroformatRenderer?.defaultAudioLanguage;
  if (
    typeof microLang === 'string' &&
    microLang.trim() &&
    !PLACEHOLDER_LANG_CODES.has(microLang.trim().toLowerCase())
  ) {
    return microLang.trim();
  }

  // 6. defaultCaptionTrackIndex on default audio track
  if (Array.isArray(audioTracks) && audioTracks.length > 0) {
    const defAudioIdx =
      typeof renderer?.defaultAudioTrackIndex === 'number'
        ? renderer.defaultAudioTrackIndex
        : 0;
    const defCapIdx = audioTracks[defAudioIdx]?.defaultCaptionTrackIndex;
    if (typeof defCapIdx === 'number' && defCapIdx >= 0 && defCapIdx < tracks.length) {
      return tracks[defCapIdx].languageCode;
    }
  }

  // 7. Title script heuristic (on zh-CN YouTube, captionTracks[0] is often 'en-US' even on Chinese videos!)
  const title = resp?.videoDetails?.title ?? fallbackTitle;
  if (title) {
    const hasKana = /[\u3040-\u30ff]/.test(title);
    const hasHangul = /[\uac00-\ud7af]/.test(title);
    const hasHanzi = /[\u4e00-\u9fff]/.test(title);

    if (hasKana && tracks.some((t) => t.languageCode.toLowerCase().startsWith('ja'))) {
      return 'ja';
    }
    if (hasHangul && tracks.some((t) => t.languageCode.toLowerCase().startsWith('ko'))) {
      return 'ko';
    }
    if (
      hasHanzi &&
      !hasKana &&
      tracks.some((t) => /^(zh|yue)/i.test(t.languageCode))
    ) {
      return 'zh';
    }
  }

  return tracks[0]?.languageCode ?? null;
}

function readPlayerCaptionTracks(expectedVideoId: string | null): {
  transitioning: boolean;
  detectedAudioLanguage: string | null;
  tracks: CaptionTrackInfo[];
} {
  const player = getMoviePlayer();
  let rawCaptionTracks: Array<Record<string, unknown>> | null = null;
  let matchedResp: PlayerResponseData | null = null;

  const playerResp = player?.getPlayerResponse?.() as PlayerResponseData | undefined | null;
  const liveVideoId =
    playerResp?.videoDetails?.videoId ?? player?.getVideoData?.()?.video_id ?? null;

  if (expectedVideoId && liveVideoId && liveVideoId !== expectedVideoId) {
    return { transitioning: true, detectedAudioLanguage: null, tracks: [] };
  }

  if (
    player?.classList.contains('ad-showing') ||
    player?.classList.contains('ad-interrupting')
  ) {
    const initialResp = (window as unknown as { ytInitialPlayerResponse?: PlayerResponseData })
      .ytInitialPlayerResponse;
    if (initialResp && initialResp.videoDetails?.videoId === expectedVideoId) {
      matchedResp = initialResp;
      rawCaptionTracks =
        initialResp.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? null;
    } else if (!liveVideoId || liveVideoId !== expectedVideoId) {
      return { transitioning: true, detectedAudioLanguage: null, tracks: [] };
    }
  }

  if (
    !rawCaptionTracks &&
    playerResp &&
    (!expectedVideoId || playerResp.videoDetails?.videoId === expectedVideoId)
  ) {
    matchedResp = playerResp;
    rawCaptionTracks =
      playerResp.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? null;
  }

  if (!rawCaptionTracks) {
    const initialResp = (window as unknown as { ytInitialPlayerResponse?: PlayerResponseData })
      .ytInitialPlayerResponse;
    if (
      initialResp &&
      (!expectedVideoId || initialResp.videoDetails?.videoId === expectedVideoId)
    ) {
      matchedResp = initialResp;
      rawCaptionTracks =
        initialResp.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? null;
    }
  }

  // Require matchedResp when expectedVideoId is known so SPA transitions never guess without audioTracks metadata
  if (
    !rawCaptionTracks &&
    matchedResp &&
    player?.getOption &&
    (!expectedVideoId || liveVideoId === expectedVideoId)
  ) {
    player.loadModule?.('captions');
    const moduleList = player.getOption('captions', 'tracklist');
    if (Array.isArray(moduleList) && moduleList.length > 0) {
      rawCaptionTracks = moduleList as Array<Record<string, unknown>>;
    }
  }

  if (!rawCaptionTracks || rawCaptionTracks.length === 0) {
    if (expectedVideoId && !matchedResp) {
      return { transitioning: true, detectedAudioLanguage: null, tracks: [] };
    }
    return { transitioning: false, detectedAudioLanguage: null, tracks: [] };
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
      rawName: name,
      kind,
      vssId: vssId || (isAsr ? `a.${languageCode}` : `.${languageCode}`),
      isTranslatable: Boolean(raw.isTranslatable),
      baseUrl,
    });
  }

  let liveAudio: unknown = null;
  try {
    liveAudio = player?.getAudioTrack?.() ?? null;
  } catch {
    liveAudio = null;
  }
  const fallbackTitle =
    player?.getVideoData?.()?.title || document.title.replace(/\s*-\s*YouTube$/i, '');

  const detectedAudioLanguage = detectSpokenAudioLanguageFromData(
    liveAudio,
    matchedResp ?? playerResp ?? null,
    tracks,
    fallbackTitle,
  );

  return { transitioning: false, detectedAudioLanguage, tracks };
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
    // Ignore YouTube machine-translated timedtext responses (tlang=...)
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
    // Non-JSON response; ignored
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
  const applyTrackOnPlayer = () => {
    if (!player?.setOption) return;
    player.loadModule?.('captions');
    player.toggleSubtitlesOn?.();

    const liveTracklist = player.getOption?.('captions', 'tracklist');
    let exactNativeObj: Record<string, unknown> | null = null;
    if (Array.isArray(liveTracklist)) {
      exactNativeObj =
        (liveTracklist as Array<Record<string, unknown>>).find((item) => {
          const itemVss = String(item.vss_id ?? item.vssId ?? '');
          if (itemVss && track.vssId && itemVss === track.vssId) {
            return true;
          }
          const itemLang = String(item.languageCode ?? '');
          const itemIsAsr = item.kind === 'asr' || itemVss.startsWith('a.');
          return itemLang === track.languageCode && itemIsAsr === (track.kind === 'asr');
        }) ?? null;
    }

    const fallbackTrackOption: Record<string, string> = {
      languageCode: track.languageCode,
      vss_id: track.vssId,
    };
    if (track.kind === 'asr') {
      fallbackTrackOption.kind = 'asr';
    }
    const nativeName = track.rawName ?? track.name;
    if (nativeName) {
      fallbackTrackOption.name = nativeName;
    }

    player.setOption('captions', 'track', {});
    player.setOption('captions', 'track', exactNativeObj ?? fallbackTrackOption);
  };

  applyTrackOnPlayer();
  // Retry once after 180ms in case loadModule('captions') initialized asynchronously
  window.setTimeout(() => {
    if (!findCachedEntry(videoId, track)) {
      applyTrackOnPlayer();
    }
  }, 180);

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
        reason: '未能在预期时间内从播放器捕获原声字幕数据（timedtext 为空或受限）。',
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

  const { transitioning, detectedAudioLanguage, tracks } =
    readPlayerCaptionTracks(videoId);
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
    detectedAudioLanguage,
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
  if (typeof window === 'undefined') {
    return;
  }
  const guardKey = '__FOLLOWCUE_MAIN_BRIDGE_INSTALLED__';
  if ((window as unknown as Record<string, boolean>)[guardKey]) {
    return;
  }
  (window as unknown as Record<string, boolean>)[guardKey] = true;

  installNetworkHooks();
  setupCommandListener();
})();
