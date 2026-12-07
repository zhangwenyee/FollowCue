export interface ClampResult {
  effectiveEndMs: number;
  clamped: boolean;
}

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/**
 * Estimates a generous upper bound (in ms) for pronouncing a single word/short token
 * across both Latin-alphabet words and CJK characters when YouTube ASR stretches durations.
 */
export function estimateMaxTokenSpeakMs(text: string): number {
  const cjkMatches = text.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkClean = text
    .replace(CJK_CHAR_RE, '')
    .replace(/[^\p{L}\p{N}']/gu, '');

  if (cjkCount > 0) {
    const estimatedCjk = cjkCount * 175 + nonCjkClean.length * 75 + 260;
    return Math.max(380, Math.min(2400, estimatedCjk));
  }

  const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
  if (wordCount > 1) {
    const baseMulti = nonCjkClean.length * 72 + wordCount * 135 + 190;
    return Math.max(480, Math.min(2400, baseMulti));
  }
  const charLen = Math.max(1, nonCjkClean.length);
  const estimated = charLen * 72 + 210;
  return Math.max(320, Math.min(820, estimated));
}

/**
 * Clamps ASR word end time if the raw window duration drags through a noticeable pause.
 * Preserves rawEndMs separately in the caller for diagnostic comparison.
 */
export function clampAsrTokenTail(
  text: string,
  startMs: number,
  rawEndMs: number,
  nextTokenStartMs: number | null,
): ClampResult {
  const maxSpeakMs = estimateMaxTokenSpeakMs(text);
  const rawDuration = rawEndMs - startMs;

  if (rawDuration <= maxSpeakMs) {
    return {
      effectiveEndMs: Math.max(startMs + 80, rawEndMs),
      clamped: false,
    };
  }

  const gapToNext = nextTokenStartMs !== null ? nextTokenStartMs - startMs : Infinity;
  if (gapToNext > maxSpeakMs + 140) {
    return {
      effectiveEndMs: startMs + maxSpeakMs,
      clamped: true,
    };
  }

  const bounded =
    nextTokenStartMs !== null ? Math.min(rawEndMs, nextTokenStartMs) : rawEndMs;
  return {
    effectiveEndMs: Math.max(startMs + 80, bounded),
    clamped: false,
  };
}

/**
 * Clamps manual subtitle block duration when an uploaded SRT/VTT block hangs
 * for many seconds over silent B-roll / music after speech has already finished.
 */
export function clampManualBlockTail(
  text: string,
  startMs: number,
  boundedEndMs: number,
  nextBlockStartMs: number | null,
): ClampResult {
  const cjkMatches = text.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkText = text.replace(CJK_CHAR_RE, ' ').trim();
  const nonCjkWords = nonCjkText
    ? nonCjkText.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
    : 0;

  const maxBlockSpeakMs = Math.max(
    1800,
    Math.min(9000, cjkCount * 260 + nonCjkWords * 460 + 950),
  );
  const duration = boundedEndMs - startMs;

  if (duration <= maxBlockSpeakMs) {
    return { effectiveEndMs: boundedEndMs, clamped: false };
  }

  const gapToNext = nextBlockStartMs !== null ? nextBlockStartMs - startMs : Infinity;
  if (gapToNext > maxBlockSpeakMs + 500) {
    return {
      effectiveEndMs: startMs + maxBlockSpeakMs,
      clamped: true,
    };
  }

  return { effectiveEndMs: boundedEndMs, clamped: false };
}
