// The usage card's page for this chat: what it has used since it started, a row for each model it was on.
import { OWN_CALLS as OWN } from '../../core/own-calls.js';
import type { ChatModelRow, ChatUsageResult } from '../../core/rpc.js';
import { bold, c, p, type Cell } from '../paint/model.js';
import { cellsWide, clipWords } from '../paint/lay.js';
import { ESTIMATE_NOTE, estimateSaid, kOf, someUsd } from '../paint/units.js';
import type { FrameInput } from './frame.js';
import { NOT_REPORTED } from './usage-now.js';
import { wrapRuns } from './wrap.js';

type Rows = readonly (readonly Cell[])[];

const HEADS = ['in', 'cached', 'out', 'cost'] as const;
const GAP = 2;
/** The fewest cells a name keeps on the row of its numbers, Briefy’s own whole; with less, it has a row of its own. */
const LEAST_NAME = OWN.length;

type Line = { readonly name: string; /** One for each of `HEADS`. */ readonly cells: readonly Cell[] };

const frontOf = (f: FrameInput, path: string) => f.fronts?.fronts.find((x) => x.id === path);
/** The chat's model by its row's short name; a sub-agent's, on the same path, by its own. */
const nameOf = (f: FrameInput, r: ChatModelRow): string => {
  const on = frontOf(f, r.path);
  return [on?.model === r.model ? on.short : undefined, r.model, r.path].find((name) => name !== undefined && name !== '') ?? '';
};

/** Plan work, from the row itself: today's sign-in does not say how past turns were paid, and one that booked money was billed. */
const onPlan = (f: FrameInput, r: ChatModelRow): boolean => frontOf(f, r.path)?.quota === 'plan' && r.costUsd === 0;

/** What plan work's tokens cost at API prices, marked as the estimate it is; null for no plan work. */
const estimateOf = (f: FrameInput, rows: readonly ChatModelRow[]): string | null => {
  const plan = rows.filter((r) => onPlan(f, r));
  if (plan.length === 0) return null;
  if (plan.some((r) => r.cached === null)) return NOT_REPORTED;
  const list = plan.reduce<number | null>((n, r) => (n === null || r.listUsd === null ? null : n + r.listUsd), 0);
  return list === 0 ? NOT_REPORTED : estimateSaid(list);
};

/** What a row's calls were billed, and beside it, never added, what its plan work is worth; or why there is no amount. */
const costOf = (f: FrameInput, rows: readonly ChatModelRow[]): Cell => {
  const billed = rows.reduce((n, r) => n + r.costUsd, 0), estimate = estimateOf(f, rows);
  if (billed > 0) return c('t2', [someUsd(billed), ...(estimate === null ? [] : [estimate])].join(' · '));
  if (estimate !== null) return c('t3', estimate);
  const faces = rows.map((r) => frontOf(f, r.path));
  if (faces.every((x) => x?.quota === 'local')) return c('t3', 'no charge');
  return c('t3', faces.some((x) => x?.quota === 'api' && !x.priced) ? 'not priced' : NOT_REPORTED);
};

const lineOf = (f: FrameInput, name: string, rows: readonly ChatModelRow[]): Line => {
  const sum = (of: (r: ChatModelRow) => number): number => rows.reduce((n, r) => n + of(r), 0);
  const sent = sum((r) => r.sent), output = sum((r) => r.output), cached = rows.some((r) => r.cached === null) ? null : sum((r) => r.cached ?? 0);
  const silent = sent + output + (cached ?? 0) === 0 && rows.some((r) => r.untold > 0);
  const said = (n: number | null): Cell => (silent || n === null ? c('t3', NOT_REPORTED) : c('t1', kOf(n)));
  return { name, cells: [said(sent), said(cached), said(output), costOf(f, rows)] };
};

const flush = (cell: Cell, to: number): readonly Cell[] => [p(' '.repeat(Math.max(0, to - cellsWide([cell])))), cell];

/** The numbers in columns; where a pane is too narrow for them, each on a row of its own beside its heading. */
const tableRows = (title: string, lines: readonly Line[], width: number): Rows => {
  const heads = HEADS.map((h) => c('t3', h));
  const wide = heads.map((h, i) => GAP + Math.max(cellsWide([h]), ...lines.map((l) => cellsWide([l.cells[i] ?? p('')]))));
  const name = width - wide.reduce((n, w) => n + w, 0), heading = bold(c('t1', title));
  const numbers = (cells: readonly Cell[]): readonly Cell[] => cells.flatMap((cell, i) => flush(cell, wide[i] ?? 0));
  const named = (cell: Cell, cells: readonly Cell[]): readonly Cell[] => [cell, p(' '.repeat(Math.max(0, name - cellsWide([cell])))), ...numbers(cells)];
  if (name >= LEAST_NAME) return [named(heading, heads), ...lines.map((l) => named(c('t2', clipWords(l.name, name)), l.cells))];
  if (name >= 0) return [[heading], [p(' '.repeat(name)), ...numbers(heads)], ...lines.flatMap((l): Rows => [[c('t2', clipWords(l.name, width))], [p(' '.repeat(name)), ...numbers(l.cells)]])];
  return [[heading], ...lines.flatMap((l): Rows => [[c('t2', clipWords(l.name, width))], ...heads.map((h, i) => [h, ...flush(l.cells[i] ?? p(''), width - cellsWide([h]))])])];
};

/** What the numbers leave out, each said only where it applies. */
const notesOf = (f: FrameInput, chat: ChatUsageResult): readonly string[] => {
  const { rows: read, newest } = chat, rows = read ?? [], untold = rows.reduce((n, r) => n + r.untold, 0);
  return [
    ...(newest === null ? [] : [`Only the newest ${newest.toLocaleString('en-US')} calls. Press a to count all.`]),
    ...(f.ui.usage?.all === true ? ['Every call is counted, up to when you pressed a. Press a again for the newest.'] : []),
    'Sub-agents count under the model that started them.',
    ...(rows.some((r) => onPlan(f, r)) ? [ESTIMATE_NOTE] : []),
    ...(untold === 0 ? [] : [`Calls that did not report all their tokens: ${String(untold)}.`]),
  ];
};

export const chatRows = (f: FrameInput, width: number): Rows => {
  const chat = f.extra.chat;
  const alone = (said: string): Rows => [[bold(c('t1', 'This chat'))], ...(said === '' ? [] : wrapRuns([c('t3', said)], width))];
  if (chat === undefined) return alone('');
  if (chat === null) return alone(NOT_REPORTED);
  if (chat.rows === null) return alone('Not counted: this folder has no git repository, so its calls are not kept apart from other such folders.');
  if (chat.rows.length === 0) return alone('Nothing used yet');
  const own = chat.rows.filter((r) => !r.mine);
  const lines = [...chat.rows.filter((r) => r.mine).map((r) => lineOf(f, nameOf(f, r), [r])), ...(own.length === 0 ? [] : [lineOf(f, OWN, own)])];
  return [...tableRows('This chat', lines, width), ...notesOf(f, chat).flatMap((note) => wrapRuns([c('t3', note)], width))];
};
