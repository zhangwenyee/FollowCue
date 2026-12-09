import type { TvAppLanguage } from './tvStorage';

const LANG_RELOAD_GUARD_KEY = 'followcue_tv_lang_reloaded';

export function normalizeYouTubeLanguage(raw: string): string {
  const cleaned = raw.trim().replace(/_/g, '-');
  if (!cleaned) return '';
  const lower = cleaned.toLowerCase();
  if (lower === 'zh-hans' || lower === 'zh-cn') return 'zh-CN';
  if (lower === 'zh-hant' || lower === 'zh-tw') return 'zh-TW';
  if (lower === 'zh-hk') return 'zh-HK';
  if (lower.startsWith('en')) return 'en';
  if (lower.startsWith('ja')) return 'ja';
  return cleaned;
}

function readRawPrefCookie(cookieStr: string): string {
  const parts = cookieStr.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith('PREF=')) {
      return trimmed.slice(5);
    }
  }
  return '';
}

function readCookieHl(cookieStr: string): string {
  const pref = readRawPrefCookie(cookieStr);
  if (!pref) return '';
  for (const pair of pref.split('&')) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    if (pair.slice(0, eqIdx) === 'hl') {
      return normalizeYouTubeLanguage(pair.slice(eqIdx + 1));
    }
  }
  return '';
}

export function buildPrefCookieValue(
  existingCookie: string,
  lang: TvAppLanguage,
): string {
  const rawPref = readRawPrefCookie(existingCookie);
  const keptPairs: string[] = [];
  if (rawPref) {
    for (const pair of rawPref.split('&')) {
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      const key = eqIdx === -1 ? pair : pair.slice(0, eqIdx);
      if (key !== 'hl') {
        keptPairs.push(pair);
      }
    }
  }
  if (lang !== 'auto') {
    keptPairs.push(`hl=${normalizeYouTubeLanguage(lang)}`);
  }
  return keptPairs.join('&');
}

function writeAuthoritativePrefCookie(lang: TvAppLanguage): void {
  if (typeof document === 'undefined') return;
  try {
    const cookieVal = buildPrefCookieValue(document.cookie || '', lang);
    const future = new Date();
    future.setFullYear(future.getFullYear() + 10);
    const exp = future.toUTCString();

    // Clear path-scoped /tv PREF cookie written by TizenTube so it stops shadowing root PREF
    document.cookie = 'PREF=; path=/tv; expires=Thu, 01 Jan 1970 00:00:00 GMT;';

    document.cookie = `PREF=${cookieVal}; domain=.youtube.com; path=/; expires=${exp}; Secure;`;
    document.cookie = `PREF=${cookieVal}; domain=.youtube.com; path=/; expires=${exp};`;
  } catch {
    // Ignore cookie write restriction
  }
}

function buildTvLanguageUrl(lang: TvAppLanguage): string {
  const currentHash =
    typeof window !== 'undefined' && window.location?.hash ? window.location.hash : '';
  if (lang === 'auto') {
    return `https://www.youtube.com/tv${currentHash}`;
  }
  return `https://www.youtube.com/tv?hl=${encodeURIComponent(normalizeYouTubeLanguage(lang))}${currentHash}`;
}

export function applyYouTubeAppLanguage(
  lang: TvAppLanguage,
  reloadNow = true,
): void {
  writeAuthoritativePrefCookie(lang);
  if (!reloadNow || typeof window === 'undefined' || !window.location) return;

  const targetUrl = buildTvLanguageUrl(lang);
  try {
    window.sessionStorage?.setItem(
      LANG_RELOAD_GUARD_KEY,
      lang === 'auto' ? '' : normalizeYouTubeLanguage(lang),
    );
  } catch {
    // Ignore storage restriction
  }

  if (window.location.href === targetUrl) {
    window.location.reload();
  } else {
    window.location.href = targetUrl;
  }
}

function readPageCurrentHl(): string {
  if (typeof window === 'undefined') return '';
  try {
    const w = window as unknown as {
      ytcfg?: {
        data_?: { HL?: string };
        get?: (key: string) => unknown;
      };
    };
    const raw =
      w.ytcfg?.data_?.HL ??
      (typeof w.ytcfg?.get === 'function' ? w.ytcfg.get('HL') : '');
    return typeof raw === 'string' ? normalizeYouTubeLanguage(raw) : '';
  } catch {
    return '';
  }
}

export function healYouTubeLanguageOnBoot(configuredLang: TvAppLanguage): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const detectedCookieHl = readCookieHl(document.cookie || '');
  const target =
    configuredLang !== 'auto'
      ? normalizeYouTubeLanguage(configuredLang)
      : detectedCookieHl;
  if (!target) return;

  // Always promote PREF to domain=.youtube.com; path=/ and strip TizenTube's /tv shadow cookie
  const typedTarget: TvAppLanguage =
    target === 'zh-CN' || target === 'zh-TW' || target === 'en' || target === 'ja'
      ? target
      : 'auto';
  if (typedTarget !== 'auto') {
    writeAuthoritativePrefCookie(typedTarget);
  } else {
    const cookieVal = buildPrefCookieValue(document.cookie || '', 'auto');
    const finalPref = cookieVal ? `${cookieVal}&hl=${target}` : `hl=${target}`;
    try {
      const future = new Date();
      future.setFullYear(future.getFullYear() + 10);
      document.cookie = 'PREF=; path=/tv; expires=Thu, 01 Jan 1970 00:00:00 GMT;';
      document.cookie = `PREF=${finalPref}; domain=.youtube.com; path=/; expires=${future.toUTCString()}; Secure;`;
    } catch {
      // Ignore
    }
  }

  const currentHl = readPageCurrentHl();
  if (!currentHl || currentHl.toLowerCase() === target.toLowerCase()) {
    return;
  }

  try {
    const lastReloaded = window.sessionStorage?.getItem(LANG_RELOAD_GUARD_KEY) ?? '';
    if (lastReloaded.toLowerCase() === target.toLowerCase()) {
      return;
    }
    window.sessionStorage?.setItem(LANG_RELOAD_GUARD_KEY, target);
  } catch {
    return;
  }

  const currentHash = window.location?.hash || '';
  window.location.href = `https://www.youtube.com/tv?hl=${encodeURIComponent(target)}${currentHash}`;
}
