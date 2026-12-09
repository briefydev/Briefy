// E122 — shadow DOM in the mirror (T39): the mirror walked the light DOM, so a field inside a web component with
// a shadow root — a Lit form, a Shoelace button, a design system's `<x-field>` — had no ref, no name and no
// words, and a goal that had to type into one stopped with "nothing called …". Now the walk is the page as
// rendered (`extension/content-tree.ts`): open shadow roots and their slots in composed order, a path across a
// host as `x-form::shadow`, a cover read down through the roots, the page's words with the roots' among them; a
// closed root stays the host's line alone. The runner finds a ref through the roots and presses and types as
// before — the events are composed — and a text expected inside a root is found.
//
// Gated on both backends (T11): the real extension in a throwaway Chrome, paired the way a person pairs it, and
// the daemon's own Chrome with no extension at all. The planner and the validator are scripts; what the mirror,
// the runner and the driver do with them is what is gated. E98's own cases are E98's and E104's, run beside this.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e122Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 4;

await runEval<Checks>({
  id: 'e122',
  casesPath: 'src/evals/sets/e122.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a field two open shadow roots down is listed named, its path crosses each host as ::shadow, a slot names by the words put in it, a closed root is the host\'s line alone · the words and the runner reach through the roots · a goal fills and saves on one planner turn, and its kept flow runs again by words at no turn — on both backends',
  run: async () => [...(await onStand('e122', serveFixture, e122Cases)), ...(await onOwnChrome('e122', serveFixture, e122Cases))],
});
