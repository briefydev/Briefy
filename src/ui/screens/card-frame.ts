// **One task, one card, framed** (the owner's glass chat, 2026-10-14: one task said six times, in four shapes, across a
// whole screen). A task's card (`task-card.ts`) stands in the conversation inside a rounded frame: its state word in the
// top edge, in the state's own ink, and how far the work has come along the bottom edge — the fill the rail's segments
// drew on the live row before, so the progress is said once. The frame's lines are the quiet structure step; the state is
// the only colour on it.
//
//     ╭──────────────────────────────────────────────── running ─╮
//     │ ⏺ #7  Build a simple playable snake game as a single-p…  │
//     │   ⎿  worker · bash npm test · 0m42s                       │
//     │      no checks in this repo                               │
//     ╰━━━━━━━━━━━━━━━━━━━━━━━━━━──────────────────────────────────╯
//
// Pure: the card's rows in, framed rows out, at the same width. A row that owns a span of columns has it moved with its
// cells, so a press lands on the word the frame drew it on (E35).
import { cellsWide } from '../paint/lay.js';
import { c, p, row, type Ink, type Row } from '../paint/model.js';

/** Where a task stands, as its card's edges say it: the word on the top edge, its ink, and how much of the bottom edge
 *  is filled, 0 to 1. */
export type CardState = { readonly word: string; readonly ink: Ink; readonly fill: number };

/** The frame's own ink: the structure step every pane border is drawn in. */
const RIM: Ink = 't4';
/** The columns the frame spends each side: its line and one of air. */
const FRAME_SIDE = 2;
/** Both sides. */
const SIDES = 2;
/** The columns the frame takes off a card's rows: both of its sides. */
export const FRAME_COLUMNS = FRAME_SIDE * SIDES;
/** The top edge's lead and tail around the state word: `╭` and the run before it, ` ─╮` after it. */
const CORNER = 1;
const TAIL = ' ─╮';

const topEdge = (width: number, state: CardState): Row => {
  const word = ` ${state.word}`;
  const run = Math.max(0, width - CORNER - word.length - TAIL.length);
  return row('base', [c(RIM, `╭${'─'.repeat(run)}`), c(state.ink, word), c(RIM, TAIL)]);
};

const bottomEdge = (width: number, state: CardState): Row => {
  const inner = Math.max(0, width - CORNER - CORNER);
  const filled = Math.round(inner * Math.min(1, Math.max(0, state.fill)));
  return row('base', [c(RIM, '╰'), ...(filled > 0 ? [c(state.ink, '━'.repeat(filled))] : []), c(RIM, `${'─'.repeat(inner - filled)}╯`)]);
};

/** One of the card's rows between the frame's sides, padded to the frame; its hit's columns moved with it. */
const between = (r: Row, width: number): Row => {
  const pad = Math.max(0, width - FRAME_COLUMNS - cellsWide(r.cells));
  const cells = [c(RIM, '│'), p(' '), ...r.cells, p(' '.repeat(pad)), p(' '), c(RIM, '│')];
  const span = r.hit?.span;
  return { ...r, cells, ...(r.hit === undefined ? {} : { hit: span === undefined ? r.hit : { ...r.hit, span: { from: span.from + FRAME_SIDE, to: span.to + FRAME_SIDE } } }) };
};

/** The card's rows, laid out `FRAME_SIDE` columns narrower than `width` by the caller, framed to `width`. */
export const framed = (rows: readonly Row[], width: number, state: CardState): readonly Row[] => [topEdge(width, state), ...rows.map((r) => between(r, width)), bottomEdge(width, state)];
