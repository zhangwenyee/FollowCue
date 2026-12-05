const CJK_SOUND_CUE_RE =
  /(声|音效|音乐|伴奏|掌声|欢呼|笑|叹气|喘|呼吸|咳嗽|喷嚏|打雷|雷鸣|呼噜|鼾|哭|抽泣|哽咽|呻吟|尖叫|怒吼|低语|耳语|敲门|铃响|静音|沉默|旁白|画外音)/;

const EN_SOUND_KEYWORDS_RE =
  /\b(snor\w*|thunder\w*|lightn\w*|rain\w*|wind\w*|storm\w*|water\w*|splash\w*|drip\w*|fire\w*|crackl\w*|explos\w*|boom\w*|bang\w*|crash\w*|smash\w*|slam\w*|thud\w*|bump\w*|knock\w*|tap\w*|click\w*|snap\w*|pop\w*|beep\w*|buzz\w*|hum\w*|whir\w*|ring\w*|chim\w*|ding\w*|bell\w*|siren\w*|alarm\w*|horn\w*|whistl\w*|footstep\w*|creak\w*|squeak\w*|rustl\w*|rattl\w*|clatter\w*|shutter\w*|static|feedback|muffled|indistinct\w*|inaudible|unintelligible|silence|silently|pauses?|beats?|music\w*|songs?|singing|sings|melod\w*|instrument\w*|guitar\w*|piano\w*|drum\w*|orchestra\w*|fanfare|applau\w*|clap\w*|cheer\w*|booing|boos|crowd|audience|chatter\w*|murmur\w*|laugh\w*|chuckl\w*|giggl\w*|snicker\w*|cackl\w*|sigh\w*|gasp\w*|pant\w*|breath\w*|wheez\w*|exhal\w*|inhal\w*|cough\w*|throat|sneez\w*|sniff\w*|snort\w*|hiccup\w*|burp\w*|yawn\w*|groan\w*|moan\w*|grunt\w*|growl\w*|scream\w*|shriek\w*|yell\w*|shout\w*|holler\w*|cry|cries|crying|sob\w*|weep\w*|whimper\w*|wail\w*|whisper\w*|mutter\w*|mumbl\w*|stammer\w*|stutter\w*|kiss\w*|smack\w*|slurp\w*|gulp\w*|swallow\w*|chew\w*|crunch\w*|bark\w*|woof\w*|howl\w*|whin\w*|meow\w*|purr\w*|hiss\w*|chirp\w*|tweet\w*|squawk\w*|roar\w*|croak\w*|speaking\s+\w+|speaks?\s+\w+|in\s+(spanish|french|german|mandarin|chinese|japanese|korean|russian|arabic|italian|portuguese|foreign\s+language)|voice[- ]?over|v\.o\.|o\.s\.|off[- ]?screen|narrator|announcer|engine\w*|car\s+horn|door\s+\w+|phone\s+\w+|glass\s+\w+|gunshot\w*|explosion\w*)\b/i;

// Matches whole cue consisting exclusively of bracketed/parenthesized/asterisk/musical blocks
const STANDALONE_BRACKETED_ONLY_RE =
  /^(?:\s*(?:\([^()]*\)|（[^（）]*）|\[[^[\]]*\]|【[^【】]*】|\*[^*]+\*|[♪♫♬]+)\s*[:：]?\s*)+$/;

/**
 * Determines whether text inside parentheses `(...)` represents a non-speech sound,
 * vocalization, speaker tag, or stage cue (as opposed to spoken parenthetical explanation).
 */
export function isLikelySoundOrStageCue(innerText: string): boolean {
  const clean = innerText.trim();
  if (!clean) return true;

  // Keep numeric/currency/year clarifications such as "(1998)" or "($50)"
  if (/[0-9$€£¥%+=]/.test(clean)) {
    return false;
  }

  if (CJK_SOUND_CUE_RE.test(clean)) {
    return true;
  }

  if (EN_SOUND_KEYWORDS_RE.test(clean)) {
    return true;
  }

  const words = clean.split(/\s+/).filter(Boolean);

  // All-caps short cues like "(THUNDER)" or "(JOHN)"
  if (words.length <= 4 && clean === clean.toUpperCase() && /[A-Z]/.test(clean)) {
    // Keep common pluralized acronyms or short tech initialisms only if mixed with speech? No, standalone uppercase in SDH captions is almost always speaker/sound cue, EXCEPT 2-5 letter tech acronyms like "(API)" or "(HTML)"!
    if (words.length === 1 && /^[A-Z]{2,5}$/.test(clean)) {
      return false;
    }
    return true;
  }

  // Short 1-3 word lowercase stage action like "(clears throat)", "(dramatic pause)", "(dogs playing)"
  if (
    words.length <= 3 &&
    clean === clean.toLowerCase() &&
    /\b\w+(?:ing|ed|es|s)\b/.test(clean)
  ) {
    return true;
  }

  return false;
}

/**
 * Cleans non-speech ambient sound descriptions and SDH annotations from a caption block
 * while preserving genuine spoken words. Returns empty string if no speech remains.
 */
export function filterNonSpeechText(input: string, enabled = true): string {
  const normalized = input.replace(/\s+/g, ' ').trim();
  if (!normalized || !enabled) {
    return normalized;
  }

  // 1. Musical lyrics / pure music lines wrapped or prefixed with ♪ ♫ ♬
  if (/^[♪♫♬]/.test(normalized) || /[♪♫♬]$/.test(normalized)) {
    return '';
  }

  // 2. Entire line consists solely of (...) / [...] / *...* blocks -> pure SDH cue
  if (STANDALONE_BRACKETED_ONLY_RE.test(normalized)) {
    return '';
  }

  let text = normalized;

  // 3. Always strip square brackets [...] and 【...】 (standard non-speech SDH notation) + optional trailing colon
  text = text.replace(/(?:\[[^[\]]*\]|【[^【】]*】)\s*[:：]?/g, ' ');

  // 4. Strip inline musical note spans ♪...♪ if embedded
  text = text.replace(/[♪♫♬]+[^♪♫♬]*[♪♫♬]+/g, ' ');
  text = text.replace(/[♪♫♬]+/g, ' ');

  // 5. Strip inline asterisk stage actions like *sighs*
  text = text.replace(/\*([^*]{1,40})\*/g, (full, inner: string) =>
    isLikelySoundOrStageCue(inner) ? ' ' : full,
  );

  // 6. Strip inline parentheses (...) / （...） ONLY when classified as sound/stage/speaker cue
  text = text.replace(/\(([^()]{1,80})\)\s*[:：]?/g, (full, inner: string) =>
    isLikelySoundOrStageCue(inner) ? ' ' : full,
  );
  text = text.replace(/（([^（）]{1,80})）\s*[:：]?/g, (full, inner: string) =>
    isLikelySoundOrStageCue(inner) ? ' ' : full,
  );

  // 7. Strip leading speaker prefix like "NARRATOR: " or "MAN 1: "
  text = text.replace(/^[A-Z][A-Z0-9\s#.-]{1,18}:\s+/, '');

  text = text
    .replace(/\s+([,.?!;:]+)/g, '$1')
    .replace(/^[,;:\-—\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text || /^[,.;:?!\-—'"”’)\]]+$/.test(text)) {
    return '';
  }

  return text;
}

export interface TimedWordLike {
  text: string;
  startMs: number;
  eventEndMs: number;
  eventIndex: number;
}

/**
 * Scans word-level ASR streams to remove bracketed/parenthesized/musical non-speech spans
 * even when YouTube ASR splits `[thunder` and `rumbling]` across multiple consecutive segments.
 */
export function filterAsrWordStream<T extends TimedWordLike>(
  words: T[],
  enabled = true,
): T[] {
  if (!enabled || words.length === 0) {
    return words;
  }

  const out: T[] = [];
  let i = 0;

  while (i < words.length) {
    const curr = words[i];
    const t = curr.text.trim();

    // Case 1: Musical note span within the same ASR event or until closing note
    if (/[♪♫♬]/.test(t)) {
      const startEvent = curr.eventIndex;
      i++;
      while (i < words.length && words[i].eventIndex === startEvent) {
        if (/[♪♫♬]/.test(words[i].text)) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Case 2: Multi-token square bracket span `[upbeat` `music]`
    if (/^(\[|【)/.test(t) && !/(\]|】)[:：]?$/.test(t)) {
      let closeIdx = -1;
      for (let j = i + 1; j < Math.min(words.length, i + 10); j++) {
        if (words[j].startMs - curr.startMs > 6500) break;
        if (/(\]|】)[,.?!:：]*$/.test(words[j].text.trim())) {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx !== -1) {
        i = closeIdx + 1;
        continue;
      }
    }

    // Case 3: Multi-token parenthetical span `(thunder` `rumbling)`
    if (/^(\(|（)/.test(t) && !/(\)|）)[,.?!:：]*$/.test(t)) {
      let closeIdx = -1;
      for (let j = i + 1; j < Math.min(words.length, i + 10); j++) {
        if (words[j].startMs - curr.startMs > 6500) break;
        if (/(\)|）)[,.?!:：]*$/.test(words[j].text.trim())) {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx !== -1) {
        const joinedInner = words
          .slice(i, closeIdx + 1)
          .map((w) => w.text)
          .join(' ')
          .replace(/^[(（]+|[)）,.?!:：]+$/g, '');

        // Check if entire ASR event was just this parenthetical OR if it's a sound/stage cue
        const sameEventWords = words.filter((w) => w.eventIndex === curr.eventIndex);
        const spanCoversWholeEvent = sameEventWords.length <= closeIdx - i + 1;

        if (spanCoversWholeEvent || isLikelySoundOrStageCue(joinedInner)) {
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // Case 4: Single-token cleaning
    // Check if this single parenthetical token is the ONLY word in its event
    const isStandaloneParenToken =
      /^(\([^()]+\)|（[^（）]+）)$/.test(t) &&
      words.filter((w) => w.eventIndex === curr.eventIndex).length === 1;

    if (isStandaloneParenToken) {
      i++;
      continue;
    }

    const cleaned = filterNonSpeechText(t, true);
    if (cleaned) {
      out.push({
        ...curr,
        text: cleaned,
      });
    }
    i++;
  }

  return out;
}
