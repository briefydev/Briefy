// User flow: sign-in — a site's login given through `/login` and filled on the wire, never seen by the planner.
// E126 — a credential the planner never sees (T43): a site's login kept sealed through `/login`, filled on the wire
// by the daemon, the flow kept with the word and never the value. Gated on both stands — the extension in a
// throwaway Chrome and the daemon's own Chrome — against a sign-in page the eval serves itself.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e126Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 2;

await runEval<Checks>({
  id: 'e126',
  casesPath: 'src/evals/sets/e126.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: after /login the goal signs in with zero cards, the ask answered by the daemon · the kept flow replays with no planner turn · forgotten, the ask reaches the person · the value is in no log line, no plan, no flow, no store row in clear · on both stands',
  run: async () => [...(await onStand('e126', serveFixture, e126Cases)), ...(await onOwnChrome('e126', serveFixture, e126Cases))],
});
