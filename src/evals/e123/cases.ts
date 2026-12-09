// E123's cases (T40), on whichever backend the stand puts under them: the extension in a throwaway Chrome, or
// the daemon's own Chrome with no extension at all (T11). What is gated: the browser hears its own boxes — a
// confirm accepted as the plan's `dialog` step says, a prompt given the step's text, an alert accepted and a
// confirm dismissed with no step, each said as two facts, "leave this page?" dismissed by the step and accepted
// without one — and the act that opened one ends its batch; a tab nobody was attached to hear (the extension,
// first time on a site) is failed on the run's own clock, never the call's, reloaded and remembered, so the next
// program on that site is heard from its first step; the own Chrome hears every box from the start. Then the
// driver: a goal with the step is done on one planner turn, its kept flow keeps the step and runs again at no
// turn, and a goal without it gets the default and the fact, which the validator reads.
import { ok, type Result } from '../../core/result.js';
import { createFlows } from '../../drive/flows.js';
import type { Driven } from '../../browser/execute.js';
import type { Fixture } from '../app-fixture.js';
import type { Chrome } from '../browser-fixture.js';
import { attachTab, climbed, goalRig, outOf, ranError, untilMs, withTab, type Eyes, type Script } from '../browser-stand.js';
import { countsOf } from '../e98/cases.js';
import { all, asOutcome, held, PASS, refIn, type Checks } from '../kit.js';

type Case = Checks & { readonly ok: boolean };
type Ran = Awaited<ReturnType<Driven['run']>>;

const GOAL = 'save the page';
const BLIND = 'save the page and do not ask';
const SAVE = /button "Save" \[(e\d+)\]/u;
const RENAME = /button "Rename" \[(e\d+)\]/u;
const NOTICE = /button "Notice" \[(e\d+)\]/u;
const LEAVE = /link "Leave" \[(e\d+)\]/u;
/** A call that answers within this is not waiting on the wire's clock. */
const QUICK_MS = 3000;
/** The planner's turn: its closing check held on the screen it ended on, so no validator's (browser speed, 2026-10-05). */
const ONE_TURN = 1;
/** The two programs a batch cut at a box makes of one plan. */
const TWO = 2;

const IDLE = { step: 'wait', signal: 'idle' } as const;
const CHECK = { step: 'expect', fact: 'text', value: 'Saved' } as const;
const idle = (): typeof IDLE => IDLE;
/** How a run ended, in a word. */
const wentWrong = (ran: Ran): string => ranError(ran) || 'ok';
const doneOf = (ran: Ran): number => (ran.ok ? ran.value.done : -1);
/** What the page says it did, and what it counted. */
const pageSaid = (chrome: Chrome, f: Fixture): Promise<readonly [string, Awaited<ReturnType<typeof countsOf>>]> => Promise.all([outOf(chrome, f, '/dialogs'), countsOf(chrome, f, '/dialogs')]);
const ranWhole = (ran: Ran, n: number): boolean => ran.ok && ran.value.error === '' && ran.value.done === n;
/** The work timed, so a run is gated on its own clock and never the call's. */
const timed = async <T>(work: () => Promise<T>): Promise<{ readonly got: T; readonly ms: number }> => {
  const start = Date.now();
  const got = await work();
  return { got, ms: Date.now() - start };
};
/** A real press on the page from the eval's own eye — the browser's, not a script's — so the page has had a
 *  person's touch: the browser shows "leave this page?" only after one. */
const activate = async (chrome: Chrome, f: Fixture, path: string): Promise<boolean> => {
  const page = await attachTab(chrome, `${f.origin}${path}`);
  if (page === null) return false;
  const at = { x: 8, y: 8 };
  await chrome.cdp.call('Input.dispatchMouseEvent', { ...at, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 }, page.sessionId);
  await chrome.cdp.call('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 }, page.sessionId);
  return true;
};
/** The facts the tab said since `from`, one line each. */
const saidSince = (tab: Driven, from: number): readonly string[] => tab.facts().slice(from);

/** The runner's shapes with the browser attached to hear: each box answered as the step says or by its default,
 *  said as two facts, the batch ending at the act that opened it, and never a call on the wire's clock. */
const boxes = (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => withTab(s, `${f.origin}/dialogs`, async (tab, lines) => {
  const url = `${f.origin}/dialogs`;
  const [save, rename, notice, leave] = [refIn(lines, SAVE), refIn(lines, RENAME), refIn(lines, NOTICE), refIn(lines, LEAVE)];
  let from = tab.facts().length;
  const planned = await timed(() => tab.run([{ step: 'click', ref: save }, { step: 'dialog', answer: 'accept' }, idle(), CHECK]));
  const saidSave = saidSince(tab, from);
  const rest = await tab.run([idle(), CHECK]);
  const saved = await outOf(chrome, f, '/dialogs');
  from = tab.facts().length;
  const named = await timed(() => tab.run([{ step: 'click', ref: rename }, { step: 'dialog', answer: 'accept', text: 'Ada' }]));
  const saidName = saidSince(tab, from);
  const renamed = await outOf(chrome, f, '/dialogs');
  from = tab.facts().length;
  const alerted = await timed(() => tab.run([{ step: 'click', ref: notice }, idle(), { step: 'expect', fact: 'text', value: 'Noticed' }]));
  const saidAlert = saidSince(tab, from);
  const noticed = await outOf(chrome, f, '/dialogs');
  from = tab.facts().length;
  const dismissed = await timed(() => tab.run([{ step: 'click', ref: save }, idle()]));
  const saidDismiss = saidSince(tab, from);
  const [notSaved, counts] = await pageSaid(chrome, f);
  const touched = await activate(chrome, f, '/dialogs');
  from = tab.facts().length;
  const stayed = await timed(() => tab.run([{ step: 'click', ref: leave }, { step: 'dialog', answer: 'dismiss' }]));
  const saidStay = saidSince(tab, from);
  const stillHere = tab.where();
  from = tab.facts().length;
  const left = await timed(() => tab.run([{ step: 'click', ref: leave }]));
  // The click returns before the page it let go of is gone: the route comes a beat after the run.
  await untilMs(() => tab.where() !== url, QUICK_MS);
  const saidLeave = saidSince(tab, from);
  const gone = tab.where();
  tab.close();
  const quick = [planned, named, alerted, dismissed, stayed, left].map((t) => t.ms);
  return held([
    [`the step accepts the confirm and ends the batch there: ${wentWrong(planned.got)} · done ${String(doneOf(planned.got))} · ${JSON.stringify(saidSave)}`, all([ranWhole(planned.got, TWO), saidSave.includes('native confirm "Save it?" opened'), saidSave.includes('native confirm "Save it?" accepted')])],
    [`the rest runs on the next batch, and the page saved: ${wentWrong(rest)} · "${saved}"`, all([ranWhole(rest, TWO), saved === 'Saved'])],
    [`a prompt is given the step's text: ${wentWrong(named.got)} · "${renamed}" · ${JSON.stringify(saidName)}`, all([ranWhole(named.got, TWO), renamed === 'Renamed to Ada', saidName.includes('native prompt "New name?" accepted')])],
    [`an alert with no step is accepted, and the click ends its batch: ${wentWrong(alerted.got)} · done ${String(doneOf(alerted.got))} · "${noticed}" · ${JSON.stringify(saidAlert)}`, all([ranWhole(alerted.got, 1), noticed === 'Noticed', saidAlert.includes('native alert "Heads up" opened'), saidAlert.includes('native alert "Heads up" accepted')])],
    [`a confirm with no step is dismissed: ${wentWrong(dismissed.got)} · done ${String(doneOf(dismissed.got))} · "${notSaved}" · ${String(counts.saves)} save`, all([ranWhole(dismissed.got, 1), notSaved === 'Not saved', counts.saves === 1, saidDismiss.includes('native confirm "Save it?" dismissed')])],
    [`"leave this page?" dismissed by the step, the page stays: ${wentWrong(stayed.got)} · ${stillHere} · ${JSON.stringify(saidStay)}`, all([touched, ranWhole(stayed.got, TWO), stillHere === url, saidStay.includes('native beforeunload "" dismissed')])],
    [`accepted with no step, the page leaves: ${wentWrong(left.got)} · ${gone} · ${JSON.stringify(saidLeave)}`, all([ranWhole(left.got, 1), gone === `${f.origin}/list`, saidLeave.includes('native beforeunload "" accepted')])],
    [`no call waited on the wire's clock: ${quick.map(String).join(' · ')} ms`, quick.every((ms) => ms < QUICK_MS)],
  ]);
}, (why) => held([[why, false]]));

/** The own Chrome is the debugger already: every box is heard from the first program on a site. */
const isOwn = (s: Eyes): boolean => 'own' in s;

/** The first program on a site is heard on both backends: the own Chrome is the debugger, and the extension has
 *  attached its debugger to a goal's tab from the start since the focus emulation (2026-09-24) — so the tab that
 *  used to sit unheard, failing on the run's own clock, is no longer one either backend opens. The tab answers
 *  right after, and the next program on the site is heard from its first step. */
const frozen = (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => withTab(s, `${f.origin}/dialogs`, async (tab, lines) => {
  let from = tab.facts().length;
  const first = await timed(() => tab.run([{ step: 'click', ref: refIn(lines, SAVE) }]));
  const saidFirst = saidSince(tab, from);
  const answers = await timed(() => tab.look());
  from = tab.facts().length;
  const second = await timed(() => tab.run([{ step: 'click', name: 'Save', role: 'button' }]));
  const saidSecond = saidSince(tab, from);
  const [out, counts] = await pageSaid(chrome, f);
  tab.close();
  const heard = (said: readonly string[]): boolean => said.includes('native confirm "Save it?" opened') && said.includes('native confirm "Save it?" dismissed');
  return held([
    [`${isOwn(s) ? 'the own Chrome' : 'the extension'} hears the first program on a site: ${wentWrong(first.got)} · ${String(first.ms)} ms · ${JSON.stringify(saidFirst)}`, all([ranWhole(first.got, 1), first.ms < QUICK_MS, heard(saidFirst)])],
    [`the tab answers right after: ${answers.got.ok ? 'read' : answers.got.error} · ${String(answers.ms)} ms`, all([answers.got.ok, answers.ms < QUICK_MS])],
    [`the next program on the site is heard from its first step: ${wentWrong(second.got)} · ${String(second.ms)} ms · "${out}" · ${String(counts.saves)} saves · ${JSON.stringify(saidSecond)}`, all([ranWhole(second.got, 1), second.ms < QUICK_MS, out === 'Not saved', counts.saves === 0, heard(saidSecond)])],
  ]);
}, (why) => held([[why, false]]));

/** The planner by script: Save, the confirm accepted, the word checked. */
const savePlan: Script = (p) => ({ steps: [{ step: 'click', ref: refIn(p, SAVE) }, { step: 'dialog', answer: 'accept' }, IDLE, CHECK] });
/** …and one that never heard of the box. */
const blindPlan: Script = (p) => ({ steps: [{ step: 'click', ref: refIn(p, SAVE) }, IDLE, CHECK] });
/** The validator by script: it reads the facts — a confirm dismissed is a goal not reached. */
const judge = (evidence: string[]) => (prompt: string): Result<string, string> => {
  evidence.push(prompt);
  return prompt.includes('dismissed') ? ok('{"pass": false, "reason": "the confirm was dismissed"}') : PASS;
};

/** The driver: a goal with the step is done on one planner turn and two programs, the flow kept with the step
 *  runs again at no turn; a goal without it gets the default, the fact, and the validator's no. */
const goal = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const seen: string[] = [];
  const flows = createFlows();
  const rigged = (plan: Script): ReturnType<typeof goalRig> => goalRig(s, { flows, plan, judge: judge(seen) });
  const url = `${f.origin}/dialogs`;
  const r = rigged(savePlan);
  const done = asOutcome(await r.goals.do(GOAL, url));
  const [out, first] = await pageSaid(chrome, f);
  const again = rigged(savePlan);
  const known = asOutcome(await again.goals.do(GOAL, url));
  const second = await countsOf(chrome, f, '/dialogs');
  const kept = flows.get({ hands: 'browser', origin: f.origin, goal: GOAL });
  const blind = rigged(blindPlan);
  const not = asOutcome(await blind.goals.do(BLIND, url));
  const [outBlind, third] = await pageSaid(chrome, f);
  const c = climbed(blind);
  return held([
    [`done on one planner turn, the batch cut at the box: ${done.line} · ${String(climbed(r).programs)} programs`, all([done.done, r.planned.length === 1, done.cost.turns === ONE_TURN, done.findings.every((x) => x.ok), climbed(r).programs === TWO, r.cards.length === 0])],
    [`saved once: "${out}" · ${String(first.saves)}`, all([out === 'Saved', first.saves === 1])],
    // Every goal opens the page afresh, so its count starts at nought.
    [`the kept flow keeps the step and runs again at no turn: ${JSON.stringify(kept?.steps.find((x) => x.step === 'dialog') ?? null)} · ${known.line} · ${String(second.saves)} save`, all([kept?.steps.some((x) => x.step === 'dialog' && x.answer === 'accept') === true, known.done, known.cost.turns === 0, again.planned.length === 0, second.saves === 1])],
    [`without the step the box gets the default, the fact reaches the validator, and the goal is not done: ${not.line} · "${outBlind}" · ${String(third.saves)} saves · ${String(c.programs)} programs`, all([!not.done, outBlind === 'Not saved', third.saves === 0, c.programs === TWO, !c.byWords, seen.at(-1)?.includes('native confirm "Save it?" dismissed') === true])],
  ]);
};

/** The three cases, on the stand given: the boxes first, then the tab nobody heard, then the driver on a site
 *  the extension now attaches to from the first step. */
export const e123Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e123-boxes', () => boxes(s, chrome, f)],
  ['e123-frozen', () => frozen(s, chrome, f)],
  ['e123-goal', () => goal(s, chrome, f)],
];
