import type {
  AtomicToken,
  Json3Payload,
  TimingPrecision,
  TrackKind,
} from '../../shared/types';
import { filterAsrWordStream, filterNonSpeechText } from './nonSpeechFilter';
import { clampAsrTokenTail, clampManualBlockTail } from './tailClamper';

const COMMON_ABBREVIATIONS = new Set([
  'mr.',
  'mrs.',
  'ms.',
  'dr.',
  'prof.',
  'sr.',
  'jr.',
  'st.',
  'vs.',
  'etc.',
  'e.g.',
  'i.e.',
  'u.s.',
  'u.k.',
  'no.',
  'fig.',
]);

export interface ParseJson3Options {
  filterAmbientSounds?: boolean;
}

function decodeBasicEntities(input: string): string {
  return input
    .replace(/&gt;/gi, '>')
    .replace(/&lt;/gi, '<')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function normalizeCaptionText(input: string): string {
  return decodeBasicEntities(input)
    // Strip YouTube speaker-change chevron markers such as ">> " or ">>> "
    .replace(/(^|\s)>+\s*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits a single manual subtitle block at strong sentence boundaries (. ? !)
 * so multi-sentence blocks can be cleanly separated and assigned proportional timestamps.
 */
export function splitManualSegmentBySentence(text: string): string[] {
  const normalized = normalizeCaptionText(text);
  if (!normalized) return [];

  // First split at full-width CJK strong sentence terminators (。？！) even when unspaced
  const cjkBlocks = (
    normalized.match(
      /[^。？！]+(?:[。？！]+["'”’）\]]*)?|[。？！]+["'”’）\]]*/gu,
    ) ?? []
  )
    .map((s) => s.trim())
    .filter(Boolean);

  if (cjkBlocks.length > 1) {
    return cjkBlocks.flatMap((block) => splitManualSegmentBySentence(block));
  }

  const parts: string[] = [];
  let buffer = '';
  const words = normalized.split(' ');

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    buffer = buffer ? `${buffer} ${word}` : word;

    const endsWithStrongPunct = /[.?!]["'”’)\]]*$/.test(word);
    if (!endsWithStrongPunct || i === words.length - 1) {
      continue;
    }

    const lowerWord = word.toLowerCase().replace(/["'”’)\]]+$/, '');
    if (
      COMMON_ABBREVIATIONS.has(lowerWord) ||
      /^[a-z]\.$/i.test(lowerWord) ||
      /^\d+\.$/.test(lowerWord)
    ) {
      continue;
    }

    const nextWord = words[i + 1];
    if (/^["'“‘(\[]?[0-9A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff\u0590-\u05ff\u0600-\u06ff\u0e00-\u0e7f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(nextWord)) {
      parts.push(buffer);
      buffer = '';
    }
  }

  if (buffer) {
    parts.push(buffer);
  }
  return parts;
}

function parseAsrJson3(payload: Json3Payload, filterAmbient: boolean): AtomicToken[] {
  const events = payload.events ?? [];
  interface RawWord {
    text: string;
    startMs: number;
    eventEndMs: number;
    eventIndex: number;
  }

  const collectedWords: RawWord[] = [];

  for (let eventIdx = 0; eventIdx < events.length; eventIdx++) {
    const ev = events[eventIdx];
    if (!ev.segs || ev.segs.length === 0) continue;

    const baseStartMs = Math.max(0, Math.round(ev.tStartMs ?? 0));
    const durationMs = Math.max(0, Math.round(ev.dDurationMs ?? 0));
    const eventEndMs = baseStartMs + (durationMs > 0 ? durationMs : 1500);

    for (const seg of ev.segs) {
      const text = normalizeCaptionText(seg.utf8 ?? '');
      if (!text) continue;

      const offsetMs = Math.max(0, Math.round(seg.tOffsetMs ?? 0));
      const wordStartMs = baseStartMs + offsetMs;

      const prev = collectedWords[collectedWords.length - 1];
      if (
        prev &&
        Math.abs(wordStartMs - prev.startMs) <= 60 &&
        prev.text.toLowerCase() === text.toLowerCase()
      ) {
        continue;
      }

      collectedWords.push({
        text,
        startMs: prev ? Math.max(prev.startMs, wordStartMs) : wordStartMs,
        eventEndMs: Math.max(wordStartMs + 120, eventEndMs),
        eventIndex: eventIdx,
      });
    }
  }

  const rawWords = filterAsrWordStream(collectedWords, filterAmbient);

  const tokens: AtomicToken[] = [];
  for (let i = 0; i < rawWords.length; i++) {
    const curr = rawWords[i];
    const next = i + 1 < rawWords.length ? rawWords[i + 1] : null;
    const rawEndMs =
      next !== null
        ? Math.max(curr.startMs + 80, Math.min(curr.eventEndMs, next.startMs))
        : curr.eventEndMs;

    const clamp = clampAsrTokenTail(
      curr.text,
      curr.startMs,
      rawEndMs,
      next ? next.startMs : null,
    );

    tokens.push({
      id: i,
      text: curr.text,
      startMs: curr.startMs,
      rawEndMs,
      effectiveEndMs: clamp.effectiveEndMs,
      precisionStart: 'word_offset',
      precisionEnd: clamp.clamped ? 'tail_clamped' : 'word_offset',
      eventIndex: curr.eventIndex,
    });
  }

  return tokens;
}

function parseManualJson3(payload: Json3Payload, filterAmbient: boolean): AtomicToken[] {
  const events = payload.events ?? [];
  interface RawBlock {
    text: string;
    startMs: number;
    endMs: number;
    eventIndex: number;
  }

  const blocks: RawBlock[] = [];
  for (let eventIdx = 0; eventIdx < events.length; eventIdx++) {
    const ev = events[eventIdx];
    if (!ev.segs || ev.segs.length === 0) continue;

    const rawText = ev.segs.map((s) => s.utf8 ?? '').join('');
    const normalized = normalizeCaptionText(rawText);
    const text = filterAmbient
      ? filterNonSpeechText(normalized, true)
      : normalized;
    if (!text) continue;

    const startMs = Math.max(0, Math.round(ev.tStartMs ?? 0));
    const durationMs = Math.max(120, Math.round(ev.dDurationMs ?? 1500));

    const prev = blocks[blocks.length - 1];
    if (prev && Math.abs(startMs - prev.startMs) <= 40 && prev.text === text) {
      continue;
    }

    blocks.push({
      text,
      startMs: prev ? Math.max(prev.startMs, startMs) : startMs,
      endMs: startMs + durationMs,
      eventIndex: eventIdx,
    });
  }

  const tokens: AtomicToken[] = [];
  let nextId = 0;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const nextBlock = i + 1 < blocks.length ? blocks[i + 1] : null;
    const rawBoundedEndMs =
      nextBlock !== null
        ? Math.max(block.startMs + 80, Math.min(block.endMs, nextBlock.startMs))
        : block.endMs;
    const manualClamp = clampManualBlockTail(
      block.text,
      block.startMs,
      rawBoundedEndMs,
      nextBlock ? nextBlock.startMs : null,
    );
    const boundedEndMs = manualClamp.effectiveEndMs;

    const sentences = splitManualSegmentBySentence(block.text);
    if (sentences.length <= 1) {
      tokens.push({
        id: nextId++,
        text: block.text,
        startMs: block.startMs,
        rawEndMs: block.endMs,
        effectiveEndMs: boundedEndMs,
        precisionStart: 'exact_segment',
        precisionEnd: manualClamp.clamped ? 'tail_clamped' : 'exact_segment',
        eventIndex: block.eventIndex,
      });
      continue;
    }

    const weights = sentences.map((s) =>
      Math.max(1, s.replace(/[^0-9A-Za-z\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff\u0590-\u05ff\u0600-\u06ff\u0e00-\u0e7f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g, '').length),
    );
    const totalWeight = weights.reduce((acc, w) => acc + w, 0);
    const totalDuration = boundedEndMs - block.startMs;

    let cursorMs = block.startMs;
    for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
      const isFirst = sIdx === 0;
      const isLast = sIdx === sentences.length - 1;
      const sliceDuration = isLast
        ? boundedEndMs - cursorMs
        : Math.max(80, Math.round((totalDuration * weights[sIdx]) / totalWeight));
      const pieceEndMs = isLast ? boundedEndMs : Math.min(boundedEndMs, cursorMs + sliceDuration);

      const precisionStart: TimingPrecision = isFirst ? 'exact_segment' : 'interpolated';
      const precisionEnd: TimingPrecision = isLast ? 'exact_segment' : 'interpolated';

      tokens.push({
        id: nextId++,
        text: sentences[sIdx],
        startMs: cursorMs,
        rawEndMs: isLast ? block.endMs : pieceEndMs,
        effectiveEndMs: pieceEndMs,
        precisionStart,
        precisionEnd,
        eventIndex: block.eventIndex,
      });

      cursorMs = pieceEndMs;
    }
  }

  return tokens;
}

export function parseJson3ToTokens(
  payload: Json3Payload,
  kind: TrackKind,
  options?: ParseJson3Options,
): AtomicToken[] {
  if (!payload || !Array.isArray(payload.events)) {
    return [];
  }
  const filterAmbient = options?.filterAmbientSounds ?? true;

  if (kind === 'asr') {
    return parseAsrJson3(payload, filterAmbient);
  }
  const hasWordOffsets = payload.events.some((ev) =>
    ev.segs?.some((seg) => typeof seg.tOffsetMs === 'number' && seg.tOffsetMs > 0),
  );
  if (hasWordOffsets) {
    return parseAsrJson3(payload, filterAmbient);
  }
  return parseManualJson3(payload, filterAmbient);
}
