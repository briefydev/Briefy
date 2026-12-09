// R1/R10: screen cells are compact IDs; scrolling moves row references, never the whole grid.
// Materialize immutable cells only at the frame/scrollback boundary. The palette is bounded and rebuilt
// from visible cells, so a stream of unique colours cannot retain every colour it ever printed.
import { blank, type Cell, type Size } from './cell.js';
import { cellOf } from './vt-looks.js';
import { WORKER } from './budgets.js';
import type { HistoryRow } from './vt-history.js';

const PALETTE_MAX = 65_536;
const ASCII_FIRST = 0x20;
const ASCII_END = 0x7f;
const PALETTE_HEADROOM = 2;
type BufferState = { rows: Uint32Array[]; palette: Cell[]; ids: Map<Cell, number>; ascii: { pen: Cell; ids: Uint32Array } | null };

export type CellBuffer = {
  readonly length: number;
  readonly get: (at: number) => Cell | undefined;
  readonly put: (at: number, cell: Cell) => void;
  readonly slice: (from: number, to: number) => Cell[];
  readonly fill: (from: number, to: number, cell: Cell) => void;
  readonly scroll: (o: { first: number; bottom: number; count: number; direction: 'up' | 'down'; blank: Cell }) => HistoryRow[];
  readonly ascii: (o: { row: number; col: number; text: string; from: number; count: number; pen: Cell }) => void;
};

export const cellBuffer = (size: Size, start: readonly Cell[] | null = null): CellBuffer => {
  const empty = blank('');
  const st: BufferState = { rows: Array.from({ length: size.rows }, () => new Uint32Array(size.cols)), palette: [empty], ids: new Map([[empty, 0]]), ascii: null };
  const length = size.cols * size.rows;
  const paletteMax = Math.max(PALETTE_MAX, (size.rows + WORKER.scrollbackRows) * size.cols * PALETTE_HEADROOM);
  const retired = new Set<Uint32Array>();
  const get = (at: number): Cell | undefined => at < 0 || at >= length ? undefined : st.palette[st.rows[Math.floor(at / size.cols)]?.[at % size.cols] ?? 0];
  const compact = (): void => {
    const old = st.palette;
    st.palette = [empty];
    st.ids = new Map([[empty, 0]]);
    st.ascii = null;
    for (const row of [...st.rows, ...retired]) for (let c = 0; c < row.length; c += 1) row[c] = id(old[row[c] ?? 0] ?? empty);
  };
  const id = (cell: Cell): number => {
    const had = st.ids.get(cell);
    if (had !== undefined) return had;
    const next = st.palette.length;
    st.palette.push(cell);
    st.ids.set(cell, next);
    return next;
  };
  const put = (at: number, cell: Cell): void => {
    if (st.palette.length >= paletteMax) compact();
    const row = st.rows[Math.floor(at / size.cols)];
    if (row !== undefined && at >= 0 && at < length) row[at % size.cols] = id(cell);
  };
  const slice = (from: number, to: number): Cell[] => {
    const out: Cell[] = [];
    for (let at = from; at < to;) {
      const r = Math.floor(at / size.cols);
      const row = st.rows[r];
      const end = Math.min(to, (r + 1) * size.cols);
      for (let c = at - r * size.cols; c < end - r * size.cols; c += 1) out.push(st.palette[row?.[c] ?? 0] ?? empty);
      at = end;
    }
    return out;
  };
  const fill = (from: number, to: number, cell: Cell): void => {
    if (st.palette.length >= paletteMax) compact();
    const value = id(cell);
    for (let at = Math.max(0, from); at < Math.min(length, to);) {
      const row = Math.floor(at / size.cols);
      const end = Math.min(to, (row + 1) * size.cols);
      st.rows[row]?.fill(value, at % size.cols, end - row * size.cols);
      at = end;
    }
  };
  const scroll: CellBuffer['scroll'] = (o) => {
    const up = o.direction === 'up';
    const from = up ? o.first : o.bottom + 1 - o.count;
    const leaving = up && o.first === 0 ? Array.from({ length: o.count }, (_, r) => snapshot(st.rows[from + r] ?? new Uint32Array(size.cols))) : [];
    const rows = st.rows.splice(from, o.count);
    if (st.palette.length >= paletteMax) compact();
    const value = id(o.blank);
    for (const row of rows) row.fill(value);
    st.rows.splice(up ? o.bottom + 1 - o.count : o.first, 0, ...rows);
    return leaving;
  };
  const ascii: CellBuffer['ascii'] = (o) => {
    if (st.palette.length + ASCII_END >= paletteMax) compact();
    if (st.ascii?.pen !== o.pen) st.ascii = { pen: o.pen, ids: Uint32Array.from({ length: ASCII_END }, (_, c) => c < ASCII_FIRST ? 0 : id(cellOf(o.pen, String.fromCharCode(c)))) };
    const row = st.rows[o.row];
    if (row === undefined) return;
    const ids = st.ascii.ids;
    for (let c = 0; c < o.count; c += 1) row[o.col + c] = ids[o.text.charCodeAt(o.from + c)] ?? 0;
  };
  const snapshot = (row: Uint32Array): HistoryRow => {
    const kept = row.slice();
    retired.add(kept);
    let cells: readonly Cell[] | null = null;
    // A retired row never changes: decode it once, rather than all 400 rows on every key's frame.
    return { cells: () => cells ??= Array.from(kept, (value) => st.palette[value] ?? empty), release: () => { retired.delete(kept); } };
  };
  if (start !== null) for (let at = 0; at < Math.min(start.length, length); at += 1) put(at, start[at] ?? empty);
  return { length, get, put, slice, fill, scroll, ascii };
};
