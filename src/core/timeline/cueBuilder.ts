import { filterNonSpeechText } from '../parser/nonSpeechFilter';
import type { AtomicToken, SubtitleCue, TrackKind } from '../../shared/types';
import {
  type RawModelSegment,
  resolveSafeEnglishText,
  validateModelSegments,
} from './cueValidator';

const CLAUSE_BREAK_WORDS = new Set([
  'and',
  'but',
  'because',
  'when',
  'while',
  'if',
  'though',
  'although',
  'so',
  'which',
  'where',
  'since',
  'unless',
]);

function joinTokenRange(tokens: AtomicToken[], startIdx: number, endIdx: number): string {
  return tokens
    .slice(startIdx, endIdx + 1)
    .map((t) => t.text)
    .join(' ')
    .replace(/\s+([,.?!;:]+)/g, '$1')
    .trim();
}

/**
 * Builds clean initial SubtitleCues directly from parsed source tokens (used in M1
 * and as immediate English fallback while awaiting LLM segmentation in M2).
 */
export function buildRawFallbackCues(
  tokens: AtomicToken[],
  kind: TrackKind,
): SubtitleCue[] {
  if (tokens.length === 0) return [];

  const ranges: Array<{ startIdx: number; endIdx: number }> = [];

  if (kind === 'manual' && tokens[0].precisionStart !== 'word_offset') {
    for (let i = 0; i < tokens.length; i++) {
      ranges.push({ startIdx: i, endIdx: i });
    }
  } else {
    // Group word-level tokens by pauses, punctuation, and readable clause lengths
    let groupStart = 0;
    for (let i = 0; i < tokens.length; i++) {
      const curr = tokens[i];
      const next = i + 1 < tokens.length ? tokens[i + 1] : null;
      const wordCount = i - groupStart + 1;

      const endsWithStrongPunct = /[.?!]["'”’)\]]*$/.test(curr.text);
      const endsWithComma = /[,;:—]["'”’)\]]*$/.test(curr.text);
      const silenceGapMs = next ? next.startMs - curr.effectiveEndMs : Infinity;
      const nextLower = next ? next.text.toLowerCase().replace(/[^a-z]/g, '') : '';

      const shouldSplit =
        !next ||
        endsWithStrongPunct ||
        silenceGapMs >= 380 ||
        (endsWithComma && wordCount >= 7) ||
        (wordCount >= 11 && CLAUSE_BREAK_WORDS.has(nextLower)) ||
        wordCount >= 15;

      if (shouldSplit) {
        ranges.push({ startIdx: groupStart, endIdx: i });
        groupStart = i + 1;
      }
    }
  }

  return ranges.map((range, idx) => {
    const first = tokens[range.startIdx];
    const last = tokens[range.endIdx];
    const nextRange = idx + 1 < ranges.length ? ranges[idx + 1] : null;
    const nextStartMs = nextRange ? tokens[nextRange.startIdx].startMs : Infinity;
    const endMs = Math.max(first.startMs + 80, Math.min(last.effectiveEndMs, nextStartMs));

    return {
      id: `raw-${first.id}-${last.id}`,
      index: idx,
      startId: first.id,
      endId: last.id,
      startMs: first.startMs,
      endMs,
      rawEndMs: last.rawEndMs,
      en: joinTokenRange(tokens, range.startIdx, range.endIdx),
      zhStatus: 'none',
      precisionStart: first.precisionStart,
      precisionEnd: last.precisionEnd,
      source: 'raw_track',
    };
  });
}

/**
 * Builds validated bilingual SubtitleCues from LLM segment output for a token range.
 */
export function buildSegmentedCues(
  allTokens: AtomicToken[],
  batchStartId: number,
  batchEndId: number,
  segments: RawModelSegment[],
  filterAmbientSounds = true,
): SubtitleCue[] {
  const validation = validateModelSegments(batchStartId, batchEndId, segments);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  return segments.map((seg, idx) => {
    const first = allTokens[seg.startId];
    const last = allTokens[seg.endId];
    const nextSeg = idx + 1 < segments.length ? segments[idx + 1] : null;
    const nextTokenAfterBatch =
      batchEndId + 1 < allTokens.length ? allTokens[batchEndId + 1] : null;

    const nextStartMs = nextSeg
      ? allTokens[nextSeg.startId].startMs
      : nextTokenAfterBatch
        ? nextTokenAfterBatch.startMs
        : Infinity;

    const endMs = Math.max(first.startMs + 80, Math.min(last.effectiveEndMs, nextStartMs));

    return {
      id: `llm-${seg.startId}-${seg.endId}`,
      index: idx,
      startId: seg.startId,
      endId: seg.endId,
      startMs: first.startMs,
      endMs,
      rawEndMs: last.rawEndMs,
      en: resolveSafeEnglishText(allTokens, seg.startId, seg.endId, seg.enPunctuated),
      zh: filterAmbientSounds
        ? filterNonSpeechText(seg.zh, true) || seg.zh.trim()
        : seg.zh.trim(),
      zhStatus: 'ready',
      precisionStart: first.precisionStart,
      precisionEnd: last.precisionEnd,
      source: 'llm_segmented',
    };
  });
}
