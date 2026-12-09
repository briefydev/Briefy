// The chords readline taught everyone, on the composer (§4a parity): `^R` reverse search over the history, and
// every `⌥` chord reachable three ways — with Meta, as `Esc` then the letter, and as the glyph macOS types for it
// when Option is not Meta. Pure: a keypress and the screen in, the commands out; `keymap.ts` routes here.
import { keyToAction, OPTION_GLYPHS } from './editor.js';
import type { Command, KeyContext, KeyFlags, Ui } from './keymap.js';

/** A terminal hands a fast typist — and every paste a terminal does not bracket — over in one chunk, and Ink
 *  reports the chunk as a single `input`. A chunk that carries a return is text *and* a submit, but `key.return`
 *  is false because the string is not only a return, so the whole thing was inserted and the Enter inside it
 *  did nothing: the line sat in the draft and the keyboard looked dead (R27 session). Split it back into what
 *  was typed. Bracketed paste never reaches here — `usePaste` takes it, so a multi-line prompt stays a draft. */
export type Burst = { readonly input: string; readonly key: KeyFlags };

export const burst = (input: string, key: KeyFlags): readonly Burst[] => {
  if (key.return || input.length <= 1) return [{ input, key }];
  const lines = input.split(/\r\n|[\r\n]/u);
  // One newline is someone who typed a line and pressed Enter faster than the terminal handed it over. Several
  // is a paste, and a paste must never fire several turns — on a terminal that does not bracket its pastes,
  // dropping three lines in would have started three tasks. It becomes a draft you can look at first.
  if (lines.length <= 1 || lines.filter((l) => l !== '').length > 1) return [{ input, key }];
  // In the order they were typed: `hello\n` is text then Enter, `\nhello` is Enter then text. Emitting only the
  // first part threw the second away — a chunk that opened with a newline lost everything after it (R20 review).
  const out: Burst[] = [];
  for (const [n, part] of lines.entries()) {
    if (n > 0) out.push({ input: '', key: { ...key, return: true } });
    if (part !== '') out.push({ input: part, key });
  }
  return out;
};

/** `Esc` then a letter is that letter with Meta (readline): the alias for every `⌥` chord when Option is not Meta. */
const META_MS = 500;
const META_LETTERS: ReadonlySet<string> = new Set(['b', 'f', 'd', 'y', 'r', 'c', 'e']);
/** Only the editing letters ride on an Esc: a lost keystroke must never start a review or leave the composer (R20 review). */
const ESC_LETTERS: ReadonlySet<string> = new Set(['b', 'f', 'd', 'y']);
/** What macOS types for each ⌥ chord when Option is not Meta: the editor's four, plus ⌥R and ⌥C. */
const META_GLYPHS: Readonly<Record<string, string>> = { ...OPTION_GLYPHS, '®': 'r', 'ç': 'c' };

const patch = (p: Partial<Ui>): Command => ({ type: 'patch', patch: p });

/** `^R`: every key edits the query, `^R` again cycles, Tab takes the match into the draft, Enter runs it. */
export const searchKey = (c: KeyContext, s: NonNullable<Ui['search']>): Command[] => {
  if (c.key.ctrl && c.input === 'r') return [patch({ search: { ...s, index: s.index + 1 } })];
  if (c.key.tab) return [{ type: 'complete' }, patch({ search: null })];
  if (c.key.return) return [{ type: 'submit' }, patch({ search: null })];
  if (c.key.backspace || c.key.delete) return [patch({ search: { query: s.query.slice(0, -1), index: 0 } })];
  return c.input === '' || c.key.ctrl || c.key.meta ? [] : [patch({ search: { query: s.query + c.input, index: 0 } })];
};

/** ⌥R reviews the selected task, or the last one; ⌥C shows the constraints in force; ⌥E opens the files screen. */
export const metaKey = (c: KeyContext, letter: string): Command[] => {
  if (letter === 'r') {
    const taskId = c.ui.selected ?? c.rows.at(-1)?.taskId ?? null;
    return taskId === null ? [{ type: 'say', text: 'nothing to review yet' }] : [{ type: 'review', taskId }];
  }
  if (letter === 'c') return [{ type: 'edit', action: { type: 'set', text: '/memory rule' } }, { type: 'submit' }];
  if (letter === 'e') return [patch({ focus: 'files', files: { query: '', index: 0, top: 0, from: 'input' } })];
  const action = keyToAction(letter, { ...c.key, meta: true, ctrl: false });
  return action === null ? [] : [{ type: 'edit', action }];
};

/** The letter this press means with Meta: pressed with ⌥, typed as the glyph macOS makes of it, or after an Esc. */
export const metaLetterOf = (c: KeyContext): string | null => {
  if (c.key.meta && META_LETTERS.has(c.input)) return c.input;
  const glyph = META_GLYPHS[c.input];
  if (glyph !== undefined) return glyph;
  const armed = c.ui.lastEsc > 0 && c.now - c.ui.lastEsc < META_MS && !c.key.ctrl && !c.key.meta;
  return armed && ESC_LETTERS.has(c.input) ? c.input : null;
};
