// A bounded ring: a flooding terminal does not shift 400 history rows for every line it writes.
import type { Cell } from './cell.js';

export type HistoryRow = { readonly cells: () => readonly Cell[]; readonly release: () => void };
export type History = { readonly add: (row: HistoryRow) => void; readonly rows: () => readonly (readonly Cell[])[] };

export const history = (capacity: number): History => {
  const kept: HistoryRow[] = [];
  let head = 0;
  return {
    add: (row) => {
      if (kept.length < capacity) kept.push(row);
      else { kept[head]?.release(); kept[head] = row; head = (head + 1) % capacity; }
    },
    rows: () => [...kept.slice(head), ...kept.slice(0, head)].map((row) => row.cells()),
  };
};
