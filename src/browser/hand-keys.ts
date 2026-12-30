// Real keys (2026-09-24): a chord as a keyboard sends it — `Input.dispatchKeyEvent` down and up, the modifiers held
// as flags — for what a script's key cannot reach: a canvas app's shortcuts, an editor that reads `isTrusted`, a
// game. `mod` is the platform's own command key (⌘ on a Mac, Ctrl elsewhere), so one plan says "undo" everywhere.
import { err, ok, type Result } from '../core/result.js';
import type { Debug } from './hand-acts.js';

/** The flags `Input.dispatchKeyEvent` reads for each modifier. */
const MODS: Readonly<Record<string, number>> = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, shift: 8 };
const MAC_META = 4;
const CTRL = 2;
const SHIFT = 8;
const modOf = (word: string, o: { readonly mac: boolean }): number | undefined => (word === 'mod' ? (o.mac ? MAC_META : CTRL) : MODS[word]);

type Key = { readonly key: string; readonly code: string; readonly keyCode: number; readonly text?: string };
const NAMED: Readonly<Record<string, Key>> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
};
const F_BASE = 111;
const FUNCTION = /^f([1-9]|1[0-2])$/u;

/** One key by its word: a named key, F1–F12, or one character. */
const keyOf = (word: string): Key | null => {
  const named = NAMED[word.toLowerCase()];
  if (named !== undefined) return named;
  const f = FUNCTION.exec(word.toLowerCase());
  if (f !== null) return { key: word.toUpperCase(), code: word.toUpperCase(), keyCode: F_BASE + Number(f[1]) };
  if (Array.from(new Intl.Segmenter().segment(word)).length !== 1) return null;
  const upper = word.toUpperCase();
  const code = /[a-z]/iu.test(word) ? `Key${upper}` : /\d/u.test(word) ? `Digit${word}` : '';
  return { key: word, code, keyCode: upper.charCodeAt(0), text: word };
};

/** A chord in words — `ctrl+shift+k`, `mod+z`, `Enter`, `+` — as its modifiers' flags and its one key. */
export const chordOf = (text: string, o: { readonly mac: boolean }): Result<{ readonly modifiers: number; readonly key: Key }, string> => {
  const words = text === '+' ? ['+'] : text.split('+').map((w) => w.trim()).filter((w) => w !== '');
  const last = words.at(-1) ?? '';
  let modifiers = 0;
  for (const w of words.slice(0, -1)) {
    const m = modOf(w.toLowerCase(), o);
    if (m === undefined) return err(`keys: "${w}" is not a modifier — ctrl, alt, shift, meta or mod`);
    modifiers |= m;
  }
  const key = keyOf(last);
  return key === null ? err(`keys: "${last}" is not a key`) : ok({ modifiers, key });
};

/** What a key does in a text on a Mac, by its modifiers in the order Shift, Alt, Meta. The system turns it into an editing
 *  command there, not the browser, so a key sent alone reaches the page and edits nothing: the command goes with it.
 *  As playwright-core's `macEditingCommands` has them. Home, End and the page keys keep their Mac meaning, a scroll, and
 *  Control's chords theirs; neither is sent a command. */
const MAC_EDITS: Readonly<Record<string, readonly string[]>> = {
  'Meta+KeyA': ['selectAll'], 'Meta+KeyC': ['copy'], 'Meta+KeyX': ['cut'], 'Meta+KeyV': ['paste'], 'Meta+KeyZ': ['undo'], 'Shift+Meta+KeyZ': ['redo'],
  ArrowUp: ['moveUp'], ArrowDown: ['moveDown'], ArrowLeft: ['moveLeft'], ArrowRight: ['moveRight'],
  'Shift+ArrowUp': ['moveUpAndModifySelection'], 'Shift+ArrowDown': ['moveDownAndModifySelection'], 'Shift+ArrowLeft': ['moveLeftAndModifySelection'], 'Shift+ArrowRight': ['moveRightAndModifySelection'],
  'Alt+ArrowUp': ['moveBackward', 'moveToBeginningOfParagraph'], 'Alt+ArrowDown': ['moveForward', 'moveToEndOfParagraph'], 'Alt+ArrowLeft': ['moveWordLeft'], 'Alt+ArrowRight': ['moveWordRight'],
  'Shift+Alt+ArrowUp': ['moveParagraphBackwardAndModifySelection'], 'Shift+Alt+ArrowDown': ['moveParagraphForwardAndModifySelection'], 'Shift+Alt+ArrowLeft': ['moveWordLeftAndModifySelection'], 'Shift+Alt+ArrowRight': ['moveWordRightAndModifySelection'],
  'Meta+ArrowUp': ['moveToBeginningOfDocument'], 'Meta+ArrowDown': ['moveToEndOfDocument'], 'Meta+ArrowLeft': ['moveToLeftEndOfLine'], 'Meta+ArrowRight': ['moveToRightEndOfLine'],
  'Shift+Meta+ArrowUp': ['moveToBeginningOfDocumentAndModifySelection'], 'Shift+Meta+ArrowDown': ['moveToEndOfDocumentAndModifySelection'], 'Shift+Meta+ArrowLeft': ['moveToLeftEndOfLineAndModifySelection'], 'Shift+Meta+ArrowRight': ['moveToRightEndOfLineAndModifySelection'],
  Backspace: ['deleteBackward'], 'Shift+Backspace': ['deleteBackward'], 'Alt+Backspace': ['deleteWordBackward'], 'Shift+Alt+Backspace': ['deleteWordBackward'], 'Meta+Backspace': ['deleteToBeginningOfLine'], 'Shift+Meta+Backspace': ['deleteToBeginningOfLine'],
  Delete: ['deleteForward'], 'Shift+Delete': ['deleteForward'], 'Alt+Delete': ['deleteWordForward'], 'Shift+Alt+Delete': ['deleteWordForward'],
};
const MAC_ORDER: readonly (readonly [number, string])[] = [[SHIFT, 'Shift'], [MODS['alt'] ?? 0, 'Alt'], [MAC_META, 'Meta']];
const macEdit = (modifiers: number, code: string): readonly string[] | undefined =>
  (modifiers & CTRL) === 0 ? MAC_EDITS[[...MAC_ORDER.filter(([flag]) => (modifiers & flag) !== 0).map(([, name]) => name), code].join('+')] : undefined;

/** The chord pressed `times` over: down, then up. A chord with a command modifier types nothing. */
export const keysAct = async (debug: Debug, text: string, o: { readonly times: number; readonly mac: boolean }): Promise<Result<string, string>> => {
  const chord = chordOf(text, o);
  if (!chord.ok) return chord;
  const { modifiers, key } = chord.value;
  const types = key.text !== undefined && (modifiers & ~SHIFT) === 0;
  const base = { modifiers, key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, nativeVirtualKeyCode: key.keyCode };
  const edit = o.mac ? macEdit(modifiers, key.code) : undefined;
  const pressed = types ? { ...base, type: 'keyDown', text: key.text, unmodifiedText: key.text } : { ...base, type: 'rawKeyDown', ...(edit === undefined ? {} : { commands: edit }) };
  for (let n = 0; n < o.times; n += 1) {
    const down = await debug('Input.dispatchKeyEvent', pressed);
    if (!down.ok) return down;
    await debug('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
  }
  return ok('');
};
