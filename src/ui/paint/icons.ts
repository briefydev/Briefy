import { logoKey, logoPng } from '../../providers/logos/index.js';
import { c, widthOf, type Cell, type Ink, type Placement } from './model.js';
import type { ImageProtocol } from './image.js';
import type { ImageCell } from '../images.js';
import type { Span } from '../markdown.js';
import type { Painted } from '../screens/frame.js';
import { compactIcon } from './icon-png.js';

/** A two-column fallback stays intact until the final, clipped screen is known. */
export const iconCell = (ink: Ink, id: string, mark: string): Cell => {
  const text = mark === '' ? '' : `${mark} `;
  const key = logoKey(id);
  return { ...c(ink, text), ...(key === undefined ? {} : { icon: { key, text } }) };
};

/** Only the explicit identity prefix is eligible; the name and other output stay text. */
export const iconPrefix = (cell: Cell, identity: { readonly id: string; readonly mark: string }): readonly Cell[] => {
  const icon = iconCell(cell.ink, identity.id, identity.mark);
  if (icon.icon === undefined || !cell.text.startsWith(icon.text)) return [cell];
  return [{ ...cell, text: icon.text, icon: icon.icon }, { ...cell, text: cell.text.slice(icon.text.length) }];
};

export type IconSpot = Placement & { readonly y: number; readonly backdrop: string };
type Context = {
  readonly protocol: ImageProtocol;
  readonly cell: ImageCell | null;
  readonly cols: number;
  readonly rows: number;
  readonly mode: 'dark' | 'light';
};
const ICON_COLS = 2;
const drawable = (o: Context): boolean => o.protocol !== 'none' && (o.protocol !== 'sixel' || o.cell !== null);
const fullIcon = (span: Span): boolean => span.text === span.icon?.text && widthOf(span.text) === ICON_COLS;

const paintedLogo = (span: Span, mode: Context['mode']): string | undefined => {
  const png = logoPng(span.icon?.key ?? '', mode);
  return png === undefined ? undefined : compactIcon(png, span.color ?? '');
};

const iconAt = (span: Span, x: number, y: number, o: Context): IconSpot | null => {
  if (!fullIcon(span) || x < 0 || x + ICON_COLS > o.cols) return null;
  if (y >= o.rows - (o.protocol === 'kitty' ? 0 : 1)) return null;
  const png = paintedLogo(span, o.mode);
  return png === undefined ? null : { png, column: x, y, cols: ICON_COLS, rows: 1, backdrop: span.bg ?? '' };
};

/** The canvas has already removed covered cells. Partial icons remain text, never scaled fragments. */
export const planIcons = (rows: readonly Painted[], o: Context & { readonly gutter: number }): { readonly rows: readonly Painted[]; readonly spots: readonly IconSpot[] } => {
  if (!drawable(o)) return { rows, spots: [] };
  const spots: IconSpot[] = [];
  const painted = rows.map((row, y): Painted => {
    let x = row.bleed === true ? 0 : o.gutter;
    const line = row.line.map((span): Span => {
      const spot = iconAt(span, x, y, o);
      x += widthOf(span.text);
      if (spot === null) return span;
      spots.push(spot);
      return { ...span, text: ' '.repeat(ICON_COLS) };
    });
    return { ...row, line };
  });
  return { rows: painted, spots };
};
