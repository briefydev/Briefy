// The usage card's workers page: each worker running now, its model, how full its context is and what its task has cost.
import { bold, c, p, type Cell } from '../paint/model.js';
import { cellsWide, clipWords } from '../paint/lay.js';
import { moneyOf } from '../paint/units.js';
import { levelOf, sharePercent, workerFill } from '../usage.js';
import { workerPayment } from '../usage-readings.js';
import { taskSpend, type Tree, type WorkerNode } from '../tree.js';
import { titleOf } from '../work-title.js';
import type { FrameInput } from './frame.js';
import { barOf, inkOf, NOT_REPORTED, runningWorkers, workerName } from './usage-now.js';
import { WHOLE } from '../../core/meter.js';

type Rows = readonly (readonly Cell[])[];

const BAR = 8;
const PERCENT = 5;
const GAP = 2;
/** The fewest cells a worker's name keeps on the row of its readings; with less, the name has a row of its own. */
const LEAST_NAME = 14;
const MOST_MODEL = 18;

/** What its task has cost: billed money, or why there is none to say. */
const costOf = (tree: Tree, w: WorkerNode): Cell => {
  const money = moneyOf(taskSpend(tree, w.taskId));
  if (money !== '') return c('t2', money);
  const payment = workerPayment(w);
  if (payment === 'local') return c('t3', 'no charge');
  return c('t3', payment === 'plan' ? 'on your plan' : NOT_REPORTED);
};

const contextOf = (w: WorkerNode): readonly Cell[] => {
  const fill = workerFill(w);
  if (fill.share === null) return [c('t3', fill.used === '' ? NOT_REPORTED : `${fill.used} tokens`)];
  const used = fill.share * WHOLE;
  return [...barOf(used, BAR), bold(c(inkOf(levelOf(used)), sharePercent(used).padStart(PERCENT)))];
};

type Line = { readonly name: string; readonly model: string; readonly context: readonly Cell[]; readonly cost: Cell };
const widest = (lines: readonly Line[], of: (l: Line) => readonly Cell[]): number => Math.max(0, ...lines.map((l) => cellsWide(of(l))));
const padded = (cells: readonly Cell[], to: number): readonly Cell[] => [...cells, p(' '.repeat(Math.max(0, to - cellsWide(cells))))];

export const workersRows = (f: FrameInput, width: number): Rows => {
  const tree = f.live.tree, titles = { tasks: tree.tasks, goals: f.conversation.screen.names };
  const lines = runningWorkers(f).map((w): Line => ({ name: titleOf(w.taskId, titles) || `#${w.taskId}`, model: clipWords(workerName(w), MOST_MODEL), context: contextOf(w), cost: costOf(tree, w) }));
  const heading = bold(c('t1', 'Workers'));
  if (lines.length === 0) return [[heading], [c('t3', 'No workers running')]];
  const model = widest(lines, (l) => [p(l.model)]) + GAP, context = widest(lines, (l) => l.context) + GAP, cost = widest(lines, (l) => [l.cost]);
  const name = width - model - context - cost;
  const measured = (l: Line): readonly Cell[] => [...padded(l.context, context), p(' '.repeat(cost - cellsWide([l.cost]))), l.cost];
  const modelled = (l: Line): readonly Cell[] => [...padded([c('t3', l.model)], model), ...measured(l)];
  const rowsOf = (l: Line): Rows => {
    if (name >= LEAST_NAME) return [[...padded([c('t2', clipWords(l.name, name - GAP))], name), ...modelled(l)]];
    const own = [c('t2', clipWords(l.name, width))];
    return name >= 0 ? [own, modelled(l)] : [own, [c('t3', l.model)], measured(l)];
  };
  return [[heading], ...lines.flatMap(rowsOf)];
};
