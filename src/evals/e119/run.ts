// E119 — a `choose` rung (T47): jev's whole loop is "pick one index from this table", answered in 178 ms. Here it
// is one rung of the ladder, between text match and direct URL: a stalled step whose element the words cannot
// find gets one small call on the cheapest door — the goal, the step, the tree as it stands — answering one ref
// or none. The ref is pressed with no re-plan turn; none climbs on; a stop names the rung. A button renamed
// entirely on its first press ("Save" → "Keep") is the case text match cannot mend.
//
// Gated on both backends (T11): the real extension in a throwaway Chrome, paired the way a person pairs it, and
// the daemon's own Chrome with no extension at all. The planner and the cheap door are scripts; what the driver
// does with them is what is gated. E98's own cases are E98's and E104's, run beside this.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e119Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 6;

await runEval<Checks>({
  id: 'e119',
  casesPath: 'src/evals/sets/e119.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a button renamed entirely on its first press is found by one choose call — the goal, the step, the tree — and pressed on one planner turn, the pick on the log · none climbs on to the re-plan and a stop names the rung · E98\'s moved button heals by re-read then text match, never by choose — on both backends',
  run: async () => [...(await onStand('e119', serveFixture, e119Cases)), ...(await onOwnChrome('e119', serveFixture, e119Cases))],
});
