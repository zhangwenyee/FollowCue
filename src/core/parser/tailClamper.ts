export interface ClampResult {
  effectiveEndMs: number;
  clamped: boolean;
}

/**
 * Estimates a generous upper bound (in ms) for pronouncing a single word/short token
 * when YouTube ASR tracks stretch event durations across subsequent silent pauses.
 */
export function estimateMaxTokenSpeakMs(text: string): number {
  const clean = text.replace(/[^a-zA-Z0-9']/g, '');
  const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
  if (wordCount > 1) {
    const baseMulti = clean.length * 75 + wordCount * 140 + 200;
    return Math.max(500, Math.min(2400, baseMulti));
  }
  const charLen = Math.max(1, clean.length);
  const estimated = charLen * 85 + 260;
  return Math.max(360, Math.min(950, estimated));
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

  // Only clamp if there is an actual pause before the next word (or this is the final word)
  const gapToNext = nextTokenStartMs !== null ? nextTokenStartMs - startMs : Infinity;
  if (gapToNext > maxSpeakMs + 220) {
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
