// The `+` form's rows on a CLI (the owner, 2026-10-01: "choose the model, effort, type what he wants to start with", then
// "this modal needs to be improved a lot"): its model and the model's effort — and on the switch form the CLI too —
// one line each, `‹ default · opus-5 · sonnet-5 ›` (task row 64, the owner's design), the choice filled the way a chip
// is, and the row the keys are on with its label and its `‹ ›` in the accent. A row longer than the box scrolls with the choice (`…`
// says there is more) rather than wrapping into a wall of chips. A press on a choice is read off the same layout the
// frame drew (R7), so what the pointer picks is what was under it.
import { bold, c, widthOf, type Cell } from '../paint/model.js';
import { takeCells } from '../paint/lay.js';
import { inkOf } from '../theme.js';
import { shortOf } from '../../providers/models.js';
import { choicesOf, keysInRows, rowOn, rowsOf, type FormRow, type NewPick } from '../new-form.js';
import { chip, INDENT } from './dialog.js';

/** A choice as the row shows it: '' is the CLI's own, which passes no flag. */
const OWN = 'default';
const OPEN = '‹';
const SHUT = '›';
const MORE = '…';
const BETWEEN = '·';
/** A cell of air and the `‹` before its first chip: two cells after the label. */
const MARKS = 2;
/** The labels, padded to the longest and a cell of air, so the chips of every row start in one column. */
const LEFT = INDENT + 'effort'.length + 1;

/** One drawn row: the choices on it, each with the columns it covers, and whether more lie either side. */
type Line = { readonly row: FormRow; readonly chips: readonly { readonly index: number; readonly name: string; readonly from: number; readonly to: number }[]; readonly before: boolean; readonly after: boolean };

/** A model's name on its chip: the CLI's own, or its short name, as the picker says it (`models.ts`). */
const nameOf = (model: string): string => (model === '' ? OWN : shortOf(model));

/** Where each chip of a row would sit, from `start` — past a `…` where some lie before it — and how many fit before
 *  `room`, which keeps two cells for a `…` and the `›`. */
const laidFrom = (names: readonly string[], start: number, room: number): Line['chips'] => {
  const chips: Line['chips'][number][] = [];
  let at = LEFT + MARKS + (start > 0 ? MORE.length : 0);
  for (let index = start; index < names.length; index += 1) {
    const name = names[index] ?? '';
    const wide = widthOf(` ${name} `);
    const from = chips.length === 0 ? at : at + BETWEEN.length;
    if (from + wide > room - MARKS) break;
    chips.push({ index, name, from, to: from + wide });
    at = from + wide;
  }
  return chips;
};

/** A row's choices on one line: from the first, or — where the chosen one would fall off the right — from the first
 *  start that shows it. */
const lineOf = (row: FormRow, names: readonly string[], chosen: number, room: number): Line => {
  let start = 0;
  let chips = laidFrom(names, start, room);
  while (start < chosen && !chips.some((ch) => ch.index === chosen)) chips = laidFrom(names, (start += 1), room);
  return { row, chips, before: start > 0, after: (chips.at(-1)?.index ?? names.length) < names.length - 1 };
};

/** The names each of the room's rows offers, and which one is chosen. */
const namesOf = (pick: NewPick, row: FormRow): { readonly names: readonly string[]; readonly chosen: number } => {
  const { models, efforts } = choicesOf(pick);
  if (row === 'cli') return { names: pick.offers.map((o) => o.name ?? o.id), chosen: Math.max(0, pick.offers.findIndex((o) => o.id === pick.on)) };
  if (row === 'model') return { names: models.map(nameOf), chosen: pick.model };
  return { names: efforts.map((e) => (e === '' ? OWN : e)), chosen: pick.effort };
};

const linesOf = (pick: NewPick, room: number): readonly Line[] =>
  rowsOf(pick).map((row) => {
    const { names, chosen } = namesOf(pick, row);
    return lineOf(row, names, chosen, room);
  });

/** Where the effort row has only the CLI's own, why — short, after its one chip. */
const effortNote = (pick: NewPick): string => (pick.model === 0 ? 'set by the CLI · pick a model to choose' : 'this model has none to choose');

/** A row's label, with a cell of air after it: the accent where the arrows are, quiet elsewhere. */
const label = (row: FormRow, o: { readonly on: boolean }): Cell => c(o.on ? inkOf('accent') : inkOf('overlay1'), `${' '.repeat(INDENT)}${row}`.padEnd(LEFT + 1));

/** The `‹` and `›` round a row's choices are the keys that walk it: lit, bold in the accent, on the row the arrows are
 *  on — the one ←→ change — and quiet on the others. */
const ends = (text: string, o: { readonly on: boolean }): Cell => (o.on ? bold(c(inkOf('accent'), text)) : c(inkOf('overlay0'), text));

const drawn = (pick: NewPick, line: Line, room: number): readonly Cell[] => {
  const on = keysInRows(pick) && rowOn(pick) === line.row;
  const chosen = namesOf(pick, line.row).chosen;
  const quiet = (text: string): Cell => c(inkOf('overlay0'), text);
  const end = (line.chips.at(-1)?.to ?? LEFT) + (line.after ? MORE.length : 0) + SHUT.length;
  const note = line.row === 'effort' && line.chips.length === 1 ? [quiet(takeCells(` ${effortNote(pick)}`, Math.max(0, room - end)))] : [];
  return [
    label(line.row, { on }),
    ends(line.before ? `${OPEN}${MORE}` : OPEN, { on }),
    ...line.chips.flatMap((ch, i) => [...(i === 0 ? [] : [quiet(BETWEEN)]), chip(ch.name, { open: ch.index === chosen })]),
    ends(line.after ? `${MORE}${SHUT}` : SHUT, { on }),
    ...note,
  ];
};

/** The rows the form draws, top to bottom; the pick each stands for is its place in the layout. */
export const pickRows = (pick: NewPick, room: number): readonly (readonly Cell[])[] => linesOf(pick, room).map((line) => drawn(pick, line, room));

/** The pick a press on a row of `pickRows` makes: that row gets the keys, and the choice under the column is chosen —
 *  a new CLI starting on its own model, a model on its own effort — or null off every choice. */
export const pickAt = (pick: NewPick, row: number, column: number, room: number): NewPick | null => {
  const line = linesOf(pick, room)[row];
  const hit = line?.chips.find((ch) => column >= ch.from && column < ch.to);
  if (line === undefined || hit === undefined) return null;
  if (line.row === 'cli') return { ...pick, on: pick.offers[hit.index]?.id ?? pick.on, model: 0, effort: 0, row: 'cli', inRows: true };
  return line.row === 'model' ? { ...pick, model: hit.index, effort: 0, row: 'model', inRows: true } : { ...pick, effort: hit.index, row: 'effort', inRows: true };
};
