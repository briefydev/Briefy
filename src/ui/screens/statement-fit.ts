// A statement fitted to the rows it has: a card, a notice, a decision. Its question and its options never go; what gives
// way does so in `card-fit.ts`'s order, by what each part declares itself to be: the air, then the legend, then each fact
// folded to its first row, plain ones before warnings, and last the question and each option to one row. A folded part
// says what it holds back and the key that opens it. Opened (`ctrl+o`), nothing folds. Either way, where the statement
// is still taller than the room, its question stands again over its options, so the keys are never on screen without it.
import { c, row, type Cell, type Role, type Row } from '../paint/model.js';
import { wrapRuns } from './wrap.js';

/** One part of a statement: its rows whole, and the same part on one row. */
export type Part = { readonly role: Role; readonly rows: readonly Row[]; readonly folded: Row };

/** `+3 ▸ ctrl+o`: the rows a fold holds back, and the key that opens every fold. */
const mark = (hidden: number): readonly Cell[] => [c('t4', ` +${String(hidden)} ▸ `), c('t3', 'ctrl+o')];
const MARK = ' +99 ▸ ctrl+o'.length;

/** A part from its words: wrapped to `room` behind `lead`, and on one row, its mark beside what fits of it. */
export const partOf = (role: Role, runs: readonly Cell[], o: { readonly room: number; readonly lead: readonly Cell[] }): Part => {
  const rows = wrapRuns(runs, o.room).map((cells) => ({ ...row('base', [...o.lead, ...cells]), role }));
  const first = wrapRuns(runs, Math.max(1, o.room - MARK))[0] ?? [];
  return { role, rows, folded: rows.length <= 1 ? rows[0] ?? row('base', []) : { ...row('base', [...o.lead, ...first, ...mark(rows.length - 1)]), role } };
};

const height = (parts: readonly Part[]): number => parts.reduce((n, p) => n + p.rows.length, 0);
/** What gives way, step by step: the roles of each step go, or fold to one row. */
const STEPS: readonly (readonly Role[])[] = [['air'], ['legend'], ['plain'], ['warns'], ['ask', 'keys']];
const GOES: ReadonlySet<Role> = new Set(['air', 'legend']);

/** `rows` with the question said again directly over the options: where the statement is taller than the room, the keys
 *  are the rows the bottom-anchored room keeps, and the question must stand with them. */
const askedOver = (rows: readonly Row[], parts: readonly Part[]): readonly Row[] => {
  const at = parts.findIndex((p) => p.role === 'keys');
  if (at < 0) return rows;
  const keys = parts.slice(at);
  return [...rows.slice(0, rows.length - height(keys)), ...parts.filter((p) => p.role === 'ask').flatMap((p) => p.rows), ...keys.flatMap((p) => p.rows)];
};

/** The rows of `whole` where they fit `room`, else `parts` given up step by step until they do; past the last step the
 *  question stands again over the options, and the room scrolls as it always has. No room known: `whole`. */
export const fitParts = (whole: readonly Row[], parts: readonly Part[], o: { readonly room: number | undefined; readonly open: boolean }): readonly Row[] => {
  if (o.room === undefined || whole.length <= o.room) return whole;
  if (o.open) return askedOver(whole, parts);
  const room = o.room;
  const laid = STEPS.reduce((was, roles) => (height(was) <= room ? was : was.flatMap((p) => (!roles.includes(p.role) ? [p] : GOES.has(p.role) ? [] : [{ ...p, rows: [p.folded] }]))), parts);
  return height(laid) <= room ? laid.flatMap((p) => p.rows) : askedOver(laid.flatMap((p) => p.rows), laid);
};
