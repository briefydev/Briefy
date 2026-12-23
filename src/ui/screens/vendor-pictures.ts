// A worker terminal's pictures on its pane's lines (`core/vt-pictures.ts`): placed for the painter where the terminal
// draws pictures, said in words where it draws none or Briefy holds one it cannot draw.
import { UI } from '../../core/budgets.js';
import type { ScreenPicture, ScreenView } from '../../core/rpc.js';
import { fallbackLine } from '../images.js';
import type { ImageProtocol } from '../paint/image.js';
import { between, cellsWide } from '../paint/lay.js';
import { c, p, type Cell, type Placement } from '../paint/model.js';
import { vendorRows } from './vendor-ink.js';

export type VendorView = { readonly lines: readonly (readonly Cell[])[]; readonly pictures: readonly (Placement | null)[] };

const views = new WeakMap<ScreenView, { readonly images: ImageProtocol; readonly view: VendorView }>();

const wordsOf = (pic: ScreenPicture): string => (pic.held === undefined ? fallbackLine({ png: '', width: pic.width, height: pic.height }) : `image · ${String(pic.width)}×${String(pic.height)} · ${pic.held}`);

/** `text` over a line from column `col`, the line padded out to reach it. */
const overlaid = (line: readonly Cell[], col: number, text: string): readonly Cell[] => {
  const wide = cellsWide(line);
  const before = wide >= col ? between(line, 0, col) : [...line, p(' '.repeat(col - wide))];
  return [...before, c('t4', text), ...between(line, col + cellsWide([c('t4', text)]), wide)];
};

/** The pane's lines and the picture each starts, off the terminal's last `UI.streamLines` rows. A picture whose top row
 *  is above those rows is not placed: a box is drawn from its top. */
export const vendorView = (screen: ScreenView, images: ImageProtocol): VendorView => {
  const had = views.get(screen);
  if (had?.images === images) return had.view;
  const base = vendorRows(screen, UI.streamLines);
  const first = screen.rows.length - base.length;
  const gridAt = screen.rows.length - screen.size.rows;
  const lines = [...base];
  const pictures: (Placement | null)[] = base.map(() => null);
  for (const pic of screen.pictures) {
    const i = gridAt - (screen.retired - pic.at) - first;
    const line = lines[i];
    if (line === undefined) continue;
    if (pic.png !== undefined && images !== 'none') pictures[i] = { png: pic.png, cols: pic.cols, rows: pic.rows, column: pic.col, height: pic.height };
    else lines[i] = overlaid(line, pic.col, wordsOf(pic));
  }
  const view = { lines, pictures };
  views.set(screen, { images, view });
  return view;
};
