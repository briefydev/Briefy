// The pictures the last frame drew, and what the next one must do about them.
import { CONTINUATION, type Cell, type Grid } from '../core/cell.js';
import type { ImageCell, Placed } from '../ui/images.js';
import type { ImageProtocol } from '../ui/paint/image.js';

/** What the pictures of a frame were drawn with and where: `sameShown` frames write no picture bytes. */
export type Shown = { readonly protocol: ImageProtocol; readonly cell: ImageCell | null; readonly size: { readonly cols: number; readonly rows: number }; readonly spots: readonly Spot[] };
type Spot = Placed & { readonly y: number; readonly column: number; readonly backdrop?: string };

const sameBox = (a: Spot, b: Spot): boolean => a.y === b.y && a.column === b.column && a.cols === b.cols && a.rows === b.rows;
const sameCut = (a: Spot, b: Spot): boolean => a.cut?.y === b.cut?.y && a.cut?.h === b.cut?.h;
const sameSpot = (a: Spot, b: Spot | undefined, protocol: ImageProtocol): boolean => b?.png === a.png && sameBox(a, b) && sameCut(a, b) && (protocol === 'kitty' || a.backdrop === b.backdrop);
export const sameShown = (a: Shown, b: Shown | null): boolean =>
  b !== null && a.protocol === b.protocol && a.cell === b.cell && a.size.cols === b.size.cols && a.size.rows === b.size.rows && a.spots.length === b.spots.length && a.spots.every((spot, i) => sameSpot(spot, b.spots[i], a.protocol));

/** What no planned cell is, so the differ writes whatever is planned there. */
const unknown = (cell: Cell): Cell => ({ ...cell, ch: cell.ch === CONTINUATION ? ' ' : CONTINUATION });
const inBox = (s: Spot, x: number, y: number): boolean => x >= s.column && x < s.column + s.cols && y >= s.y && y < s.y + s.rows;

/** The last grid with the cells of the pictures that left or moved marked unknown. iTerm2 and sixel draw into the cells,
 *  and a cell blank before and after is otherwise never written, so the old picture stayed on screen. */
export const erasing = (g: Grid, was: Shown | null, spots: readonly Spot[]): Grid => {
  const gone = was === null || was.protocol === 'kitty' ? [] : was.spots.filter((a) => !spots.some((b) => sameSpot(a, b, was.protocol)));
  return gone.length === 0 ? g : { ...g, cells: g.cells.map((cell, i) => (gone.some((s) => inBox(s, i % g.cols, Math.floor(i / g.cols))) ? unknown(cell) : cell)) };
};
