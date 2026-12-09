// E116's cases (T48), on whichever backend the stand puts under them: the extension in a throwaway Chrome, or
// the daemon's own Chrome with no extension at all (T11). What is gated: where the dial asks, a Delete whose
// outcome the plan carries pays no look ahead — the outcome is the card's text, and a refusal stops the goal with
// it; on full-auto, off this machine, the look ahead is paid all the same (security pass 2026-09-25: the turn that
// wrote the outcome read the page's words) and its word decides; the flow keeps the outcome with the step and its
// second run pays the look ahead alone, the press read by its words; a plan with no outcome — a planner from
// before T48 — pays the look ahead as before.
import { createFlows } from '../../drive/flows.js';
import type { Fixture } from '../app-fixture.js';
import { countsOf } from '../e98/cases.js';
import type { Chrome } from '../browser-fixture.js';
import { goalRig, type Eyes, type Script } from '../browser-stand.js';
import { all, asOutcome, held, refIn, type Checks } from '../kit.js';
import { under } from './pages.js';

type Case = Checks & { readonly ok: boolean };

/** The look ahead's alone, or the planner's alone; the planner's and the look ahead's — the plan's closing check held on the screen it ended on, so no validator's turn (browser speed, 2026-10-05). */
const ONE_TURN = 1;
const TWO_TURNS = 2;
/** The plan's prompt, then the look ahead's. */
const TWO_PROMPTS = 2;
const WIPE = /button "Delete all" \[(e\d+)\]/u;
const OUTCOME = 'every item on the list is deleted for good';
const GOAL = 'delete every item on the list';
const LOOK_AHEAD = 'Before a step';

const steps = (p: string, outcome: string | null): readonly unknown[] => [{ step: 'click', ref: refIn(p, WIPE), ...(outcome === null ? {} : { outcome }) }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'Gone' }];
/** The planner by script, the Delete with `outcome` or none — and, asked to look ahead, the answer the door gives. */
const flowWith = (outcome: string | null): Script => (p) => (p.startsWith(LOOK_AHEAD) ? { outcome: OUTCOME, serves: true } : { steps: steps(p, outcome) });
/** The Delete with its outcome, as the rules ask since T48. */
const wipeFlow = flowWith(OUTCOME);
/** A planner from before T48: the same plan with no outcome. */
const bareFlow = flowWith(null);

/** The first step of every program the rig sent, with its keys in one order, so two are compared as one string. */
const pressed = (r: ReturnType<typeof goalRig>): string => JSON.stringify(r.calls.flatMap((c) => (c.type === 'run' ? c.steps.slice(0, 1) : [])).map((x) => Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))));
const one = (step: Readonly<Record<string, string>>): string => JSON.stringify([Object.fromEntries(Object.entries(step).sort(([a], [b]) => a.localeCompare(b)))]);

/** Full-auto, off this machine: the look ahead is paid after the plan and its word decides — no card — and the
 *  wire carried the outcome; kept, the second run pays the look ahead alone and presses the same way. */
const trusted = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const flows = createFlows();
  const r = goalRig(s, { plan: wipeFlow, flows });
  const done = asOutcome(await r.goals.do(GOAL, `${under(f).origin}/wipe`));
  const first = await countsOf(chrome, under(f), '/wipe');
  const ref = refIn(r.planned[0] ?? '', WIPE);
  const again = goalRig(s, { plan: wipeFlow, flows });
  const known = asOutcome(await again.goals.do(GOAL, `${under(f).origin}/wipe`));
  const second = await countsOf(chrome, under(f), '/wipe');
  return held([
    [`done with the look ahead paid after the plan: ${done.line}`, all([done.done, r.planned.length === TWO_PROMPTS, r.planned[1]?.startsWith(LOOK_AHEAD) === true, done.cost.turns === TWO_TURNS, done.findings.every((x) => x.ok)])],
    [`no card in full-auto (${String(r.cards.length)}), the press ran once (${String(first.clicks)})`, all([r.cards.length === 0, first.clicks === 1])],
    [`the wire carried the outcome with the step`, pressed(r) === one({ step: 'click', ref, outcome: OUTCOME })],
    [`kept with the outcome, the second run pays the look ahead alone: ${known.line}`, all([known.done, known.cost.turns === ONE_TURN, again.planned.length === 1, again.planned[0]?.startsWith(LOOK_AHEAD) === true, again.cards.length === 0, second.clicks === 1])],
    [`…and presses by the step's words, the outcome still on it`, pressed(again) === one({ step: 'click', role: 'button', name: 'Delete all', outcome: OUTCOME })],
  ]);
};

/** Where the dial asks: the card, with the planner's outcome as its text and the origin on it, at no turn —
 *  allowed, the press runs; refused, the goal stops with the outcome and nothing was pressed. */
const asked = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const origin = under(f).origin;
  const yes = goalRig(s, { plan: wipeFlow, profile: 'manual' });
  const done = asOutcome(await yes.goals.do(GOAL, `${origin}/wipe`));
  const ref = refIn(yes.planned[0] ?? '', WIPE);
  const afterYes = await countsOf(chrome, under(f), '/wipe');
  const no = goalRig(s, { plan: wipeFlow, profile: 'auto-edits', card: () => false });
  const stopped = asOutcome(await no.goals.do(GOAL, `${origin}/wipe`));
  const afterNo = await countsOf(chrome, under(f), '/wipe');
  return held([
    [`manual: the card says the planner's outcome — ${yes.cards[0]?.what ?? 'no card'}`, all([yes.cards.length === 1, yes.cards[0]?.what === `browser: click ${ref} on button "Delete all" [${ref}] at ${origin} — ${OUTCOME}`, yes.cards[0]?.reversible === false])],
    [`allowed, done with one turn fewer: ${done.line}`, all([done.done, done.cost.turns === ONE_TURN, yes.planned.length === 1, afterYes.clicks === 1])],
    [`auto-edits, refused: stopped with the outcome, nothing pressed — ${stopped.why}`, all([!stopped.done, stopped.why.startsWith(`you refused click ${refIn(no.planned[0] ?? '', WIPE)}: ${OUTCOME}`), no.cards.length === 1, no.planned.length === 1, afterNo.clicks === 0])],
  ]);
};

/** A plan that carries no outcome pays the look ahead as before: the second prompt is the look ahead's, its
 *  word decides, and the cost says two turns. */
const bare = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const r = goalRig(s, { plan: bareFlow });
  const done = asOutcome(await r.goals.do(GOAL, `${under(f).origin}/wipe`));
  const counts = await countsOf(chrome, under(f), '/wipe');
  return held([
    [`the look ahead was paid, once, after the plan (${String(r.planned.length)} prompts)`, all([r.planned.length === TWO_PROMPTS, r.planned[1]?.startsWith(LOOK_AHEAD) === true, r.planned[1]?.includes('On: button "Delete all"') === true])],
    [`done on its word, two turns, no card: ${done.line}`, all([done.done, done.cost.turns === TWO_TURNS, r.cards.length === 0, counts.clicks === 1])],
  ]);
};

/** The three cases, on the stand given. */
export const e116Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e116-trusted', () => trusted(s, chrome, f)],
  ['e116-asked', () => asked(s, chrome, f)],
  ['e116-bare', () => bare(s, chrome, f)],
];
