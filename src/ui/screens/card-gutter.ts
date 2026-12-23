// The one left margin of a card: its marks stand in a gutter two columns wide and every word starts after it.
import { c, type Cell } from '../paint/model.js';

/** What the gutter adds to a dialog's own indent. */
export const GUTTER = 2;

/** Rows laid out to `room - GUTTER`, moved in after the gutter. */
export const inGutter = (rows: readonly (readonly Cell[])[]): readonly (readonly Cell[])[] => rows.map((row) => (row.length === 0 ? row : [c('plain', ' '.repeat(GUTTER)), ...row]));

/** The columns a card's line of keys is laid out to. */
export const cardLegend = (room: number): number => Math.max(1, room - GUTTER);
