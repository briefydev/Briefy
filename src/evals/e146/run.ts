// E146 — the LinkedIn faults (2026-09-24): words under `display: contents` are read, a tab of Briefy's nobody can
// see is woken to be read and let go after, and a goal with no URL goes on where its caller's tab was left and
// says the URL it ended on. Gated on the real extension in a throwaway Chrome against a fixture the eval serves.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { e146Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 3;

await runEval<Checks>({
  id: 'e146',
  casesPath: 'src/evals/sets/e146.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: both posts under display: contents read · a hidden tab of Briefy\'s reads the list that draws on view, and is detached after · a goal with no URL runs on the page its caller was left on and says that URL',
  run: () => onStand('e146', serveFixture, e146Cases),
});
