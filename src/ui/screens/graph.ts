// G1 — the goal graph, terminal-native (§0e 13.8): tasks, the workers on them and their subagents as one tree of
// box-drawing lanes, each worker with its burn and spend — what the retired console drew as SVG and cut at the
// pane edge, drawn here in the columns the screens already use.
import { adapterSaid } from '../../core/on-key.js';
import { GLYPH } from '../../core/glyphs.js';
import { build } from '../paint/lay.js';
import { burn } from '../paint/meters.js';
import { c, owned, p, type Cell, type Ink, type Row, type Screen } from '../paint/model.js';
import type { WorkerNode } from '../tree.js';
import { modelOf } from '../worker-model.js';
import { groupOf, levelsOf, type LiveInput } from './live.js';
import { clock, clockRunning, kOf, spendOf } from '../paint/units.js';
import { keysFooter, rightAt, type Hint } from './parts.js';
import { GROUP_INK, type Group } from './tasks.js';

const INK = GROUP_INK;
const MARK: Readonly<Record<Group, string>> = { 'needs you': GLYPH.needsYou, working: GLYPH.working, queued: GLYPH.queued, ready: GLYPH.take, failed: GLYPH.failed, done: GLYPH.done };
/** A worker's own states in the same four hues (T17): a worker waiting on a card is a stuck one. */
const WORKER_STATE: Readonly<Record<WorkerNode['state'], Ink>> = { working: 'busy', waiting: 'fail', rotated: 't4', done: 'teal', failed: 'fail' };
const BRIEF = 36;
const LANE = 3;

const GRAPH_KEYS: readonly Hint[] = [
  { key: 'g', label: 'tasks' },
  { key: 'r', label: 'repos' },
  { key: 'esc', label: 'back' },
];

const workerCells = (w: WorkerNode): readonly Cell[] => [
  c(WORKER_STATE[w.state], w.state === 'working' ? GLYPH.working : w.state === 'failed' ? GLYPH.failed : GLYPH.done),
  p(' '),
  c('t2', w.model === '' ? adapterSaid(w.adapter) : `${adapterSaid(w.adapter)} · ${modelOf(w)}`),
  ...(w.burn.length === 0 ? [] : [p('  '), c('meter', burn(levelsOf(w.burn)))]),
];

const workerRight = (w: WorkerNode, i: LiveInput): readonly Cell[] => {
  const running = w.state === 'working' || w.state === 'waiting';
  if (running) clockRunning(i.now - w.startedAt, i.now);
  return [c('t2', kOf(w.tokens.input + w.tokens.output)), p('  '), c('t2', spendOf(w)), p('  '), c('t3', clock((running ? i.now : w.lastAt) - w.startedAt))];
};

const taskRows = (i: LiveInput, taskId: string, { last }: { readonly last: boolean }): readonly Row[] => {
  const task = i.tree.tasks[taskId];
  if (task === undefined) return [];
  const group = groupOf({ state: task.state, waiting: i.waiting.has(taskId) });
  const spine = last ? '└─' : '├─';
  const below = last ? '  ' : '│ ';
  const head = owned(build('base').put('plain', ' ').put('t4', spine).put('plain', ' ').put(INK[group], MARK[group]).put('plain', ' ').put('t1', `#${taskId}`).put('plain', ' ').put('t2', task.brief.split('\n')[0]?.slice(0, BRIEF) ?? '').row(), { kind: 'task', id: taskId });
  const workers = task.workers.flatMap((id) => (i.tree.workers[id] === undefined ? [] : [i.tree.workers[id]]));
  const lanes = workers.flatMap((w, n): Row[] => {
    const wSpine = n === workers.length - 1 ? '└─' : '├─';
    const wBelow = n === workers.length - 1 ? '  ' : '│ ';
    const b = build('base').put('plain', ' ').put('t4', below).pad(LANE).put('t4', wSpine).put('plain', ' ');
    for (const cell of workerCells(w)) b.put(cell.ink, cell.text);
    const subagents = Object.entries(w.subagents).map(([sub, tool]) => build('base').put('plain', ' ').put('t4', below).pad(LANE).put('t4', wBelow).pad(LANE).put('t4', '↳').put('plain', ' ').put('t3', tool).put('plain', ' ').put('t4', sub.slice(0, LANE + LANE)).row());
    return [rightAt(b, workerRight(w, i)), ...subagents];
  });
  return [head, ...lanes];
};

/** G1 from the live tree: the repo as the root, every task a branch, every worker a leaf with its instruments. */
export const graphScreen = (i: LiveInput, width: number): Screen => {
  const workers = Object.values(i.tree.workers).filter((w) => w.state === 'working' || w.state === 'waiting').length;
  return {
    id: 'G1',
    name: 'briefy — graph',
    rows: [
      rightAt(build('raise').put('plain', ' ').put('t1', 'graph').put('plain', '  ').put('t3', i.repo), [c('t3', `${String(i.tree.order.length)} tasks · ${String(workers)} working`)], 'raise', width),
      build('base').put('plain', ' ').put('bar', GLYPH.tool).put('plain', ' ').put('t1', 'briefy').put('plain', '  ').put('t3', i.repo).row(),
      ...i.tree.order.flatMap((id, n) => taskRows(i, id, { last: n === i.tree.order.length - 1 })),
      ...keysFooter(GRAPH_KEYS),
    ],
  };
};
