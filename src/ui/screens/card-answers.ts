// **A card's answers** (`cockpit-modals.ts` says what it asks): the sentence, the numbered rows with each one's key at its
// right end, and one short line of keys. The marks — the title's, `❯` — stand in a gutter, and every word starts on the
// one edge after it.
//
// **Your own words are typed in their own row.** The row is the field: the caret is in it, it wraps and grows there, and
// what you left in it stays. The keys reach the one editor (`engine/card-line.ts`), so paste, pictures and every editing
// key are the composer's.
import { rangeOf, type Editor } from '../editor.js';
import { barAt, choicesFor, walkable, type CardChoice } from '../card-model.js';
import { placeOf, topRow, wrapDraft } from '../draft.js';
import { OPTION_DIGITS } from '../keys.js';
import type { Popup } from '../menu.js';
import { c, type Cell } from '../paint/model.js';
import { wrapPlain } from '../markdown.js';
import type { Question } from '../state.js';
import { inkOf } from '../theme.js';
import type { Modal } from './cockpit.js';
import { BLANK, OPTION_INDENT, options, sentence, type Key, type Kind, type Option } from './dialog.js';
import { fieldText } from './field-text.js';
import { GUTTER, inGutter } from './card-gutter.js';

type Rows = readonly (readonly Cell[])[];

/** The words of the own-words row: what is in it, and whether the keys are its. */
export type OwnWords = { readonly editor: Editor | null; readonly typing: boolean; readonly popup: Popup; /** Letters are off: they are a held line's (`state.ts CardHeld`), so no row offers one. */ readonly lettersOff: boolean; /** Enter is off until you go to an answer (`card-model.ts enterOff`). */ readonly enterOff: boolean };

/** The caret's own cell after the last letter, and one of air. */
const FIELD_AIR = 2;
/** The columns the own-words row wraps its words to, in a card laid out to `room`. */
export const fieldCols = (room: number): number => Math.max(1, room - OPTION_INDENT - FIELD_AIR);
/** The rows of words a row shows at once, as the composer does; past that they scroll with the caret. */
export const FIELD_ROWS = 6;

/** What `@` and `:` offer, under the words that asked. */
const offered = (popup: Popup, cols: number): Rows =>
  (popup?.items ?? []).flatMap((item, i) => wrapPlain(typeof item === 'string' ? item : item.label, cols).map((line) => [c(inkOf(i === popup?.index ? 'accent' : 'overlay1'), line)]));

/** The rows of words shown, and where the caret is in them: the terminal's own, so an input method types there. */
const fieldWindow = ({ text, cursor }: Editor, cols: number): { readonly h: number; readonly line: number; readonly cell: number } => {
  const rows = wrapDraft(text, cols);
  const at = placeOf(rows, cursor);
  const h = Math.min(FIELD_ROWS, Math.max(1, rows.length));
  return { h, line: at.row - topRow({ total: rows.length, h, caret: at.row }), cell: at.cell };
};

/** The row while you type in it: its words, or its label where there are none yet. */
const typedRow = (label: string, editor: Editor, cols: number): Rows =>
  fieldText({ text: editor.text, cols, cursor: editor.cursor, bare: true, selection: rangeOf(editor), placeholder: label, rows: fieldWindow(editor, cols).h });

/** The own-words row's rows: the field while you type in it, what you left there while you do not, else its label. */
const ownRow = (label: string, own: OwnWords, cols: number): Rows | undefined => {
  const { editor, typing } = own;
  if (typing && editor !== null) return [...typedRow(label, editor, cols), ...offered(own.popup, cols)];
  if (editor === null || editor.text.trim() === '') return undefined;
  const rows = wrapDraft(editor.text, cols);
  const more = rows.length - FIELD_ROWS;
  return [...rows.slice(0, FIELD_ROWS).map((row) => [c(inkOf('subtext0'), row.text)]), ...(more > 0 ? [[c(inkOf('overlay1'), `… ${String(more)} more ${more === 1 ? 'line' : 'lines'}`)]] : [])];
};

/** The key a row shows besides its number: its letter only moves the bar (`card-keys.ts`), so a row offers none; the
 *  own-words row says the key that opens it. The relay page and `briefy say` name letters, which answer there. */
const keyOf = (choice: CardChoice): Pick<Option, 'key'> => (choice.words === true ? { key: 'space' } : {});

/** The box before an option of a card that takes several. */
const boxOf = (q: Question, choice: CardChoice, ticked: readonly string[]): string => (q.several !== true || choice.answer === '' ? '' : ticked.includes(choice.answer) ? '[x] ' : '[ ] ');

const optionOf = (choice: CardChoice, box: string, { own, room }: Pick<Asked, 'own' | 'room'>): Option => {
  const typed = choice.words === true ? ownRow(choice.label, own, fieldCols(room)) : undefined;
  if (typed !== undefined) return { label: choice.label, typed };
  return { label: `${box}${choice.label}`, ...(own.lettersOff ? {} : keyOf(choice)), ...(choice.words === true ? { words: true } : {}), ...(choice.cost === undefined ? {} : { cost: choice.cost }) };
};

type Asked = {
  readonly choice: number;
  readonly room: number;
  readonly kind: Kind;
  readonly above: Rows;
  readonly under: Rows;
  readonly sentence: string | null;
  readonly waiting: number;
  readonly own: OwnWords;
  /** The options ticked, on a card that takes several. */
  readonly ticked?: readonly string[];
};

/** Where the row being typed in is among the card's rows, and its caret (`cockpit.ts Modal.field`). */
const fieldAt = (own: OwnWords, row: number, cols: number): Pick<Modal, 'field'> => {
  if (!own.typing || own.editor === null) return {};
  const caret = fieldWindow(own.editor, cols);
  return { field: { row, column: OPTION_INDENT, cols, caret: { row: row + caret.line, column: OPTION_INDENT + caret.cell } } };
};

/** A card's answers as the rows **pinned under the window**, what each row stands for, and the keys: one builder for the
 *  card and for the plan dialog (R7), because the plan's answers *are* its card's. A consequence's rows are the choice's
 *  too, so a press on the line under the row you are on takes that row (M1); what is asked scrolls, what you can press
 *  never leaves the card. The bar stands where Enter reads it (`barAt`), never past the last row. */
export const answersUnder = (q: Question, o: Asked): Omit<Modal, 'title' | 'cells'> => {
  const bar = barAt(q, o.choice);
  const walk = walkable(q);
  const rows = options(walk.map((choice) => optionOf(choice, boxOf(q, choice, o.ticked ?? []), o)), { bar, room: o.room, kind: o.kind });
  const lead = [...o.under, ...(o.above.length === 0 && o.under.length === 0 ? [] : [BLANK]), ...(o.sentence === null ? [] : inGutter(sentence(o.sentence, { room: o.room - GUTTER, kind: o.kind })))];
  const keys = o.own.typing ? typingKeys(walk.length) : cardKeys(q, o);
  const at = o.above.length + lead.length + rows.slice(0, bar).flat().length;
  return {
    id: 'card',
    kind: o.kind,
    pinned: [...lead, ...rows.flat()],
    bar,
    picks: [...o.above.map(() => null), ...lead.map(() => null), ...rows.flatMap((r, i) => r.map(() => i))],
    ...fieldAt(o.own, at, fieldCols(o.room)),
    keys,
  };
};

/** The line of keys, read off the model that decides them (R7). A row says its own key, so what is left is taking one,
 *  walking them, the queue, putting the card away, and the pair that only shows something. */
const cardKeys = (q: Question, { waiting, own, choice: bar }: Pick<Asked, 'waiting' | 'own' | 'choice'>): readonly Key[] => {
  const shows = choicesFor(q).filter((choice) => choice.quiet === true).map((choice) => ({ key: choice.key, word: choice.short, ...(own.lettersOff ? { off: true } : {}) }));
  // The arrows walk where there is more than one row, and where Enter is off they are how a lone one is picked too.
  return [own.enterOff ? numbers(walkable(q).length) : takes(q, bar), ...(walkable(q).length > 1 || own.enterOff ? [WALK] : []), ...(waiting > 1 ? [NEXT] : []), HIDE, ...shows];
};
/** What Enter does on the row the bar is on. */
const takes = (q: Question, bar: number): Key => {
  const row = q.several === true ? walkable(q)[barAt(q, bar)] : undefined;
  return { key: '↵', word: row?.send === true ? 'send' : row !== undefined && row.answer !== '' ? 'tick' : 'take' };
};
/** The rows' own numbers, where Enter is off. */
const numbers = (rows: number): Key => (rows > 1 ? { key: `1-${String(Math.min(rows, OPTION_DIGITS.length))}`, word: 'take', many: true } : { key: '1', word: 'take' });
const WALK: Key = { key: '↑↓', word: 'select' };
const HIDE: Key = { key: 'esc', word: 'hide' };
/** `←→` walk the queue of cards (`card-keys.ts`), offered only while more than one waits. */
const NEXT: Key = { key: '←→', word: 'next card' };
/** While you type in the row; Esc goes back to the answers, or puts away a card that has no other row. */
const typingKeys = (rows: number): readonly Key[] => [{ key: '↵', word: 'send' }, rows > 1 ? { key: 'esc', word: 'back' } : HIDE];
