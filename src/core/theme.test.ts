import { describe, expect, it } from 'vitest';
import { asTheme, DEFAULT_THEME, THEMES, themeOf } from './theme.js';
import { toneOf, TONES } from '../ui/theme.js';

describe('theme', () => {
  it('names exactly the two themes the plan locked, clay first as the default', () => {
    expect(THEMES).toEqual(['clay', 'paper']);
    expect(DEFAULT_THEME).toBe('clay');
  });
  // F-e40 run.ts allDistinct → this case, same TONES and four depths per theme.
  // R20 review (26f1267dd, 2026-08-28): 256 once repeated 16; mono may match across themes.
  it.each(THEMES)('%s: all 4 depths are distinct palettes (e40-01 / R20)', (theme) => {
    const palettes = (['truecolor', '256', '16', 'mono'] as const).map((depth) => TONES.map((tone) => toneOf({ theme, depth }, tone)).join(','));
    expect(new Set(palettes).size).toBe(4);
  });
  it('reads a typed word as a theme, forgiving case and space, and refuses anything else', () => {
    expect(asTheme(' Paper ')).toBe('paper');
    expect(asTheme('clay')).toBe('clay');
    // Bone is retired, not kept as a third: the word is refused, and `themeOf` reads a stored one as the default.
    expect(asTheme('bone')).toBeNull();
    expect(asTheme('')).toBeNull();
  });
  it('reads a stored value as the default when the word is unknown — an old file never blanks the screen', () => {
    expect(themeOf('paper')).toBe('paper');
    expect(themeOf('amber')).toBe('clay');
    expect(themeOf(undefined)).toBe('clay');
  });
});
