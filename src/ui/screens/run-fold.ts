// A refused command in the chat: its first lines as it was written, and how many more the press under them opens. A
// script of thirty lines, drawn whole, pushed the talk off the screen.
import { c, owned, p, row, type Row } from '../paint/model.js';
import { GLYPHS, moreCells } from './parts.js';

const SHOWN = 3;
/** A fold's own row hides at least two, or it would stand where the one line it hides would. */
const LEAST_HIDDEN = 2;

/** The command's fold among the front's: its id in `callFolds`, and whether a press has opened it. */
export type RunFold = { readonly id: string; readonly open: boolean; /** A linear reading has no press: it draws the whole. */ readonly linear: boolean };
export const runFoldId = (key: string): string => `run:${key}`;

export const runFolds = (rows: readonly Row[]): boolean => rows.length >= SHOWN + LEAST_HIDDEN;

/** The command's rows as the fold leaves them, its own row last, `indent` columns in. */
export const foldedRun = (rows: readonly Row[], fold: RunFold, indent: number): readonly Row[] => {
  if (fold.linear || !runFolds(rows)) return rows;
  const said = fold.open ? [c('t3', `fewer ${GLYPHS.open}`)] : moreCells(rows.length - SHOWN, `lines ${GLYPHS.fold}`);
  return [...(fold.open ? rows : rows.slice(0, SHOWN)), owned(row('base', [p(' '.repeat(indent)), ...said]), { kind: 'call', id: fold.id, open: fold.open })];
};
