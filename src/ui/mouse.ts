// The mouse in the terminal (§11l step 8): SGR reports in, a place on the screen out. Pure — no React, no Ink —
// so the hit test a click uses is the one E35 asserts. A terminal that does not report mouse, or a developer who
// does not want one (BRIEFY_NO_MOUSE), never gets here at all.
import type { BoardColumn } from '../core/board.js';
import { inSpan, type RowHit } from './paint/model.js';


/** Ink hands `useInput` the report with the escape already stripped; both forms are accepted. */
const SGR = /^(?:\u001b)?\[<(\d+);(\d+);(\d+)([Mm])$/u;
const WHEEL_FLAG = 64;
const BUTTON_MASK = 3;
/** Of the wheel's two codes (64 up, 65 down), the bit that says which. */
const WHEEL_DOWN_BIT = 1;
/** The wheel's other axis: 66 is left and 67 right — a trackpad's sideways drift, which Terminal.app never
 *  reports and iTerm2, Ghostty, kitty and WezTerm do. Read through `WHEEL_DOWN_BIT` alone, 66 was *up* and
 *  67 *down*, so a two-finger scroll with the least sideways in it interleaved reversals into the stream, and
 *  `wheel.ts` paid each reversal a whole notch the other way at once: the pane see-sawed two rows a frame for
 *  as long as the finger moved (the owner's recording, 2026-09-21). */
const WHEEL_SIDEWAYS_BIT = 2;

/** A parsed report. `button` is the *masked* button — 0, 1, 2 — which is what a press means; the wheel's own
 *  direction is `wheelUp`, because the raw code carries it in a bit the mask throws away.
 *
 *  That is not a detail: `64 & 3` is `0`, so a consumer comparing `button === 64` for wheel-up matched nothing
 *  and every notch scrolled the same way — and at the live end that way is a no-op, so the wheel appeared to do
 *  nothing at all (§4.12). One field, named for what it means, and nobody decodes bits twice. */
export type Mouse = { readonly kind: 'down' | 'up' | 'wheel' | 'move'; readonly button: number; readonly wheelUp: boolean; /** A wheel report on the other axis (66 left, 67 right): it slides the diff's code where something there is cut (`engine/sideways.ts`), and is consumed and moves nothing anywhere else. */ readonly sideways: boolean; /** Shift was held: the emulator's own selection, never ours (zellij's rule) — the report is consumed and nothing moves; with the wheel over the diff, the sideways wheel of a mouse that has none. */ readonly shift: boolean; readonly column: number; readonly row: number };
const MOTION_FLAG = 32;
const SHIFT_FLAG = 4;

/** One SGR report → a press or a release at a 0-based screen cell; anything else is not a mouse report. */
export const parseMouse = (input: string): Mouse | null => {
  const m = SGR.exec(input);
  if (!m) return null;
  const [, code = '0', x = '1', y = '1', end = 'M'] = m;
  const button = Number(code);
  const wheel = (button & WHEEL_FLAG) !== 0;
  const at = { button: button & BUTTON_MASK, wheelUp: (button & WHEEL_DOWN_BIT) === 0, sideways: wheel && (button & WHEEL_SIDEWAYS_BIT) !== 0, shift: (button & SHIFT_FLAG) !== 0, column: Number(x) - 1, row: Number(y) - 1 };
  // The wheel reports as a press that is never released; the board has nothing to do with it, but it must still
  // be consumed or the escape sequence lands in the draft.
  if (wheel) return { kind: 'wheel', ...at };
  if ((button & MOTION_FLAG) !== 0) return { kind: 'move', ...at };
  return { kind: end === 'M' ? 'down' : 'up', ...at };
};

export const mouseEnabled = (env: Readonly<Record<string, string | undefined>>): boolean => {
  const off = env['BRIEFY_NO_MOUSE'] ?? '';
  return off === '' || off === '0';
};

/** What sits under the pointer: a task's row, a group's rule (the column a drop lands in), or nothing. */
export type Hit = { readonly kind: 'row'; readonly taskId: string } | { readonly kind: 'column'; readonly column: BoardColumn; readonly taskId: string | null } | null;

/** A group on the tasks screen is a column on the board: the same six states, the daemon's names (core/board). */
const COLUMN_OF_GROUP: Readonly<Record<string, BoardColumn>> = { 'needs you': 'needs you', working: 'running', queued: 'inbox', ready: 'ready', failed: 'failed', done: 'done' };

export type HitInput = {
  /** What each row of the frame stands for, top to bottom — read off the rows that were drawn (E35). */
  readonly hits: readonly (RowHit | null)[];
  /** The screen column the rows begin at (the grid's own gutter): a hit's span is in the row's own columns. */
  readonly left: number;
  readonly at: Mouse;
};

export const hitTest = ({ hits, left, at }: HitInput): Hit => {
  const col = at.column - left;
  const under = at.row >= 0 && col >= 0 ? (hits[at.row] ?? null) : null;
  // A row of the floor is three regions, and only the one the pointer is over answers for it (31.4).
  if (under === null || !inSpan(under, col)) return null;
  if (under.kind === 'task') return { kind: 'row', taskId: under.id };
  // A call or a file is a pane's own target (`cockpit-hit.ts`); the floor never draws one.
  if (under.kind !== 'group') return null;
  const column = COLUMN_OF_GROUP[under.group];
  return column === undefined ? null : { kind: 'column', column, taskId: null };
};
