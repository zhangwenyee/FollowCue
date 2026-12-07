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
3. Strict Granularity, Length Cap & Acoustic Pause Boundaries:
   - NEVER merge two separate sentences into a single cue! Every sentence ending in "。", "？", "！" MUST end the cue.
   - HARD SILENCE BOUNDARY: Whenever "<PAUSE Xs>" appears between two tokens in target_tokens, the speaker was completely silent for X seconds. You MUST end the cue BEFORE "<PAUSE ...>" and start a NEW cue AFTER "<PAUSE ...>" (even if a side is a 1-word interjection like "好" / "对" / "嗯"). NEVER merge tokens across "<PAUSE ...>"!
   - Keep each cue concise for 1-2 subtitle lines: AT MOST 24 Chinese characters in "enPunctuated" (and <= 18 English words in "zh"). Split multi-clause spoken run-on sentences at natural pauses or conjunctions.
4. Field Semantics for Chinese-Original Videos:
   - "enPunctuated" MUST hold the VERBATIM original Chinese characters from tokens [startId..endId] with natural punctuation restored if missing, WITHOUT altering, paraphrasing, or replacing the speaker's original Chinese wording.
   - "zh" MUST hold the natural, idiomatic, spoken-style ENGLISH translation matching ONLY the meaning of [startId..endId] in context.`;
  }

  return `You are a bilingual subtitle segmentation and translation engine for YouTube videos (source spoken language: ${sourceLanguageCode} -> target language: Simplified Chinese).

[SYSTEM DATA CONTRACT - MUST FOLLOW STRICTLY]
1. Input Structure:
   - Optional read-only surrounding context (context_before, context_after) for comprehension ONLY.
   - A numbered sequence of spoken source-language tokens "[id] text" covering integer IDs from first_id to last_id, with "<PAUSE Xs>" markers indicating real silent gaps in the audio.
2. Strict Contiguous Token IDs:
   - Output JSON object {"cues": [{"startId": int, "endId": int, "enPunctuated": string, "zh": string}, ...]}.
   - cues[0].startId MUST equal first_id.
   - cues[cues.length - 1].endId MUST equal last_id.
   - For every i > 0, cues[i].startId MUST equal cues[i - 1].endId + 1, and startId <= endId.
   - NEVER skip, duplicate, or reorder any token ID.
3. Strict Granularity, Length Cap & Acoustic Pause Boundaries:
   - NEVER combine multiple sentences into one cue! Whenever a sentence ends with ".", "?", "!", or "。/？/！", you MUST end that cue there and start a new cue for the next sentence.
   - HARD SILENCE BOUNDARY: Whenever "<PAUSE Xs>" appears between two tokens in target_tokens, the speaker stopped talking for X seconds. You MUST end the cue BEFORE "<PAUSE ...>" and start a NEW cue AFTER "<PAUSE ...>" — even if the token before/after "<PAUSE ...>" is a single word like "Okay", "Yeah", "So", or "Right"! NEVER bridge a cue across "<PAUSE ...>", otherwise subtitles stay stuck on screen during silent scenes!
   - HARD MAXIMUM LENGTH: Each cue MUST contain AT MOST 16-18 words (ideal: 6-14 words, fitting cleanly on 1 line). If a single sentence is longer than 18 words, you MUST split it into 2 or more cues at natural clause boundaries (e.g. before because/cuz/when/where/if/so/and/but/which/that, or after a comma).
4. Field Semantics:
   - "enPunctuated" MUST hold the VERBATIM source-language words/characters from tokens [startId..endId] with natural punctuation/capitalization restored if missing (do NOT include "<PAUSE ...>" tags inside "enPunctuated"), WITHOUT adding, deleting, paraphrasing, or reordering any spoken words.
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
      ? '\n(注意：当前视频原声为中文，请保持原声中文字词不变，并在译文字段 "zh" 中输出自然地道的英文 English 翻译；遇到 <PAUSE> 标记必须切分断句，每条中文字幕控制在 24 字以内。)'
      : '\n(注意：严禁把多句话合并进同一条 cue，遇到 <PAUSE> 静音标记必须立即切分断句，绝不可跨静音合并单词！每条英文字幕请严格控制在 16~18 词以内。)';
  return `${header}\n\n[USER SEGMENTATION & TRANSLATION STRATEGY]\n${userStrategy}${directionOverrideNote}`;
}

export function buildSegmentationUserPrompt(
  req: SegmentTranslateRequest,
  repairHint?: string,
): string {
  const tokenLines = req.targetTokens
    .map((t) => {
      const pause = t.pauseAfterMs ?? 0;
      if (pause >= 950) {
        return `[${t.id}] ${t.text} <PAUSE ${(pause / 1000).toFixed(1)}s>`;
      }
      return `[${t.id}] ${t.text}`;
    })
    .join(' ');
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
      `IMPORTANT CORRECTION REQUIRED: Your previous output failed validation (${repairHint}). Ensure: (1) cues[0].startId === ${req.batchStartId}, cues[last].endId === ${req.batchEndId}, and every cue[i].startId === cue[i-1].endId + 1; (2) NEVER merge across <PAUSE ...> silence markers or sentence boundaries; (3) every cue MUST be concise (<= 18 words)!`,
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
