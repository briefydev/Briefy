import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
