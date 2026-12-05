import type { AtomicToken } from '../../shared/types';

export interface TokenBatch {
  batchIndex: number;
  startId: number;
  endId: number;
  startMs: number;
  endMs: number;
  contextBefore: string;
  contextAfter: string;
}

export interface BatchingOptions {
  minDurationMs?: number;
  targetDurationMs?: number;
  maxDurationMs?: number;
  minTokens?: number;
  targetTokens?: number;
  maxTokens?: number;
  contextTokenCount?: number;
}

const DEFAULT_OPTIONS: Required<BatchingOptions> = {
  minDurationMs: 32_000,
  targetDurationMs: 65_000,
  maxDurationMs: 90_000,
  minTokens: 45,
  targetTokens: 150,
  maxTokens: 210,
  contextTokenCount: 28,
};

function formatContextSlice(tokens: AtomicToken[], start: number, endExclusive: number): string {
  if (start >= endExclusive) return '';
  return tokens
    .slice(start, endExclusive)
    .map((t) => t.text)
    .join(' ')
    .replace(/\s+([,.?!;:]+)/g, '$1')
    .trim();
}

function scoreBoundaryCandidate(tokens: AtomicToken[], idx: number): number {
  const curr = tokens[idx];
  const next = idx + 1 < tokens.length ? tokens[idx + 1] : null;
  if (!next) return 1000;

  let score = 0;
  const gapMs = next.startMs - curr.effectiveEndMs;

  if (/[.?!]["'”’)\]]*$/.test(curr.text)) {
    score += 60;
  } else if (/[,;:—]["'”’)\]]*$/.test(curr.text)) {
    score += 20;
  }

  if (gapMs >= 800) {
    score += 50;
  } else if (gapMs >= 400) {
    score += 30;
  } else if (gapMs >= 180) {
    score += 10;
  }

  return score;
}

/**
 * Partitions AtomicTokens into natural ~60-75s batches cut cleanly at sentence/pause boundaries,
 * attaching read-only surrounding context for accurate semantic segmentation and translation.
 */
export function createTokenBatches(
  tokens: AtomicToken[],
  opts?: BatchingOptions,
): TokenBatch[] {
  if (tokens.length === 0) return [];
  const cfg = { ...DEFAULT_OPTIONS, ...(opts ?? {}) };

  const batches: TokenBatch[] = [];
  let cursor = 0;

  while (cursor < tokens.length) {
    const firstToken = tokens[cursor];
    let bestEnd = Math.min(tokens.length - 1, cursor + cfg.targetTokens - 1);

    if (cursor + cfg.minTokens >= tokens.length - 1) {
      bestEnd = tokens.length - 1;
    } else {
      // Find ideal window [minEnd .. maxEnd] based on both token count and duration
      let minEnd = cursor;
      while (
        minEnd < tokens.length - 1 &&
        minEnd - cursor + 1 < cfg.minTokens &&
        tokens[minEnd].effectiveEndMs - firstToken.startMs < cfg.minDurationMs
      ) {
        minEnd++;
      }

      let targetEnd = minEnd;
      while (
        targetEnd < tokens.length - 1 &&
        targetEnd - cursor + 1 < cfg.targetTokens &&
        tokens[targetEnd].effectiveEndMs - firstToken.startMs < cfg.targetDurationMs
      ) {
        targetEnd++;
      }

      let maxEnd = targetEnd;
      while (
        maxEnd < tokens.length - 1 &&
        maxEnd - cursor + 1 < cfg.maxTokens &&
        tokens[maxEnd].effectiveEndMs - firstToken.startMs < cfg.maxDurationMs
      ) {
        maxEnd++;
      }

      if (maxEnd >= tokens.length - 1) {
        bestEnd = tokens.length - 1;
      } else {
        // Pick the cleanest sentence/pause boundary near targetEnd within [minEnd..maxEnd]
        let bestScore = -Infinity;
        bestEnd = targetEnd;
        const searchStart = Math.max(cursor, Math.min(targetEnd, minEnd));
        for (let i = searchStart; i <= maxEnd; i++) {
          const boundaryScore = scoreBoundaryCandidate(tokens, i);
          // Slight preference for staying close to targetEnd when boundary scores tie
          const distancePenalty = Math.abs(i - targetEnd) * 0.25;
          const totalScore = boundaryScore - distancePenalty;
          if (totalScore > bestScore) {
            bestScore = totalScore;
            bestEnd = i;
          }
        }
      }
    }

    const lastToken = tokens[bestEnd];
    const ctxBeforeStart = Math.max(0, cursor - cfg.contextTokenCount);
    const ctxAfterEnd = Math.min(tokens.length, bestEnd + 1 + cfg.contextTokenCount);

    batches.push({
      batchIndex: batches.length,
      startId: firstToken.id,
      endId: lastToken.id,
      startMs: firstToken.startMs,
      endMs: lastToken.effectiveEndMs,
      contextBefore: formatContextSlice(tokens, ctxBeforeStart, cursor),
      contextAfter: formatContextSlice(tokens, bestEnd + 1, ctxAfterEnd),
    });

    cursor = bestEnd + 1;
  }

  return batches;
}

/**
 * Locates the batch index covering `nowMs` (or the next upcoming batch if `nowMs` sits in a gap before it).
 */
export function findBatchIndexAtTime(batches: TokenBatch[], nowMs: number): number {
  if (batches.length === 0) return -1;
  if (nowMs <= batches[0].endMs) return 0;

  for (let i = 0; i < batches.length; i++) {
    const b = batches[i];
    if (nowMs >= b.startMs && nowMs <= b.endMs) {
      return i;
    }
    if (nowMs < b.startMs) {
      return i;
    }
  }

  return batches.length - 1;
}

/**
 * Lightweight FNV-1a fingerprint of a token array so cache keys invalidate if source captions change.
 */
export function computeTokensFingerprint(tokens: AtomicToken[]): string {
  let hash = 0x811c9dc5;
  const step = Math.max(1, Math.floor(tokens.length / 40));
  for (let i = 0; i < tokens.length; i += step) {
    const sample = `${tokens[i].id}:${tokens[i].startMs}:${tokens[i].text}`;
    for (let c = 0; c < sample.length; c++) {
      hash ^= sample.charCodeAt(c);
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return `${tokens.length}_${(hash >>> 0).toString(36)}`;
}
