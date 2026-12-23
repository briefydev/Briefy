// The editable words shared by dialog fields and the worker capsule. Their caret and selection use the same
// source offsets as the composer, so wrapping and resizing never move the place where the next letter goes.
import { placeOf, topRow, wrapDraft } from '../draft.js';
import { c, type Cell } from '../paint/model.js';
import { takeCells } from '../paint/lay.js';
import { inkOf } from '../theme.js';

export type FieldText = {
  readonly text: string;
  readonly cols: number;
  readonly cursor?: number | undefined;
  readonly rows?: number | undefined;
  /** The terminal's own caret stands on it: none is drawn. */
  readonly bare?: true;
  readonly placeholder?: string | undefined;
  readonly selection?: { readonly from: number; readonly to: number } | null | undefined;
};

const marked = (text: string): Cell => ({ ...c(inkOf('text'), text), paint: { inverse: true } });
const span = (text: string, at: number, selection: FieldText['selection']): readonly Cell[] => {
  if (selection === null || selection === undefined || selection.to <= at || selection.from >= at + text.length) return [c(inkOf('text'), text)];
  const from = Math.max(0, selection.from - at);
  const to = Math.min(text.length, selection.to - at);
  return [c(inkOf('text'), text.slice(0, from)), marked(text.slice(from, to)), c(inkOf('text'), text.slice(to))];
};

export const fieldText = (o: FieldText): readonly (readonly Cell[])[] => {
  if (o.text === '') return [[...(o.bare === true ? [] : [marked(' ')]), c(inkOf('overlay0'), takeCells(o.placeholder ?? '', o.cols))]];
  const rows = wrapDraft(o.text, o.cols);
  const cursor = Math.max(0, Math.min(o.text.length, o.cursor ?? o.text.length));
  const at = placeOf(rows, cursor);
  const height = o.rows ?? rows.length;
  const top = topRow({ total: rows.length, h: height, caret: at.row });
  return rows.slice(top, top + height).map((row, i) => {
    if (top + i !== at.row || o.bare === true) return span(row.text, row.at, o.selection);
    const before = row.text.slice(0, cursor - row.at);
    const rest = row.text.slice(cursor - row.at);
    const char = Array.from(rest)[0] ?? ' ';
    return [...span(before, row.at, o.selection), marked(char), ...span(rest.slice(char.length), cursor + char.length, o.selection)];
  });
};
