import type { AtomicToken } from '../../shared/types';

export interface RawModelSegment {
  startId: number;
  endId: number;
  enPunctuated?: string;
  zh: string;
}

export interface ValidationResult {
  valid: boolean;
  error?: string;
}

export function normalizeAlphaNumeric(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Verifies that LLM-returned segments strictly partition [batchStartId..batchEndId]
 * in monotonic order without gaps, overlaps, or out-of-bounds indices.
 */
export function validateModelSegments(
  batchStartId: number,
  batchEndId: number,
  segments: RawModelSegment[],
): ValidationResult {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { valid: false, error: 'Model returned empty segments array.' };
  }

  if (segments[0].startId !== batchStartId) {
    return {
      valid: false,
      error: `Expected first startId=${batchStartId}, got ${segments[0].startId}.`,
    };
  }

  const last = segments[segments.length - 1];
  if (last.endId !== batchEndId) {
    return {
      valid: false,
      error: `Expected last endId=${batchEndId}, got ${last.endId}.`,
    };
  }

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!Number.isInteger(seg.startId) || !Number.isInteger(seg.endId)) {
      return { valid: false, error: `Non-integer IDs at segment ${i}.` };
    }
    if (seg.startId > seg.endId) {
      return {
        valid: false,
        error: `Invalid range startId(${seg.startId}) > endId(${seg.endId}) at segment ${i}.`,
      };
    }
    if (i > 0 && seg.startId !== segments[i - 1].endId + 1) {
      return {
        valid: false,
        error: `Discontinuous ID boundary between segment ${i - 1} (endId=${segments[i - 1].endId}) and segment ${i} (startId=${seg.startId}).`,
      };
    }
  }

  return { valid: true };
}

/**
 * Returns model-punctuated English text ONLY if it preserves the exact spoken words and order;
 * otherwise falls back to joining the raw source tokens verbatim.
 */
export function resolveSafeEnglishText(
  tokens: AtomicToken[],
  startId: number,
  endId: number,
  enPunctuated?: string,
): string {
  const rawJoined = tokens
    .slice(startId, endId + 1)
    .map((t) => t.text)
    .join(' ')
    .replace(/\s+([,.?!;:]+)/g, '$1')
    .trim();

  if (!enPunctuated || !enPunctuated.trim()) {
    return rawJoined;
  }

  if (normalizeAlphaNumeric(enPunctuated) === normalizeAlphaNumeric(rawJoined)) {
    return enPunctuated.trim();
  }

  return rawJoined;
}
