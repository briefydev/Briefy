// E125's cases (T42): each caller on a tab of its own, in a lane of its own. Two goals started together — one
// on `/restless`, which never settles and waits its ten seconds out, one on `/list`, a second's flow — finish in
// about the slower one's time, not the sum: measured alone first, then together, the three numbers on the
// case's line. A fifth caller queues behind the `GOAL.tabs` at once, and the browser's word says so while it
// waits. And a goal's tab is closed at its end, so what Briefy holds open is the callers in flight, not history.
import { GOAL } from '../../core/budgets.js';
import { browserLink } from '../../clients/browser.js';
import { waitingNow } from '../../browser/read.js';
import { browserEntry } from '../../ui/screens/browser-row.js';
import type { Fixture } from '../app-fixture.js';
import type { BrowserState } from '../../browser/protocol.js';
import type { Chrome } from '../browser-fixture.js';
import { goalRig, type Eyes } from '../browser-stand.js';
import { restlessFlow } from '../e98/cases.js';
import { all, asOutcome, held, write, type Checks } from '../kit.js';
import { listFlow } from '../list-app.js';

type Case = Checks & { readonly ok: boolean };
/** How much slower than the slower goal alone the pair may be and still count as side by side. */
const TOGETHER_SLACK = 1.5;
const MS_PER_S = 1000;
const POLL_MS = 50;
const SEEN_MS = 4000;
/** The turn is handed on in the microtask that ends a job, before that job's caller stamps its own end: the
 *  fifth's first call may read a millisecond before the fourth's end on the same clock. Measured: −1 ms. */
const HANDOVER_MS = 50;
/** How long the tab list is given to stop changing before it is read. */
const SETTLE_MS = 600;

type Timed = { readonly ms: number; readonly asked: number; readonly began: number; readonly ended: number; readonly done: boolean };
type Job = { readonly plan: typeof listFlow; readonly goal: string; readonly path: string };
const RESTLESS: Job = { plan: restlessFlow, goal: 'press Go and wait for it', path: '/restless' };
const LIST: Job = { plan: listFlow, goal: 'add "Buy milk" to the list, then set the theme to Dark in settings and save', path: '/list' };
/** One goal, timed, on its own caller. */
const timed = async (s: Eyes, f: Fixture, caller: string, job: Job): Promise<Timed> => {
  // `began` is the goal's first call on the browser — after its turn came, not when it was asked.
  let began = 0;
  const eyes: Eyes = { link: () => ({ ask: (c, o) => { began ||= Date.now(); return s.link().ask(c, o); }, onFact: (l) => s.link().onFact(l), where: () => s.link().where?.() ?? '' }) };
  const r = goalRig(eyes, { plan: job.plan, caller });
  const asked = Date.now();
  const out = asOutcome(await r.goals.do(job.goal, `${f.origin}${job.path}`));
  const ended = Date.now();
  return { ms: ended - asked, asked, began, ended, done: out.done };
};
const seconds = (ms: number): string => (ms / MS_PER_S).toFixed(1);

/** The two goals alone, then together: the wall of the pair against the slower one's, not the sum. */
const sideBySide = async (s: Eyes, f: Fixture): Promise<Case> => {
  const aloneR = await timed(s, f, 'alone-r', RESTLESS);
  const aloneL = await timed(s, f, 'alone-l', LIST);
  const began = Date.now();
  const [r, l] = await Promise.all([timed(s, f, 'pair-r', RESTLESS), timed(s, f, 'pair-l', LIST)]);
  const together = Date.now() - began;
  const slower = Math.max(aloneR.ms, aloneL.ms);
  const overlapped = l.began < r.ended && r.began < l.ended;
  // The four callers are done: their tabs go.
  await Promise.all(['alone-r', 'alone-l', 'pair-r', 'pair-l'].map((c) => s.link().ask({ type: 'close', caller: c })));
  write(`  clock: alone restless ${seconds(aloneR.ms)} s · list ${seconds(aloneL.ms)} s · together ${seconds(together)} s (the sum would be ${seconds(aloneR.ms + aloneL.ms)} s); in the pair the list goal began ${seconds(l.began - r.began)} s after the restless one, took ${seconds(l.ms)} s, the restless one ${seconds(r.ms)} s`);
  return held([
    [`alone: restless ${seconds(aloneR.ms)} s (not done, by design), list ${seconds(aloneL.ms)} s (done)`, all([!aloneR.done, aloneL.done])],
    [`together: ${seconds(together)} s — about the slower one's ${seconds(slower)} s, not the sum ${seconds(aloneR.ms + aloneL.ms)} s`, all([together < aloneR.ms + aloneL.ms, together <= slower * TOGETHER_SLACK])],
    [`the two ran side by side: the list goal began ${seconds(l.began - r.began)} s after the restless one and ended ${seconds(r.ended - l.ended)} s before it`, all([overlapped, l.done, !r.done])],
    [`nobody waited: ${String(waitingNow())} waiting`, waitingNow() === 0],
  ]);
};

/** Briefy's tabs as the stand counts them: the extension's own on its tab list, else the own Chrome's. */
const oursOf = (st: Pick<BrowserState, 'state' | 'ours' | 'own'>): number => (st.state === 'connected' ? st.ours : st.own);
/** Until the browser's word says `n` are waiting with `GOAL.tabs` in hand, or the time is up. */
const saidWaiting = async (n: number): Promise<{ readonly ours: number; readonly waiting: number; readonly row: string } | null> => {
  const end = Date.now() + SEEN_MS;
  for (;;) {
    const st = browserLink()?.status();
    if (st?.waiting === n && oursOf(st) >= GOAL.tabs) return { ours: oursOf(st), waiting: st.waiting, row: browserEntry(st).branch };
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
};
/** The browser's word once the tab list has caught up: the extension pushes its list when a tab opens or
 *  closes, a beat later at most. */
const tabsSaid = async (): Promise<{ readonly ours: number; readonly waiting: number }> => {
  await new Promise((r) => setTimeout(r, SETTLE_MS));
  const st = browserLink()?.status();
  return st === undefined ? { ours: -1, waiting: -1 } : { ours: oursOf(st), waiting: st.waiting };
};
/** The row's words with four in hand and one waiting, on the extension and on the own Chrome. */
const ROWS = [`connected · ${String(GOAL.tabs)} of Briefy's · 1 waiting`, `own Chrome · ${String(GOAL.tabs)} tabs · 1 waiting`];

/** Five callers at once on the restless page: four get a tab, the fifth waits and the row says so; when all
 *  are done nobody waits and the tabs are closed. */
/** The fifth against the four (T42): when its first call came, how long it waited, and the four's spread. */
const fifthOf = (outs: readonly Timed[]): { readonly fifth: Timed; readonly afterFirst: number; readonly waited: number; readonly spread: number; readonly shortest: number } => {
  const four = outs.slice(0, GOAL.tabs);
  const fifth = outs[GOAL.tabs] ?? { ms: 0, asked: 0, began: 0, ended: 0, done: false };
  const firstEnded = Math.min(...four.map((o) => o.ended));
  return { fifth, afterFirst: fifth.began - firstEnded, waited: fifth.began - fifth.asked, spread: Math.max(...four.map((o) => o.ended)) - firstEnded, shortest: Math.min(...four.map((o) => o.ms)) };
};

/** Five callers at once on the restless page: four get a tab, the fifth waits and the row says so; when all
 *  are done nobody waits and the tabs are closed. */
const fifthWaits = async (s: Eyes, f: Fixture): Promise<Case> => {
  const callers = Array.from({ length: GOAL.tabs + 1 }, (_, i) => `queued-${String(i)}`);
  const before = await tabsSaid();
  const all5 = Promise.all(callers.map((c) => timed(s, f, c, RESTLESS)));
  const seen = await saidWaiting(1);
  const t = fifthOf(await all5);
  const kept = await tabsSaid();
  // Each caller's tab goes when the caller is done — a task's end, a replay's — by the caller's name.
  const shut = await Promise.all(callers.map((c) => s.link().ask({ type: 'close', caller: c })));
  const none = await tabsSaid();
  write(`  clock: the fifth's first call ${String(t.afterFirst)} ms after the first of the four ended; the four ended over ${String(t.spread)} ms; ${String(kept.ours)} tab(s) kept, ${String(none.ours)} after the close`);
  return held([
    [`while five run: ${seen === null ? 'never seen' : `${String(seen.ours)} of Briefy's · ${String(seen.waiting)} waiting`}`, seen !== null && seen.ours === GOAL.tabs],
    [`the sidebar's row says so: ${seen?.row ?? ''}`, seen !== null && ROWS.includes(seen.row)],
    [`the fifth began ${String(t.afterFirst)} ms after the first of the four ended, and waited ${seconds(t.waited)} s for its turn`, all([t.afterFirst >= -HANDOVER_MS, t.waited >= t.shortest - HANDOVER_MS])],
    [`done: nobody waits and each caller kept its tab: ${String(kept.waiting)} waiting · ${String(kept.ours)} of Briefy's (${String(before.ours)} before)`, all([kept.waiting === 0, waitingNow() === 0, kept.ours - before.ours === callers.length])],
    [`closed by caller, the five are gone: ${String(shut.filter((r) => r.ok && r.value.of === 'closed').length)} closed · ${String(none.ours)} of Briefy's`, all([shut.every((r) => r.ok && r.value.of === 'closed'), none.ours === before.ours])],
  ]);
};

export const e125Cases = (s: Eyes, _chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e125-side-by-side', () => sideBySide(s, f)],
  ['e125-fifth-waits', () => fifthWaits(s, f)],
];
