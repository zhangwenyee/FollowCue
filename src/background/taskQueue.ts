import { LLMProviderException, type SegmentTranslateResult } from '../providers/types';

interface QueuedTask {
  id: string;
  sessionId: string;
  cacheKey: string;
  priority: number;
  enqueuedAt: number;
  controller: AbortController;
  execute: (signal: AbortSignal) => Promise<SegmentTranslateResult>;
  resolve: (value: SegmentTranslateResult) => void;
  reject: (reason: unknown) => void;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new LLMProviderException('请求已取消。', 'ABORTED'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LLMProviderException('请求已取消。', 'ABORTED'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Priority-aware concurrency limiter with session cancellation and 429 exponential backoff.
 */
export class TranslationTaskQueue {
  private readonly maxConcurrency: number;
  private pending: QueuedTask[] = [];
  private running = new Map<string, QueuedTask>();
  private nextSeq = 1;

  constructor(maxConcurrency = 2) {
    this.maxConcurrency = maxConcurrency;
  }

  public enqueue(params: {
    sessionId: string;
    cacheKey: string;
    priority: number;
    execute: (signal: AbortSignal) => Promise<SegmentTranslateResult>;
  }): Promise<SegmentTranslateResult> {
    // If same session already has this exact cacheKey queued, upgrade its priority if higher
    const existingQueued = this.pending.find(
      (t) => t.sessionId === params.sessionId && t.cacheKey === params.cacheKey,
    );
    if (existingQueued) {
      if (params.priority < existingQueued.priority) {
        existingQueued.priority = params.priority;
        this.sortPending();
      }
      return new Promise<SegmentTranslateResult>((resolve, reject) => {
        const origResolve = existingQueued.resolve;
        const origReject = existingQueued.reject;
        existingQueued.resolve = (val) => {
          origResolve(val);
          resolve(val);
        };
        existingQueued.reject = (err) => {
          origReject(err);
          reject(err);
        };
      });
    }

    return new Promise<SegmentTranslateResult>((resolve, reject) => {
      const task: QueuedTask = {
        id: `task_${this.nextSeq++}`,
        sessionId: params.sessionId,
        cacheKey: params.cacheKey,
        priority: params.priority,
        enqueuedAt: Date.now(),
        controller: new AbortController(),
        execute: params.execute,
        resolve,
        reject,
      };
      this.pending.push(task);
      this.sortPending();
      this.pump();
    });
  }

  public cancelSession(sessionId: string): void {
    const remaining: QueuedTask[] = [];
    for (const task of this.pending) {
      if (task.sessionId === sessionId) {
        task.controller.abort();
        task.reject(new LLMProviderException('视频或轨道已切换，旧任务已取消。', 'ABORTED'));
      } else {
        remaining.push(task);
      }
    }
    this.pending = remaining;

    for (const [id, task] of this.running.entries()) {
      if (task.sessionId === sessionId) {
        task.controller.abort();
        this.running.delete(id);
      }
    }

    this.pump();
  }

  private sortPending(): void {
    this.pending.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.enqueuedAt - b.enqueuedAt;
    });
  }

  private pump(): void {
    while (this.running.size < this.maxConcurrency && this.pending.length > 0) {
      const nextTask = this.pending.shift()!;
      this.running.set(nextTask.id, nextTask);
      void this.runWithBackoff(nextTask);
    }
  }

  private async runWithBackoff(task: QueuedTask): Promise<void> {
    const backoffDelays = [1600, 3500];
    let attempt = 0;

    try {
      while (true) {
        try {
          const result = await task.execute(task.controller.signal);
          task.resolve(result);
          return;
        } catch (err) {
          const isRateLimited =
            err instanceof LLMProviderException && err.code === 'RATE_LIMITED';
          if (!isRateLimited || attempt >= backoffDelays.length || task.controller.signal.aborted) {
            throw err;
          }
          const waitMs = Math.min(
            10_000,
            err.retryAfterMs && err.retryAfterMs > 0
              ? err.retryAfterMs
              : backoffDelays[attempt],
          );
          attempt++;
          await abortableSleep(waitMs, task.controller.signal);
        }
      }
    } catch (err) {
      task.reject(err);
    } finally {
      this.running.delete(task.id);
      this.pump();
    }
  }
}
