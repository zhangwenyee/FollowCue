import { isExtensionContextValid } from '../platform/runtime';
import { resolveTranslationDirection } from './captionSource';
import {
  computeTokensFingerprint,
  createTokenBatches,
  findBatchIndexAtTime,
  type TokenBatch,
} from '../core/chunker/slidingWindow';
import {
  buildRawFallbackCues,
  buildSegmentedCues,
} from '../core/timeline/cueBuilder';
import type {
  ProviderErrorCode,
  RuntimeRequest,
  RuntimeResponse,
} from '../shared/messages';
import type {
  AtomicToken,
  CaptionTrackInfo,
  PlayerRuntimeState,
  SubtitleCue,
  TranslationDirection,
} from '../shared/types';

type BatchState = 'idle' | 'inflight' | 'done' | 'failed';

export interface CoordinatorCallbacks {
  onCuesUpdated: (cues: SubtitleCue[]) => void;
  onStateChanged: (
    state: PlayerRuntimeState,
    message: string,
    opts?: {
      tone?: 'info' | 'warning' | 'error';
      autoHideMs?: number;
      actionSection?: 'style' | 'model' | 'cache';
    },
  ) => void;
}

let sessionSeq = 1;

export class TranslationCoordinator {
  private callbacks: CoordinatorCallbacks;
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
  private filterAmbientSounds = true;
  private activeProviderLabel = 'Gemini';
  private lastEvaluatedAnchorBatch = -1;

  constructor(callbacks: CoordinatorCallbacks) {
    this.callbacks = callbacks;
  }

  public startSession(params: {
    videoId: string;
    track: CaptionTrackInfo;
    tokens: AtomicToken[];
    currentTimeMs: number;
    hasApiKey: boolean;
    providerLabel?: string;
    filterAmbientSounds?: boolean;
    bypassCache?: boolean;
  }): void {
    this.cancelActiveSession();

    this.sessionId = `${params.videoId}::${params.track.id}::s${sessionSeq++}`;
    this.videoId = params.videoId;
    this.track = params.track;
    this.direction = resolveTranslationDirection(params.track.languageCode);
    this.tokens = params.tokens;
    this.tokensFingerprint = computeTokensFingerprint(params.tokens);
    this.batches = createTokenBatches(params.tokens);
    this.bypassCacheOnce = Boolean(params.bypassCache);
    this.filterAmbientSounds = params.filterAmbientSounds ?? true;
    this.activeProviderLabel = params.providerLabel ?? 'Gemini';
    this.haltedByAuthError = false;
    this.lastEvaluatedAnchorBatch = -1;

    // Populate immediate raw English fallback cues for every batch
    for (const batch of this.batches) {
      const slice = params.tokens.slice(batch.startId, batch.endId + 1);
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

    // Immediately emit raw English cues so user sees English without waiting on network
    this.emitMergedCues();

    if (!params.hasApiKey) {
      this.haltedByAuthError = true;
      this.callbacks.onStateChanged(
        'missing_key',
        `未填写 ${this.activeProviderLabel} API Key，当前先显示原声字幕（点击此处去配置）`,
        { tone: 'warning', autoHideMs: 8000, actionSection: 'model' },
      );
      return;
    }

    this.scheduleAroundTime(params.currentTimeMs, true);
  }

  public onPlaybackTime(nowMs: number, force = false): void {
    if (this.batches.length === 0 || this.haltedByAuthError || !this.track) {
      return;
    }
    this.scheduleAroundTime(nowMs, force);
  }

  private scheduleAroundTime(nowMs: number, force: boolean): void {
    const anchorIdx = findBatchIndexAtTime(this.batches, nowMs);
    if (anchorIdx < 0) return;

    const anchorBatch = this.batches[anchorIdx];
    const nearEndOfAnchor = nowMs >= anchorBatch.endMs - 35_000;

    if (!force && anchorIdx === this.lastEvaluatedAnchorBatch && !nearEndOfAnchor) {
      return;
    }
    this.lastEvaluatedAnchorBatch = anchorIdx;

    // P0: Current playback batch
    this.ensureBatchDispatched(anchorIdx, 0);

    // P1: Immediate next batch lookahead
    if (anchorIdx + 1 < this.batches.length) {
      this.ensureBatchDispatched(anchorIdx + 1, 1);
    }

    // P2: Extra buffer batch when approaching the end of current batch
    if (nearEndOfAnchor && anchorIdx + 2 < this.batches.length) {
      this.ensureBatchDispatched(anchorIdx + 2, 2);
    }
  }

  private ensureBatchDispatched(batchIndex: number, priority: number): void {
    if (!this.track || this.haltedByAuthError) return;

    const state = this.batchStates.get(batchIndex);
    if (state === 'done' || state === 'inflight') return;

    if (state === 'failed') {
      const cooldown = this.retryCooldownUntil.get(batchIndex) ?? 0;
      if (Date.now() < cooldown) return;
    }

    const batch = this.batches[batchIndex];
    if (!batch) return;

    this.batchStates.set(batchIndex, 'inflight');
    this.updateProgressState();

    const activeSessionId = this.sessionId;
    const req: RuntimeRequest = {
      type: 'TRANSLATE_BATCH',
      payload: {
        sessionId: activeSessionId,
        videoId: this.videoId,
        trackId: this.track.id,
        trackKind: this.track.kind,
        sourceLanguageCode: this.track.languageCode,
        direction: this.direction,
        tokensFingerprint: this.tokensFingerprint,
        batchIndex,
        priority,
        startId: batch.startId,
        endId: batch.endId,
        contextBefore: batch.contextBefore,
        contextAfter: batch.contextAfter,
        targetTokens: this.tokens
          .slice(batch.startId, batch.endId + 1)
          .map((t) => {
            const next = t.id < batch.endId ? this.tokens[t.id + 1] : undefined;
            const pauseAfterMs = next
              ? Math.max(0, Math.round(next.startMs - t.effectiveEndMs))
              : 0;
            return pauseAfterMs > 0
              ? { id: t.id, text: t.text, pauseAfterMs }
              : { id: t.id, text: t.text };
          }),
        fallbackRanges: this.batchFallbackRanges.get(batchIndex) ?? [],
        bypassCache: this.bypassCacheOnce,
      },
    };

    void this.sendToBackground(req).then((resp) => {
      if (this.sessionId !== activeSessionId) {
        return;
      }

      if (!resp || !resp.ok || !('segments' in resp)) {
        this.handleBatchFailure(
          batchIndex,
          resp && !resp.ok ? resp.error : '分句翻译请求失败',
          resp && !resp.ok ? resp.errorCode : 'API_ERROR',
        );
        return;
      }

      try {
        const segmentedCues = buildSegmentedCues(
          this.tokens,
          batch.startId,
          batch.endId,
          resp.segments,
          this.filterAmbientSounds,
          this.direction,
        );
        this.batchCues.set(batchIndex, segmentedCues);
        this.batchStates.set(batchIndex, 'done');
        this.emitMergedCues();
        this.updateProgressState(resp.fromCache);
      } catch (err) {
        this.handleBatchFailure(
          batchIndex,
          err instanceof Error ? err.message : '字幕区间组装失败',
          'SCHEMA_INVALID',
        );
      }
    });
  }

  private handleBatchFailure(
    batchIndex: number,
    errorMsg: string,
    code?: ProviderErrorCode,
  ): void {
    if (code === 'ABORTED') {
      this.batchStates.set(batchIndex, 'idle');
      return;
    }

    this.batchStates.set(batchIndex, 'failed');

    if (code === 'MISSING_KEY' || code === 'INVALID_KEY') {
      this.haltedByAuthError = true;
      this.callbacks.onStateChanged(
        code === 'MISSING_KEY' ? 'missing_key' : 'track_error',
        `${errorMsg}（点击打开设置）`,
        {
          tone: code === 'MISSING_KEY' ? 'warning' : 'error',
          autoHideMs: 8500,
          actionSection: 'model',
        },
      );
      return;
    }

    if (code === 'RATE_LIMITED') {
      this.retryCooldownUntil.set(batchIndex, Date.now() + 8000);
      this.callbacks.onStateChanged(
        'rate_limited',
        `${this.activeProviderLabel} 请求受限 (429)，保留英文显示并将在稍后重试`,
        { tone: 'warning', autoHideMs: 4500 },
      );
      return;
    }

    this.retryCooldownUntil.set(batchIndex, Date.now() + 12_000);
    this.callbacks.onStateChanged('track_error', errorMsg, {
      tone: 'error',
      autoHideMs: 4500,
    });
  }

  private updateProgressState(fromCache?: boolean): void {
    const doneCount = this.getTranslatedBatchCount();
    const inflightCount = [...this.batchStates.values()].filter(
      (s) => s === 'inflight',
    ).length;

    if (inflightCount > 0 && doneCount === 0) {
      this.callbacks.onStateChanged('translating', '正在按语义断句并翻译当前片段…', {
        tone: 'info',
      });
      return;
    }

    if (doneCount > 0) {
      const dirDesc = this.direction === 'zh-to-en' ? '中→英' : `${this.track?.languageCode ?? '原声'}→中`;
      const msg =
        inflightCount > 0
          ? `双语已就绪 (${dirDesc} · 已预载 ${doneCount}/${this.batches.length} 段)`
          : `双语已就绪 (${dirDesc} · ${doneCount}/${this.batches.length} 段${fromCache ? ' · 命中缓存' : ''})`;
      this.callbacks.onStateChanged(
        'ready',
        msg,
        doneCount === 1
          ? { tone: 'info', autoHideMs: 2000 }
          : { tone: 'info', autoHideMs: 1200 },
      );
    }
  }

  private emitMergedCues(): void {
    const merged: SubtitleCue[] = [];
    for (let bIdx = 0; bIdx < this.batches.length; bIdx++) {
      const list = this.batchCues.get(bIdx) ?? [];
      for (const cue of list) {
        merged.push({ ...cue });
      }
    }

    // Re-index sequentially and guarantee non-overlapping boundaries across adjacent batches
    for (let i = 0; i < merged.length; i++) {
      merged[i].index = i;
      if (i + 1 < merged.length && merged[i].endMs > merged[i + 1].startMs) {
        merged[i].endMs = Math.max(merged[i].startMs + 80, merged[i + 1].startMs);
      }
    }

    this.callbacks.onCuesUpdated(merged);
  }

  private async sendToBackground(req: RuntimeRequest): Promise<RuntimeResponse | null> {
    if (!isExtensionContextValid()) {
      return null;
    }
    try {
      return (await chrome.runtime.sendMessage(req)) as RuntimeResponse;
    } catch {
      return null;
    }
  }

  public getDirection(): TranslationDirection {
    return this.direction;
  }

  public getTranslatedBatchCount(): number {
    let count = 0;
    for (const st of this.batchStates.values()) {
      if (st === 'done') count++;
    }
    return count;
  }

  public getTotalBatchCount(): number {
    return this.batches.length;
  }

  public cancelActiveSession(): void {
    if (this.sessionId) {
      void this.sendToBackground({
        type: 'CANCEL_SESSION_TASKS',
        sessionId: this.sessionId,
      });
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
}
