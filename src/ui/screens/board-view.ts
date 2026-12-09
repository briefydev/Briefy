// Board interaction views cut cheap facts; worker output reuses the pane's held source.
import { litRow, needsYou, type Board, type BoardRow } from './board-model.js';
import type { FrameInput } from './frame.js';
import type { Cell } from '../paint/model.js';
import { boardIndex } from './board-index.js';
import { linesOf, sourceOf } from './pane-source.js';
import { clockDue } from '../paint/living.js';
import { laneClosed, selectedLane } from './board-lanes.js';

export type BoardSlice = {
  readonly look?: FrameInput['look'];
  readonly now?: number;
  readonly rows: readonly BoardRow[];
  readonly all?: readonly BoardRow[];
  readonly view?: FrameInput['ui']['cockpit']['boardView'];
  readonly inspect?: string | undefined;
  readonly output?: (width: number, height: number) => readonly (readonly Cell[])[];
};
const hoveredRow = (b: BoardSlice): BoardRow | undefined =>
  b.inspect === undefined ? undefined : b.rows[boardIndex(b.rows).positions.get(b.inspect)?.pos ?? -1];
/** Folded rows never build an inspector; a current explicit pick has already revealed its lane. */
export const inspectedIn = (b: Board): BoardRow | undefined => {
  const row = hoveredRow(b) ?? (b.view?.query === undefined && b.at === null && b.hasTasks === true && needsYou(b) === 0 ? undefined : litRow(b));
  return row === undefined || laneClosed(b.view, row.section, selectedLane(b.rows, b.at)) ? undefined : row;
};
const filters = new WeakMap<readonly BoardRow[], { readonly query: string; readonly rows: readonly BoardRow[] }>();
const filtered = (rows: readonly BoardRow[], query: string | undefined): readonly BoardRow[] => {
  const text = query?.trim().toLowerCase() ?? '';
  if (text === '') return rows;
  const kept = filters.get(rows);
  if (kept?.query === text) return kept.rows;
  const value = rows.filter((r) => (r.search ?? `${r.id} ${r.title}`.toLowerCase()).includes(text));
  filters.set(rows, { query: text, rows: value });
  return value;
};
export const boardView = (f: FrameInput, rows: readonly BoardRow[]): BoardSlice => {
  const view = f.ui.cockpit.boardView;
  const peek = boardIndex(rows).positions.get(view?.peek ?? '');
  const task = peek === undefined ? undefined : rows[peek.pos]?.opens;
  return {
    rows: filtered(rows, view?.query), all: rows, view, inspect: rested(f),
    ...(task === undefined ? {} : { output: (width: number, height: number) => height <= 0 ? [] : linesOf(sourceOf(f, task, width)).slice(-height) }),
  };
};

const rested = (f: FrameInput): string | undefined => {
  const rest = f.ui.boardRest;
  if (rest === undefined) return undefined;
  if (f.conversation.now >= rest.due) return rest.key;
  clockDue(rest.due);
  return undefined;
};
