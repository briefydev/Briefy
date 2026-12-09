// E120's cases (T41), on whichever backend the stand puts under them: the extension in a throwaway Chrome, or
// the daemon's own Chrome with no extension at all (T11). What is gated: a `hover` step puts the pointer over
// the menu's title by script and the submenu a page's script opens on it is there for the next step — the
// title is never clicked, nothing navigates, no real press is paid, and the flow kept from it hovers by the
// title's words next run with no turn; a submenu that opens on `:hover` alone ignores a script's pointer, so
// the wait after the hover fails, the pointer is moved there for real — once, a move and no press — and the
// goal is done on the same plan.
import { all, asOutcome, held, refIn, type Checks } from '../kit.js';
import { attachTab, goalRig, outOf, type Eyes, type Script } from '../browser-stand.js';
import type { Chrome } from '../browser-fixture.js';
import type { Fixture } from '../app-fixture.js';
import { countsOf } from '../e98/cases.js';
import { createFlows } from '../../drive/flows.js';

const TITLE = /link "Products" \[(e\d+)\]/u;
/** The planner's turn: the plan's closing check held on the screen it ended on, so no validator's turn (browser speed, 2026-10-05). */
const ONE_TURN = 1;
type Case = Checks & { readonly ok: boolean };
const GOAL = 'open the Pricing page from the Products menu';
/** How long the wait for the submenu is given: a page that ignored the hover fails it, and the real one follows. */
const OPENS_MS = 1500;

/** The planner by script: the title hovered, the submenu waited for, Pricing picked by its words — it is not on
 *  the tree the plan was written on, since the submenu is closed there. */
const menuFlow: Script = (p) => ({ steps: [{ step: 'hover', ref: refIn(p, TITLE) }, { step: 'wait', signal: 'selector', value: '#sub a', timeoutMs: OPENS_MS }, { step: 'click', name: 'Pricing', role: 'link' }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'Pricing chosen' }] });

const realHovers = (r: ReturnType<typeof goalRig>): number => r.calls.filter((c) => c.type === 'press' && c.box !== undefined && c.hover === true).length;
/** Whether a wrong click on the title took the tab to the title's page. */
const left = async (chrome: Chrome, f: Fixture): Promise<boolean> => (await attachTab(chrome, `${f.origin}/menu/away`)) !== null;

/** A submenu the page's own script opens on hover: reached in one plan, by script, with no navigate and no real
 *  press; the flow kept from it runs next time by the title's words with no turn at all. */
const menu = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const flows = createFlows();
  const r = goalRig(s, { plan: menuFlow, flows });
  const done = asOutcome(await r.goals.do(GOAL, `${f.origin}/menu`));
  const first = { out: await outOf(chrome, f, '/menu'), counts: await countsOf(chrome, f, '/menu'), left: await left(chrome, f) };
  const again = goalRig(s, { plan: menuFlow, flows });
  const known = asOutcome(await again.goals.do(GOAL, `${f.origin}/menu`));
  const second = { out: await outOf(chrome, f, '/menu'), left: await left(chrome, f) };
  const hovered = again.calls.flatMap((c) => (c.type === 'run' ? c.steps.filter((x) => x.step === 'hover') : [])).map((x) => ('name' in x ? `${x.step} ${x.role ?? ''} "${x.name ?? ''}"` : x.step));
  return held([
    [`done on one planner turn: ${done.line}`, all([done.done, r.planned.length === 1, done.cost.turns === ONE_TURN, done.findings.every((x) => x.ok)])],
    [`Pricing picked, the title never clicked, nothing navigated: "${first.out}", ${String(first.counts.clicks)} click`, all([first.out === 'Pricing chosen', first.counts.clicks === 1, !first.left])],
    [`no real press paid (${String(realHovers(r))}), no card (${String(r.cards.length)})`, all([realHovers(r) === 0, r.cards.length === 0])],
    [`kept, the next run hovers by the title's words with no turn: ${known.line} · ${hovered.join(', ')}`, all([known.done, known.cost.turns === 0, again.planned.length === 0, second.out === 'Pricing chosen', !second.left, hovered.join(', ') === 'hover link "Products"'])],
  ]);
};

/** A submenu that opens on `:hover` alone: the script's pointer does nothing, the wait after it fails, the
 *  pointer is moved there for real — once, a move and no press — and the goal is done on the same plan. */
const real = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const r = goalRig(s, { plan: menuFlow });
  const done = asOutcome(await r.goals.do(GOAL, `${f.origin}/menu-css`));
  const out = await outOf(chrome, f, '/menu-css');
  const counts = await countsOf(chrome, f, '/menu-css');
  const presses = r.calls.filter((c) => c.type === 'press' && c.box !== undefined);
  return held([
    [`done on the same plan, no re-plan: ${done.line}`, all([done.done, r.planned.length === 1, done.cost.turns === ONE_TURN, done.findings.every((x) => x.ok)])],
    [`the pointer was moved there for real, once, and nothing was pressed for real (${String(presses.length)} asked)`, all([presses.length === 1, realHovers(r) === 1])],
    [`Pricing picked, the title never clicked, nothing navigated: "${out}", ${String(counts.clicks)} click`, all([out === 'Pricing chosen', counts.clicks === 1, !(await left(chrome, f))])],
  ]);
};

/** The two cases, on the stand given. */
export const e120Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e120-menu', () => menu(s, chrome, f)],
  ['e120-real', () => real(s, chrome, f)],
];
