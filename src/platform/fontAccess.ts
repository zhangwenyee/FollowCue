import { SMILEY_SANS_FAMILY } from '../shared/defaults';
import { isExtensionContextValid } from './runtime';

const LOCAL_FONTS_STORAGE_KEY = 'followcue_local_fonts_v1';

export const PRESET_MAC_FONTS: ReadonlyArray<{ family: string; label: string }> = [
  { family: SMILEY_SANS_FAMILY, label: '得意黑 Smiley Sans（随扩展内置）' },
  { family: 'PingFang SC', label: '苹方-简 PingFang SC' },
  { family: 'Hiragino Sans GB', label: '冬青黑体 Hiragino Sans GB' },
  { family: 'Songti SC', label: '宋体-简 Songti SC' },
  { family: 'Kaiti SC', label: '楷体-简 Kaiti SC' },
  { family: 'SF Pro Display', label: 'SF Pro Display' },
  { family: 'Helvetica Neue', label: 'Helvetica Neue' },
  { family: 'Avenir Next', label: 'Avenir Next' },
  { family: 'Georgia', label: 'Georgia' },
  { family: 'Menlo', label: 'Menlo' },
];

interface LocalFontData {
  family: string;
  fullName: string;
  postscriptName: string;
  style: string;
}

declare global {
  interface Window {
    queryLocalFonts?: () => Promise<LocalFontData[]>;
  }
}

const availabilityCache = new Map<string, boolean>();

export function supportsQueryLocalFonts(): boolean {
  return typeof window !== 'undefined' && typeof window.queryLocalFonts === 'function';
}

export async function getCachedLocalFonts(): Promise<string[]> {
  if (!isExtensionContextValid() || !chrome.storage?.local) {
    return [];
  }
  try {
    const data = await chrome.storage.local.get(LOCAL_FONTS_STORAGE_KEY);
    const list = data[LOCAL_FONTS_STORAGE_KEY];
    return Array.isArray(list) ? (list as string[]) : [];
  } catch {
    return [];
  }
}

export function subscribeLocalFonts(listener: (fonts: string[]) => void): () => void {
  if (!isExtensionContextValid() || !chrome.storage?.onChanged) {
    return () => {};
  }
  const handler = (
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: string,
  ) => {
    if (!isExtensionContextValid()) return;
    if (areaName === 'local' && changes[LOCAL_FONTS_STORAGE_KEY]) {
      const next = changes[LOCAL_FONTS_STORAGE_KEY].newValue;
      listener(Array.isArray(next) ? (next as string[]) : []);
    }
  };
  try {
    chrome.storage.onChanged.addListener(handler);
    return () => {
      try {
        if (isExtensionContextValid()) {
          chrome.storage.onChanged.removeListener(handler);
        }
      } catch {
        // Ignore
      }
    };
  } catch {
    return () => {};
  }
}

/**
 * Queries installed fonts on desktop Chromium via Local Font Access API.
 * Must be invoked inside a secure extension page (Options/Popup) from a user click gesture.
 */
export async function queryAndCacheLocalFonts(): Promise<{
  ok: boolean;
  fonts: string[];
  error?: string;
}> {
  if (!supportsQueryLocalFonts()) {
    return {
      ok: false,
      fonts: [],
      error: '当前浏览器环境不支持 queryLocalFonts 本机字体枚举，请直接手动输入字体名称。',
    };
  }

  try {
    const rawFonts = await window.queryLocalFonts!();
    const uniqueFamilies = new Set<string>();

    for (const item of rawFonts) {
      const family = (item.family ?? '').trim();
      // Skip empty or internal dot-prefixed macOS hidden system fonts
      if (!family || family.startsWith('.')) continue;
      uniqueFamilies.add(family);
    }

    const collator = new Intl.Collator(['zh-CN', 'en'], { sensitivity: 'base' });
    const sorted = [...uniqueFamilies].sort((a, b) => collator.compare(a, b));

    if (typeof chrome !== 'undefined' && chrome.storage?.local && sorted.length > 0) {
      await chrome.storage.local.set({ [LOCAL_FONTS_STORAGE_KEY]: sorted });
    }

    return { ok: true, fonts: sorted };
  } catch (err) {
    const msg =
      err instanceof DOMException && err.name === 'SecurityError'
        ? '字体访问权限未授予，请在浏览器地址栏或弹窗中允许访问本机字体。'
        : err instanceof Error
          ? err.message
          : '读取本机字体失败';
    return { ok: false, fonts: [], error: msg };
  }
}

/**
 * Checks whether a font family is available in the current runtime (bundled or installed on OS)
 * using 2D Canvas glyph width comparison against generic CSS baselines.
 */
export function isFontAvailableOnSystem(fontFamily: string): boolean {
  const clean = fontFamily.trim();
  if (!clean) return false;
  if (clean === SMILEY_SANS_FAMILY) return true;

  const genericFamilies = new Set([
    'sans-serif',
    'serif',
    'monospace',
    'system-ui',
    '-apple-system',
  ]);
  if (genericFamilies.has(clean.toLowerCase())) return true;

  const cached = availabilityCache.get(clean);
  if (cached !== undefined) return cached;

  if (typeof document === 'undefined') {
    return true;
  }

  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return true;

    const sample = 'MmWwIiLl0123随声字幕测试';
    const baselines = ['monospace', 'sans-serif', 'serif'];
    const escaped = clean.replace(/"/g, '\\"');

    let available = false;
    for (const base of baselines) {
      ctx.font = `72px ${base}`;
      const baseWidth = ctx.measureText(sample).width;

      ctx.font = `72px "${escaped}", ${base}`;
      const testWidth = ctx.measureText(sample).width;

      if (Math.abs(testWidth - baseWidth) > 0.1) {
        available = true;
        break;
      }
    }

    availabilityCache.set(clean, available);
    return available;
  } catch {
    return true;
  }
}

/**
 * Builds a CSS font-family stack where:
 * - Default preset ('Smiley Sans') uses bundled Smiley Sans with system fallbacks.
 * - Custom user-selected fonts fall back directly to language-capable system fonts
 *   when unavailable or missing glyphs for that language.
 */
export function buildLanguageFontStack(preferred: string, isChinese: boolean): string {
  const clean = preferred.trim() || SMILEY_SANS_FAMILY;
  const escaped = clean.replace(/"/g, '\\"');

  const zhSystemStack =
    "'PingFang SC', 'Hiragino Sans GB', 'Heiti SC', -apple-system, BlinkMacSystemFont, sans-serif";
  const enSystemStack =
    "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', 'PingFang SC', sans-serif";
  const systemFallback = isChinese ? zhSystemStack : enSystemStack;

  if (clean === SMILEY_SANS_FAMILY) {
    return `'${SMILEY_SANS_FAMILY}', ${systemFallback}`;
  }

  if (!isFontAvailableOnSystem(clean)) {
    return systemFallback;
  }

  return `"${escaped}", ${systemFallback}`;
}
