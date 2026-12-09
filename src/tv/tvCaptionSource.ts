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

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
}

function resolveAbsoluteUrl(rawUrl: string, origin = 'https://www.youtube.com'): string {
  const trimmed = rawUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const cleanOrigin = origin.replace(/\/+$/, '') || 'https://www.youtube.com';
  if (trimmed.startsWith('//')) {
    const scheme = cleanOrigin.startsWith('http://') ? 'http:' : 'https:';
    return scheme + trimmed;
  }
  if (trimmed.startsWith('/')) {
    return cleanOrigin + trimmed;
  }
  return `${cleanOrigin}/${trimmed}`;
}

function splitUrlParts(absUrl: string): {
  base: string;
  entries: Array<[string, string]>;
  hash: string;
} {
  const hashIdx = absUrl.indexOf('#');
  const beforeHash = hashIdx === -1 ? absUrl : absUrl.slice(0, hashIdx);
  const hash = hashIdx === -1 ? '' : absUrl.slice(hashIdx);
  const queryIdx = beforeHash.indexOf('?');
  const base = queryIdx === -1 ? beforeHash : beforeHash.slice(0, queryIdx);
  const queryStr = queryIdx === -1 ? '' : beforeHash.slice(queryIdx + 1);
  return {
    base,
    entries: parseQueryEntries(queryStr),
    hash,
  };
}

function parseQueryEntries(query: string): Array<[string, string]> {
  if (!query) return [];
  const out: Array<[string, string]> = [];
  const pairs = query.split('&');
  for (const part of pairs) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) {
      out.push([safeDecode(part), '']);
    } else {
      out.push([safeDecode(part.slice(0, eqIdx)), safeDecode(part.slice(eqIdx + 1))]);
    }
  }
  return out;
}

function serializeQueryEntries(entries: Array<[string, string]>): string {
  return entries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

function getQueryParamFromParts(entries: Array<[string, string]>, key: string): string | null {
  for (const [k, v] of entries) {
    if (k === key) return v;
  }
  return null;
}

function getQueryParam(
  rawUrl: string,
  key: string,
  origin = 'https://www.youtube.com',
): string | null {
  const { entries } = splitUrlParts(resolveAbsoluteUrl(rawUrl, origin));
  return getQueryParamFromParts(entries, key);
}

function appendQueryParam(
  rawUrl: string,
  key: string,
  value: string,
  origin = 'https://www.youtube.com',
): string {
  const parts = splitUrlParts(resolveAbsoluteUrl(rawUrl, origin));
  const filtered = parts.entries.filter(([k]) => k !== key);
  filtered.push([key, value]);
  const serialized = serializeQueryEntries(filtered);
  return `${parts.base}${serialized ? `?${serialized}` : ''}${parts.hash}`;
}

export function extractVideoIdFromTvLocation(href: string): string | null {
  if (!href) return null;
  const abs = resolveAbsoluteUrl(href, 'https://www.youtube.com');
  const parts = splitUrlParts(abs);

  const directV = getQueryParamFromParts(parts.entries, 'v');
  if (directV) return directV;

  if (parts.hash) {
    const hashBody = parts.hash.replace(/^#/, '');
    const qIdx = hashBody.indexOf('?');
    if (qIdx !== -1) {
      const hashEntries = parseQueryEntries(hashBody.slice(qIdx + 1));
      const hashV = getQueryParamFromParts(hashEntries, 'v');
      if (hashV) return hashV;
    }
    const watchMatch = hashBody.match(/[?&]v=([a-zA-Z0-9_-]+)/);
    if (watchMatch) return watchMatch[1];
  }

  const shortsMatch = parts.base.match(/\/shorts\/([a-zA-Z0-9_-]+)/);
  return shortsMatch ? shortsMatch[1] : null;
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
 * Implemented with pure string operations so it never depends on URLSearchParams in Cobalt.
 */
export function buildJson3TimedTextUrl(
  baseUrl: string,
  sessionParams?: Record<string, string>,
  origin = 'https://www.youtube.com',
): string {
  const parts = splitUrlParts(resolveAbsoluteUrl(baseUrl, origin));
  const filtered = parts.entries.filter(([k]) => k !== 'tlang' && k !== 'fmt');
  filtered.push(['fmt', 'json3']);

  if (sessionParams) {
    const existingKeys = new Set(filtered.map(([k]) => k));
    for (const [k, v] of Object.entries(sessionParams)) {
      if (v && !existingKeys.has(k)) {
        filtered.push([k, v]);
        existingKeys.add(k);
      }
    }
  }

  const serialized = serializeQueryEntries(filtered);
  return `${parts.base}${serialized ? `?${serialized}` : ''}${parts.hash}`;
}

export interface TvCaptionSourceCallbacks {
  onContextUpdated?: (ctx: PlayerCaptionContext) => void;
  onJson3Captured?: (videoId: string, trackKey: string, payload: Json3Payload) => void;
  onSessionParamsCaptured?: (videoId: string) => void;
}

interface CapturedJson3Entry {
  videoId: string;
  languageCode: string;
  kind: 'manual' | 'asr';
  vssId: string;
  payload: Json3Payload;
}

/**
 * Zero-interference network & JSON.parse passive caption source for youtube.com/tv inside Cobalt.
 */
export class TvCaptionSource {
  private callbacks: TvCaptionSourceCallbacks;
  private contextByVideo = new Map<string, PlayerCaptionContext>();
  private sessionParamsByVideo = new Map<string, Record<string, string>>();
  private signedUrlByTrack = new Map<string, string>();
  private capturedJson3 = new Map<string, CapturedJson3Entry>();
  private latestVideoId: string | null = null;
  private lastFetchDebug = '';

  private installed = false;
  private origJsonParse: typeof JSON.parse | null = null;
  private wrappedJsonParse: (typeof JSON.parse & { __fcWrapped?: boolean }) | null = null;
  private origResponseJson: (() => Promise<unknown>) | null = null;
  private origFetch: typeof window.fetch | null = null;
  private origXhrOpen: typeof XMLHttpRequest.prototype.open | null = null;

  constructor(callbacks: TvCaptionSourceCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public install(): void {
    if (this.installed || typeof window === 'undefined') return;
    this.installed = true;

    this.installJsonParseHook();
    this.installResponseJsonHook();
    this.installFetchHook();
    this.installXhrHook();
    this.trySeedFromGlobals();
  }

  public destroy(): void {
    if (!this.installed || typeof window === 'undefined') return;
    this.installed = false;

    if (this.origJsonParse) {
      JSON.parse = this.origJsonParse;
      this.origJsonParse = null;
    }
    this.wrappedJsonParse = null;
    if (
      this.origResponseJson &&
      typeof Response !== 'undefined' &&
      Response.prototype
    ) {
      Response.prototype.json = this.origResponseJson;
      this.origResponseJson = null;
    }
    if (this.origFetch) {
      window.fetch = this.origFetch;
      this.origFetch = null;
    }
    if (this.origXhrOpen && typeof window.XMLHttpRequest === 'function') {
      window.XMLHttpRequest.prototype.open = this.origXhrOpen;
      this.origXhrOpen = null;
    }
    this.setNativeCaptionsHidden(false);
  }

  public getLatestVideoId(): string | null {
    return this.latestVideoId;
  }

  public hasSessionParams(videoId: string): boolean {
    if (this.sessionParamsByVideo.has(videoId)) return true;
    const prefix = `${videoId}|`;
    for (const k of this.signedUrlByTrack.keys()) {
      if (k.startsWith(prefix)) return true;
    }
    return false;
  }

  public getLastFetchDebug(): string {
    return this.lastFetchDebug;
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
      '.caption-window, .ytp-caption-window-container, .captions-text, .caption-visual-line, .ytp-caption-segment, ytlr-caption-window, ytlr-caption-window-container, .html5-captions-window-container { display: none !important; opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; }';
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
    if (!targetRaw) {
      this.lastFetchDebug = 'no_baseUrl';
      return null;
    }

    const baseJson3 = buildJson3TimedTextUrl(targetRaw, sessionParams, origin);
    const requestUrl = appendQueryParam(baseJson3, INTERNAL_FETCH_PARAM, '1', origin);

    const doFetch = this.origFetch ?? (typeof window !== 'undefined' ? window.fetch?.bind(window) : undefined);
    if (doFetch) {
      try {
        const resp = await doFetch(requestUrl, { credentials: 'include' });
        if (resp.ok) {
          const text = await resp.text();
          if (text.trim()) {
            const parsed = JSON.parse(text) as Json3Payload;
            if (parsed && Array.isArray(parsed.events)) {
              this.lastFetchDebug = `fetch_ok:${parsed.events.length}`;
              this.storeCapturedJson3(videoId, track.languageCode, track.kind, track.vssId, parsed);
              return parsed;
            }
          }
          this.lastFetchDebug = `fetch_http_${resp.status}_empty`;
        } else {
          this.lastFetchDebug = `fetch_http_${resp.status}_empty`;
        }
      } catch {
        this.lastFetchDebug = 'fetch_err';
      }
    }

    return this.fetchJson3ViaXhr(requestUrl, videoId, track);
  }

  private fetchJson3ViaXhr(
    requestUrl: string,
    videoId: string,
    track: CaptionTrackInfo,
  ): Promise<Json3Payload | null> {
    if (typeof window === 'undefined' || typeof window.XMLHttpRequest !== 'function') {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      try {
        const xhr = new window.XMLHttpRequest();
        xhr.open('GET', requestUrl, true);
        xhr.withCredentials = true;
        xhr.onload = () => {
          try {
            if (xhr.status >= 200 && xhr.status < 300 && xhr.responseText?.trim()) {
              const parsed = JSON.parse(xhr.responseText) as Json3Payload;
              if (parsed && Array.isArray(parsed.events)) {
                this.lastFetchDebug = `xhr_ok:${parsed.events.length}`;
                this.storeCapturedJson3(
                  videoId,
                  track.languageCode,
                  track.kind,
                  track.vssId,
                  parsed,
                );
                resolve(parsed);
                return;
              }
            }
            this.lastFetchDebug = `xhr_http_${xhr.status}_empty`;
          } catch {
            this.lastFetchDebug = 'xhr_err';
          }
          resolve(null);
        };
        xhr.onerror = () => {
          this.lastFetchDebug = 'xhr_err';
          resolve(null);
        };
        xhr.ontimeout = () => {
          this.lastFetchDebug = 'xhr_err';
          resolve(null);
        };
        xhr.send();
      } catch {
        this.lastFetchDebug = 'xhr_err';
        resolve(null);
      }
    });
  }

  private trySeedFromGlobals(expectedVideoId?: string): void {
    try {
      const w = window as unknown as {
        ytInitialPlayerResponse?: unknown;
      };
      if (w.ytInitialPlayerResponse) {
        this.ingestPlayerResponseObject(w.ytInitialPlayerResponse);
      }
      const candidates = [
        document.getElementById('movie_player'),
        document.querySelector('.html5-video-player'),
      ];
      for (const el of candidates) {
        const playerObj = el as { getPlayerResponse?: () => unknown } | null;
        const liveResp = playerObj?.getPlayerResponse?.();
        if (liveResp) {
          const ctx = extractPlayerCaptionContext(liveResp);
          if (!expectedVideoId || ctx.videoId === expectedVideoId) {
            this.ingestPlayerResponseObject(liveResp);
          }
        }
      }
    } catch {
      // Ignore global inspection errors on Cobalt
    }
  }

  private ingestPlayerResponseObject(payload: unknown): void {
    const ctx = extractPlayerCaptionContext(payload);
    if (!ctx.videoId) return;
    this.latestVideoId = ctx.videoId;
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
      const absUrl = resolveAbsoluteUrl(rawUrl, origin);
      const { entries } = splitUrlParts(absUrl);
      if (getQueryParamFromParts(entries, INTERNAL_FETCH_PARAM) === '1') return;

      const videoId =
        getQueryParamFromParts(entries, 'v') ||
        extractVideoIdFromTvLocation(window.location?.href ?? '') ||
        this.latestVideoId;
      if (!videoId) return;

      const existing = this.sessionParamsByVideo.get(videoId) ?? {};
      for (const key of SESSION_FORWARD_PARAMS) {
        const val = getQueryParamFromParts(entries, key);
        if (val) existing[key] = val;
      }
      if (Object.keys(existing).length > 0) {
        this.sessionParamsByVideo.set(videoId, existing);
      }

      const lang = getQueryParamFromParts(entries, 'lang') || '';
      const rawVss = getQueryParamFromParts(entries, 'vss_id') || '';
      const kindParam = getQueryParam(absUrl, 'kind', origin);
      const kind: 'manual' | 'asr' =
        kindParam === 'asr' || rawVss.startsWith('a.') ? 'asr' : 'manual';
      if (lang) {
        const cleanUrl = buildJson3TimedTextUrl(absUrl, existing, origin);
        this.signedUrlByTrack.set(`${videoId}|${lang}:${kind}`, cleanUrl);
      }
      this.callbacks.onSessionParamsCaptured?.(videoId);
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

  private inspectParsedPayload(res: unknown): void {
    if (!res || typeof res !== 'object') return;
    const obj = res as PlayerResponseShape & { playerResponse?: PlayerResponseShape };
    if (obj.videoDetails && obj.captions?.playerCaptionsTracklistRenderer) {
      this.ingestPlayerResponseObject(obj);
    }
    if (
      obj.playerResponse &&
      typeof obj.playerResponse === 'object' &&
      obj.playerResponse.videoDetails &&
      obj.playerResponse.captions?.playerCaptionsTracklistRenderer
    ) {
      this.ingestPlayerResponseObject(obj.playerResponse);
    }
  }

  public syncYttvJsonHooks(): void {
    if (!this.wrappedJsonParse || typeof window === 'undefined') return;
    try {
      const yttv = (window as unknown as {
        _yttv?: Record<
          string,
          { JSON?: { parse?: typeof JSON.parse & { __fcWrapped?: boolean } } }
        >;
      })._yttv;
      if (yttv && typeof yttv === 'object') {
        for (const k of Object.keys(yttv)) {
          const scope = yttv[k];
          if (scope?.JSON?.parse && !scope.JSON.parse.__fcWrapped) {
            scope.JSON.parse = this.wrappedJsonParse;
          }
        }
      }
    } catch {
      // Ignore
    }
  }

  private installJsonParseHook(): void {
    if (typeof JSON === 'undefined' || typeof JSON.parse !== 'function') return;
    const origParse = JSON.parse;
    this.origJsonParse = origParse;
    const self = this;

    const wrappedParse = function (this: unknown) {
      const res = (origParse as Function).apply(
        this,
        arguments as unknown as unknown[],
      );
      try {
        self.inspectParsedPayload(res);
      } catch {
        // Never interfere with JSON.parse
      }
      return res;
    } as typeof JSON.parse & { __fcWrapped?: boolean };
    wrappedParse.__fcWrapped = true;

    this.wrappedJsonParse = wrappedParse;
    JSON.parse = wrappedParse;
    this.syncYttvJsonHooks();
  }

  private installResponseJsonHook(): void {
    if (
      typeof Response === 'undefined' ||
      !Response.prototype ||
      typeof Response.prototype.json !== 'function'
    ) {
      return;
    }
    const origJson = Response.prototype.json;
    this.origResponseJson = origJson;
    const self = this;

    Response.prototype.json = function (this: Response) {
      const p = (origJson as Function).apply(
        this,
        arguments as unknown as unknown[],
      ) as Promise<unknown>;
      if (p && typeof p.then === 'function') {
        p.then(
          (res) => {
            try {
              self.inspectParsedPayload(res);
            } catch {
              // Ignore
            }
          },
          () => {},
        );
      }
      return p;
    };
  }

  private installFetchHook(): void {
    if (typeof window.fetch !== 'function') return;
    const origFetch = window.fetch;
    this.origFetch = origFetch;
    const self = this;

    // Non-async passive wrapper: observes /api/timedtext URL only and returns origFetch verbatim
    window.fetch = function (this: unknown) {
      try {
        const input = arguments[0] as unknown;
        const urlStr =
          typeof input === 'string'
            ? input
            : input && typeof input === 'object' && typeof (input as { url?: unknown }).url === 'string'
              ? (input as { url: string }).url
              : '';
        if (
          urlStr &&
          urlStr.includes('/api/timedtext') &&
          !urlStr.includes(`${INTERNAL_FETCH_PARAM}=1`)
        ) {
          self.recordTimedTextUrl(urlStr);
        }
      } catch {
        // Never interfere with fetch
      }
      return (origFetch as Function).apply(
        this || window,
        arguments as unknown as unknown[],
      );
    } as typeof window.fetch;
  }

  private installXhrHook(): void {
    if (typeof window.XMLHttpRequest !== 'function') return;
    const proto = window.XMLHttpRequest.prototype;
    const origOpen = proto.open;
    this.origXhrOpen = origOpen;
    const self = this;

    // URL-only observer on open(); leave XMLHttpRequest.prototype.send completely untouched
    proto.open = function (this: XMLHttpRequest) {
      try {
        const rawUrl = arguments[1] as unknown;
        const urlStr = typeof rawUrl === 'string' ? rawUrl : '';
        if (
          urlStr &&
          urlStr.includes('/api/timedtext') &&
          !urlStr.includes(`${INTERNAL_FETCH_PARAM}=1`)
        ) {
          self.recordTimedTextUrl(urlStr);
        }
      } catch {
        // Never interfere with XHR.open
      }
      return (origOpen as Function).apply(this, arguments as unknown as unknown[]);
    } as typeof XMLHttpRequest.prototype.open;
  }
}
