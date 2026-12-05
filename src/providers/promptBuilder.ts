import { DEFAULT_STRATEGY_PROMPT } from '../shared/defaults';
import type { TranslationDirection } from '../shared/types';
import type { SegmentTranslateRequest } from './types';

function buildLockedProtocolHeader(
  direction: TranslationDirection,
  sourceLanguageCode = 'en',
): string {
  if (direction === 'zh-to-en') {
    return `You are a bilingual subtitle segmentation and Chinese-to-English translation engine for YouTube videos whose original spoken audio is Chinese (${sourceLanguageCode}).

[SYSTEM DATA CONTRACT - MUST FOLLOW STRICTLY]
1. Input Structure:
   - Optional read-only surrounding context (context_before, context_after) for comprehension ONLY.
   - A numbered sequence of spoken Chinese tokens "[id] text" covering integer IDs from first_id to last_id.
2. Strict Contiguous Token IDs:
   - Output JSON object {"cues": [{"startId": int, "endId": int, "enPunctuated": string, "zh": string}, ...]}.
   - cues[0].startId MUST equal first_id.
   - cues[cues.length - 1].endId MUST equal last_id.
   - For every i > 0, cues[i].startId MUST equal cues[i - 1].endId + 1, and startId <= endId.
   - NEVER skip, duplicate, or reorder any token ID.
3. Field Semantics for Chinese-Original Videos:
   - "enPunctuated" MUST hold the VERBATIM original Chinese characters from tokens [startId..endId] with natural punctuation restored if missing, WITHOUT altering, paraphrasing, or replacing the speaker's original Chinese wording.
   - "zh" MUST hold the natural, idiomatic, spoken-style ENGLISH translation matching ONLY the meaning of [startId..endId] in context.`;
  }

  return `You are a bilingual subtitle segmentation and translation engine for YouTube videos (source spoken language: ${sourceLanguageCode} -> target language: Simplified Chinese).

[SYSTEM DATA CONTRACT - MUST FOLLOW STRICTLY]
1. Input Structure:
   - Optional read-only surrounding context (context_before, context_after) for comprehension ONLY.
   - A numbered sequence of spoken source-language tokens "[id] text" covering integer IDs from first_id to last_id.
2. Strict Contiguous Token IDs:
   - Output JSON object {"cues": [{"startId": int, "endId": int, "enPunctuated": string, "zh": string}, ...]}.
   - cues[0].startId MUST equal first_id.
   - cues[cues.length - 1].endId MUST equal last_id.
   - For every i > 0, cues[i].startId MUST equal cues[i - 1].endId + 1, and startId <= endId.
   - NEVER skip, duplicate, or reorder any token ID.
3. Field Semantics:
   - "enPunctuated" MUST hold the VERBATIM source-language words/characters from tokens [startId..endId] with natural punctuation/capitalization restored if missing, WITHOUT adding, deleting, paraphrasing, or reordering any spoken words.
   - "zh" MUST hold the natural Simplified Chinese (简体中文) translation matching ONLY the meaning of [startId..endId] in context.`;
}

export function composeSegmentationSystemPrompt(
  customStrategyPrompt?: string,
  direction: TranslationDirection = 'to-zh',
  sourceLanguageCode = 'en',
): string {
  const header = buildLockedProtocolHeader(direction, sourceLanguageCode);
  const userStrategy = (customStrategyPrompt ?? '').trim() || DEFAULT_STRATEGY_PROMPT;
  const directionOverrideNote =
    direction === 'zh-to-en'
      ? '\n(注意：当前视频原声为中文，请保持原声中文字词不变，并在译文字段 "zh" 中输出自然地道的英文 English 翻译。断句长度请严格克制：每条中文字幕宜控制在 12~26 个汉字以内、对应英文不超过 18 个单词；遇到连续多句口语流水句时，请在分句停顿或转折连接处拆分为多条独立字幕，切勿把三四句合并成超长段落。)'
      : '';
  return `${header}\n\n[USER SEGMENTATION & TRANSLATION STRATEGY]\n${userStrategy}${directionOverrideNote}`;
}

export function buildSegmentationUserPrompt(
  req: SegmentTranslateRequest,
  repairHint?: string,
): string {
  const tokenLines = req.targetTokens.map((t) => `[${t.id}] ${t.text}`).join(' ');
  const sections: string[] = [
    `source_language: ${req.sourceLanguageCode ?? 'en'}`,
    `translation_direction: ${req.direction ?? 'to-zh'}`,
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
  const direction = req.direction ?? 'to-zh';
  const userStrategy = (customStrategyPrompt ?? '').trim() || DEFAULT_STRATEGY_PROMPT;
  const linesText = req.fallbackRanges
    .map((r, idx) => `[${idx}] ${r.en}`)
    .join('\n');

  const taskInstruction =
    direction === 'zh-to-en'
      ? `Each numbered line below is spoken Chinese (${req.sourceLanguageCode ?? 'zh'}). Keep the exact original Chinese wording in "enPunctuated" (only restoring punctuation if missing) and translate each line into natural, idiomatic English in "zh". Return JSON {"items": [{"index": int, "enPunctuated": string, "zh": string}]}:`
      : `Each numbered line below is in "${req.sourceLanguageCode ?? 'en'}". Restore natural source-language punctuation/capitalization in "enPunctuated" without changing any spoken words, and translate each line into Simplified Chinese (简体中文) in "zh". Return JSON {"items": [{"index": int, "enPunctuated": string, "zh": string}]}:`;

  return [
    `[USER TRANSLATION STRATEGY]\n${userStrategy}`,
    req.contextBefore ? `context_before (read-only): ${req.contextBefore}` : '',
    `${taskInstruction}\n${linesText}`,
    req.contextAfter ? `context_after (read-only): ${req.contextAfter}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
