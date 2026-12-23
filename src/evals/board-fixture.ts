// One board row, for the evals that need a board to boot a client on (R7). E36 wants a hundred of them under
// load; E77 wants a dozen so the sidebar's crew half overflows and the wheel has somewhere to go. The row is a
// wire shape with twenty-two fields and writing it out twice is the duplication R7 forbids — what each eval
// actually differs in is how many rows and what state they are in, which is what the arguments say.
import type { BoardRow } from '../core/rpc.js';
import type { Tree } from '../ui/tree.js';

/** Count existing task lookups without changing the identities the client's caches read. */
export const observedTasks = (tree: Tree, read: (taskId: string) => void): Tree['tasks'] =>
  new Proxy(tree.tasks, { get: (rows, key): unknown => {
    if (typeof key !== 'string') return undefined;
    const task = rows[key];
    if (task !== undefined) read(key);
    return task;
  } });

/** Observe task fields even after the reducer has copied the table around the unchanged nodes. */
export const observedTaskFields = (tree: Tree, read: (taskId: string) => void): Tree['tasks'] =>
  Object.fromEntries(Object.entries(tree.tasks).map(([id, task]) => [id, new Proxy(task, {
    get: (node, key, receiver): unknown => { read(id); return Reflect.get(node, key, receiver); },
  })]));

/** Count worker-table enumerations while leaving its worker nodes intact. */
export const observedWorkers = (tree: Tree): { readonly workers: Tree['workers']; readonly scans: () => number } => {
  let scans = 0;
  return {
    workers: new Proxy(tree.workers, { ownKeys: (rows) => { scans += 1; return Reflect.ownKeys(rows); } }),
    scans: () => scans,
  };
};

/** Two adapter ids so rows differ; the names themselves belong to the workers boundary (R18). */
const FIRST_ADAPTER = 'raw-openai';
const SECOND_ADAPTER = 'raw-ollama';
const CTX_STEP = 2000;

/** Known row facts shared by the tree's attach/live cases and the board's viewport count case. */
export const BOARD_FACTS = {
  change: { added: 212, removed: 40, files: 6 },
  review: { state: 'reviewed', blocking: 1, other: 2, confidence: 0.9, upTo: 'read-head' },
  plan: { done: 1, total: 4 },
} satisfies Pick<BoardRow, 'change' | 'review' | 'plan'>;

const WINDOW = 200_000;
export const boardRow = (i: number, state: 'running' | 'done'): BoardRow => ({
  id: String(i + 1),
  at: i,
  updatedAt: i,
  brief: `task ${String(i + 1)}: a line long enough to need wrapping in a narrow pane, like the ones people type`,
  mode: 'implement',
  state,
  workerId: `w${String(i)}`,
  adapter: state === 'running' ? FIRST_ADAPTER : SECOND_ADAPTER,
  model: null,
  contextTokens: i * CTX_STEP,
  meter: { limits: [], context: { used: i * CTX_STEP, window: WINDOW } },
  costUsd: 0,
  checks: '',
  lastAction: 'writing src/index.ts',
  checkpoint: null,
  rulesHash: 'a',
  cardHash: 'b',
  summary: 'did the piece it was given',
  worktree: '/w',
  branch: `briefy/task-${String(i + 1)}`,
  report: null,
  goalId: null,
  dependsOn: null,
  base: null,
  reviewOf: null,
  dismissedAt: 0,
  room: '',
  name: '',
});
