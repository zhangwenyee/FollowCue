import { buildBatchCacheKey } from '../background/cacheDb';
import { TranslationTaskQueue } from '../background/taskQueue';
import { resolveTranslationDirection } from '../content/captionSource';
import {
  computeTokensFingerprint,
  createTokenBatches,
  findBatchIndexAtTime,
  type TokenBatch,
} from '../core/chunker/slidingWindow';
import { parseJson3ToTokens } from '../core/parser/json3Parser';
import {
  buildRawFallbackCues,
  buildSegmentedCues,
} from '../core/timeline/cueBuilder';
import { getProvider } from '../providers/registry';
import { LLMProviderException, type LLMProvider } from '../providers/types';
import { computePromptHash } from '../shared/defaults';
import type {
  ActiveProviderId,
  AtomicToken,
  CaptionTrackInfo,
  Json3Payload,
  PlayerRuntimeState,
  SubtitleCue,
  TranslationDirection,
} from '../shared/types';
import {
  getActiveTvCredentials,
  TvBatchCache,
  type TvSettings,
} from './tvStorage';

type BatchState = 'idle' | 'inflight' | 'done' | 'failed';

export interface TvTranslatorCallbacks {
  onCuesUpdated: (cues: SubtitleCue[]) => void;
  onStatusChanged: (
    state: PlayerRuntimeState,
    message: string,
    opts?: { tone?: 'info' | 'warning' | 'error'; autoHideMs?: number },
  ) => void;
}

let tvSessionSeq = 1;

/**
 * In-process sliding-window segmentation & translation coordinator for Apple TV Cobalt.
 * Reuses core parser/chunker/timeline/providers and TranslationTaskQueue directly.
 */
export class TvTranslator {
  private readonly cache: TvBatchCache;
  private readonly callbacks: TvTranslatorCallbacks;
  private readonly queue = new TranslationTaskQueue(2);
  private readonly providerResolver: (id: ActiveProviderId) => LLMProvider;

  private sessionId = '';
  private videoId = '';
  private track: CaptionTrackInfo | null = null;
  private direction: TranslationDirection = 'to-zh';
  private tokens: AtomicToken[] = [];
  private tokensFingerprint = '';
  private batches: TokenBatch[] = [];
  private batchCues = new Map<number, SubtitleCue[]>();
  private batchFallbackRanges = new Map<
    number,
    Array<{ startId: number; endId: number; en: string }>
  >();
  private batchStates = new Map<number, BatchState>();
  private retryCooldownUntil = new Map<number, number>();
  private haltedByAuthError = false;
  private bypassCacheOnce = false;
  private settingsSnapshot: TvSettings | null = null;
  private lastEvaluatedAnchorBatch = -1;

  constructor(params: {
    cache: TvBatchCache;
    callbacks: TvTranslatorCallbacks;
    getProviderFn?: (id: ActiveProviderId) => LLMProvider;
  }) {
    this.cache = params.cache;
    this.callbacks = params.callbacks;
    this.providerResolver = params.getProviderFn ?? getProvider;
  }

  public startSession(params: {
    videoId: string;
    track: CaptionTrackInfo;
    json3Payload: Json3Payload;
    settings: TvSettings;
    currentTimeMs: number;
    bypassCache?: boolean;
  }): number {
    this.cancelActiveSession();

    const tokens = parseJson3ToTokens(params.json3Payload, params.track.kind, {
      filterAmbientSounds: params.settings.filterAmbientSounds,
    });
    if (tokens.length === 0) {
      this.callbacks.onCuesUpdated([]);
      this.callbacks.onStatusChanged('no_english_track', '当前字幕轨暂无有效台词', {
        tone: 'warning',
        autoHideMs: 3500,
      });
      return 0;
    }

    this.sessionId = `${params.videoId}::${params.track.id}::tv${tvSessionSeq++}`;
    this.videoId = params.videoId;
    this.track = params.track;
    this.direction = resolveTranslationDirection(params.track.languageCode);
    this.tokens = tokens;
    this.tokensFingerprint = computeTokensFingerprint(tokens);
    this.batches = createTokenBatches(tokens);
    this.settingsSnapshot = params.settings;
    this.bypassCacheOnce = Boolean(params.bypassCache);
    this.haltedByAuthError = false;
    this.lastEvaluatedAnchorBatch = -1;

    for (const batch of this.batches) {
      const slice = tokens.slice(batch.startId, batch.endId + 1);
      const rawCues = buildRawFallbackCues(slice, params.track.kind, this.direction);
      this.batchCues.set(batch.batchIndex, rawCues);
      this.batchFallbackRanges.set(
        batch.batchIndex,
        rawCues.map((c) => ({
          startId: c.startId,
          endId: c.endId,
          en: c.en,
        })),
      );
      this.batchStates.set(batch.batchIndex, 'idle');
    }

    this.emitMergedCues();

    if (params.settings.displayMode === 'source-only') {
      this.callbacks.onStatusChanged('ready', '已启用仅原声字幕模式', {
        tone: 'info',
        autoHideMs: 2500,
      });
      return tokens.length;
    }

    const creds = getActiveTvCredentials(params.settings);
    if (!creds.apiKey.trim()) {
      this.haltedByAuthError = true;
      this.callbacks.onStatusChanged(
        'missing_key',
        `未配置 ${creds.providerLabel} API Key（连按 3 次上方向键打开设置）`,
        { tone: 'warning', autoHideMs: 7000 },
      );
      return tokens.length;
    }

    this.scheduleAroundTime(params.currentTimeMs, true);
    return tokens.length;
  }

  public onPlaybackTime(nowMs: number, force = false): void {
    if (
      this.batches.length === 0 ||
      this.haltedByAuthError ||
      !this.track ||
      !this.settingsSnapshot ||
      this.settingsSnapshot.displayMode === 'source-only'
    ) {
      return;
    }
    this.scheduleAroundTime(nowMs, force);
  }

  public cancelActiveSession(): void {
    if (this.sessionId) {
      this.queue.cancelSession(this.sessionId);
    }
    this.sessionId = '';
    this.batches = [];
    this.batchCues.clear();
    this.batchFallbackRanges.clear();
    this.batchStates.clear();
    this.retryCooldownUntil.clear();
    this.lastEvaluatedAnchorBatch = -1;
    this.bypassCacheOnce = false;
  }

  private scheduleAroundTime(nowMs: number, force: boolean): void {
    const anchorIdx = findBatchIndexAtTime(this.batches, nowMs);
    if (anchorIdx < 0) return;

    const anchorBatch = this.batches[anchorIdx];
    const nearEnd = nowMs >= anchorBatch.endMs - 35_000;
    if (!force && anchorIdx === this.lastEvaluatedAnchorBatch && !nearEnd) {
      return;
    }
    this.lastEvaluatedAnchorBatch = anchorIdx;

    this.dispatchBatch(anchorIdx, 0);
    if (anchorIdx + 1 < this.batches.length) {
      this.dispatchBatch(anchorIdx + 1, 1);
    }
    if (nearEnd && anchorIdx + 2 < this.batches.length) {
      this.dispatchBatch(anchorIdx + 2, 2);
    }
  }

  private dispatchBatch(batchIndex: number, priority: number): void {
    if (!this.track || !this.settingsSnapshot || this.haltedByAuthError) return;

    const state = this.batchStates.get(batchIndex);
    if (state === 'done' || state === 'inflight') return;
    if (state === 'failed') {
      const cooldown = this.retryCooldownUntil.get(batchIndex) ?? 0;
      if (Date.now() < cooldown) return;
    }

    const batch = this.batches[batchIndex];
    if (!batch) return;

    const creds = getActiveTvCredentials(this.settingsSnapshot);
    const promptHash = computePromptHash(creds.customPrompt);
    const cacheKey = buildBatchCacheKey({
      videoId: this.videoId,
      trackId: this.track.id,
      direction: this.direction,
      tokensFingerprint: this.tokensFingerprint,
      providerId: creds.providerId,
      model: creds.model,
      promptHash,
      batchIndex,
      startId: batch.startId,
      endId: batch.endId,
    });

    const activeSessionId = this.sessionId;
    if (!this.bypassCacheOnce) {
      const cached = this.cache.get(cacheKey, batch.startId, batch.endId);
      if (cached) {
        this.applyBatchSegments(batchIndex, cached.segments, true);
        return;
      }
    }

    this.batchStates.set(batchIndex, 'inflight');
    this.updateProgressState(false);

    const provider = this.providerResolver(creds.providerId);
    const targetTokens = this.tokens
      .slice(batch.startId, batch.endId + 1)
      .map((t) => {
        const next = t.id < batch.endId ? this.tokens[t.id + 1] : undefined;
        const pauseAfterMs = next
          ? Math.max(0, Math.round(next.startMs - t.effectiveEndMs))
          : 0;
        return pauseAfterMs > 0
          ? { id: t.id, text: t.text, pauseAfterMs }
          : { id: t.id, text: t.text };
      });
    const fallbackRanges = this.batchFallbackRanges.get(batchIndex) ?? [];

    void this.queue
      .enqueue({
        sessionId: activeSessionId,
        cacheKey,
        priority,
        execute: (signal) =>
          provider.segmentAndTranslate(
            {
              batchStartId: batch.startId,
              batchEndId: batch.endId,
              sourceLanguageCode: this.track?.languageCode,
              direction: this.direction,
              contextBefore: batch.contextBefore,
              contextAfter: batch.contextAfter,
              targetTokens,
              fallbackRanges,
              signal,
            },
            creds,
          ),
      })
      .then((res) => {
        if (this.sessionId !== activeSessionId) return;
        this.cache.set(
          cacheKey,
          batch.startId,
          batch.endId,
          res.segments,
          res.usedFallbackRanges,
        );
        this.applyBatchSegments(batchIndex, res.segments, false);
      })
      .catch((err) => {
        if (this.sessionId !== activeSessionId) return;
        this.handleBatchError(batchIndex, err);
      });
  }

  private applyBatchSegments(
    batchIndex: number,
    segments: Parameters<typeof buildSegmentedCues>[3],
    fromCache: boolean,
  ): void {
    const batch = this.batches[batchIndex];
    if (!batch || !this.settingsSnapshot) return;
    try {
      const cues = buildSegmentedCues(
        this.tokens,
        batch.startId,
        batch.endId,
        segments,
        this.settingsSnapshot.filterAmbientSounds,
        this.direction,
      );
      this.batchCues.set(batchIndex, cues);
      this.batchStates.set(batchIndex, 'done');
      this.emitMergedCues();
      this.updateProgressState(fromCache);
    } catch (err) {
      this.handleBatchError(batchIndex, err);
    }
  }

  private handleBatchError(batchIndex: number, err: unknown): void {
    if (err instanceof LLMProviderException && err.code === 'ABORTED') {
      this.batchStates.set(batchIndex, 'idle');
      return;
    }
    this.batchStates.set(batchIndex, 'failed');

    const creds = this.settingsSnapshot
      ? getActiveTvCredentials(this.settingsSnapshot)
      : null;
    const label = creds?.providerLabel ?? 'AI';

    if (
      err instanceof LLMProviderException &&
      (err.code === 'MISSING_KEY' || err.code === 'INVALID_KEY')
    ) {
      this.haltedByAuthError = true;
      this.callbacks.onStatusChanged(
        err.code === 'MISSING_KEY' ? 'missing_key' : 'track_error',
        `${err.message}（连按 3 次上方向键检查 Key）`,
        { tone: 'warning', autoHideMs: 8000 },
      );
      return;
    }

    if (err instanceof LLMProviderException && err.code === 'RATE_LIMITED') {
      this.retryCooldownUntil.set(batchIndex, Date.now() + 8000);
      this.callbacks.onStatusChanged(
        'rate_limited',
        `${label} 请求限流 (429)，暂保原声字幕稍后重试`,
        { tone: 'warning', autoHideMs: 4500 },
      );
      return;
    }

    this.retryCooldownUntil.set(batchIndex, Date.now() + 12_000);
    const msg = err instanceof Error ? err.message : '翻译请求失败';
    this.callbacks.onStatusChanged('track_error', msg, {
      tone: 'error',
      autoHideMs: 4500,
    });
  }

  private updateProgressState(fromCache: boolean): void {
    let doneCount = 0;
    let inflightCount = 0;
    for (const st of this.batchStates.values()) {
      if (st === 'done') doneCount++;
      else if (st === 'inflight') inflightCount++;
    }

    if (inflightCount > 0 && doneCount === 0) {
      this.callbacks.onStatusChanged('translating', '随声字幕断句翻译中…', {
        tone: 'info',
      });
      return;
    }

    if (doneCount > 0) {
      const dirDesc =
        this.direction === 'zh-to-en'
          ? '中→英'
          : `${this.track?.languageCode ?? '原声'}→中`;
      const msg =
        inflightCount > 0
          ? `双语已就绪 (${dirDesc} · ${doneCount}/${this.batches.length})`
          : `双语已就绪 (${dirDesc} · ${doneCount}/${this.batches.length}${fromCache ? ' · 缓存' : ''})`;
      this.callbacks.onStatusChanged('ready', msg, {
        tone: 'info',
        autoHideMs: doneCount === 1 ? 2200 : 1200,
      });
    }
  }

  private emitMergedCues(): void {
    const merged: SubtitleCue[] = [];
    for (let i = 0; i < this.batches.length; i++) {
      const list = this.batchCues.get(i) ?? [];
      for (const cue of list) {
        merged.push({ ...cue });
      }
    }
    for (let i = 0; i < merged.length; i++) {
      merged[i].index = i;
      if (i + 1 < merged.length && merged[i].endMs > merged[i + 1].startMs) {
        merged[i].endMs = Math.max(merged[i].startMs + 80, merged[i + 1].startMs);
      }
    }
    this.callbacks.onCuesUpdated(merged);
  }
}
