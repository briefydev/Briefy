import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Theme } from '../core/theme.js';
import { PALETTES } from '../ui/paint/palettes.js';

const css = readFileSync(new URL('../../extension/look.css', import.meta.url), 'utf8');
/** The colours one block of variables declares, by name. */
const coloursIn = (block: string): Record<string, string> => Object.fromEntries([...block.matchAll(/--([\w-]+): (#[\da-f]{6});/gu)].map((m) => [m[1] ?? '', m[2] ?? '']));
const [dark = '', light = ''] = css.split('@media (prefers-color-scheme: light)');
const LOOK: Readonly<Record<Theme, Record<string, string>>> = { clay: coloursIn(dark), paper: { ...coloursIn(dark), ...coloursIn(light) } };

const channel = (hex: string, at: number): number => {
  const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string): number => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
const contrast = (a: string, b: string): number => {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};

/** Every colour of text with the grounds the pages set it on. */
const TEXT = { text: ['ground', 'raise', 'well'], strong: ['ground', 'raise', 'well', 'bubble'], quiet: ['ground', 'raise', 'well', 'bubble'], link: ['ground', 'raise'], 'on-accent': ['accent'] };

describe.each(['clay', 'paper'] as const)('the extension\'s look in %s', (theme) => {
  const look = LOOK[theme];

  it('is the terminal\'s theme', () => {
    const { inks: { truecolor: ink }, surfaces } = PALETTES[theme];
    expect(look).toMatchObject({
      ground: surfaces.base, raise: surfaces.raise, well: surfaces.sink, bubble: surfaces.focus, accent: surfaces.spot,
      text: ink.prose.color, strong: ink.t1.color, quiet: ink.plain.color, link: ink.you.color,
      busy: ink.busy.color, wait: ink.warn.color, good: ink.teal.color, bad: ink.fail.color,
      // Cream on the accent is too faint to read as text, so paper writes on it in its darkest ink.
      line: theme === 'clay' ? ink.track.color : ink.edge.color, 'on-accent': theme === 'clay' ? ink.onaccent.color : ink.t1.color,
    });
  });

  it('keeps text at 4.5 to 1, and its dots and focus ring at 3 to 1', () => {
    const under = (pairs: readonly (readonly [string, string])[], least: number): readonly string[] =>
      pairs.map(([ink, ground]) => [`${ink} on ${ground}`, contrast(look[ink] ?? '', look[ground] ?? '')] as const).filter(([, c]) => !(c >= least)).map(([pair]) => pair);
    expect(under(Object.entries(TEXT).flatMap(([ink, grounds]) => grounds.map((g) => [ink, g] as const)), 4.5)).toEqual([]);
    expect(under(['busy', 'wait', 'good', 'bad', 'quiet', 'strong'].map((dot) => [dot, 'ground'] as const), 3)).toEqual([]);
  });
});

describe('the toolbar button of a browser that takes no SVG', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const showIcon = async (): Promise<void> => {
    const built: unknown = await import(pathToFileURL(join(process.env['BRIEFY_TEST_EXTENSION_DIST'] ?? '', 'icon.js')).href);
    const show: unknown = typeof built === 'object' && built !== null ? Reflect.get(built, 'showIcon') : undefined;
    if (typeof show !== 'function') throw new Error('icon.js is not built');
    await Reflect.apply(show, null, []);
  };
  /** A canvas that writes down what is drawn on it, a shape a line. */
  const canvasOf = (drawn: string[]) => class {
    fillStyle = '';
    strokeStyle = '';
    lineWidth = 0;
    getContext(): this { return this; }
    scale(x: number): void { drawn.push(`scale ${String(x)}`); }
    translate(x: number, y: number): void { drawn.push(`translate ${String(x)} ${String(y)}`); }
    fill(shape: { readonly d: string }): void { drawn.push(`${shape.d} fill ${this.fillStyle}`); }
    stroke(shape: { readonly d: string }): void { drawn.push(`${shape.d} stroke ${this.strokeStyle} ${String(this.lineWidth)}`); }
    getImageData(_x: number, _y: number, width: number): { readonly width: number } { return { width }; }
  };

  it('is given the shapes of icon.svg at each size', async () => {
    const drawn: string[] = [];
    const setIcon = vi.fn(() => Promise.resolve());
    vi.stubGlobal('chrome', { action: { setIcon } });
    vi.stubGlobal('OffscreenCanvas', canvasOf(drawn));
    vi.stubGlobal('Path2D', class { constructor(readonly d: string) {} });
    await showIcon();
    expect(setIcon.mock.calls).toEqual([[{ imageData: { 16: { width: 16 }, 32: { width: 32 }, 48: { width: 48 } } }]]);
    const svg = readFileSync(new URL('../../extension/icon.svg', import.meta.url), 'utf8');
    const [, x = '', y = '', scale = ''] = /translate\((\d+) (\d+)\) scale\(([\d.]+)\)/u.exec(svg) ?? [];
    const shapes = [...svg.matchAll(/<path d="([^"]+)" (?:fill="([^"]+)"|stroke="([^"]+)" stroke-width="(\d+)" fill="none")\/>/gu)]
      .map(([, d = '', fill, stroke = '', width = '']) => (fill === undefined ? `${d} stroke ${stroke} ${width}` : `${d} fill ${fill}`));
    expect(shapes).toHaveLength(4);
    const [tile, ...mark] = shapes;
    expect(drawn.slice(0, drawn.length / 3)).toEqual([`scale ${String(16 / 48)}`, tile, `translate ${x} ${y}`, `scale ${scale}`, ...mark]);
  });

  it('is left alone where the browser has no such button or no canvas to draw on', async () => {
    vi.stubGlobal('chrome', {});
    await expect(showIcon()).resolves.toBeUndefined();
    const setIcon = vi.fn();
    vi.stubGlobal('chrome', { action: { setIcon } });
    vi.stubGlobal('OffscreenCanvas', undefined);
    await expect(showIcon()).resolves.toBeUndefined();
    expect(setIcon).not.toHaveBeenCalled();
  });
});
