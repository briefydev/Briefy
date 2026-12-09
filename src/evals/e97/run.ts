// E97 — the page as data (T4, D2, D4): the daemon reads any page in the paired Chrome as refs and facts, and the
// front's `browser.read(url)` answers one line or one table. Gated on the real extension in a throwaway Chrome,
// paired the way a person pairs, against a fixture app the eval serves itself — a form, a nav that swaps panels
// without a load, a modal, a virtual list, a docs page with its chrome, a page that is one table, a page with
// more buttons than a snapshot lists. A snapshot is at most three hundred refs and two thousand tokens and says
// `+N more`; the same element keeps its ref, so a nav click's diff is the click's change; a ref from before the
// route is `stale`, never a guess; `idle` comes within 700 ms of the last mutation and not while a request is
// in flight; the modal, the console, a failed request and a watched count are facts; the docs page reads as at
// most twelve lines with no chrome; the table page reads as its table.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { e97Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 4;

await runEval<Checks>({
  id: 'e97',
  casesPath: 'src/evals/sets/e97.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a snapshot ≤ 300 refs and ≤ 2000 tokens · a nav click diffs ≤ 20 lines, a ref from before the route is stale · idle within 700 ms of the last mutation · read(url) on a docs page ≤ 12 lines, no chrome',
  run: () => onStand('e97', serveFixture, e97Cases),
});
