// Attached, a keystroke must reach the worker as the bytes its terminal would have sent — so the test is a
// round trip: the decoder reads a real sequence, the passthrough writes one, and the two are the same bytes.
// Anything that does not survive this is a key the worker never receives, or receives as something else.
import { describe, expect, it } from 'vitest';
import { keyOf } from '../engine/input.js';
import { keyBytes } from './key-bytes.js';

const ESC = '';

/** One of each kind a CLI on a raw tty actually reads. */
const SEQUENCES: readonly string[] = [
  'a',
  ' ',
  '\r',
  '\t',
  '\u0007',
  '\u001a',
  '\u0006',
  ESC,
  '',
  '',
  '',
  `${ESC}b`,
  `${ESC}[A`,
  `${ESC}[B`,
  `${ESC}[C`,
  `${ESC}[D`,
  `${ESC}[H`,
  `${ESC}[F`,
  `${ESC}[3~`,
  `${ESC}[5~`,
  `${ESC}[6~`,
  `${ESC}[Z`,
  `${ESC}[1;2A`,
  `${ESC}[1;3D`,
  `${ESC}[1;5C`,
  `${ESC}OP`,
  `${ESC}OQ`,
  `${ESC}OR`,
  `${ESC}OS`,
  `${ESC}[15~`,
  `${ESC}[17~`,
  `${ESC}[21~`,
  `${ESC}[24~`,
];

describe('a keypress on its way back to a worker’s terminal', () => {
  // F-e39 ledger: e39-01/§12 phase 0, R27 (638dad3f4, 2026-08-28). The recorded ^G/^Z/^F/Esc bytes
  // join SEQUENCES' round trip below; NUL's decoder alias is kept here, both recorded contexts in keymap.test.ts.
  it('decodes E39 NUL as the Ctrl+Space backtick alias', () => {
    expect(keyOf('\u0000')).toMatchObject({ input: '`', key: { ctrl: true } });
  });

  it('is the same bytes the terminal sent, for every kind of key', () => {
    const wrong = SEQUENCES.flatMap((seq) => {
      const key = keyOf(seq);
      const back = keyBytes(key.input, key.key, key.named);
      return back === seq ? [] : [`${JSON.stringify(seq)} came back as ${JSON.stringify(back)}`];
    });
    expect(wrong).toEqual([]);
  });

  it('tells shift-tab from tab, which is the one that used to be lost', () => {
    const tab = keyOf('\t');
    const shifted = keyOf(`${ESC}[Z`);
    expect(keyBytes(tab.input, tab.key, tab.named)).toBe('\t');
    expect(keyBytes(shifted.input, shifted.key, shifted.named)).toBe(`${ESC}[Z`);
  });
});

/** The terminal's own bytes for a key, decoded, then sent to a program that pushed "disambiguate" (flag 1). */
const toKitty = (seq: string): string => {
  const key = keyOf(seq);
  return keyBytes(key.input, key.key, key.named, 1);
};

describe('a keypress to a program that pushed the kitty keyboard protocol (rooms task row 2)', () => {
  it('sends Esc as a key, never as a byte that also opens a sequence — and as the byte to a program that did not ask', () => {
    expect(toKitty(ESC)).toBe(`${ESC}[27u`);
    expect(toKitty(`${ESC}[27u`)).toBe(`${ESC}[27u`);
    const lone = keyOf(ESC);
    expect(keyBytes(lone.input, lone.key, lone.named)).toBe(ESC);
  });

  it('sends a fast Esc Esc as the two presses it was, whichever protocol the program speaks', () => {
    const doubled = keyOf(`${ESC}${ESC}`);
    expect(keyBytes(doubled.input, doubled.key, doubled.named, 1)).toBe(`${ESC}[27u${ESC}[27u`);
    expect(keyBytes(doubled.input, doubled.key, doubled.named)).toBe(`${ESC}${ESC}`);
  });

  it('sends Shift+Enter and Ctrl+Enter as new lines the program can tell from a submit', () => {
    expect(toKitty(`${ESC}[13;2u`)).toBe(`${ESC}[13;2u`);
    expect(toKitty(`${ESC}[13;5u`)).toBe(`${ESC}[13;5u`);
    expect(toKitty('\r')).toBe('\r');
  });

  it('sends Ctrl and Alt chords as their own code point', () => {
    expect(toKitty('\u0003')).toBe(`${ESC}[99;5u`);
    expect(toKitty(`${ESC}[99;5u`)).toBe(`${ESC}[99;5u`);
    expect(toKitty(`${ESC}b`)).toBe(`${ESC}[98;3u`);
  });

  it('leaves what xterm already says plainly as xterm says it', () => {
    for (const seq of ['a', 'A', ' ', '\t', `${ESC}[Z`, '\u007f', `${ESC}[A`, `${ESC}[1;5C`, `${ESC}[3~`, `${ESC}OP`]) expect(toKitty(seq)).toBe(seq);
  });
});
