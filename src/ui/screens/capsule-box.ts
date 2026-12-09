// **The capsule's glass** (`capsule.ts`, the owner's design 2026-10-13): `+`'s box as one floating bar of frosted glass —
// the usage card's rounded rim (`glass-box.ts`): a lit top edge, quiet sides and foot, the body on the `raise` ground and
// a column of shadow down its right side — centred over the screen, with its status line under it on the screen's own
// ground. It stands where its tallest state fits, so the panel grows down out of the bar and never moves it.
//
//     ╭──────────────────────────────────────────────╮
//     │ ◆ Briefy ⌄ │ fix the login redirect loop▌  ↵ │
//     ╰──────────────────────────────────────────────╯
//       ‹ opus-5-5 › · medium · ▸ you merge
//
// What each part of a row stands for is said by the builder (`zones`, `capsule-modal.ts`) and read back by the pointer
// off the very rows drawn here (M1).
import type { Cell } from '../paint/model.js';
import { wipe, type Canvas } from './canvas.js';
import type { Modal } from './cockpit.js';
import { within, type Where } from './cockpit-dialog.js';
import type { ModalHit } from './dialog-rows.js';
import type { Rect } from './layout.js';
import { windowOf } from './scroll.js';

/** One part of a row a press means something on, `[from, to)` from where the row's words begin. */
export type Zone = { readonly from: number; readonly to: number; readonly act: string };

/** What the capsule draws beyond a dialog's rows: the width its words are laid out to, the rows of its tallest state
 *  (which it is placed by), the rows under the glass, and each row's zones — the glass's rows first, then those under. */
export type Capsule = { readonly width: number; readonly tallest: number; readonly under: readonly (readonly Cell[])[]; readonly zones: readonly (readonly Zone[])[]; readonly list?: { readonly head: number; readonly foot: number; readonly at: number } };

/** The border and a column of air, each side of the words. */
const INSET = 2;
const SIDES = 2;
/** The rim and the foot. */
const EDGES = 2;
/** The shadow's one column. */
const SHADOW = 1;
/** The bar stands a little above the middle — where the eye already is — as a launcher's does. */
const LIFT = 0.3;

/** Where the glass lands, its rows and the rows under it: centred across, its top where the tallest state fits. */
const placed = (m: Modal, cap: Capsule, where: Where): { readonly glass: Rect; readonly under: Rect } => {
  const { held, size } = where;
  const w = Math.min(size.cols - SHADOW, cap.width + INSET * SIDES);
  const x = Math.max(0, Math.floor((size.cols - w - SHADOW) / SIDES));
  const y = held.y + Math.max(0, Math.min(Math.floor(held.h * LIFT), held.h - cap.tallest));
  const h = Math.min(held.y + held.h - y, m.cells.length + EDGES);
  const below = Math.max(0, Math.min(cap.under.length, held.y + held.h - y - h));
  return { glass: { x, y, w, h }, under: { x, y: y + h, w, h: below } };
};

/** Keep the search and keys in place while the worker list follows its selected row. The pointer uses these same indices. */
const visible = (m: Modal, cap: Capsule, shown: number): readonly number[] => {
  const indices = m.cells.map((_, i) => i);
  if (cap.list === undefined) return indices.slice(0, Math.max(0, shown));
  const head = Math.min(cap.list.head, Math.max(0, shown - 1));
  const foot = Math.min(cap.list.foot, Math.max(0, shown - head - 1));
  const room = Math.max(0, shown - head - foot);
  const body = indices.slice(cap.list.head, indices.length - cap.list.foot);
  const back = Math.max(0, cap.list.at - Math.floor(room / SIDES));
  return [...indices.slice(0, head), ...windowOf(body, { shown: room, back, anchor: 'top' }), ...indices.slice(indices.length - foot)];
};

/** The capsule, drawn. Says where — the glass and the rows under it — so the frame can tell whether a caret is under it. */
export const drawCapsule = (canvas: Canvas, m: Modal, cap: Capsule, where: Where): Rect => {
  const { glass, under } = placed(m, cap, where);
  const { x, y, w, h } = glass;
  if (w <= 0 || h <= 0) return glass;
  const last = x + w - 1;
  if (last + SHADOW < where.size.cols) canvas.ground({ x: last + SHADOW, y: y + 1, w: SHADOW, h: h - 1 }, 'sink');
  wipe(canvas, { x: x + 1, y: y + 1, w: w - SIDES, h: h - EDGES }, 'raise');
  canvas.put(x, y, [{ ink: 'sheen', text: `╭${'─'.repeat(w - SIDES)}╮` }], w);
  canvas.put(x, y + h - 1, [{ ink: 'track', text: `╰${'─'.repeat(w - SIDES)}╯` }], w);
  visible(m, cap, h - EDGES).forEach((index, i) => {
    canvas.glyph(x, y + 1 + i, { ink: 'track', text: '│' });
    canvas.glyph(last, y + 1 + i, { ink: 'track', text: '│' });
    canvas.put(x + INSET, y + 1 + i, m.cells[index] ?? [], w - INSET * SIDES);
  });
  // The footer owns the glass's width: clear it before writing so conversation text cannot read as part of its status.
  wipe(canvas, under, 'none');
  cap.under.slice(0, under.h).forEach((cells, i) => {
    canvas.put(x + INSET, under.y + i, cells, w - INSET);
  });
  return { x, y, w: w + SHADOW, h: h + under.h };
};

/** What the pointer is on: a row — its index over the glass's rows then those under it, and the column from where its
 *  words begin — the glass's own chrome, or `away` outside it, which the box answers as Esc. */
export const capsuleHit = (m: Modal, cap: Capsule, where: Where, at: { readonly x: number; readonly y: number }): ModalHit => {
  const { glass, under } = placed(m, cap, where);
  const column = at.x - glass.x - INSET;
  if (within(under, { col: at.x, row: at.y })) return { kind: 'row', index: m.cells.length + at.y - under.y, column };
  if (!within(glass, { col: at.x, row: at.y })) return { kind: 'away' };
  const line = at.y - glass.y - 1;
  const index = visible(m, cap, glass.h - EDGES)[line];
  return index === undefined ? { kind: 'chrome' } : { kind: 'row', index, column };
};
