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
const SESSION_FORWARD_PARAMS = [
  'pot',
  'c',
  'cver',
  'cplayer',
  'cbr',
  'cbrver',
  'cos',
  'cosver',
  'xorb',
  'xobt',
  'xovt',
] as const;

const capturedCache = new Map<string, CapturedEntry>();
const playerSessionParamsByVideo = new Map<string, Record<string, string>>();
const signedTimedTextUrlByTrack = new Map<string, string>();
const lastTimedTextReqAtByTrack = new Map<string, number>();
let activeTrackRequestSeq = 0;
let pendingPlayRetryCleanup: (() => void) | null = null;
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
      if (
        defIdx >= 0 &&
        defIdx < audioTracks.length &&
        !String(audioTracks[defIdx].audioTrackId ?? '').includes('.10')
      ) {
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

  // 4. Single YouTube ASR auto-generated track uniquely identifies spoken language
  // (When >1 ASR tracks exist, YouTube Auto-Dubbing generated translated ASR tracks like a.ar, a.fr, etc.)
  const asrTracks = tracks.filter((t) => t.kind === 'asr');
  if (asrTracks.length === 1) {
    return asrTracks[0].languageCode;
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

  // 6. defaultCaptionTrackIndex on original/default audio track
  if (Array.isArray(audioTracks) && audioTracks.length > 0) {
    const origIdx = audioTracks.findIndex(
      (a) => typeof a.audioTrackId === 'string' && a.audioTrackId.includes('.4'),
    );
    const targetAudioIdx =
      origIdx >= 0
        ? origIdx
        : typeof renderer?.defaultAudioTrackIndex === 'number'
          ? renderer.defaultAudioTrackIndex
          : 0;
    const defCapIdx = audioTracks[targetAudioIdx]?.defaultCaptionTrackIndex;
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
    const rawVss = urlObj.searchParams.get('vss_id') || '';
    const kind =
      urlObj.searchParams.get('kind') === 'asr' || rawVss.startsWith('a.')
        ? 'asr'
        : 'manual';
    const vssId = rawVss || (kind === 'asr' ? `a.${languageCode}` : `.${languageCode}`);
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

function recordPlayerTimedTextUrl(rawUrl: string): void {
  try {
    const urlObj = new URL(rawUrl, window.location.origin);
    if (urlObj.searchParams.get(INTERNAL_FETCH_PARAM) === '1') return;

    const videoId = urlObj.searchParams.get('v') || getCurrentUrlVideoId();
    if (!videoId) return;

    // Capture session / Proof-of-Origin Token (pot) parameters generated by YouTube player
    const existingParams = playerSessionParamsByVideo.get(videoId) ?? {};
    for (const key of SESSION_FORWARD_PARAMS) {
      const val = urlObj.searchParams.get(key);
      if (val) {
        existingParams[key] = val;
      }
    }
    if (Object.keys(existingParams).length > 0) {
      playerSessionParamsByVideo.set(videoId, existingParams);
      if (playerSessionParamsByVideo.size > 16) {
        const oldest = playerSessionParamsByVideo.keys().next().value;
        if (oldest) playerSessionParamsByVideo.delete(oldest);
      }
    }

    const lang = urlObj.searchParams.get('lang') || '';
    const rawVss = urlObj.searchParams.get('vss_id') || '';
    const kind =
      urlObj.searchParams.get('kind') === 'asr' || rawVss.startsWith('a.')
        ? 'asr'
        : 'manual';
    if (lang) {
      const trackReqKey = `${videoId}|${lang}:${kind}`;
      lastTimedTextReqAtByTrack.set(trackReqKey, Date.now());
      if (lastTimedTextReqAtByTrack.size > 32) {
        const oldest = lastTimedTextReqAtByTrack.keys().next().value;
        if (oldest) lastTimedTextReqAtByTrack.delete(oldest);
      }

      const cleanClone = new URL(urlObj.toString());
      cleanClone.searchParams.delete('tlang');
      cleanClone.searchParams.set('fmt', 'json3');
      signedTimedTextUrlByTrack.set(trackReqKey, cleanClone.toString());
      if (signedTimedTextUrlByTrack.size > 32) {
        const oldest = signedTimedTextUrlByTrack.keys().next().value;
        if (oldest) signedTimedTextUrlByTrack.delete(oldest);
      }
    }
  } catch {
    // Ignore malformed URLs
  }
}

function enrichUrlWithSessionParams(rawUrl: string, videoId: string | null): string {
  if (!videoId) return rawUrl;
  const sessionParams = playerSessionParamsByVideo.get(videoId);
  if (!sessionParams) return rawUrl;
  try {
    const urlObj = new URL(rawUrl, window.location.origin);
    for (const [k, v] of Object.entries(sessionParams)) {
      if (!urlObj.searchParams.has(k)) {
        urlObj.searchParams.set(k, v);
      }
    }
    return urlObj.toString();
  } catch {
    return rawUrl;
  }
}

async function fetchJson3Sidecar(originalUrl: string): Promise<void> {
  try {
    const urlObj = new URL(originalUrl, window.location.origin);
    if (urlObj.searchParams.get(INTERNAL_FETCH_PARAM) === '1') return;

    // Strip tlang so even if YouTube player had auto-translate active, we fetch the clean original language json3 using its valid pot token!
    urlObj.searchParams.delete('tlang');
    urlObj.searchParams.set('fmt', 'json3');
    urlObj.searchParams.set(INTERNAL_FETCH_PARAM, '1');

    const vid = urlObj.searchParams.get('v') || getCurrentUrlVideoId();
    const enriched = enrichUrlWithSessionParams(urlObj.toString(), vid);

    const resp = await window.fetch(enriched, { credentials: 'same-origin' });
    if (!resp.ok) return;
    const text = await resp.text();
    if (text && text.trim()) {
      handleTimedTextJsonText(enriched, text);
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
      recordPlayerTimedTextUrl(urlStr);
    }
    return (origOpen as Function).apply(this, [method, url, ...rest]);
  };

  OriginalXHR.prototype.send = function (
    this: XMLHttpRequest & { _fcTimedTextUrl?: string },
    body?: Document | XMLHttpRequestBodyInit | null,
  ) {
    const trackedUrl = this._fcTimedTextUrl;
    if (trackedUrl) {
      recordPlayerTimedTextUrl(trackedUrl);
      this.addEventListener('load', () => {
        try {
          const urlObj = new URL(trackedUrl, window.location.origin);
          const fmt = urlObj.searchParams.get('fmt');
          const hasTlang = Boolean(urlObj.searchParams.get('tlang'));
          if (
            fmt === 'json3' &&
            !hasTlang &&
            typeof this.responseText === 'string' &&
            this.responseText.trim()
          ) {
            handleTimedTextJsonText(trackedUrl, this.responseText);
          } else {
            // Re-fetch clean untranslated json3 preserving the player's valid pot token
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

    const isPlayerTimedText =
      urlStr.includes('/api/timedtext') && !urlStr.includes(`${INTERNAL_FETCH_PARAM}=1`);
    if (isPlayerTimedText) {
      recordPlayerTimedTextUrl(urlStr);
    }

    const response = await origFetch.call(window, input, init);

    if (isPlayerTimedText) {
      try {
        const urlObj = new URL(urlStr, window.location.origin);
        const hasTlang = Boolean(urlObj.searchParams.get('tlang'));
        if (urlObj.searchParams.get('fmt') === 'json3' && !hasTlang) {
          const cloned = response.clone();
          void cloned.text().then((text) => {
            if (text && text.trim()) {
              handleTimedTextJsonText(urlStr, text);
            } else {
              void fetchJson3Sidecar(urlStr);
            }
          });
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

function clearPendingPlayRetry(): void {
  if (pendingPlayRetryCleanup) {
    pendingPlayRetryCleanup();
    pendingPlayRetryCleanup = null;
  }
}

function activateTrackInPlayer(track: CaptionTrackInfo): void {
  clearPendingPlayRetry();
  const seq = ++activeTrackRequestSeq;
  const videoId = getCurrentUrlVideoId();
  if (hijackedVideoId !== videoId) {
    savedUserNativeTrack = readCurrentNativeTrack();
    hijackedVideoId = videoId;
  }

  const emitCachedIfAvailable = (): boolean => {
    const hit = findCachedEntry(videoId, track);
    if (!hit) return false;
    postToContent({
      source: BRIDGE_NAMESPACE,
      direction: 'MAIN_TO_CONTENT',
      type: 'TIMEDTEXT_CAPTURED',
      videoId: hit.videoId,
      languageCode: hit.languageCode,
      kind: hit.kind,
      vssId: hit.vssId,
      name: hit.name,
      url: hit.url,
      payload: hit.payload,
    });
    return true;
  };

  if (emitCachedIfAvailable()) {
    return;
  }

  const tryApplyTrackOnPlayer = (resetFirst: boolean): boolean => {
    const player = getMoviePlayer();
    if (!player?.setOption) return false;
    if (
      player.classList.contains('ad-showing') ||
      player.classList.contains('ad-interrupting')
    ) {
      return false;
    }

    player.loadModule?.('captions');
    player.toggleSubtitlesOn?.();

    const liveTracklist = player.getOption?.('captions', 'tracklist');
    let exactNativeObj: Record<string, unknown> | null = null;
    if (Array.isArray(liveTracklist)) {
      const matched =
        (liveTracklist as Array<Record<string, unknown>>).find((item) => {
          const itemVss = String(item.vss_id ?? item.vssId ?? '');
          if (itemVss && track.vssId && itemVss === track.vssId) {
            return true;
          }
          const itemLang = String(item.languageCode ?? '');
          const itemIsAsr = item.kind === 'asr' || itemVss.startsWith('a.');
          return itemLang === track.languageCode && itemIsAsr === (track.kind === 'asr');
        }) ?? null;

      if (matched) {
        if (matched.translationLanguage || matched.translationLanguageCode) {
          exactNativeObj = Object.assign(
            Object.create(Object.getPrototypeOf(matched)),
            matched,
          );
          delete exactNativeObj!.translationLanguage;
          delete exactNativeObj!.translationLanguageCode;
        } else {
          // Preserve exact Closure Compiler instance reference & prototype untouched
          exactNativeObj = matched;
        }
      }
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

    if (resetFirst) {
      player.setOption('captions', 'track', {});
    }
    player.setOption('captions', 'track', exactNativeObj ?? fallbackTrackOption);

    return Array.isArray(liveTracklist) && liveTracklist.length > 0;
  };

  const trackReqKey = `${videoId ?? 'unknown'}|${track.languageCode}:${track.kind}`;

  const trySidecarRecovery = async (): Promise<boolean> => {
    const signedUrl = signedTimedTextUrlByTrack.get(trackReqKey);
    if (signedUrl) {
      await fetchJson3Sidecar(signedUrl);
      if (emitCachedIfAvailable()) return true;
    }

    if (track.baseUrl) {
      await fetchJson3Sidecar(track.baseUrl);
      if (emitCachedIfAvailable()) return true;
    }
    return false;
  };

  let hasAppliedWithLoadedModule = tryApplyTrackOnPlayer(true);
  let lastApplyAt = Date.now();
  let hasNudgedReset = false;
  let elapsedNonAdMs = 0;
  const pollIntervalMs = 320;
  const maxWaitMs = 8000;

  const pollStep = async () => {
    if (seq !== activeTrackRequestSeq || getCurrentUrlVideoId() !== videoId) {
      return;
    }
    if (emitCachedIfAvailable()) {
      return;
    }

    const player = getMoviePlayer();
    const isAdShowing = Boolean(
      player?.classList.contains('ad-showing') ||
        player?.classList.contains('ad-interrupting'),
    );

    if (isAdShowing) {
      window.setTimeout(() => void pollStep(), 450);
      return;
    }

    elapsedNonAdMs += pollIntervalMs;

    const lastTrackReqAt = lastTimedTextReqAtByTrack.get(trackReqKey) ?? 0;
    const recentTargetTimedTextOpened =
      lastTrackReqAt > 0 && Date.now() - lastTrackReqAt < 2200;

    if (!recentTargetTimedTextOpened) {
      if (!hasAppliedWithLoadedModule) {
        hasAppliedWithLoadedModule = tryApplyTrackOnPlayer(true);
        if (hasAppliedWithLoadedModule) {
          lastApplyAt = Date.now();
        }
      } else if (!hasNudgedReset && Date.now() - lastApplyAt >= 1800) {
        hasNudgedReset = true;
        // Nudge native CC button if player kept captions dormant (native container remains hidden by CSS)
        const ccBtn = player?.querySelector(
          '.ytp-subtitles-button',
        ) as HTMLButtonElement | null;
        if (ccBtn && ccBtn.getAttribute('aria-pressed') === 'false') {
          ccBtn.click();
        }
        tryApplyTrackOnPlayer(true);
        lastApplyAt = Date.now();
      }
    } else if (Date.now() - lastTrackReqAt >= 1100) {
      // A timedtext request for our target track was opened earlier; if response hasn't landed yet, try signed sidecar
      if (await trySidecarRecovery()) {
        return;
      }
    }

    if (elapsedNonAdMs < maxWaitMs) {
      window.setTimeout(() => void pollStep(), pollIntervalMs);
      return;
    }

    if (await trySidecarRecovery()) {
      return;
    }

    const videoEl = player?.querySelector(
      'video.html5-main-video',
    ) as HTMLVideoElement | null;
    if (videoEl && videoEl.paused) {
      // Video is sitting paused before playback: arm automatic activation on play/seek without flashing false error
      const onResume = () => {
        clearPendingPlayRetry();
        if (getCurrentUrlVideoId() === videoId && !findCachedEntry(videoId, track)) {
          activateTrackInPlayer(track);
        }
      };
      videoEl.addEventListener('play', onResume, { once: true });
      videoEl.addEventListener('seeked', onResume, { once: true });
      pendingPlayRetryCleanup = () => {
        videoEl.removeEventListener('play', onResume);
        videoEl.removeEventListener('seeked', onResume);
      };
      return;
    }

    postToContent({
      source: BRIDGE_NAMESPACE,
      direction: 'MAIN_TO_CONTENT',
      type: 'TIMEDTEXT_ERROR',
      videoId,
      reason: '未能在预期时间内从播放器捕获原声字幕数据（timedtext 为空或受限）。',
    });
  };

  window.setTimeout(() => void pollStep(), pollIntervalMs);
}

function restoreNativeTrack(fallbackNativeTrack: Record<string, unknown> | null): void {
  clearPendingPlayRetry();
  activeTrackRequestSeq++;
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
