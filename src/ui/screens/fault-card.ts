// Error cards use the same thin rounded border as the composer and card tray.
// Partial-block edges can leave visible seams between terminal cells. So does a fill inside the line: the line runs
// through the middle of its cells, and a body of its own would stop half a cell inside it on all four sides. The body
// keeps the pane's ground.
//
// The words are its maker's (`core/fault.ts`), as `harness/fault.ts` says them: what failed as the title, in the strong step beside the one red mark on the
// card; why, in the content step; and the step to take behind an arrow, its commands and keys in the accent — the
// thing to type is the thing the eye lands on. In the conversation the card fills the pane but for a 2-column margin,
// however few its words, so cards stand down the chat in one column; the corner's is as wide as
// min(room - 2, max(WIDEST, words)): a short error is a card, not a 43-column scrap.
import type { Fault } from '../../core/fault.js';
import { faultOf } from '../../harness/fault.js';
import { wrapHung } from '../markdown.js';
import { cellsWide } from '../paint/lay.js';
import { GLYPHS, moreCells } from './parts.js';
import { bold, c, owned, p, row, widthOf, type Cell, type Ink, type Row, type RowHit } from '../paint/model.js';
import { GLYPH } from '../../core/glyphs.js';
import { edgeAt, FOOT, GLASS_SIDE, LINE_SIDE as LEFT, LINE_SIDE as RIGHT, RIM } from './glass.js';

type Rows = readonly (readonly Cell[])[];

/** The mark and the air after it; the reason and the step stand under the title, past it. */
const MARK = `${GLYPH.failed}  `;
const UNDER = widthOf(MARK);
const STEP = '→ ';
/** The columns the pane keeps clear beside a card. */
const MARGIN = 2;
const SIDES = 2;
/** The width the corner's card takes however few its words — wider ones run on to the pane's margin — and the narrowest
 *  a card is still a card. */
const WIDEST = 76;
const NARROWEST = 24;
/** The rows each part may take: the corner keeps a card short; the conversation keeps it whole but for a vendor's
 *  pages of stderr, which fold behind `+N ▸`; the transcript keeps every line. */
type Fit = { readonly what: number; readonly why: number; readonly next: number };
const CORNER: Fit = { what: 2, why: 2, next: 2 };
const KEPT: Fit = { what: 3, why: 8, next: 3 };
const WHOLE: Fit = { what: Infinity, why: Infinity, next: Infinity };

/** A command, a key or code in the step: what you type, in the accent. A path is not a command. */
const TYPED = /(`[^`]+`|(?<=^|\s)\/[a-z]+(?= |,|$)(?: [#m]?\d+)?|\^[A-Z](?: [a-z])?|ctrl\+\w)/u;
/** Code is said without its backticks; nothing else in the words is markup (`__main__` stays as it is). */
const plainCode = (text: string): string => text.replaceAll('`', '');

const air = (n: number): Cell => p(' '.repeat(Math.max(0, n)));

/** A row of the body: its side, the words padded to the card's width on the glass, and the other side. */
const bodyRow = (cells: readonly Cell[], inner: number): readonly Cell[] => [c('blushed', LEFT), air(GLASS_SIDE - 1), ...cells, air(inner - cellsWide(cells)), air(GLASS_SIDE - 1), c('blushed', RIGHT)];

const edgeRow = (edge: typeof RIM, ink: Ink, w: number): readonly Cell[] => [c(ink, Array.from({ length: w }, (_, i) => edgeAt(edge, i, w)).join(''))];

/** The step's line, its typed parts in the accent and the rest quiet. */
const stepCells = (line: string, at: number): readonly Cell[] => [
  at === 0 ? c('accent', STEP) : p(' '.repeat(widthOf(STEP))),
  ...line.split(TYPED).filter((part) => part !== '').map((part) => (TYPED.test(part) ? c('accent', plainCode(part)) : c('t3', part))),
];

/** A part's lines and how many fold away: what runs past its rows keeps all but its last row, and that row is slice 4's
 *  `+N ▸` (`parts.ts moreCells`) — never a line cut short, so a vendor's pages of stderr read as many lines held back. */
type Kept = { readonly lines: readonly string[]; readonly hidden: number };
const kept = (lines: readonly string[], rows: number): Kept => (lines.length <= rows ? { lines, hidden: 0 } : { lines: lines.slice(0, rows - 1), hidden: lines.length - (rows - 1) });

const linesOf = (text: string, width: number, rows: number): Kept => (text === '' ? { lines: [], hidden: 0 } : kept(wrapHung(text, Math.max(1, width)).map((l) => l.trimEnd()), rows));

const under = (): Cell => p(' '.repeat(UNDER));
const foldRows = (k: Kept, tail: string): Rows => (k.hidden === 0 ? [] : [[under(), ...moreCells(k.hidden, tail)]]);
/** The chat's card names the key that opens its folds, `ctrl+o`; the corner's opens with nothing, so says none. */
const tailOf = (keyed: boolean | undefined): string => (keyed === true ? `${GLYPHS.fold} ctrl+o` : GLYPHS.fold);

/** A card's rows, and whether any part of it folded lines away behind `+N ▸`. */
type Laid = { readonly rows: Rows; readonly folded: boolean };

/** The card's words, laid out: the title beside its mark, the reason's rows and the step's, each in its own ink and each
 *  folded where it runs past its rows. The same rows, without the glass, are the failure on a dock too narrow for it. */
const wordRows = (f: Fault, text: number, o: { readonly fit: Fit; readonly times: string; readonly keyed?: boolean | undefined }): Laid => {
  const title = linesOf(f.what, text - widthOf(o.times), o.fit.what);
  const why = linesOf(plainCode(f.why), text, o.fit.why);
  const next = linesOf(f.next, text - widthOf(STEP), o.fit.next);
  const rows = [
    ...title.lines.map((line, i) => [i === 0 ? bold(c('fail', MARK.trimEnd())) : p(' '), p('  '), bold(c('t1', line)), ...(i === 0 && o.times !== '' ? [c('t3', o.times)] : [])]),
    ...foldRows(title, tailOf(o.keyed)),
    ...why.lines.map((line) => [under(), c('t2', line)]),
    ...foldRows(why, tailOf(o.keyed)),
    ...next.lines.map((line, i) => [under(), ...stepCells(line, i)]),
    ...foldRows(next, tailOf(o.keyed)),
  ];
  return { rows, folded: title.hidden + why.hidden + next.hidden > 0 };
};

/** What a failure that said nothing is called: a card with no words is a blank on glass. */
const UNSAID = 'It failed without saying why';
const faultIn = (message: string, made: Fault | undefined): Fault => {
  const f = faultOf(message, made);
  return f.what === '' ? { ...f, what: UNSAID } : f;
};

/** `corner`: the short form the dock's corner draws; `whole`: every line, for a reading with no fold to press (the
 *  transcript) or a fold pressed open; `times`: the same failure said again while it stood, as the corner counts it
 *  (`dock-above.ts counted`); `fault`: what its maker said of it (`core/fault.ts`), where it said anything. */
type CardOptions = { readonly corner?: boolean; readonly whole?: boolean; readonly times?: number; readonly fault?: Fault | undefined; /** Each part kept to the corner's rows, at the card's own width. */ readonly tight?: boolean; /** Its folds name `ctrl+o`, which opens them. */ readonly keyed?: boolean };

/** **The card**, `room - MARGIN` columns: the conversation's always, the corner's at most. */
const laidCard = (message: string, room: number, o: CardOptions): Laid => {
  const f = faultIn(message, o.fault);
  const fit = o.whole === true ? WHOLE : o.corner === true || o.tight === true ? CORNER : f.whole === true ? WHOLE : KEPT;
  const times = (o.times ?? 1) > 1 ? `  ×${String(o.times)}` : '';
  const most = room - MARGIN;
  if (most < NARROWEST) return wordRows(f, room - UNDER, { fit, times, keyed: o.keyed });
  const words = wordRows(f, most - SIDES * GLASS_SIDE - UNDER, { fit, times, keyed: o.keyed });
  // Never wider than the room it was given: a row the wrap could not bring inside it would push the glass past the pane.
  const full = most - SIDES * GLASS_SIDE;
  const inner = o.corner === true ? Math.min(full, Math.max(WIDEST - SIDES * GLASS_SIDE, ...words.rows.map(cellsWide))) : full;
  const w = inner + SIDES * GLASS_SIDE;
  return { rows: [edgeRow(RIM, 'blushed', w), ...words.rows.map((r) => bodyRow(r, inner)), edgeRow(FOOT, 'blushed', w)], folded: words.folded };
};

/** The card's rows, as the corner (`dock-above.ts aboveRows`) draws them. */
export const faultCard = (message: string, room: number, o: CardOptions = {}): Rows => laidCard(message, room, o).rows;

/** A failure's fold, keyed by its line's `seq` in the front's folds, as a task card's is (`task-card.ts cardFoldId`). */
export const faultFoldId = (seq: number): string => `fault:${String(seq)}`;

/** The task a card's title names (`#7 failed`): its `#7` is a press on that task, the hit a reply's `#7` carries
 *  (`conversation.ts taskLinked`), so the card a task's row became still opens the task. Null on any other row. */
const taskHit = (cells: readonly Cell[], task: string | undefined): RowHit | null => {
  if (task === undefined || !cells.some((cell) => cell.ink === 'fail')) return null;
  const text = cells.map((cell) => cell.text).join('');
  const named = `#${task}`;
  const at = text.indexOf(`${named} `);
  if (at < 0) return null;
  const from = widthOf(text.slice(0, at));
  return { kind: 'task', id: task, span: { from, to: from + widthOf(named) } };
};

/** **The card in the chat** (design 286, slice 3): kept to its rows while its fold is shut, whole while it is open.
 *  Where it folds anything, every row is the fold's press — a call's hit, keyed by `id`, as slice 4's `+N ▸` under a
 *  call is (`tool-rows.ts under`) — so the press that opens it shuts it again (`engine/presses.ts foldCall`, R7). A card
 *  that folds nothing has nothing to press. A failed task's card (`task`) keeps the task's own press on its title. */
export const faultRows = (message: string, room: number, fold: { readonly id: string; readonly open: boolean; readonly task?: string; readonly fault?: Fault; /** The rows the chat has: a card taller keeps each part to fewer. */ readonly rows?: number | undefined }): readonly Row[] => {
  const kept = laidCard(message, room, { fault: fold.fault, keyed: true });
  const shut = fold.rows !== undefined && kept.rows.length > fold.rows ? laidCard(message, room, { fault: fold.fault, tight: true, keyed: true }) : kept;
  const drawn = fold.open ? laidCard(message, room, { whole: true, fault: fold.fault }) : shut;
  const hit: RowHit = { kind: 'call', id: fold.id, open: fold.open };
  return drawn.rows.map((cells) => {
    const named = taskHit(cells, fold.task) ?? (shut.folded ? hit : null);
    return { ...(named === null ? row('base', cells) : owned(row('base', cells), named)), role: 'plain' as const };
  });
};

/** What a card says, glass aside — its mark, what failed and the first line of why — as the dock reads the conversation
 *  for it (`dock-above.ts unsaid`): a title alone ("The model took too long") is said by many failures, and a vendor's
 *  later lines may stand folded behind `+N ▸` on the chat's card. */
export const cardWords = (message: string, made?: Fault): string => {
  const f = faultIn(message, made);
  return [GLYPH.failed, f.what, plainCode(f.why).split('\n')[0] ?? ''].filter((part) => part !== '').join(' ');
};
