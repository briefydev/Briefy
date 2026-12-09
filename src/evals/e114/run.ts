// E114 — settle by signal, never by silence (T45): after an act the runner waited for `IDLE_MS` of nothing, and
// the planner's rules put a wait after every act, so ten acts paid five seconds of silence before any model or
// any page load. Now a wait ends when two animation frames pass with nothing moved and nothing in flight, or
// `SETTLE_MS` of the same; a combobox typed into waits for its options by name; a navigate settles on the load,
// not on the quiet after it; `quiet` is the old rule, for the planner to ask by name. `IDLE_MS` is the ceiling.
//
// Gated on both backends (T11): the real extension in a throwaway Chrome, paired the way a person pairs it, and
// the daemon's own Chrome with no extension at all. The planner and the validator are scripts; what the runner
// and the daemon do with them is what is gated. E98's own cases — `/restless` still ending on its why line among
// them — are E98's and E104's, run beside this.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e114Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 8;

await runEval<Checks>({
  id: 'e114',
  casesPath: 'src/evals/sets/e114.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: E98\'s six-act flow done on one turn with its page time under the old floor (2 × IDLE_MS + the save), the clock on the line · a combobox\'s late options clicked with no wait written · idle returns before a timed second piece, quiet after it · a page read as settled on its load with a 3 s request in flight — on both backends',
  run: async () => [...(await onStand('e114', serveFixture, e114Cases)), ...(await onOwnChrome('e114', serveFixture, e114Cases))],
});
