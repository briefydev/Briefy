// E115's cases (T37), on whichever backend the stand puts under them: the extension in a throwaway Chrome, or
// the daemon's own Chrome with no extension at all (T11). What is gated: the runner's two shapes — an element
// with something over its centre gets no event at all and the step fails with the cover's exact line; an element
// whose centre hits its own span, or itself, is pressed as before — and the driver's way past it: the cover's
// line reaches the re-plan, the re-plan clicks the cover away, and the goal is done on one re-plan with no text
// match, no direct URL and no card.
import type { Fixture } from '../app-fixture.js';
import type { Chrome } from '../browser-fixture.js';
import { climbed, goalRig, tabRead, type Eyes, type Script } from '../browser-stand.js';
import { countsOf } from '../e98/cases.js';
import { all, asOutcome, held, refIn, type Checks } from '../kit.js';

type Case = Checks & { readonly ok: boolean };

/** The planner's turn and the re-plan — the turns the goal pays: the plan's closing check held on the screen it ended on, so no validator's turn (browser speed, 2026-10-05). */
const REPLANNED = 2;
const THREE_PROGRAMS = 3;
/** The four steps of the second program: the banner's button, a wait, Save, a wait. */
const FOUR = 4;
const SAVE = /button "Save" \[(e\d+)\]/u;
const BANNER = /dialog "Cookies" \[(e\d+)\]/u;
const OK = /button "OK" \[(e\d+)\]/u;
const COVERED = ' is covered by ';

/** The runner's two shapes, one program each: Save under the banner fails with the cover's line and fires
 *  nothing; then the banner's own button, and Save through its span, are pressed. */
const runner = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const read = await tabRead(s, `${f.origin}/covered`);
  if (!read.ok) return held([[`the tab: ${read.error}`, false]]);
  const { tab, lines } = read.value;
  const save = refIn(lines, SAVE);
  const word = `step 1 click: ${save}${COVERED}dialog "Cookies" [${refIn(lines, BANNER)}]`;
  const under = await tab.run([{ step: 'click', ref: save }, { step: 'wait', signal: 'idle' }]);
  const untouched = await countsOf(chrome, f, '/covered');
  const clear = await tab.run([{ step: 'click', ref: refIn(lines, OK) }, { step: 'wait', signal: 'idle' }, { step: 'click', ref: save }, { step: 'wait', signal: 'idle' }]);
  const counts = await countsOf(chrome, f, '/covered');
  tab.close();
  return held([
    [`covered: nothing fired and the step failed with the cover's line — ${under.ok ? under.value.error : under.error}`, all([under.ok && under.value.done === 0 && under.value.error === word, untouched.saves === 0])],
    [`uncovered: the banner's button, then Save through its span — ${String(counts.saves)} save, ${String(counts.clicks)} OK`, all([clear.ok && clear.value.error === '' && clear.value.done === FOUR, counts.saves === 1, counts.clicks === 1])],
  ]);
};

/** The planner by script: Save straight; told of a cover, the cover's own button first. */
const coveredFlow: Script = (p) => {
  const rest = [{ step: 'click', ref: refIn(p, SAVE) }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'Saved' }];
  return { steps: p.includes(COVERED) ? [{ step: 'click', ref: refIn(p, OK) }, { step: 'wait', signal: 'idle' }, ...rest] : rest };
};

/** The driver past a cover: the cover's line in the re-plan's `failed`, the goal done on that one re-plan, the
 *  step never patched to its words, nothing navigated, no card in full-auto. */
const goal = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const r = goalRig(s, { plan: coveredFlow });
  const done = asOutcome(await r.goals.do('save the settings', `${f.origin}/covered`));
  const counts = await countsOf(chrome, f, '/covered');
  const first = r.planned[0] ?? '';
  const save = refIn(first, SAVE);
  const word = `click ${save}: step 1 click: ${save}${COVERED}dialog "Cookies" [${refIn(first, BANNER)}]`;
  const c = climbed(r);
  return held([
    [`done on one re-plan: ${done.line}`, all([done.done, r.planned.length === REPLANNED, done.cost.turns === REPLANNED, done.findings.every((x) => x.ok)])],
    [`the re-plan was told the cover's line: ${word}`, r.planned[1]?.includes(`Then it stopped: ${word}`) === true],
    [`Save fired once, after the banner's OK: ${String(counts.saves)} save, ${String(counts.clicks)} OK`, all([counts.saves === 1, counts.clicks === 1])],
    [`no text match, no direct URL, no card (${String(c.programs)} programs, ${String(r.cards.length)} cards)`, all([!c.byWords, c.programs === THREE_PROGRAMS, c.navigates === 1, r.cards.length === 0])],
  ]);
};

/** The two cases, on the stand given. */
export const e115Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e115-runner', () => runner(s, chrome, f)],
  ['e115-goal', () => goal(s, chrome, f)],
];
