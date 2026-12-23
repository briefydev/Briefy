// A card's rows in the height it has: never cut. The question scrolls and the answers stay under it; where the answers
// alone outgrow the room they become a window of their own that follows the one Enter takes, so the wheel can never
// put it out of sight. What is not drawn is counted on a row of the card.
import { cellsWide, clipWords } from '../paint/lay.js';
import { c, widthOf } from '../paint/model.js';
import { inkOf } from '../theme.js';
import type { Modal } from './cockpit.js';
import { footRowsOf, headRowsOf, type ModalRow } from './dialog-rows.js';
import { topOf, windowOf, type View } from './scroll.js';

/** The rows drawn; the question's window in them, which the wheel moves, and the row it starts at; `whole` where the
 *  card gave up nothing of its own to fit. */
export type CardFit = { readonly rows: readonly ModalRow[]; readonly region: View; readonly head: number; readonly whole: boolean };

type Rows = readonly ModalRow[];
type Around = { readonly head: Rows; readonly keys: Rows };
type Parts = Around & { readonly asked: Rows; readonly pinned: Rows };

/** The rows of the question a card keeps before it gives up its blank rows. */
const ASKED_LEAST = 3;
const blank = (row: ModalRow): boolean => row.cells.length === 0;
const inked = (rows: Rows): Rows => rows.filter((row) => !blank(row));

const partsOf = (m: Modal, room: number): Parts => {
  const under = footRowsOf(m, room, m.cells.length);
  const held = m.pinned?.length ?? 0;
  return { head: headRowsOf(m, room), asked: m.cells.map((cells, index) => ({ cells, at: { kind: 'content', index } })), pinned: under.slice(0, held), keys: under.slice(held) };
};

/** What is out of a window, both ways: `32 more below`, `4 more above`, `4 above · 28 below`. */
const hidden = (v: View): string => {
  const above = topOf(v);
  const below = Math.max(0, v.total - v.shown - above);
  if (above > 0 && below > 0) return `${String(above)} above · ${String(below)} below`;
  return above > 0 ? `${String(above)} more above` : below > 0 ? `${String(below)} more below` : '';
};
/** The column the question's own words start at. */
const WORDS_AT = 3;
const said = (words: string, room: number): ModalRow => ({ cells: [c('plain', ' '.repeat(WORDS_AT)), c(inkOf('overlay1'), clipWords(words, Math.max(1, room - WORDS_AT)))], at: { kind: 'chrome' } });

const viewOf = (m: Modal, asked: Rows, shown: number): View => ({ total: asked.length, shown: Math.min(asked.length, Math.max(0, shown)), back: m.scroll ?? 0, anchor: 'top' });
const seen = (rows: Rows, v: View): Rows => windowOf(rows, { shown: v.shown, back: v.back, anchor: 'top' });

/** Every answer under the question's window; the blank row between them counts what is out of it. */
const stacked = (m: Modal, p: Parts, o: { readonly room: number; readonly shown: number; readonly whole: boolean }): CardFit => {
  const region = viewOf(m, p.asked, o.shown);
  const words = hidden(region);
  const gap = words === '' ? -1 : p.pinned.findIndex(blank);
  const pinned = p.pinned.map((row, i) => (i === gap ? said(words, o.room) : row));
  return { rows: [...p.head, ...seen(p.asked, region), ...pinned, ...p.keys], region, head: p.head.length, whole: o.whole };
};

/** The question with the sentence that asks it, the answers, and which rows are the one Enter takes. A card with no
 *  bar (a key's) follows its first pinned row, the field. */
type Split = { readonly asked: Rows; readonly answers: Rows; readonly from: number; readonly rows: number; readonly pickAt: (row: ModalRow | undefined) => number | null };
const splitOf = (m: Modal, p: Parts): Split => {
  const pinned = inked(p.pinned);
  const pickAt = (row: ModalRow | undefined): number | null => (row?.at.kind === 'content' ? (m.picks?.[row.at.index] ?? null) : null);
  const first = m.bar === undefined ? 0 : Math.max(0, pinned.findIndex((row) => pickAt(row) !== null));
  const answers = pinned.slice(first);
  const from = m.bar === undefined ? 0 : Math.max(0, answers.findIndex((row) => pickAt(row) === m.bar));
  const rows = m.bar === undefined ? 1 : Math.max(1, answers.filter((row) => pickAt(row) === m.bar).length);
  return { asked: [...p.asked, ...pinned.slice(0, first)], answers, from, rows, pickAt };
};

/** The answers' window: it starts on an answer's first row, the earliest that still holds the one Enter takes. */
const answersFrom = (s: Split, shown: number): number => {
  const starts = s.answers.flatMap((row, i) => (i === 0 || s.pickAt(row) !== s.pickAt(s.answers[i - 1]) ? [i] : []));
  return starts.find((at) => at <= s.from && s.from + s.rows <= at + shown) ?? s.from;
};

/** The answers drawn whole, of how many: one whose last words are out of the window is not counted as read. */
const answersSaid = (s: Split, from: number, shown: number): string => {
  const at = (i: number): number => s.pickAt(s.answers[i]) ?? 0;
  const first = at(from);
  const end = from + shown;
  const last = Math.max(first, end < s.answers.length && at(end) === at(end - 1) ? at(end - 1) - 1 : at(end - 1));
  return `${first === last ? `answer ${String(first + 1)}` : `answers ${String(first + 1)}–${String(last + 1)}`} of ${String(at(s.answers.length - 1) + 1)}`;
};

/** The count beside the title. */
const counted = ([title, ...rest]: Rows, count: string, room: number): Rows => (title === undefined ? [] : [count === '' ? title : beside(title, count, room), ...rest]);

/** Two windows, and one row that says what is out of each. */
const squeezed = (m: Modal, p: Around, s: Split, o: { readonly room: number; readonly height: number }): CardFit => {
  const space = Math.max(1, o.height - p.head.length - p.keys.length);
  const fits = s.asked.length + s.answers.length <= space;
  const least = Math.min(s.asked.length, ASKED_LEAST);
  // The count takes a row of its own unless the answer Enter takes needs it: then it stands beside the title.
  const mark = !fits && space - 1 - Math.min(1, least) >= s.rows ? 1 : 0;
  const body = space - mark;
  const kept = Math.max(1, Math.min(s.answers.length, Math.max(s.rows, body - least), Math.max(1, body - Math.min(1, least))));
  const region = viewOf(m, s.asked, body - kept);
  const shown = Math.min(s.answers.length, body - region.shown);
  const from = answersFrom(s, shown);
  const drawn = s.answers.slice(from, from + shown);
  const out = hidden(region);
  const words = [...(out === '' ? [] : [`question ${out}`]), ...(m.bar === undefined || drawn.length === s.answers.length ? [] : [answersSaid(s, from, shown)])];
  const count = words.join(' · ');
  const head = mark === 0 ? counted(p.head, count, o.room) : p.head;
  return { rows: [...head, ...seen(s.asked, region), ...drawn, ...(mark === 0 || count === '' ? [] : [said(count, o.room)]), ...p.keys], region, head: p.head.length, whole: false };
};

/** The card laid out to `height` rows of `room` columns. It gives up its blank rows first, then the legend's further
 *  lines, then answers you are not on, then the legend, and last what stands under its title: what a permission risks. */
export const cardFit = (m: Modal, o: { readonly room: number; readonly height: number }): CardFit => {
  const p = partsOf(m, o.room);
  const lean = { ...p, head: inked(p.head), keys: inked(p.keys) };
  const short = { ...lean, keys: lean.keys.slice(0, 1) };
  const left = (q: Parts): number => o.height - q.head.length - q.keys.length - q.pinned.length;
  if (left(p) >= Math.min(p.asked.length, ASKED_LEAST)) return stacked(m, p, { room: o.room, shown: left(p), whole: true });
  const next = [lean, short].find((q) => left(q) >= Math.min(p.asked.length, 1));
  if (next !== undefined) return stacked(m, next, { room: o.room, shown: left(next), whole: false });
  const s = splitOf(m, p);
  const title = short.head.slice(0, 1);
  const bare = { head: title, keys: [] };
  const around = [short, { head: short.head, keys: [] }, { head: title, keys: short.keys }].find((a) => o.height >= a.head.length + a.keys.length + s.rows + SPARE);
  return squeezed(m, waiting(m, around ?? bare, o.room), s, o);
};
/** A card with no room for its legend says beside its title that it does not take your keys yet: the title is always drawn. */
const waiting = (m: Modal, a: Around, room: number): Around => {
  const [title, ...rest] = a.head;
  if (m.waits === undefined || a.keys.length > 0 || title === undefined) return a;
  return { ...a, head: [beside(title, m.waits, room), ...rest] };
};
/** Where a title's row keeps the air before what stands at its right end: the cell before the last. */
const PAD = -2;
/** Words quiet beside the title, in the air before what stands at the row's right end, or in what is left of the row. */
const beside = (title: ModalRow, words: string, room: number): ModalRow => {
  const { cells } = title;
  const [pad] = cells.slice(PAD);
  const gap = pad !== undefined && cells.length > 1 - PAD && pad.text.trim() === '' ? cells.length + PAD : -1;
  const air = gap < 0 ? Math.max(0, room - cellsWide(cells)) : Math.max(0, widthOf(cells[gap]?.text ?? '') - 1);
  const text = clipWords(` · ${words}`, air);
  const lead = gap < 0 ? cells : cells.slice(0, gap);
  const end = gap < 0 ? [] : [c('plain', ' '.repeat(air + 1 - widthOf(text))), ...cells.slice(gap + 1)];
  return { ...title, cells: [...lead, c(inkOf('overlay1'), text), ...end] };
};
/** A row of the question and the row that counts, beside the answer Enter takes. */
const SPARE = 2;
