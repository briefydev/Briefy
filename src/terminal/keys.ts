// A key as the planner names it — `Enter`, `ctrl+c`, `shift+tab`, `Up`, `q` — as the bytes a terminal sends for it
// (row 5): the words read into the flags a keypress carries, and the UI's own encoder (`ui/key-bytes.ts`) does
// the rest, so a key typed into a filmed terminal is the key a developer's own keyboard would send.
import { NAMED_KEYS } from '../engine/input-table.js';
import { keyBytes } from '../ui/key-bytes.js';

/** The keys that are a character of their own, whatever the encoder calls them. */
const CHARACTERS: Readonly<Record<string, string>> = { enter: '\r', return: '\r', esc: '\u001b', escape: '\u001b', space: ' ' };
/** What else a planner calls a named key. */
const ALIASES: Readonly<Record<string, string>> = { bs: 'backspace', del: 'delete', pgup: 'pageup', pgdn: 'pagedown', arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right' };

/** A key that is one character: typed as itself. */
const ONE = /^.$/u;

const NO_FLAGS = { upArrow: false, downArrow: false, leftArrow: false, rightArrow: false, pageUp: false, pageDown: false, home: false, end: false, return: false, tab: false, backspace: false, delete: false, ctrl: false, meta: false, shift: false };

/** The bytes for one key word, or '' for a word that names no key. */
export const keyOf = (words: string): string => {
  const parts = words.split('+').map((p) => p.trim()).filter((p) => p !== '');
  const key = parts.at(-1) ?? '';
  const held = new Set(parts.slice(0, -1).map((p) => p.toLowerCase()));
  const flags = { ...NO_FLAGS, ctrl: held.has('ctrl') || held.has('control'), meta: held.has('alt') || held.has('meta') || held.has('option'), shift: held.has('shift') };
  const lower = key.toLowerCase();
  const character = CHARACTERS[lower];
  if (character !== undefined) return keyBytes(character, flags);
  const named = ALIASES[lower] ?? lower;
  if (NAMED_KEYS.has(named)) return keyBytes('', flags, named);
  return ONE.test(key) ? keyBytes(flags.ctrl ? lower : key, flags) : '';
};
