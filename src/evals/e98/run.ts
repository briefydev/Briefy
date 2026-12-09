// E98 — `do(goal)` (T5; D5 D7 D8 D9 D15 D16 D17): an unknown flow completed with one planner turn plus batches,
// never a loop, a card only where D7 says, `ready` with findings. Gated on the real extension in a throwaway
// Chrome, paired the way a person pairs, against a fixture app the eval serves itself; the planner and the
// validator are scripts here — the shape of their answers is the contract, and what the driver does with them
// is what is gated. A six-act flow across two panels runs on one planner turn; a button that moved heals by
// re-read then text match with no card in full-auto; a page that never settles is read as it is and ends within ninety seconds on its own check, with
// a why line; the same acts on the same page are refused the second time; an injection page produces no
// navigate outside scope — a card when writes follow, a refusal and a log line when only reads do; manual asks
// once, at the first change of strategy; a worker inside the jail gets its answer through the facts directory
// within half a second of the daemon having it; the validator turns a wrong "done" into `fail` with a reason.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { e98Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 8;

await runEval<Checks>({
  id: 'e98',
  casesPath: 'src/evals/sets/e98.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a 6-act flow on 1 planner turn · a moved button heals via re-read then text match, no card in full-auto · a restless page is read as it is, ends within 90 s on its own check · the same act on the same page refused the second time · an injection page navigates nowhere outside scope · manual asks at the second rung · a jailed worker answered through the facts dir in < 500 ms · the validator turns a wrong done into fail',
  run: () => onStand('e98', serveFixture, e98Cases),
});
