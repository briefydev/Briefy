// E116 — the look ahead folded into the plan turn (T48): before a press that cannot be taken back the driver paid
// a second model call — what happens, and does it serve the goal — on every write goal. The planner already knows
// which of its steps cannot be taken back, so it says the outcome in the plan's own answer: a `click`, `tap` or
// `key` carries `outcome`, one sentence. Where the dial asks it is the card's text — no look ahead paid,
// `cost.turns` = planner + validator. On full-auto off this machine the look ahead is paid all the same (security
// pass 2026-09-25): the turn that wrote the outcome read the page's words, which may be steering it. The flow keeps
// the outcome with the step; a plan that carries none pays the look ahead as before.
//
// Gated on both backends (T11): the real extension in a throwaway Chrome, paired the way a person pairs it, and
// the daemon's own Chrome with no extension at all — each launched with a resolver rule that puts the fixture
// under a host of its own, since on loopback nothing is irreversible (T51). The planner and the validator are
// scripts; what the driver does with them is what is gated.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e116Cases } from './cases.js';
import { RESOLVER, serveFixture } from './pages.js';

const CASE_COUNT = 6;

await runEval<Checks>({
  id: 'e116',
  casesPath: 'src/evals/sets/e116.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a Delete whose outcome the plan carries is the card text with no look ahead where the dial asks, refused it stops with the outcome · full-auto pays the look ahead all the same and no card · the kept flow keeps the outcome and its second run pays the look ahead alone · a plan with no outcome pays the look ahead as before — on both backends',
  run: async () => [...(await onStand('e116', serveFixture, e116Cases, { args: RESOLVER })), ...(await onOwnChrome('e116', serveFixture, e116Cases, { args: RESOLVER }))],
});
