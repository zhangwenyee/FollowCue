import { afterEach, describe, expect, it, vi } from 'vitest';
import { TvSmileyAtlas } from '../src/tv/tvSmileyAtlas';

class TestNode {
  readonly attributes = new Map<string, string>();
  readonly style = { cssText: '' };
  readonly children: TestNode[] = [];
  parentNode: TestNode | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  complete = false;
  naturalWidth = 0;

  constructor(private readonly value = '') {}

  get firstChild(): TestNode | null {
    return this.children[0] ?? null;
  }

  get textContent(): string {
    return this.value + this.children.map((child) => child.textContent).join('');
  }

  set textContent(text: string) {
    for (const child of this.children.slice()) this.removeChild(child);
    if (text) this.appendChild(new TestNode(text));
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  appendChild(child: TestNode): void {
    child.parentNode = this;
    this.children.push(child);
  }

  removeChild(child: TestNode): void {
    if (child.parentNode !== this) throw new Error('Node is not a child');
    this.children.splice(this.children.indexOf(child), 1);
    child.parentNode = null;
  }
}

function setup() {
  const host = { __followCueTvSmileyAtlasReady: (_atlas: unknown) => {} };
  const images: TestNode[] = [];
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('window', host);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('document', {
    head: new TestNode(),
    createElement(tag: string) {
      const node = new TestNode();
      if (tag === 'img') images.push(node);
      return node;
    },
    createTextNode: (text: string) => new TestNode(text),
  });
  const line = new TestNode();
  const element = line as unknown as HTMLDivElement;
  const renderer = new TvSmileyAtlas(() => renderer.render(element, line.textContent));
  const render = (text: string) => renderer.render(element, text);
  render('汉字');
  host.__followCueTvSmileyAtlasReady({
    units: 88,
    pages: [
      { file: 'smiley-page-0.png', width: 1024, height: 2048 },
      { file: 'smiley-page-1.png', width: 1024, height: 2048 },
    ],
    glyphs: {
      ['汉'.charCodeAt(0)]: [0, 0, 0, 50, 60, 0, 0, 70],
      ['字'.charCodeAt(0)]: [1, 0, 0, 50, 60, 0, 0, 70],
    },
  });
  return { line, images, render, advanceFrame: () => frames.shift()?.(0) };
}

afterEach(() => vi.unstubAllGlobals());

describe('Apple TV subtitle glyph images', () => {
  it('displays the original line until every atlas page is ready and backgrounds have a render pass', () => {
    const { line, images, advanceFrame } = setup();
    expect(images).toHaveLength(2);
    expect(line.textContent).toBe('汉字');
    expect(line.children[1].style.cssText).toContain('visibility:hidden');

    images[0].onload?.();
    expect(line.textContent).toBe('汉字');
    expect(line.attributes.has('aria-label')).toBe(false);

    images[1].onload?.();
    advanceFrame();
    expect(line.textContent).toBe('汉字');
    advanceFrame();
    expect(line.children).toHaveLength(1);
    expect(line.children[0].style.cssText).toBe('');
    expect(line.attributes.get('aria-label')).toBe('汉字');
  });

  it('keeps the full text on failure and ignores loads from a previous cue', () => {
    const { line, images, render, advanceFrame } = setup();
    images[0].onerror?.();
    images[1].onload?.();
    expect(line.children).toHaveLength(1);
    expect(line.textContent).toBe('汉字');

    render('字汉');
    render('汉');
    images[2].onload?.();
    images[3].onload?.();
    expect(line.textContent).toBe('汉');
    expect(line.attributes.has('aria-label')).toBe(false);

    images[4].onload?.();
    advanceFrame();
    advanceFrame();
    expect(line.attributes.get('aria-label')).toBe('汉');
  });
});
