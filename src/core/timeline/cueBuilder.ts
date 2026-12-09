import type {
  AtomicToken,
  SubtitleCue,
  TrackKind,
  TranslationDirection,
} from '../../shared/types';
import { splitManualSegmentBySentence } from '../parser/json3Parser';
import { filterNonSpeechText } from '../parser/nonSpeechFilter';
import {
  autoSplitMultiSentenceSegments,
  joinTokensNaturally,
  normalizeAlphaNumeric,
  type RawModelSegment,
  resolveSafeEnglishText,
  translateShortInterjection,
  validateModelSegments,
} from './cueValidator';

const HARD_SILENCE_BARRIER_MS = 1100;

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
  'mais',
  'parce',
  'quand',
  'comme',
]);

/**
 * Builds clean initial SubtitleCues directly from parsed source tokens
 * (used as immediate source-language display while awaiting LLM segmentation).
 */
export function buildRawFallbackCues(
  tokens: AtomicToken[],
  kind: TrackKind,
  direction: TranslationDirection = 'to-zh',
): SubtitleCue[] {
  if (tokens.length === 0) return [];

  const ranges: Array<{ startIdx: number; endIdx: number }> = [];

  if (kind === 'manual' && tokens[0].precisionStart !== 'word_offset') {
    for (let i = 0; i < tokens.length; i++) {
      ranges.push({ startIdx: i, endIdx: i });
    }
  } else {
    let groupStart = 0;
    for (let i = 0; i < tokens.length; i++) {
      const curr = tokens[i];
      const next = i + 1 < tokens.length ? tokens[i + 1] : null;
      const wordCount = i - groupStart + 1;

      const endsWithStrongPunct = /[.?!。？！]["'”’）)\]]*$/.test(curr.text);
      const endsWithComma = /[,;:—，；：、]["'”’）)\]]*$/.test(curr.text);
      const silenceGapMs = next ? next.startMs - curr.effectiveEndMs : Infinity;
      const nextLower = next ? next.text.toLowerCase().replace(/[^a-z\u00c0-\u024f]/g, '') : '';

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
      en: joinTokensNaturally(tokens.slice(range.startIdx, range.endIdx + 1)),
      direction,
      zhStatus: 'none',
      precisionStart: first.precisionStart,
      precisionEnd: last.precisionEnd,
      source: 'raw_track',
    };
  });
}

function slicePunctuatedTextByRanges(
  allTokens: AtomicToken[],
  fullPunctuated: string | undefined,
  ranges: Array<{ startId: number; endId: number }>,
): Array<string | undefined> {
  if (!fullPunctuated || !fullPunctuated.trim() || ranges.length <= 1) {
    return ranges.map(() => fullPunctuated);
  }

  const fullStart = ranges[0].startId;
  const fullEnd = ranges[ranges.length - 1].endId;
  const rawJoined = joinTokensNaturally(allTokens.slice(fullStart, fullEnd + 1));
  if (normalizeAlphaNumeric(fullPunctuated) !== normalizeAlphaNumeric(rawJoined)) {
    return ranges.map(() => undefined);
  }

  const text = fullPunctuated.trim();
  const pieces: Array<string | undefined> = [];
  let charPos = 0;

  for (let i = 0; i < ranges.length; i++) {
    if (i === ranges.length - 1) {
      pieces.push(text.slice(charPos).trim());
      break;
    }

    const r = ranges[i];
    const targetAlphaLen = normalizeAlphaNumeric(
      joinTokensNaturally(allTokens.slice(r.startId, r.endId + 1)),
    ).length;

    let seenAlpha = 0;
    let endPos = charPos;
    while (endPos < text.length && seenAlpha < targetAlphaLen) {
      const codePoint = text.codePointAt(endPos)!;
      const ch = String.fromCodePoint(codePoint);
      if (/[0-9A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff\u0590-\u05ff\u0600-\u06ff\u0e00-\u0e7f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(ch)) {
        seenAlpha += normalizeAlphaNumeric(ch).length;
      }
      endPos += ch.length;
    }

    // Absorb attached closing punctuation/quotes right after the final word of this range
    while (endPos < text.length && /^[,.?!;:，。？！；：、"'”’）)\]]/.test(text.slice(endPos))) {
      endPos++;
    }

    pieces.push(text.slice(charPos, endPos).trim());
    charPos = endPos;
    while (charPos < text.length && /\s/.test(text[charPos])) {
      charPos++;
    }
  }

  return pieces;
}

function splitTargetTextAcrossSilenceRanges(
  zhText: string,
  srcPieces: string[],
  weights: number[],
  direction: TranslationDirection,
): string[] {
  const k = srcPieces.length;
  const trimmed = zhText.trim();
  if (k <= 1 || !trimmed) {
    return srcPieces.map(() => trimmed);
  }

  const targetSentences = splitManualSegmentBySentence(trimmed);
  if (targetSentences.length === k) {
    return targetSentences;
  }

  const targetIsEnglish = direction === 'zh-to-en';
  const interjections = srcPieces.map((s) => translateShortInterjection(s, targetIsEnglish));
  const substantiveIndices = srcPieces
    .map((_, idx) => idx)
    .filter((idx) => interjections[idx] === null);

  if (substantiveIndices.length === targetSentences.length && targetSentences.length > 0) {
    const out = new Array<string>(k);
    let tIdx = 0;
    for (let i = 0; i < k; i++) {
      out[i] = interjections[i] !== null ? interjections[i]! : targetSentences[tIdx++];
    }
    return out;
  }

  // Fallback: split proportionally at nearest clause punctuation (or character/word boundary)
  const clauseParts = (
    trimmed.match(/[^。？！；，、,.?!;:]+[。？！；，、,.?!;:]*|[。？！；，、,.?!;:]+/gu) ??
    []
  )
    .map((s) => s.trim())
    .filter(Boolean);

  if (clauseParts.length >= k) {
    const totalWeight = weights.reduce((a, b) => a + b, 0) || k;
    const totalChars = clauseParts.reduce((a, s) => a + s.length, 0) || 1;
    const result: string[] = [];
    let partCursor = 0;
    let accWeight = 0;

    for (let i = 0; i < k; i++) {
      if (i === k - 1) {
        result.push(clauseParts.slice(partCursor).join(targetIsEnglish ? ' ' : ''));
        break;
      }
      accWeight += weights[i];
      const desiredChars = (accWeight / totalWeight) * totalChars;
      const maxCursor = clauseParts.length - (k - 1 - i);
      let endPart = partCursor + 1;
      let seenBefore = clauseParts
        .slice(0, partCursor)
        .reduce((a, s) => a + s.length, 0);

      while (endPart < maxCursor) {
        const currEndChars =
          seenBefore +
          clauseParts.slice(partCursor, endPart).reduce((a, s) => a + s.length, 0);
        const nextEndChars = currEndChars + clauseParts[endPart].length;
        if (Math.abs(nextEndChars - desiredChars) <= Math.abs(currEndChars - desiredChars)) {
          endPart++;
        } else {
          break;
        }
      }

      result.push(clauseParts.slice(partCursor, endPart).join(targetIsEnglish ? ' ' : ''));
      partCursor = endPart;
    }

    return result;
  }

  // Unpunctuated short translation: split proportionally by words (English) or characters (CJK)
  if (targetIsEnglish) {
    const words = trimmed.split(/\s+/);
    if (words.length >= k) {
      const totalW = weights.reduce((a, b) => a + b, 0) || k;
      const out: string[] = [];
      let wPos = 0;
      let accW = 0;
      for (let i = 0; i < k; i++) {
        if (i === k - 1) {
          out.push(words.slice(wPos).join(' '));
          break;
        }
        accW += weights[i];
        const targetPos = Math.min(
          words.length - (k - 1 - i),
          Math.max(wPos + 1, Math.round((accW / totalW) * words.length)),
        );
        out.push(words.slice(wPos, targetPos).join(' '));
        wPos = targetPos;
      }
      return out;
    }
  } else if (trimmed.length >= k) {
    const chars = Array.from(trimmed);
    const totalW = weights.reduce((a, b) => a + b, 0) || k;
    const out: string[] = [];
    let cPos = 0;
    let accW = 0;
    for (let i = 0; i < k; i++) {
      if (i === k - 1) {
        out.push(chars.slice(cPos).join(''));
        break;
      }
      accW += weights[i];
      const targetPos = Math.min(
        chars.length - (k - 1 - i),
        Math.max(cPos + 1, Math.round((accW / totalW) * chars.length)),
      );
      out.push(chars.slice(cPos, targetPos).join(''));
      cPos = targetPos;
    }
    return out;
  }

  return srcPieces.map((_, i) => (i === 0 ? trimmed : interjections[i] ?? ''));
}

/**
 * Unbreakable acoustic firewall: splits any segment that spans across a >= 1.1s
 * silence gap between spoken tokens so subtitles ALWAYS clear during silent scenes.
 */
function splitSegmentsAtSilenceBarriers(
  allTokens: AtomicToken[],
  segments: RawModelSegment[],
  direction: TranslationDirection,
): RawModelSegment[] {
  const output: RawModelSegment[] = [];

  for (const seg of segments) {
    if (seg.endId <= seg.startId) {
      output.push(seg);
      continue;
    }

    const ranges: Array<{ startId: number; endId: number }> = [];
    let subStart = seg.startId;
    for (let tid = seg.startId; tid < seg.endId; tid++) {
      const curr = allTokens[tid];
      const next = allTokens[tid + 1];
      if (curr && next && next.startMs - curr.effectiveEndMs >= HARD_SILENCE_BARRIER_MS) {
        ranges.push({ startId: subStart, endId: tid });
        subStart = tid + 1;
      }
    }
    ranges.push({ startId: subStart, endId: seg.endId });

    if (ranges.length <= 1) {
      output.push(seg);
      continue;
    }

    const enPieces = slicePunctuatedTextByRanges(allTokens, seg.enPunctuated, ranges);
    const resolvedSrcPieces = ranges.map((r, idx) =>
      resolveSafeEnglishText(allTokens, r.startId, r.endId, enPieces[idx]),
    );
    const weights = resolvedSrcPieces.map(
      (s) => Math.max(1, normalizeAlphaNumeric(s).length),
    );
    const zhPieces = splitTargetTextAcrossSilenceRanges(
      seg.zh,
      resolvedSrcPieces,
      weights,
      direction,
    );

    for (let i = 0; i < ranges.length; i++) {
      output.push({
        startId: ranges[i].startId,
        endId: ranges[i].endId,
        enPunctuated: enPieces[i],
        zh: zhPieces[i],
      });
    }
  }

  return output;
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
  direction: TranslationDirection = 'to-zh',
): SubtitleCue[] {
  const sentenceSplitSegments = autoSplitMultiSentenceSegments(
    allTokens.slice(batchStartId, batchEndId + 1),
    segments,
  );
  const normalizedSegments = splitSegmentsAtSilenceBarriers(
    allTokens,
    sentenceSplitSegments,
    direction,
  );
  const validation = validateModelSegments(batchStartId, batchEndId, normalizedSegments);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  return normalizedSegments.map((seg, idx) => {
    const first = allTokens[seg.startId];
    const last = allTokens[seg.endId];
    const nextSeg = idx + 1 < normalizedSegments.length ? normalizedSegments[idx + 1] : null;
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
      direction,
      zhStatus: 'ready',
      precisionStart: first.precisionStart,
      precisionEnd: last.precisionEnd,
      source: 'llm_segmented',
    };
  });
}
