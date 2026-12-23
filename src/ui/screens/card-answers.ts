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
import { BLANK, legend, OPTION_INDENT, options, sentence, type Key, type Kind, type Option } from './dialog.js';
import { fieldText } from './field-text.js';
import { cardLegend, GUTTER, inGutter } from './card-gutter.js';

type Rows = readonly (readonly Cell[])[];

/** The words of the own-words row: what is in it, and whether the keys are its. */
export type OwnWords = { readonly editor: Editor | null; readonly typing: boolean; readonly popup: Popup };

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

/** The key a row answers to besides its number. */
const keyOf = (choice: CardChoice): Pick<Option, 'key'> =>
  choice.words === true ? { key: 'space' } : choice.key === '' || OPTION_DIGITS.includes(choice.key) || choice.label.split(' ')[0] === choice.key ? {} : { key: choice.key };

const optionOf = (choice: CardChoice, own: OwnWords, room: number): Option => {
  const typed = choice.words === true ? ownRow(choice.label, own, fieldCols(room)) : undefined;
  if (typed !== undefined) return { label: choice.label, typed };
  return { label: choice.label, ...keyOf(choice), ...(choice.words === true ? { words: true } : {}), ...(choice.cost === undefined ? {} : { cost: choice.cost }) };
};

type Asked = {
  readonly choice: number;
  readonly room: number;
  readonly kind: Kind;
  readonly above: Rows;
  readonly under: Rows;
  readonly sentence: string | null;
  readonly waiting: number;
  /** What the card says in place of its keys while they are still your line's, else null. */
  readonly held: string | null;
  readonly own: OwnWords;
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
  const rows = options(walk.map((choice) => optionOf(choice, o.own, o.room)), { bar, room: o.room, kind: o.kind });
  const lead = [...o.under, ...(o.above.length === 0 && o.under.length === 0 ? [] : [BLANK]), ...(o.sentence === null ? [] : inGutter(sentence(o.sentence, { room: o.room - GUTTER, kind: o.kind })))];
  const keys = o.own.typing ? typingKeys(walk.length) : cardKeys(q, o.waiting);
  const at = o.above.length + lead.length + rows.slice(0, bar).flat().length;
  return {
    id: 'card',
    kind: o.kind,
    pinned: [...lead, ...rows.flat()],
    bar,
    picks: [...o.above.map(() => null), ...lead.map(() => null), ...rows.flatMap((r, i) => r.map(() => i))],
    ...fieldAt(o.own, at, fieldCols(o.room)),
    ...(o.held === null ? {} : { waits: o.held }),
    keys: o.held === null ? keys : inPlaceOf(keys, o.held, o.room),
  };
};

/** The words on as many rows as the keys will take, so no answer moves under the pointer when the keys come back. */
const inPlaceOf = (keys: readonly Key[], words: string, room: number): readonly Key[] =>
  legend(keys, cardLegend(room)).map((_, line) => ({ key: line === 0 ? words : ' '.repeat(room), word: '' }));

/** The line of keys, read off the model that decides them (R7). A row says its own key, so what is left is taking one,
 *  walking them, the queue, putting the card away, and the pair that only shows something. */
const cardKeys = (q: Question, waiting: number): readonly Key[] => {
  const shows = choicesFor(q).filter((choice) => choice.quiet === true).map((choice) => ({ key: choice.key, word: choice.short }));
  // The arrows only walk where there is more than one row to walk.
  return [TAKE, ...(walkable(q).length > 1 ? [WALK] : []), ...(waiting > 1 ? [NEXT] : []), HIDE, ...shows];
};
const TAKE: Key = { key: '↵', word: 'take' };
const WALK: Key = { key: '↑↓', word: 'select' };
const HIDE: Key = { key: 'esc', word: 'hide' };
/** `←→` walk the queue of cards (`card-keys.ts`), offered only while more than one waits. */
const NEXT: Key = { key: '←→', word: 'next card' };
/** While you type in the row; Esc goes back to the answers, or puts away a card that has no other row. */
const typingKeys = (rows: number): readonly Key[] => [{ key: '↵', word: 'send' }, rows > 1 ? { key: 'esc', word: 'back' } : HIDE];
