// A keypress as the bytes a terminal sends for it (M17 17.2, 17.9): what reaches a worker's real terminal while
// you are attached to it. The decoder turned the terminal's bytes into a key; this is the way back, and it has to
// be the whole way back — a pane that is the worker's own screen is only worth having if the keyboard is the
// worker's own keyboard too.
//
// xterm's encoding, which every CLI reads: a named key is `CSI` + its letter or `CSI n ~`, and a modifier turns
// that into `CSI 1 ; m letter` or `CSI n ; m ~`, where m is 1 + shift + 2·alt + 4·ctrl. Shift-Tab is the one
// named key with its own sequence (`CSI Z`), and a control chord on a letter is still the control byte.
//
// **Once the program has pushed the kitty keyboard protocol** (`core/vt-keys.ts`, rooms task row 2) the keys
// xterm leaves ambiguous go as the protocol's `CSI code ; m u`: Esc as `CSI 27 u`, never a byte that also opens a
// sequence (a CLI waited 56 ms to tell the two apart, and took 3 for this); Shift+Enter as `CSI 13 ; 2 u`, a new
// line where the bare return submitted; Ctrl and Alt chords as their own code point. The rest stay xterm's.
import { NAMED_KEYS } from '../engine/input-table.js';
import { DISAMBIGUATE } from '../core/vt-keys.js';

type Flags = Readonly<Record<'upArrow' | 'downArrow' | 'leftArrow' | 'rightArrow' | 'pageUp' | 'pageDown' | 'home' | 'end' | 'return' | 'tab' | 'backspace' | 'delete' | 'ctrl' | 'meta' | 'shift', boolean>> & { readonly escape?: boolean };

const ESC = '';
const CSI = `${ESC}[`;
const SS3 = `${ESC}O`;

/** xterm's modifier parameter. Nought modifiers is 1, and 1 is written as no parameter at all. */
const SHIFT = 1;
const ALT = 2;
const CTRL = 4;
const NONE = 1;

const modifierOf = (key: Flags): number => NONE + (key.shift ? SHIFT : 0) + (key.meta ? ALT : 0) + (key.ctrl ? CTRL : 0);

/** The named keys xterm writes as a letter: `CSI A`, or `CSI 1 ; m A` with a modifier. */
const LETTERS: Readonly<Record<string, string>> = {
  up: 'A', down: 'B', right: 'C', left: 'D', end: 'F', home: 'H',
  f1: 'P', f2: 'Q', f3: 'R', f4: 'S',
};

/** The named keys xterm writes as a number: `CSI 3 ~`, or `CSI 3 ; m ~` with a modifier. */
const NUMBERS: Readonly<Record<string, number>> = {
  insert: 2, delete: 3, pageup: 5, pagedown: 6,
  f5: 15, f6: 17, f7: 18, f8: 19, f9: 20, f10: 21, f11: 23, f12: 24,
};

/** The four that are a single byte, whatever else is held. */
const BYTES: Readonly<Record<string, string>> = { return: '\r', tab: '\t', backspace: '', escape: ESC };

/** Which named key a set of flags stands for, for a caller that has flags and no name of its own. */
const FLAG_NAMES: readonly (readonly [keyof Flags, string])[] = [
  ['upArrow', 'up'], ['downArrow', 'down'], ['leftArrow', 'left'], ['rightArrow', 'right'],
  ['pageUp', 'pageup'], ['pageDown', 'pagedown'], ['home', 'home'], ['end', 'end'],
  ['return', 'return'], ['tab', 'tab'], ['backspace', 'backspace'], ['delete', 'delete'],
];

const nameOf = (key: Flags, named: string): string => (named !== '' ? named : key.escape === true ? 'escape' : (FLAG_NAMES.find(([flag]) => key[flag])?.[1] ?? ''));

/** `a` is 97 and ^A is 1: a control chord is its letter less this. */
const CONTROL_OFFSET = 96;
const LETTER = /^[a-z]$/u;

/** A named key with its modifiers. `f1`–`f4` keep xterm's SS3 form when nothing is held, which is what a CLI
 *  reading a raw tty expects to see; every other combination takes the CSI form with the modifier parameter. */
const namedBytes = (name: string, key: Flags): string => {
  const mod = modifierOf(key);
  // Shift-Tab is `CSI Z` and nothing else: the one named key xterm gives its own final byte.
  if (name === 'tab' && key.shift) return `${CSI}Z`;
  const byte = BYTES[name];
  if (byte !== undefined) return key.meta ? `${ESC}${byte}` : byte;
  const letter = LETTERS[name];
  if (letter !== undefined) return mod === NONE ? `${name.startsWith('f') ? SS3 : CSI}${letter}` : `${CSI}1;${String(mod)}${letter}`;
  const number = NUMBERS[name];
  if (number === undefined) return '';
  return mod === NONE ? `${CSI}${String(number)}~` : `${CSI}${String(number)};${String(mod)}~`;
};

/** The protocol's code for the named keys it sends as `CSI code ; m u`. */
const KITTY_CODES: Readonly<Record<string, number>> = { escape: 27, return: 13, tab: 9, backspace: 127 };

const csiU = (code: number, mod: number): string => `${CSI}${String(code)}${mod === NONE ? '' : `;${String(mod)}`}u`;

/** Esc whatever is held; Enter, Tab and Backspace only with a modifier xterm cannot say — bare, they stay the bytes
 *  a shell still reads after a program that pushed the protocol crashed, and Shift-Tab stays `CSI Z`, which every
 *  reader knows. */
const byCode = (name: string, mod: number): string | null => {
  const code = KITTY_CODES[name] ?? 0;
  const legacy = mod === NONE || (mod === NONE + SHIFT && name === 'tab');
  return name === 'escape' || !legacy ? csiU(code, mod) : null;
};

/** A key as "disambiguate escape codes" sends it, or null where the legacy bytes already say it: a named key by
 *  `byCode`, a character only with Ctrl or Alt held — as its own code point, never the control byte or an Escape
 *  in front of it. */
const disambiguated = (input: string, key: Flags, name: string): string | null => {
  if (KITTY_CODES[name] !== undefined) return byCode(name, modifierOf(key));
  if (NAMED_KEYS.has(name) || !(key.ctrl || key.meta)) return null;
  const code = input.toLowerCase().codePointAt(0);
  return code !== undefined && String.fromCodePoint(code).length === input.length ? csiU(code, modifierOf(key)) : null;
};

/** xterm's bytes: a named key's sequence — Esc among them, which was never sent while it gave the keys back — a
 *  control chord's byte, Alt as an Escape in front. */
const legacyBytes = (input: string, key: Flags, name: string): string => {
  if (name !== '' && (NAMED_KEYS.has(name) || BYTES[name] !== undefined)) return namedBytes(name, key);
  if (key.ctrl && LETTER.test(input)) return String.fromCharCode(input.charCodeAt(0) - CONTROL_OFFSET);
  return key.meta ? `${ESC}${input}` : input;
};

/** The bytes for one keypress. `named` is the decoder's own name for the key when it had one — an F-key and a
 *  shifted arrow have no character to fall back on, so without it they could never be sent at all. `flags` are
 *  the keyboard flags the program pushed (`core/vt-keys.ts`); none is xterm's own encoding. */
export const keyBytes = (input: string, key: Flags, named = '', flags = 0): string => {
  const name = nameOf(key, named);
  // Esc Esc faster than the terminal hands them over apart arrives as Esc with Alt: it is sent as the two
  // presses it was — the CLI's own double Esc, as its user knows it — and never as a chord nobody pressed.
  if (name === 'escape' && key.meta) {
    const once = keyBytes(input, { ...key, meta: false }, named, flags);
    return once + once;
  }
  return ((flags & DISAMBIGUATE) === 0 ? null : disambiguated(input, key, name)) ?? legacyBytes(input, key, name);
};
