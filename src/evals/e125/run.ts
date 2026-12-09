// E125 — a tab per caller (T42): every read and every goal used to wait in one line for the one reader tab, so
// three workers testing three apps ran one after another and a slow site held up a read from the chat. Now each
// caller — the front, a task, a replay — gets a tab of its own in Briefy's window and a lane of its own; callers
// run side by side, `GOAL.tabs` at once, the next waits and the browser's word says so; a goal's tab is closed at
// its end. Gated on both stands: the extension in a throwaway Chrome, and the daemon's own Chrome. In the
// timing set: its numbers are a clock.
import { onStand } from '../browser-stand.js';
import { serveFixture } from '../e98/pages.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e125Cases } from './cases.js';

const CASE_COUNT = 2;

await runEval<Checks>({
  id: 'e125',
  casesPath: 'src/evals/sets/e125.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: two goals started together finish in about the slower one\'s time, not the sum (measured, both numbers on the line) · a fifth caller queues and the row says so · when done nobody waits and the tabs are shut · on both stands',
  run: async () => [...(await onStand('e125', serveFixture, e125Cases)), ...(await onOwnChrome('e125', serveFixture, e125Cases))],
});
