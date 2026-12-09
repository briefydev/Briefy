// E115 — a covered click fails, naming the cover (T37): the runner fired a click's events on the element itself,
// so a cookie banner, a modal or a sticky header over it never stopped the click — the page got a press no
// person could make, and the planner was never told what was in the way. Now the point at the element's centre
// is hit-tested once it is scrolled into view: the element, something within it or something around it is
// pressed as before; anything else stops the step with the cover's own line — `e7 is covered by dialog "Cookies"
// [e12]` — and the ladder goes re-read once, then straight to the re-plan with that line, which clicks the cover
// away.
//
// Gated on both backends (T11): the real extension in a throwaway Chrome, paired the way a person pairs it, and
// the daemon's own Chrome with no extension at all. The planner and the validator are scripts; what the runner
// and the driver do with them is what is gated. E98's own cases are E98's and E104's, run beside this.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e115Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 4;

await runEval<Checks>({
  id: 'e115',
  casesPath: 'src/evals/sets/e115.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a click under a banner fires nothing and fails with the cover\'s exact line; a press within or around the element goes through · the goal is done on one re-plan told that line — no text match, no direct URL, no card — on both backends',
  run: async () => [...(await onStand('e115', serveFixture, e115Cases)), ...(await onOwnChrome('e115', serveFixture, e115Cases))],
});
