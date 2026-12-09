// E117 — a changed element is never pressed (T46): the runner resolved a ref to its element and acted, however
// the page had re-rendered since the snapshot — a Save that had become "Saving…", a row whose neighbours had
// been re-rendered into it — so a batch pressed what was there now, blind. Now every listed element carries a
// guard — its role, name, state, href and the words of its row, form or dialog — kept in the page per snapshot,
// and a click, a select or a type on a ref reads it again first: a field that moved stops the batch with its
// name, `e7 changed since it was read: name "Save" → "Save changes"`, and nothing is pressed. The ladder reads
// the page again on that word alone and tries the step once more; then climbs as for any failed step.
//
// Gated on both backends (T11): the real extension in a throwaway Chrome, paired the way a person pairs it, and
// the daemon's own Chrome with no extension at all. The planner and the validator are scripts; what the runner
// and the driver do with them is what is gated. E98's own cases are E98's and E104's, run beside this.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e117Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 4;

await runEval<Checks>({
  id: 'e117',
  casesPath: 'src/evals/sets/e117.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: an act on a ref whose label or row moved since the snapshot fires nothing and fails naming the field · a step by its words is not guarded · read again, the same step goes · the goal is done on one planner turn by re-read alone — no text match, no direct URL, no card — on both backends',
  run: async () => [...(await onStand('e117', serveFixture, e117Cases)), ...(await onOwnChrome('e117', serveFixture, e117Cases))],
});
