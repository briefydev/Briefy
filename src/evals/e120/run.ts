// E120 — `hover` (T41): menus and tooltips that open on hover had no step, so the planner clicked the menu
// title — which on many sites navigates instead of opening. One verb: `hover {ref}` — the pointer over an
// element, by script (over, enter, move at its centre); a page that ignores a script's pointer gets the real
// one through the same door as a real press (T6 row 3: the browser's own `mouseMoved`, once, the origin
// remembered), and the program goes on from the wait after it. The wait for what opens is the planner's.
//
// Gated on both backends (T11): the real extension in a throwaway Chrome, paired the way a person pairs it, and
// the daemon's own Chrome with no extension at all. The planner and the validator are scripts; what the runner
// and the driver do with them is what is gated. E98's own cases are E98's and E104's, run beside this.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e120Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 4;

await runEval<Checks>({
  id: 'e120',
  casesPath: 'src/evals/sets/e120.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a submenu that opens on hover is reached in one plan — the title hovered, never clicked, nothing navigated, no real press paid — and the kept flow hovers by the title\'s words next run; a menu that opens on :hover alone gets the pointer for real, once, and the goal is done on the same plan — on both backends',
  run: async () => [...(await onStand('e120', serveFixture, e120Cases)), ...(await onOwnChrome('e120', serveFixture, e120Cases))],
});
