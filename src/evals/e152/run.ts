// E152 — the browser, faster than a first run (2026-09-24, "beat Jev in every area"): a line's page loaded while the
// model reads it; a site's routines — a goal of a kind done once answered from the site's own API with no tab, or one
// navigate to its address with the new words; and a site's search found in a throwaway browser. On the real extension.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { e152Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 4;

await runEval<Checks>({
  id: 'e152',
  casesPath: 'src/evals/sets/e152.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a page loaded ahead is read with one navigate · a second search of a kind is answered from the site\'s API with no tab and no planner turn · where the answers carry no words it is one navigate to the filled address · the shop\'s search is found in a throwaway browser',
  run: () => onStand('e152', serveFixture, e152Cases),
});
