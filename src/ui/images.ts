// Pictures in a pane (T18 row 9): a screenshot a worker read, the browser's frame once there is one, drawn
// where the terminal can — the kitty graphics protocol, iTerm2's inline images, sixel — and said where it
// cannot: `picture, 1456×819: cannot be shown here`. Which the terminal speaks is **asked once**, on the way in
// (the Rust CLI's `pets/image_protocol.rs` shape): the kitty query, which a kitty-speaking terminal answers with
// `OK`, and the primary device attributes, whose answer names sixel with a `4`. The environment's own guess
// (`caps.ts imagesOf`) stands until a reply says more.
import { inlineImage, kittyLetGo, kittyPut, kittySent, placedAt, type ImageProtocol } from './paint/image.js';
import { partOf, type Boxed } from './paint/model.js';
import { encodePng } from './paint/png.js';
import { pixelsOf } from './picture-pixels.js';
import { ROWS_PER_BAND, scaled, sixel } from './paint/sixel.js';

const ESC = '\u001b';
const CSI = `${ESC}[`;
/** A one-pixel query the kitty protocol answers and every other terminal ignores (`i=31` is our id, `a=q` asks
 *  and draws nothing); then DA1, which every terminal answers, sixel-speaking ones with `;4;` among its numbers. */
export const ASK_IMAGES = `${ESC}_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA${ESC}\\${CSI}16t${CSI}c`;
const KITTY_OK = /^\u001b_Gi=31;OK\u001b\\$/u;
const DA1 = /^\u001b\[\?([\d;]*)c$/u;
const SIXEL_ATTRIBUTE = '4';
const CELL_REPLY = /^\u001b\[6;(\d+);(\d+)t$/u;
export type ImageCell = { readonly width: number; readonly height: number };

/** Picture protocol or measured cell size from the startup probes; null for an unrelated or invalid reply. */
export const imagesReply = (text: string): ImageProtocol | ImageCell | null => {
  if (KITTY_OK.test(text)) return 'kitty';
  const cell = CELL_REPLY.exec(text);
  if (cell !== null) {
    const height = Number(cell[1]);
    const width = Number(cell[2]);
    return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 ? { width, height } : null;
  }
  const da = DA1.exec(text);
  return da !== null && (da[1] ?? '').split(';').includes(SIXEL_ATTRIBUTE) ? 'sixel' : null;
};

/** A picture as the pane holds it: the PNG, base64, and its size. */
export type Picture = { readonly png: string; readonly width: number; readonly height: number };
/** A picture placed: its PNG and the box of cells it is drawn into. */
export type Placed = Boxed;

/** The box a picture takes in a pane: the field's width at most, and this many rows at most until it is grown — a cell is
 *  about twice as tall as it is wide, so a picture as wide as the box takes half its width in rows. */
export const SMALL_ROWS = 12;
const CELL_ASPECT = 2;
/** The pixels a cell is, for sixel, which draws in pixels: a guess every monospace font is near. */
const CELL_PX = { w: 10, h: 20 } as const;

export const boxOf = (p: Picture, field: number, most = SMALL_ROWS): { readonly cols: number; readonly rows: number } => {
  const cols = Math.max(1, Math.min(field, Math.ceil(p.width / CELL_PX.w)));
  const rows = Math.max(1, Math.round((cols * p.height) / p.width / CELL_ASPECT));
  if (rows <= most) return { cols, rows };
  return { cols: Math.max(1, Math.round((most * CELL_ASPECT * p.width) / p.height)), rows: most };
};

/** A picture that is not drawn, in words: its size where it is known, and why. */
export const undrawnLine = (p: { readonly width?: number | undefined; readonly height?: number | undefined }, why: string): string =>
  `picture${p.width === undefined || p.height === undefined ? '' : `, ${String(p.width)}×${String(p.height)}`}: ${why}`;
/** What the pane says where the terminal draws no pictures. */
export const fallbackLine = (p: Pick<Picture, 'width' | 'height'>): string => undrawnLine(p, 'cannot be shown here');

type Placement = { readonly row: number; readonly column: number; readonly screen: { readonly cols: number; readonly rows: number }; readonly cell: ImageCell | null };
const positive = (n: number): boolean => Number.isSafeInteger(n) && n > 0;

/** iTerm2 and sixel advance while drawing. Save/restore cannot undo a scroll: leave the last screen row
 *  untouched even when a pane reaches it. Kitty's C=1 does not advance. Unknown sixel metrics draw nothing. */
const clipped = (protocol: ImageProtocol, p: Placed, at?: Placement): Placed | null => {
  if (![p.cols, p.rows].every(positive)) return null;
  if (at === undefined) return p;
  if (![at.row, at.column, at.screen.cols, at.screen.rows].every(positive)) return null;
  if (protocol === 'sixel' && at.cell === null) return null;
  const cols = Math.min(p.cols, at.screen.cols - at.column + 1);
  const rows = Math.min(p.rows, at.screen.rows - at.row + (protocol === 'kitty' ? 1 : 0));
  return cols > 0 && rows > 0 ? partOf({ ...p, cols }, 0, rows) : null;
};

const sixelOf = (box: Placed, cell: ImageCell): string => {
  const height = Math.floor(box.rows * cell.height / ROWS_PER_BAND) * ROWS_PER_BAND;
  const pixels = height > 0 ? pixelsOf(box, cell) : null;
  return pixels === null ? '' : sixel(scaled(pixels, box.cols * cell.width, height));
};

/** iTerm2 shows a file whole, so a part of one is a file of its own — the whole one squeezed into the box where this
 *  cannot decode it, as iTerm2 may still. */
const filePart = (box: Placed, cell: ImageCell): string => {
  if (box.cut === undefined) return box.png;
  const pixels = pixelsOf(box, cell);
  return pixels === null ? box.png : encodePng(pixels);
};

/** The bytes that draw a placed picture at the cursor, for the protocol the terminal spoke: kitty and iTerm2
 *  take the PNG and scale it into the box; sixel takes pixels, so the PNG is decoded and scaled here — and a
 *  PNG this cannot decode draws nothing. '' where the terminal draws none. */
export const pictureBytes = (protocol: ImageProtocol, p: Placed, at?: Placement): string => {
  if (protocol === 'none') return '';
  const box = clipped(protocol, p, at);
  if (box === null) return '';
  const cell = at?.cell ?? { width: CELL_PX.w, height: CELL_PX.h };
  const bytes = protocol === 'sixel' ? sixelOf(box, cell) : protocol === 'iterm2' ? inlineImage(protocol, filePart(box, cell), box) : inlineImage(protocol, p.png, box);
  return at === undefined ? bytes : placedAt(at.row, at.column, bytes);
};

/** Every placement gone (kitty keeps them until told): said before a frame that places pictures, so a pane
 *  that scrolled does not leave the last frame's picture where it was. The other two protocols draw into the
 *  cells themselves and go with the text that overwrites them. */
export const clearPictures = (protocol: ImageProtocol): string => (protocol === 'kitty' ? `${ESC}_Ga=d,d=A${ESC}\\` : '');

/** **Kitty's pictures sent once, then only placed** (the owner, 2026-10-27 22:37: two pictures in a working pane flickered
 *  "like hail"). Step one wrote nothing while nothing moved; a picture that did move — the pane scrolled, a row grew above
 *  it — was cleared with every other and its PNG sent again, every frame of the scroll. Now each picture is sent once under
 *  an id of its own and placed by that id and its slot: the same id and slot replace the last placement in place, without
 *  flicker (the kitty spec, and Ghostty's own `display` action). A slot no longer drawn is let go; a picture drawn nowhere
 *  is freed. A grid drawn whole again (`whole`) clears all and sends again, as a terminal that reset holds nothing. */
export type KittySlot = { readonly id: number; readonly slot: number };
export type KittyIds = { readonly of: (png: string) => number; readonly sent: Set<number>; readonly drop: (id: number) => void };
/** Ids for one painter: clear of the query's own (`ASK_IMAGES`, 31). */
export const kittyIdsOf = (): KittyIds => {
  const byPng = new Map<string, number>();
  let next = FIRST_KITTY_ID;
  return {
    of: (png) => byPng.get(png) ?? (byPng.set(png, next), next++),
    sent: new Set<number>(),
    drop: (id) => { for (const [png, at] of byPng) if (at === id) byPng.delete(png); },
  };
};
const FIRST_KITTY_ID = 100;
export const kittyFrame = (o: { readonly spots: readonly (Placed & { readonly at: Placement })[]; readonly before: readonly KittySlot[]; readonly ids: KittyIds; readonly whole: boolean }): { readonly bytes: string; readonly shown: readonly KittySlot[] } => {
  if (o.whole) o.ids.sent.clear();
  const drawn = o.spots.flatMap((p, i) => {
    const box = clipped('kitty', p, p.at);
    return box === null ? [] : [{ id: o.ids.of(p.png), slot: i + 1, p, box }];
  });
  const kept = (s: KittySlot): boolean => drawn.some((d) => d.id === s.id && d.slot === s.slot);
  const gone = o.whole ? clearPictures('kitty') : o.before.filter((s) => !kept(s)).map((s) => kittyLetGo(s.id, s.slot)).join('');
  const placed = drawn.map((d) => {
    const send = o.ids.sent.has(d.id) ? '' : kittySent(d.id, d.p.png);
    o.ids.sent.add(d.id);
    return `${send}${placedAt(d.p.at.row, d.p.at.column, kittyPut(d.id, d.slot, d.box))}`;
  }).join('');
  const unused = [...o.ids.sent].filter((id) => !drawn.some((d) => d.id === id));
  for (const id of unused) { o.ids.sent.delete(id); o.ids.drop(id); }
  return { bytes: `${gone}${placed}${unused.map((id) => kittyLetGo(id)).join('')}`, shown: drawn.map(({ id, slot }) => ({ id, slot })) };
};
