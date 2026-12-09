// E123 — native dialogs (T40): `alert`, `confirm`, `prompt` and "leave this page?" froze the tab — the runner
// sat behind the box until the call timed out at `CALL_TIMEOUT_MS`, and the goal said nothing useful. Now the
// browser hears its own boxes (the debugger the extension attaches, the own Chrome's session) and answers each
// as the plan's `dialog` step says — right after the click that opens it — or by default: an alert and a
// leave-page box accepted, a confirm and a prompt dismissed; every box is two facts the validator reads; the
// act that opened one ends its batch; a tab nobody was attached to hear fails the run on its own clock, is
// reloaded and remembered, so the next program on that site is heard from its first step.
//
// Gated on both backends (T11): the real extension in a throwaway Chrome, paired the way a person pairs it, and
// the daemon's own Chrome with no extension at all. The planner and the validator are scripts; what the
// backends, the runner and the driver do with them is what is gated. E98's own cases are E98's and E104's.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e123Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 6;

await runEval<Checks>({
  id: 'e123',
  casesPath: 'src/evals/sets/e123.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a confirm accepted by the step and a prompt given its text, an alert accepted and a confirm dismissed by default, "leave this page?" dismissed by the step and accepted without one — each two facts, the act that opened it ending the batch, no call on the wire\'s clock · a tab nobody heard fails on the run\'s own clock, answers right after, and the site is heard from the next program · a goal with the step done on one planner turn, kept with it, run again at no turn; one without it not done, the fact before the validator — on both backends',
  run: async () => [...(await onStand('e123', serveFixture, e123Cases)), ...(await onOwnChrome('e123', serveFixture, e123Cases))],
});
