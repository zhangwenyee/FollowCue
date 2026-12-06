import type { AtomicToken } from '../../shared/types';
import { splitManualSegmentBySentence } from '../parser/json3Parser';

export interface TokenIdText {
  id: number;
  text: string;
}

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

export interface CueValidationOptions {
  targetTokens?: TokenIdText[];
  maxWordsPerCue?: number;
  maxCjkCharsPerCue?: number;
}

const DEFAULT_MAX_WORDS_PER_CUE = 24;
const DEFAULT_MAX_CJK_CHARS_PER_CUE = 36;

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

const CJK_ADJACENT_SPACE_RE =
  /(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}，。？！、；：“”‘’（）【】])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}，。？！、；：“”‘’（）【】])/gu;

export function joinTokensNaturally(tokens: TokenIdText[]): string {
  return tokens
    .map((t) => t.text)
    .join(' ')
    .replace(CJK_ADJACENT_SPACE_RE, '')
    .replace(/\s+([,.?!;:，。？！；：、]+)/g, '$1')
    .trim();
}

/**
 * Unicode-aware normalization retaining letters & digits across all scripts
 * (English, accented European languages, Chinese Hanzi, Japanese Kana, Korean Hangul, etc.).
 */
export function normalizeAlphaNumeric(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function measureSpokenSpan(text: string): { words: number; cjkChars: number } {
  const cjkChars = (text.match(CJK_CHAR_RE) ?? []).length;
  const nonCjkText = text.replace(CJK_CHAR_RE, ' ').trim();
  const words = nonCjkText
    ? nonCjkText
        .split(/\s+/)
        .filter((w) => /[\p{L}\p{N}]/u.test(w)).length
    : 0;
  return { words, cjkChars };
}

/**
 * Deterministically splits lumped multi-sentence LLM segments into individual
 * single-sentence segments mapped onto exact contiguous token ID sub-ranges.
 * Only splits when source and target sentence counts match cleanly and every
 * sentence aligns verbatim with token boundaries (zero translation guesswork).
 */
export function autoSplitMultiSentenceSegments(
  tokens: TokenIdText[],
  segments: RawModelSegment[],
): RawModelSegment[] {
  if (!Array.isArray(segments) || segments.length === 0 || tokens.length === 0) {
    return segments;
  }

  const tokenById = new Map<number, string>();
  for (const t of tokens) {
    tokenById.set(t.id, t.text);
  }

  const result: RawModelSegment[] = [];

  for (const seg of segments) {
    if (
      !Number.isInteger(seg.startId) ||
      !Number.isInteger(seg.endId) ||
      seg.endId <= seg.startId ||
      !seg.enPunctuated?.trim() ||
      !seg.zh?.trim()
    ) {
      result.push(seg);
      continue;
    }

    const srcSentences = splitManualSegmentBySentence(seg.enPunctuated);
    if (srcSentences.length <= 1) {
      result.push(seg);
      continue;
    }

    const tgtSentences = splitManualSegmentBySentence(seg.zh);
    if (tgtSentences.length !== srcSentences.length) {
      result.push(seg);
      continue;
    }

    const subSegments: RawModelSegment[] = [];
    let cursor = seg.startId;
    let aligned = true;

    for (let sIdx = 0; sIdx < srcSentences.length; sIdx++) {
      const targetNorm = normalizeAlphaNumeric(srcSentences[sIdx]);
      const isLast = sIdx === srcSentences.length - 1;
      const remainingSentences = srcSentences.length - 1 - sIdx;

      if (!targetNorm || cursor > seg.endId) {
        aligned = false;
        break;
      }

      const subStartId = cursor;
      let accNorm = '';
      let matchedEndId = -1;

      while (cursor <= seg.endId) {
        const rawTok = tokenById.get(cursor);
        if (rawTok === undefined) {
          aligned = false;
          break;
        }
        accNorm += normalizeAlphaNumeric(rawTok);

        if (isLast) {
          if (cursor === seg.endId) {
            if (accNorm === targetNorm) {
              matchedEndId = cursor;
              cursor++;
            }
            break;
          }
          cursor++;
          continue;
        }

        if (accNorm === targetNorm) {
          // Absorb any immediately trailing punctuation-only token while preserving enough tokens for remaining sentences
          while (
            cursor + 1 <= seg.endId - remainingSentences &&
            normalizeAlphaNumeric(tokenById.get(cursor + 1) ?? '') === ''
          ) {
            cursor++;
          }
          matchedEndId = cursor;
          cursor++;
          break;
        }

        if (accNorm.length > targetNorm.length || !targetNorm.startsWith(accNorm)) {
          break;
        }

        cursor++;
      }

      if (!aligned || matchedEndId < subStartId) {
        aligned = false;
        break;
      }

      subSegments.push({
        startId: subStartId,
        endId: matchedEndId,
        enPunctuated: srcSentences[sIdx],
        zh: tgtSentences[sIdx],
      });
    }

    if (
      aligned &&
      subSegments.length === srcSentences.length &&
      subSegments[0].startId === seg.startId &&
      subSegments[subSegments.length - 1].endId === seg.endId
    ) {
      result.push(...subSegments);
    } else {
      result.push(seg);
    }
  }

  return result;
}

/**
 * Verifies that LLM-returned segments strictly partition [batchStartId..batchEndId]
 * in monotonic order without gaps, overlaps, or out-of-bounds indices, and optionally
 * rejects oversized/multi-sentence lumped cues when splittable token spans are provided.
 */
export function validateModelSegments(
  batchStartId: number,
  batchEndId: number,
  segments: RawModelSegment[],
  options?: CueValidationOptions,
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

  const tokenById = options?.targetTokens
    ? new Map<number, string>(options.targetTokens.map((t) => [t.id, t.text]))
    : null;
  const maxWords = options?.maxWordsPerCue ?? DEFAULT_MAX_WORDS_PER_CUE;
  const maxCjkChars = options?.maxCjkCharsPerCue ?? DEFAULT_MAX_CJK_CHARS_PER_CUE;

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

    // Enforce single-sentence / max-length cap whenever a cue spans 2+ splittable tokens
    if (tokenById && seg.endId > seg.startId) {
      const spanTokens: TokenIdText[] = [];
      for (let tid = seg.startId; tid <= seg.endId; tid++) {
        const txt = tokenById.get(tid);
        if (txt !== undefined) {
          spanTokens.push({ id: tid, text: txt });
        }
      }

      if (spanTokens.length >= 2) {
        const joined = joinTokensNaturally(spanTokens);
        const { words, cjkChars } = measureSpokenSpan(joined);

        if (words > maxWords) {
          return {
            valid: false,
            error: `Segment ${i} (${seg.startId}..${seg.endId}) is too long (${words} words > max ${maxWords}). Split long clauses/sentences into concise cues of <= 16 words each.`,
          };
        }

        if (cjkChars > maxCjkChars) {
          return {
            valid: false,
            error: `Segment ${i} (${seg.startId}..${seg.endId}) is too long (${cjkChars} CJK chars > max ${maxCjkChars}). Split into concise cues of <= 22 Chinese chars each.`,
          };
        }

        if (seg.enPunctuated && (words >= 12 || cjkChars >= 18)) {
          const sentenceCount = splitManualSegmentBySentence(seg.enPunctuated).length;
          if (sentenceCount >= 2) {
            return {
              valid: false,
              error: `Segment ${i} (${seg.startId}..${seg.endId}) merges ${sentenceCount} separate sentences into one cue. Output each sentence as its own separate cue.`,
            };
          }
        }
      }
    }
  }

  return { valid: true };
}

/**
 * Returns model-punctuated source text ONLY if it preserves the exact spoken words/characters and order;
 * otherwise falls back to joining the raw source tokens verbatim.
 */
export function resolveSafeEnglishText(
  tokens: AtomicToken[],
  startId: number,
  endId: number,
  enPunctuated?: string,
): string {
  const rawJoined = joinTokensNaturally(tokens.slice(startId, endId + 1));

  if (!enPunctuated || !enPunctuated.trim()) {
    return rawJoined;
  }

  if (normalizeAlphaNumeric(enPunctuated) === normalizeAlphaNumeric(rawJoined)) {
    return enPunctuated.trim();
  }

  return rawJoined;
}
