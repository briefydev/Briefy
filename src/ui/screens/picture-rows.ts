// A picture in a list of rows, the same under a worker's call, a chat call and a line you typed.
import { boxOf, fallbackLine, SMALL_ROWS, type Picture } from '../images.js';
import { decodes } from '../picture-pixels.js';
import type { ImageProtocol } from '../paint/image.js';
import { cellsWide } from '../paint/lay.js';
import { c, owned, p, row, type Cell, type Row, type RowHit } from '../paint/model.js';
import { result } from './parts.js';

/** The columns a picture steps in past its gutter: a result's own words. */
const UNDER = 5;
/** The rows a grown picture leaves of its pane: the way out of it, and the line it stands under. */
const LEFT = 2;
const OPEN_OUTSIDE = 'open outside';

export type PictureRows = {
  readonly to: number;
  readonly images: ImageProtocol;
  readonly gutter?: readonly Cell[];
  /** The fold a press sets, and whether it stands grown. */
  readonly fold: { readonly id: string; readonly open: boolean };
  /** The rows of the pane it is in; absent, it grows no taller than it is small. */
  readonly room?: number | undefined;
};

/** The fold of a picture, by the id it came with. */
export const pictureFold = (id: string): string => `picture:${id}`;

/** A picture in words, where it is not drawn. */
export const pictureLine = (text: string, o: Pick<PictureRows, 'to' | 'gutter'>): Row => row('base', [...(o.gutter ?? []), ...result([c('t4', text)], [], o.to - cellsWide(o.gutter ?? [])).cells]);

/** A box of blank rows with the picture placed on the first: the painter draws it once the text is on screen. A press
 *  grows it to what the pane allows and shrinks it again; grown, a row under it opens it outside the terminal, and so
 *  does a press on one with nothing to grow to. Where the terminal draws none, or sixel is asked for one this cannot decode,
 *  one line says its size. */
export const pictureRows = (pic: Picture, o: PictureRows): readonly Row[] => {
  const gutter = o.gutter ?? [];
  if (o.images === 'none' || (o.images === 'sixel' && !decodes(pic.png))) return [pictureLine(fallbackLine(pic), o)];
  const column = cellsWide(gutter) + UNDER;
  const field = Math.max(1, o.to - column);
  const small = boxOf(pic, field);
  const large = boxOf(pic, field, Math.max(SMALL_ROWS, (o.room ?? 0) - LEFT));
  const grows = large.rows > small.rows;
  const grown = grows && o.fold.open;
  const box = grown ? large : small;
  const hit: RowHit = { kind: 'picture', png: pic.png, ...(grows ? { fold: o.fold } : {}), span: { from: column, to: column + box.cols } };
  const lead = [...gutter, p(' '.repeat(UNDER))];
  const first: Row = { ...owned(row('base', lead), hit), picture: { png: pic.png, cols: box.cols, rows: box.rows, column, height: pic.height, alone: true } };
  const outside = owned(row('base', [...lead, c('t3', OPEN_OUTSIDE)]), { kind: 'picture', png: pic.png, span: { from: column, to: column + OPEN_OUTSIDE.length } });
  return [first, ...Array.from({ length: box.rows - 1 }, () => owned(row('base', [p(' ')]), hit)), ...(grown ? [outside] : [])];
};
