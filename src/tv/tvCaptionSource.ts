import { rankAvailableSourceTracks } from '../content/captionSource';
import type { CaptionTrackInfo, Json3Payload } from '../shared/types';

const INTERNAL_FETCH_PARAM = '_fc_json3';
const HIDE_NATIVE_STYLE_ID = 'followcue-tv-hide-native';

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

const PLACEHOLDER_LANG_CODES = new Set(['und', 'zxx', 'mul', 'mis', 'root']);

interface PlayerResponseShape {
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

export interface PlayerCaptionContext {
  videoId: string | null;
  detectedAudioLanguage: string | null;
  tracks: CaptionTrackInfo[];
}

export function extractVideoIdFromTvLocation(href: string): string | null {
  try {
    const parsed = new URL(href, 'https://www.youtube.com');
    const directV = parsed.searchParams.get('v');
    if (directV) return directV;

    if (parsed.hash) {
      const hashStr = parsed.hash.replace(/^#/, '');
      const queryIdx = hashStr.indexOf('?');
      if (queryIdx !== -1) {
        const hashParams = new URLSearchParams(hashStr.slice(queryIdx + 1));
        const hashV = hashParams.get('v');
        if (hashV) return hashV;
      }
      const watchMatch = hashStr.match(/[?&]v=([a-zA-Z0-9_-]+)/);
      if (watchMatch) return watchMatch[1];
    }

    const shortsMatch = parsed.pathname.match(/\/shorts\/([a-zA-Z0-9_-]+)/);
    return shortsMatch ? shortsMatch[1] : null;
  } catch {
    return null;
  }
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

function parseLangFromAudioTrackId(audioTrackId: unknown): string | null {
  if (typeof audioTrackId !== 'string' || !audioTrackId.trim()) return null;
  const [langPart] = audioTrackId.trim().split(/[.;]/);
  if (!langPart) return null;
  if (PLACEHOLDER_LANG_CODES.has(langPart.toLowerCase())) return null;
  if (/^[a-z]{2,3}(-[a-zA-Z0-9]+)*$/.test(langPart)) {
    return langPart;
  }
  return null;
}

function detectOriginalAudioLanguage(
  resp: PlayerResponseShape,
  tracks: CaptionTrackInfo[],
): string | null {
  const adaptiveFormats = resp.streamingData?.adaptiveFormats;
  if (Array.isArray(adaptiveFormats)) {
    for (const fmt of adaptiveFormats) {
      const at = fmt.audioTrack;
      if (!at?.id || at.isAutoDubbed === true) continue;
      const parsed = parseLangFromAudioTrackId(at.id);
      if (parsed && (at.id.includes('.4') || at.audioIsDefault)) {
        return parsed;
      }
    }
  }

  const renderer = resp.captions?.playerCaptionsTracklistRenderer;
  const audioTracks = renderer?.audioTracks;
  if (Array.isArray(audioTracks) && audioTracks.length > 0) {
    const origAudio = audioTracks.find(
      (a) => typeof a.audioTrackId === 'string' && a.audioTrackId.includes('.4'),
    );
    if (origAudio) {
      const parsed = parseLangFromAudioTrackId(origAudio.audioTrackId);
      if (parsed) return parsed;
    }
    const defIdx =
      typeof renderer?.defaultAudioTrackIndex === 'number'
        ? renderer.defaultAudioTrackIndex
        : -1;
    if (
      defIdx >= 0 &&
      defIdx < audioTracks.length &&
      !String(audioTracks[defIdx].audioTrackId ?? '').includes('.10')
    ) {
      const parsed = parseLangFromAudioTrackId(audioTracks[defIdx].audioTrackId);
      if (parsed) return parsed;
    }
  }

  const asrTracks = tracks.filter((t) => t.kind === 'asr');
  if (asrTracks.length === 1) {
    return asrTracks[0].languageCode;
  }

  const microLang = resp.microformat?.playerMicroformatRenderer?.defaultAudioLanguage;
  if (
    typeof microLang === 'string' &&
    microLang.trim() &&
    !PLACEHOLDER_LANG_CODES.has(microLang.trim().toLowerCase())
  ) {
    return microLang.trim();
  }

  if (Array.isArray(audioTracks) && audioTracks.length > 0) {
    const targetIdx =
      typeof renderer?.defaultAudioTrackIndex === 'number'
        ? renderer.defaultAudioTrackIndex
        : 0;
    const defCapIdx = audioTracks[targetIdx]?.defaultCaptionTrackIndex;
    if (typeof defCapIdx === 'number' && defCapIdx >= 0 && defCapIdx < tracks.length) {
      return tracks[defCapIdx].languageCode;
    }
  }

  const title = resp.videoDetails?.title ?? '';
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

/**
 * Extracts ranked caption tracks and original audio language from a YouTube player payload.
 */
export function extractPlayerCaptionContext(payload: unknown): PlayerCaptionContext {
  if (!payload || typeof payload !== 'object') {
    return { videoId: null, detectedAudioLanguage: null, tracks: [] };
  }
  const resp = payload as PlayerResponseShape;
  const videoId =
    typeof resp.videoDetails?.videoId === 'string' && resp.videoDetails.videoId.trim()
      ? resp.videoDetails.videoId.trim()
      : null;

  const rawTracks = resp.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!Array.isArray(rawTracks) || rawTracks.length === 0) {
    return { videoId, detectedAudioLanguage: null, tracks: [] };
  }

  const parsedTracks: CaptionTrackInfo[] = [];
  for (const raw of rawTracks) {
    if (!raw || typeof raw !== 'object') continue;
    const languageCode = String(raw.languageCode ?? '').trim();
    if (!languageCode) continue;
    const vssId = String(raw.vssId ?? raw.vss_id ?? '').trim();
    const isAsr = raw.kind === 'asr' || vssId.startsWith('a.');
    const kind = isAsr ? 'asr' : 'manual';
    const name = extractTrackName(raw.name ?? raw.displayName, languageCode, isAsr);
    const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl : undefined;
    const id = vssId || `${languageCode}:${kind}:${name}`;

    parsedTracks.push({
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

  const detectedAudioLanguage = detectOriginalAudioLanguage(resp, parsedTracks);
  const rankedTracks = rankAvailableSourceTracks(parsedTracks, detectedAudioLanguage);
  return { videoId, detectedAudioLanguage, tracks: rankedTracks };
}

/**
 * Rewrites a YouTube caption baseUrl to return untranslated json3 and forwards captured session params (e.g. `pot`).
 */
export function buildJson3TimedTextUrl(
  baseUrl: string,
  sessionParams?: Record<string, string>,
  origin = 'https://www.youtube.com',
): string {
  const urlObj = new URL(baseUrl, origin);
  urlObj.searchParams.delete('tlang');
  urlObj.searchParams.set('fmt', 'json3');
  if (sessionParams) {
    for (const [k, v] of Object.entries(sessionParams)) {
      if (v && !urlObj.searchParams.has(k)) {
        urlObj.searchParams.set(k, v);
      }
    }
  }
  return urlObj.toString();
}

export interface TvCaptionSourceCallbacks {
  onContextUpdated?: (ctx: PlayerCaptionContext) => void;
  onJson3Captured?: (videoId: string, trackKey: string, payload: Json3Payload) => void;
}

interface CapturedJson3Entry {
  videoId: string;
  languageCode: string;
  kind: 'manual' | 'asr';
  vssId: string;
  payload: Json3Payload;
}

/**
 * Non-intrusive network & player caption source for youtube.com/tv inside Cobalt.
 */
export class TvCaptionSource {
  private callbacks: TvCaptionSourceCallbacks;
  private contextByVideo = new Map<string, PlayerCaptionContext>();
  private sessionParamsByVideo = new Map<string, Record<string, string>>();
  private signedUrlByTrack = new Map<string, string>();
  private capturedJson3 = new Map<string, CapturedJson3Entry>();

  private installed = false;
  private origFetch: typeof window.fetch | null = null;
  private origXhrOpen: typeof XMLHttpRequest.prototype.open | null = null;
  private origXhrSend: typeof XMLHttpRequest.prototype.send | null = null;

  constructor(callbacks: TvCaptionSourceCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public install(): void {
    if (this.installed || typeof window === 'undefined') return;
    this.installed = true;

    this.installFetchHook();
    this.installXhrHook();
    this.trySeedFromGlobals();
  }

  public destroy(): void {
    if (!this.installed || typeof window === 'undefined') return;
    this.installed = false;

    if (this.origFetch) {
      window.fetch = this.origFetch;
      this.origFetch = null;
    }
    if (this.origXhrOpen && typeof window.XMLHttpRequest === 'function') {
      window.XMLHttpRequest.prototype.open = this.origXhrOpen;
      this.origXhrOpen = null;
    }
    if (this.origXhrSend && typeof window.XMLHttpRequest === 'function') {
      window.XMLHttpRequest.prototype.send = this.origXhrSend;
      this.origXhrSend = null;
    }
    this.setNativeCaptionsHidden(false);
  }

  public getContext(videoId: string): PlayerCaptionContext | null {
    const cached = this.contextByVideo.get(videoId);
    if (cached) return cached;
    this.trySeedFromGlobals(videoId);
    return this.contextByVideo.get(videoId) ?? null;
  }

  public setNativeCaptionsHidden(hidden: boolean): void {
    if (typeof document === 'undefined') return;
    const existing = document.getElementById(HIDE_NATIVE_STYLE_ID);
    if (!hidden) {
      if (existing?.parentNode) existing.parentNode.removeChild(existing);
      return;
    }
    if (existing) return;

    const root = document.head || document.documentElement;
    if (!root) return;
    const style = document.createElement('style');
    style.id = HIDE_NATIVE_STYLE_ID;
    style.textContent =
      '.caption-window, .ytp-caption-window-container, ytlr-caption-window, .html5-captions-window-container { opacity: 0 !important; pointer-events: none !important; }';
    root.appendChild(style);
  }

  public async loadTrackJson3(
    videoId: string,
    track: CaptionTrackInfo,
  ): Promise<Json3Payload | null> {
    const byVss = this.capturedJson3.get(`${videoId}|${track.vssId}`);
    if (byVss) return byVss.payload;

    const byLangKind = this.capturedJson3.get(
      `${videoId}|${track.languageCode}:${track.kind}`,
    );
    if (byLangKind) return byLangKind.payload;

    const origin =
      typeof window !== 'undefined' && window.location
        ? window.location.origin
        : 'https://www.youtube.com';

    const signedUrl = this.signedUrlByTrack.get(
      `${videoId}|${track.languageCode}:${track.kind}`,
    );
    const sessionParams = this.sessionParamsByVideo.get(videoId);
    const targetRaw = signedUrl || track.baseUrl;
    if (!targetRaw) return null;

    const fetchUrl = new URL(buildJson3TimedTextUrl(targetRaw, sessionParams, origin));
    fetchUrl.searchParams.set(INTERNAL_FETCH_PARAM, '1');

    const doFetch = this.origFetch ?? window.fetch.bind(window);
    try {
      const resp = await doFetch(fetchUrl.toString(), { credentials: 'include' });
      if (!resp.ok) return null;
      const text = await resp.text();
      if (!text.trim()) return null;
      const parsed = JSON.parse(text) as Json3Payload;
      if (!parsed || !Array.isArray(parsed.events)) return null;
      this.storeCapturedJson3(videoId, track.languageCode, track.kind, track.vssId, parsed);
      return parsed;
    } catch {
      return null;
    }
  }

  private trySeedFromGlobals(expectedVideoId?: string): void {
    try {
      const w = window as unknown as {
        ytInitialPlayerResponse?: unknown;
      };
      if (w.ytInitialPlayerResponse) {
        this.ingestPlayerResponseObject(w.ytInitialPlayerResponse);
      }
      const moviePlayer = document.getElementById('movie_player') as {
        getPlayerResponse?: () => unknown;
      } | null;
      const liveResp = moviePlayer?.getPlayerResponse?.();
      if (liveResp) {
        const ctx = extractPlayerCaptionContext(liveResp);
        if (!expectedVideoId || ctx.videoId === expectedVideoId) {
          this.ingestPlayerResponseObject(liveResp);
        }
      }
    } catch {
      // Ignore global inspection errors on Cobalt
    }
  }

  private ingestPlayerResponseObject(payload: unknown): void {
    const ctx = extractPlayerCaptionContext(payload);
    if (!ctx.videoId) return;
    this.contextByVideo.set(ctx.videoId, ctx);
    if (this.contextByVideo.size > 16) {
      const oldest = this.contextByVideo.keys().next().value;
      if (oldest) this.contextByVideo.delete(oldest);
    }
    this.callbacks.onContextUpdated?.(ctx);
  }

  private recordTimedTextUrl(rawUrl: string): void {
    try {
      const origin = window.location?.origin || 'https://www.youtube.com';
      const urlObj = new URL(rawUrl, origin);
      if (urlObj.searchParams.get(INTERNAL_FETCH_PARAM) === '1') return;

      const videoId =
        urlObj.searchParams.get('v') ||
        extractVideoIdFromTvLocation(window.location?.href ?? '');
      if (!videoId) return;

      const existing = this.sessionParamsByVideo.get(videoId) ?? {};
      for (const key of SESSION_FORWARD_PARAMS) {
        const val = urlObj.searchParams.get(key);
        if (val) existing[key] = val;
      }
      if (Object.keys(existing).length > 0) {
        this.sessionParamsByVideo.set(videoId, existing);
      }

      const lang = urlObj.searchParams.get('lang') || '';
      const rawVss = urlObj.searchParams.get('vss_id') || '';
      const kind: 'manual' | 'asr' =
        urlObj.searchParams.get('kind') === 'asr' || rawVss.startsWith('a.')
          ? 'asr'
          : 'manual';
      if (lang) {
        const cleanUrl = buildJson3TimedTextUrl(urlObj.toString(), existing, origin);
        this.signedUrlByTrack.set(`${videoId}|${lang}:${kind}`, cleanUrl);
      }
    } catch {
      // Ignore malformed timedtext URL
    }
  }

  private storeCapturedJson3(
    videoId: string,
    languageCode: string,
    kind: 'manual' | 'asr',
    vssId: string,
    payload: Json3Payload,
  ): void {
    const entry: CapturedJson3Entry = {
      videoId,
      languageCode,
      kind,
      vssId,
      payload,
    };
    const keyVss = `${videoId}|${vssId}`;
    const keyLang = `${videoId}|${languageCode}:${kind}`;
    this.capturedJson3.set(keyVss, entry);
    this.capturedJson3.set(keyLang, entry);
    if (this.capturedJson3.size > 24) {
      const oldest = this.capturedJson3.keys().next().value;
      if (oldest) this.capturedJson3.delete(oldest);
    }
    this.callbacks.onJson3Captured?.(videoId, keyVss, payload);
  }

  private handleTimedTextResponse(rawUrl: string, text: string): void {
    try {
      const origin = window.location?.origin || 'https://www.youtube.com';
      const urlObj = new URL(rawUrl, origin);
      if (urlObj.searchParams.get('tlang')) return;

      const fmt = urlObj.searchParams.get('fmt');
      if (fmt === 'json3' && text.trim()) {
        const parsed = JSON.parse(text) as Json3Payload;
        if (!parsed || !Array.isArray(parsed.events)) return;
        const videoId =
          urlObj.searchParams.get('v') ||
          extractVideoIdFromTvLocation(window.location?.href ?? '');
        const lang = urlObj.searchParams.get('lang') || '';
        if (!videoId || !lang) return;
        const rawVss = urlObj.searchParams.get('vss_id') || '';
        const kind: 'manual' | 'asr' =
          urlObj.searchParams.get('kind') === 'asr' || rawVss.startsWith('a.')
            ? 'asr'
            : 'manual';
        const vssId = rawVss || (kind === 'asr' ? `a.${lang}` : `.${lang}`);
        this.storeCapturedJson3(videoId, lang, kind, vssId, parsed);
        return;
      }

      // Non-json3 response from YouTube TV: fetch untranslated json3 sidecar preserving pot
      if (urlObj.searchParams.get(INTERNAL_FETCH_PARAM) !== '1') {
        void this.fetchSidecarJson3(rawUrl);
      }
    } catch {
      // Ignore non-JSON payloads
    }
  }

  private async fetchSidecarJson3(rawUrl: string): Promise<void> {
    try {
      const origin = window.location?.origin || 'https://www.youtube.com';
      const videoId =
        new URL(rawUrl, origin).searchParams.get('v') ||
        extractVideoIdFromTvLocation(window.location?.href ?? '');
      const sidecar = new URL(
        buildJson3TimedTextUrl(
          rawUrl,
          videoId ? this.sessionParamsByVideo.get(videoId) : undefined,
          origin,
        ),
      );
      sidecar.searchParams.set(INTERNAL_FETCH_PARAM, '1');
      const doFetch = this.origFetch ?? window.fetch.bind(window);
      const resp = await doFetch(sidecar.toString(), { credentials: 'include' });
      if (!resp.ok) return;
      const body = await resp.text();
      if (body.trim()) {
        this.handleTimedTextResponse(sidecar.toString(), body);
      }
    } catch {
      // Ignore sidecar fetch failure
    }
  }

  private installFetchHook(): void {
    if (typeof window.fetch !== 'function') return;
    const origFetch = window.fetch;
    this.origFetch = origFetch;
    const self = this;

    window.fetch = async function (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof Request
            ? input.url
            : String(input);

      if (urlStr.includes('/api/timedtext')) {
        self.recordTimedTextUrl(urlStr);
      }

      const resp = await origFetch.call(window, input, init);

      try {
        if (urlStr.includes('/youtubei/v1/player')) {
          void resp
            .clone()
            .text()
            .then((txt) => {
              try {
                self.ingestPlayerResponseObject(JSON.parse(txt));
              } catch {
                // Ignore JSON error
              }
            })
            .catch(() => {});
        } else if (
          urlStr.includes('/api/timedtext') &&
          !urlStr.includes(`${INTERNAL_FETCH_PARAM}=1`)
        ) {
          void resp
            .clone()
            .text()
            .then((txt) => self.handleTimedTextResponse(urlStr, txt))
            .catch(() => {});
        }
      } catch {
        // Never interfere with YouTube fetch
      }

      return resp;
    };
  }

  private installXhrHook(): void {
    if (typeof window.XMLHttpRequest !== 'function') return;
    const proto = window.XMLHttpRequest.prototype;
    const origOpen = proto.open;
    const origSend = proto.send;
    this.origXhrOpen = origOpen;
    this.origXhrSend = origSend;
    const self = this;

    proto.open = function (
      this: XMLHttpRequest & { _fcUrl?: string },
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ) {
      try {
        const urlStr = typeof url === 'string' ? url : String(url ?? '');
        if (
          (urlStr.includes('/youtubei/v1/player') ||
            urlStr.includes('/api/timedtext')) &&
          !urlStr.includes(`${INTERNAL_FETCH_PARAM}=1`)
        ) {
          this._fcUrl = urlStr;
          if (urlStr.includes('/api/timedtext')) {
            self.recordTimedTextUrl(urlStr);
          }
        } else {
          this._fcUrl = undefined;
        }
      } catch {
        // Ignore
      }
      return (origOpen as Function).apply(this, [method, url, ...rest]);
    };

    proto.send = function (
      this: XMLHttpRequest & { _fcUrl?: string },
      body?: Document | XMLHttpRequestBodyInit | null,
    ) {
      const trackedUrl = this._fcUrl;
      if (trackedUrl) {
        this.addEventListener('load', () => {
          try {
            const text = typeof this.responseText === 'string' ? this.responseText : '';
            if (!text) return;
            if (trackedUrl.includes('/youtubei/v1/player')) {
              self.ingestPlayerResponseObject(JSON.parse(text));
            } else if (trackedUrl.includes('/api/timedtext')) {
              self.handleTimedTextResponse(trackedUrl, text);
            }
          } catch {
            // Ignore parse errors
          }
        });
      }
      return origSend.call(this, body);
    };
  }
}
