// E148 — Firefox (2026-09-24, "any browser"): Briefy's add-on in a throwaway Firefox pairs by itself, reads, runs a
// six-act goal and photographs its own tab behind the one in front. Gated on the real add-on over WebDriver BiDi;
// the planner and the validator are scripts, the daemon's part real.
import { serveApp } from '../app-fixture.js';
import { E98_APP } from '../e98/pages.js';
import { E146_ROUTES } from '../e146/pages.js';
import { firefoxBinary, onFirefox } from '../firefox-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { e148Cases } from './cases.js';

const CASE_COUNT = 4;

await runEval<Checks>({
  id: 'e148',
  casesPath: 'src/evals/sets/e148.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: the Firefox add-on pairs from the key · reads the posts under display: contents · runs the six acts · photographs its own tab behind the one in front',
  run: () => (firefoxBinary() === null ? Promise.resolve([]) : onFirefox('e148', () => serveApp({ ...E98_APP, routes: { ...E98_APP.routes, ...E146_ROUTES } }), e148Cases)),
});
