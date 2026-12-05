import type { SubtitleCue } from '../../shared/types';

/**
 * Binary searches sorted, non-overlapping SubtitleCues for the active cue at `nowMs`.
 * Interval semantics: [startMs, endMs) — at exact `endMs`, returns null (unless the next cue starts at exact `endMs`).
 */
export function findActiveCue(cues: SubtitleCue[], nowMs: number): SubtitleCue | null {
  if (cues.length === 0 || !Number.isFinite(nowMs) || nowMs < 0) {
    return null;
  }

  let low = 0;
  let high = cues.length - 1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    const cue = cues[mid];

    if (nowMs < cue.startMs) {
      high = mid - 1;
    } else if (nowMs >= cue.endMs) {
      low = mid + 1;
    } else {
      return cue;
    }
  }

  return null;
}
