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

interface GlyphLine {
  text: string;
  // Keep the decoded atlas pages referenced for as long as this line can use them.
  pages: HTMLImageElement[];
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
  private readonly lines = new WeakMap<HTMLDivElement, GlyphLine>();
  private requested = false;

  constructor(private readonly onReady: () => void) {}

  public render(element: HTMLDivElement, text: string): void {
    if (this.lines.get(element)?.text === text) return;

    this.lines.delete(element);
    element.removeAttribute('aria-label');
    element.removeAttribute('role');
    element.textContent = text;

    if (text && !NEEDS_NATIVE_SHAPING.test(text)) {
      this.load();
      if (this.data) this.renderGlyphs(element, text, this.data);
    }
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
      this.onReady();
    };
    script.onerror = () => {
      delete host.__followCueTvSmileyAtlasReady;
      if (script.parentNode) script.parentNode.removeChild(script);
      setTimeout(() => { this.requested = false; }, 15_000);
    };
    (document.head || document.documentElement).appendChild(script);
  }

  private renderGlyphs(element: HTMLDivElement, text: string, atlas: SmileyAtlas): void {
    const characters = Array.from(text.replace(/\s+/g, ' '));
    const pageUrls = new Set<string>();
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

      const glyph = atlas.glyphs[char.codePointAt(0)!];
      word.appendChild(glyph ? this.buildGlyph(glyph, atlas, pageUrls) : document.createTextNode(char));
      const next = characters[i + 1] ?? '';
      if ((EAST_ASIAN.test(char) || EAST_ASIAN.test(next)) &&
        !OPENING_PUNCTUATION.test(char) && !CLOSING_PUNCTUATION.test(next)) {
        word = null;
      }
    }

    if (pageUrls.size === 0) return;

    // Mount the CSS backgrounds while regular text is still visible, so Cobalt can
    // resolve their image references before switching to the glyph line.
    const line: GlyphLine = { text, pages: [] };
    this.lines.set(element, line);
    const fallback = element.firstChild!;
    rendered.style.cssText = 'position:absolute;left:0;right:0;top:0;visibility:hidden;';
    element.appendChild(rendered);
    let remaining = pageUrls.size;
    const reveal = () => {
      if (rendered.parentNode !== element) return;
      element.removeChild(fallback);
      element.setAttribute('role', 'img');
      element.setAttribute('aria-label', text);
      rendered.style.cssText = '';
    };
    for (const url of pageUrls) {
      const image = document.createElement('img');
      line.pages.push(image);
      let settled = false;
      const loaded = () => {
        if (settled) return;
        settled = true;
        image.onload = null;
        image.onerror = null;
        if (rendered.parentNode !== element || --remaining !== 0) return;
        // Give the staged CSS backgrounds a render pass with the pages still held.
        requestAnimationFrame(() => requestAnimationFrame(reveal));
      };
      image.onload = loaded;
      image.onerror = () => {
        settled = true;
        image.onload = null;
        image.onerror = null;
        if (rendered.parentNode === element) element.removeChild(rendered);
        line.pages.length = 0;
      };
      image.src = url;
      if (image.complete && image.naturalWidth > 0) loaded();
    }
  }

  private buildGlyph(glyph: AtlasGlyph, atlas: SmileyAtlas, pageUrls: Set<string>): HTMLSpanElement {
    const [pageIndex, x, y, width, height, offsetX, offsetY, advance] = glyph;
    const page = atlas.pages[pageIndex];
    const em = (value: number) => `${(value / atlas.units).toFixed(4)}em`;
    const pen = document.createElement('span');
    pen.style.cssText = `display:inline-block;position:relative;width:${em(advance)};height:1em;vertical-align:-0.2em;`;

    if (width > 0 && height > 0 && page) {
      const url = ATLAS_BASE + page.file;
      const ink = document.createElement('span');
      ink.style.cssText =
        `position:absolute;left:${em(offsetX)};top:${em(atlas.units * 0.8 - offsetY - height)};` +
        `width:${em(width)};height:${em(height)};` +
        `background-image:url("${url}");background-repeat:no-repeat;` +
        `background-size:${em(page.width)} ${em(page.height)};background-position:${em(-x)} ${em(-y)};`;
      pageUrls.add(url);
      pen.appendChild(ink);
    }

    return pen;
  }
}
