// The focused entry's lift (`cockpit-sidebar.ts section`): its two rows on their own ground, and half a cell of that
// ground around them.
import { build } from '../paint/lay.js';
import type { Cell, Row } from '../paint/model.js';
import { groundOf, inkOf } from '../theme.js';

/** **A focused entry breathes**: half a cell of its own ground on the blank row above it, and half on the one below —
 *  the nearest a cell grid comes to padding, in rows the list already has. No thinner lip: a quarter or an eighth of a
 *  cell is no whole number of pixels, and an inverted cell is painted another way than the ground it meets, so both
 *  leave seams. A half block is the one partial cell every terminal draws exactly, and here it is plain ink on no
 *  ground. Where no ground is painted, or glyphs are ASCII, the painter draws nothing for it (`paint/paint.ts`, the
 *  `lift` ink): a lip is the entry's ground or it is air.
 *
 *  **The lift starts half a cell in, on all four rows.** A terminal can carry its edge cells' ground into the window's
 *  padding (Ghostty's `window-padding-color = extend`), which draws an entry whose ground starts in column 0 wider than
 *  its lips, which are ink and cannot be carried. So column 0 is ink too: the right half of the cell on the entry's
 *  rows, the matching quarter at each lip's corner, all on the sidebar's own ground — one rectangle, whatever the
 *  terminal does with its padding. */
export const LIP = { above: '▄', below: '▀', aboveEdge: '▗', belowEdge: '▝', edge: '▐' } as const;

/** A lip is as wide as the ground it belongs to: the whole row, less the bar's column when the half has one. */
export const lipRow = (side: 'above' | 'below', o: { readonly width: number; readonly bar: boolean }): Row => {
  const w = Math.max(0, o.width - (o.bar ? 1 : 0));
  const text = w === 0 ? '' : `${LIP[`${side}Edge`]}${LIP[side].repeat(w - 1)}`;
  return build(groundOf('sidebarBg')).put(inkOf('activeRowBg'), text).pad(o.width - w).row();
};

export const lifted = (entry: readonly Row[] | undefined): boolean => entry?.[0]?.surface === groundOf('activeRowBg');

/** An entry's row with its first column the lift's edge. Every entry row opens on a blank (`INSET`, `INDENT`); a row
 *  that does not is left as it is. */
const insetRow = (row: Row): Row => {
  const [first, ...rest] = row.cells;
  if (first?.ink !== 'plain' || !first.text.startsWith(' ')) return row;
  const edge: Cell = { ink: inkOf('activeRowBg'), text: LIP.edge, surface: groundOf('sidebarBg') };
  return { ...row, cells: [edge, ...(first.text.length > 1 ? [{ ...first, text: first.text.slice(1) }] : []), ...rest] };
};

/** An entry's rows as the list draws them: a lifted one's start half a cell in, every other's are its own. */
export const liftRows = (entry: readonly Row[]): readonly Row[] => (lifted(entry) ? entry.map(insetRow) : entry);
