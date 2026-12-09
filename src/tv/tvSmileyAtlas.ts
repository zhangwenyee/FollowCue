type AtlasGlyph = [
  page: number,
  x: number,
  y: number,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number,
  advance: number,
];

interface SmileyAtlas {
  units: number;
  pages: { file: string; width: number; height: number }[];
  glyphs: Record<number, AtlasGlyph | undefined>;
}

// The Apple TV Cobalt build falls back to system fonts for both bundled and web font faces.
// These textures use the original outlines rasterized from the upstream Smiley Sans TTF.
const ATLAS_BASE = 'https://cdn.jsdelivr.net/gh/zhangwenyee/FollowCue@d90f7a3111b5043f5958347568a07e402119b532/assets-tv/smiley-atlas/';
const EAST_ASIAN = /[\u2e80-\u9fff\uf900-\ufaff\uff01-\uffef]/;
const OPENING_PUNCTUATION = /[（〔【〈《「『“‘]/;
const CLOSING_PUNCTUATION = /[，。！？；：、）〕】〉》」』”’]/;
const NEEDS_NATIVE_SHAPING = /[\u0300-\u036f\u0590-\u08ff\u0900-\u0dff\u0e00-\u109f\u200c\u200d\u202a-\u202e\u2066-\u2069\ufe00-\ufe0f]/;

export class TvSmileyAtlas {
  private data: SmileyAtlas | null = null;
  private readonly readyPages = new Set<number>();
  private readonly pageRequests = new Map<number, HTMLImageElement>();
  private readonly failedPages = new Map<number, number>();
  private requested = false;

  constructor(private readonly onReady: () => void) {}

  public render(element: HTMLDivElement, text: string): void {
    if (element.getAttribute('aria-label') === text) return;

    if (text && !NEEDS_NATIVE_SHAPING.test(text)) {
      this.load();
      if (this.data && this.renderGlyphs(element, text, this.data)) return;
    }

    element.removeAttribute('aria-label');
    element.removeAttribute('role');
    if (element.textContent !== text) element.textContent = text;
  }

  private load(): void {
    if (this.requested) return;
    this.requested = true;
    const host = window as Window & { __followCueTvSmileyAtlasReady?: (atlas: SmileyAtlas) => void };
    const script = document.createElement('script');
    script.src = ATLAS_BASE + 'atlas.js';
    script.async = true;
    host.__followCueTvSmileyAtlasReady = (atlas) => {
      delete host.__followCueTvSmileyAtlasReady;
      if (script.parentNode) script.parentNode.removeChild(script);
      this.data = atlas;
      this.loadPage(0, atlas);
      this.onReady();
    };
    script.onerror = () => {
      delete host.__followCueTvSmileyAtlasReady;
      if (script.parentNode) script.parentNode.removeChild(script);
      setTimeout(() => { this.requested = false; }, 15_000);
    };
    (document.head || document.documentElement).appendChild(script);
  }

  private loadPage(index: number, atlas: SmileyAtlas): void {
    if (this.readyPages.has(index) || this.pageRequests.has(index)) return;
    if ((this.failedPages.get(index) ?? 0) > Date.now()) return;
    const page = atlas.pages[index];
    if (!page) return;
    const image = document.createElement('img');
    this.pageRequests.set(index, image);
    image.onload = () => {
      this.pageRequests.delete(index);
      this.failedPages.delete(index);
      this.readyPages.add(index);
      this.onReady();
    };
    image.onerror = () => {
      this.pageRequests.delete(index);
      this.failedPages.set(index, Date.now() + 15_000);
    };
    image.src = ATLAS_BASE + page.file;
  }

  private renderGlyphs(element: HTMLDivElement, text: string, atlas: SmileyAtlas): boolean {
    const characters = Array.from(text.replace(/\s+/g, ' '));
    const glyphs = characters.map((char) => atlas.glyphs[char.codePointAt(0)!]);
    const pages = new Set<number>();
    for (const glyph of glyphs) {
      if (glyph && glyph[3] > 0 && glyph[4] > 0) pages.add(glyph[0]);
    }
    for (const page of pages) this.loadPage(page, atlas);
    if (pages.size === 0 || Array.from(pages).some((page) => !this.readyPages.has(page))) return false;

    const rendered = document.createElement('span');
    rendered.setAttribute('aria-hidden', 'true');
    let word: HTMLSpanElement | null = null;

    for (let i = 0; i < characters.length; i++) {
      const char = characters[i];
      if (char === ' ') {
        rendered.appendChild(document.createTextNode(char));
        word = null;
        continue;
      }

      if (!word) {
        word = document.createElement('span');
        word.style.cssText = 'display:inline-block;white-space:nowrap;';
        rendered.appendChild(word);
      }

      const glyph = glyphs[i];
      word.appendChild(glyph ? this.buildGlyph(glyph, atlas) : document.createTextNode(char));
      const next = characters[i + 1] ?? '';
      if ((EAST_ASIAN.test(char) || EAST_ASIAN.test(next)) &&
        !OPENING_PUNCTUATION.test(char) && !CLOSING_PUNCTUATION.test(next)) {
        word = null;
      }
    }

    element.textContent = '';
    element.setAttribute('role', 'img');
    element.setAttribute('aria-label', text);
    element.appendChild(rendered);
    return true;
  }

  private buildGlyph(glyph: AtlasGlyph, atlas: SmileyAtlas): HTMLSpanElement {
    const [pageIndex, x, y, width, height, offsetX, offsetY, advance] = glyph;
    const page = atlas.pages[pageIndex];
    const em = (value: number) => `${(value / atlas.units).toFixed(4)}em`;
    const pen = document.createElement('span');
    pen.style.cssText = `display:inline-block;position:relative;width:${em(advance)};height:1em;vertical-align:-0.2em;`;

    if (width > 0 && height > 0 && page) {
      const ink = document.createElement('span');
      ink.style.cssText =
        `position:absolute;left:${em(offsetX)};top:${em(atlas.units * 0.8 - offsetY - height)};` +
        `width:${em(width)};height:${em(height)};` +
        `background-image:url("${ATLAS_BASE}${page.file}");background-repeat:no-repeat;` +
        `background-size:${em(page.width)} ${em(page.height)};background-position:${em(-x)} ${em(-y)};`;
      pen.appendChild(ink);
    }

    return pen;
  }
}
