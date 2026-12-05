import { DEFAULT_STRATEGY_PROMPT } from '../shared/defaults';
import type { SegmentTranslateRequest } from './types';

const LOCKED_PROTOCOL_HEADER = `You are a bilingual subtitle segmentation and translation engine for YouTube English videos.

[SYSTEM DATA CONTRACT - MUST FOLLOW STRICTLY]
1. Input Structure:
   - Optional read-only surrounding context (context_before, context_after) for comprehension ONLY.
   - A numbered sequence of spoken English tokens "[id] word" covering integer IDs from first_id to last_id.
2. Strict Contiguous Token IDs:
   - Output JSON object {"cues": [{"startId": int, "endId": int, "enPunctuated": string, "zh": string}, ...]}.
   - cues[0].startId MUST equal first_id.
   - cues[cues.length - 1].endId MUST equal last_id.
   - For every i > 0, cues[i].startId MUST equal cues[i - 1].endId + 1, and startId <= endId.
   - NEVER skip, duplicate, or reorder any token ID.
3. Verbatim English Words ("enPunctuated"):
   - Restore natural English capitalization and punctuation for the exact tokens in [startId..endId] WITHOUT adding, deleting, paraphrasing, or reordering any spoken words.`;

export function composeSegmentationSystemPrompt(customStrategyPrompt?: string): string {
  const userStrategy = (customStrategyPrompt ?? '').trim() || DEFAULT_STRATEGY_PROMPT;
  return `${LOCKED_PROTOCOL_HEADER}\n\n[USER SEGMENTATION & TRANSLATION STRATEGY]\n${userStrategy}`;
}

export function buildSegmentationUserPrompt(
  req: SegmentTranslateRequest,
  repairHint?: string,
): string {
  const tokenLines = req.targetTokens.map((t) => `[${t.id}] ${t.text}`).join(' ');
  const sections: string[] = [
    `first_id: ${req.batchStartId}`,
    `last_id: ${req.batchEndId}`,
  ];

  if (req.contextBefore) {
    sections.push(`context_before (read-only): ${req.contextBefore}`);
  }
  sections.push(`target_tokens:\n${tokenLines}`);
  if (req.contextAfter) {
    sections.push(`context_after (read-only): ${req.contextAfter}`);
  }
  if (repairHint) {
    sections.push(
      `IMPORTANT CORRECTION REQUIRED: Your previous output failed validation (${repairHint}). Ensure cues[0].startId === ${req.batchStartId}, cues[last].endId === ${req.batchEndId}, and every cue[i].startId === cue[i-1].endId + 1 without gaps or overlaps.`,
    );
  }

  return sections.join('\n\n');
}

export function composeFallbackTranslationPrompt(
  req: SegmentTranslateRequest,
  customStrategyPrompt?: string,
): string {
  const userStrategy = (customStrategyPrompt ?? '').trim() || DEFAULT_STRATEGY_PROMPT;
  const linesText = req.fallbackRanges
    .map((r, idx) => `[${idx}] ${r.en}`)
    .join('\n');

  return [
    `[USER TRANSLATION STRATEGY]\n${userStrategy}`,
    req.contextBefore ? `context_before (read-only): ${req.contextBefore}` : '',
    `Translate each numbered English subtitle line into Simplified Chinese ("zh") and restore English punctuation/capitalization ("enPunctuated") without changing any spoken words. Return JSON {"items": [{"index": int, "enPunctuated": string, "zh": string}]}:\n${linesText}`,
    req.contextAfter ? `context_after (read-only): ${req.contextAfter}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
