// The focused entry's lift (`cockpit-sidebar.ts section`): its two rows on their own ground, and half a cell of that
// ground around them. Its own file since 2026-11-28, when the left edge joined the lips and `cockpit-sidebar.ts` had
// no line left under its cap.
import { build } from '../paint/lay.js';
import type { Cell, Row } from '../paint/model.js';
import { groundOf, inkOf } from '../theme.js';

/** **A focused entry breathes** (the owner, 2026-11-28: "some padding from top and bottom", and not a full row): half
 *  a cell of its own ground on the blank row above it, and half on the one below — the nearest a cell grid comes to
 *  padding, in rows the list already has. It had lips before, a quarter above and an eighth below (`▂`, and `▇`
 *  inverted; the owner, 2026-09-23), taken out on 2026-11-11 for the seams they left between cells: a quarter or an
 *  eighth of a cell is no whole number of pixels, and an inverted cell is painted another way than the ground it
 *  meets. A half block is the one partial cell every terminal draws exactly — pictures in a terminal are made of
 *  it — and here it is plain ink on no ground. Where no ground is painted, or glyphs are ASCII, the painter draws
 *  nothing for it (`paint/paint.ts`, the `lift` ink): a lip is the entry's ground or it is air.
 *
 *  **The lift starts half a cell in, on all four rows** (the owner, 2026-11-28: "the first row looks cut off left").
 *  The entry's ground ran from column 0, and a terminal that carries its edge cells' ground into the window's padding
 *  (Ghostty's `window-padding-color = extend`, measured in the owner's screenshot: the two rows began at pixel 1, the
 *  lips at pixel 12) drew the entry wider than its lips, which are ink and cannot be carried. So column 0 is ink too:
 *  the right half of the cell on the entry's rows, the matching quarter at each lip's corner, all on the sidebar's
 *  own ground — one rectangle, whatever the terminal does with its padding. */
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
