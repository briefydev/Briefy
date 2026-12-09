// E126's cases (T43): a site's login kept once through `/login` — two cards, the password's a secret one, masked on
// the bus — then a goal on that site signs in with zero cards: the planner asks for the password, the daemon
// answers "it is kept, type it as a secret", the re-plan types the two as secrets and the daemon fills them on
// the wire; the account page says who. The flow is kept, with the word and never the value, and replays with no
// planner turn. Forgotten, the same goal reaches the person. And the value is in no log line, no plan, no flow,
// and no row of the store in clear — only on the wire into the page, once per field.
import { readFileSync } from 'node:fs';
import { createBus, MASKED, type Stamped } from '../../core/events.js';
import { recording } from '../../harness/fixture.js';
import { loginSeed } from '../../browser/goals.js';
import { loginSaid } from '../../browser/login-said.js';
import { createFlows } from '../../drive/flows.js';
import { goalKey } from '../../memory/store-flows.js';
import { openStore, type Store } from '../../memory/store.js';
import type { Fixture } from '../app-fixture.js';
import { attachTab, goalRig, type Eyes, type Rig, type RigOptions, type Script } from '../browser-stand.js';
import { evaluate, type Chrome } from '../browser-fixture.js';
import { all, asOutcome, held, refIn, type Checks } from '../kit.js';
import { tempDir } from '../../workers/fixture.js';
import { PASSWORD, USER } from './pages.js';
import { join } from 'node:path';

type Case = Checks & { readonly ok: boolean };
const GOAL = 'sign in';
const TWO = 2;

/** The store on disk, as the daemon's is, so the sealed rows can be read as bytes. */
const storeAt = async (): Promise<{ readonly store: Store; readonly file: string }> => {
  const file = join(await tempDir(), 'e126.sqlite');
  const opened = openStore(file);
  if (!opened.ok) throw opened.error;
  return { store: opened.value, file };
};

/** `/login <site>` as the chat runs it, with the two cards answered by script; every event the bus heard. */
const loginKept = async (store: Store, origin: string): Promise<{ readonly said: string; readonly events: readonly Stamped[] }> => {
  const { bus, seen: events } = recording();
  const ask = (text: string, _options: readonly string[], extra?: { readonly secret?: true }): Promise<string> => {
    const questionId = `q${String(events.length)}`;
    bus.emit({ type: 'question.asked', questionId, text, options: [], kind: 'question', ...(extra?.secret === true ? { secret: true } : {}) });
    const answer = extra?.secret === true ? PASSWORD : USER;
    bus.emit({ type: 'question.answered', questionId, answer: extra?.secret === true ? MASKED : answer });
    return Promise.resolve(answer);
  };
  const said = await loginSaid([origin], { store, bus, ask, now: Date.now });
  return { said, events };
};

/** The planner: first it asks for the password; told the login is kept, it types the two as secrets. */
const signInPlan: Script = (p) => {
  const u = refIn(p, /textbox "Username" \[(e\d+)\]/u);
  const pw = refIn(p, /textbox "Password" \[(e\d+)\]/u);
  const go = refIn(p, /button "Sign in" \[(e\d+)\]/u);
  if (!p.includes('kept by the user and typed by Briefy') && !p.includes('login kept:')) return { steps: [{ step: 'ask', what: 'the password for this site' }] };
  return { steps: [{ step: 'type', ref: u, secret: 'username' }, { step: 'type', ref: pw, secret: 'password' }, { step: 'click', ref: go }, { step: 'wait', signal: 'route', value: '/account' }, { step: 'wait', signal: 'text', value: 'signed in as' }, { step: 'expect', fact: 'text', value: `signed in as ${USER}` }] };
};

const rigOn = (s: Eyes, store: Store, o: Partial<RigOptions> = {}): Rig => goalRig(s, { plan: signInPlan, ...loginSeed(store), ...o });

/** Who the account page says, read off the tab itself. */
const whoOf = async (chrome: Chrome, f: Fixture): Promise<string> => {
  const page = await attachTab(chrome, `${f.origin}/account`);
  const got = page === null ? null : await evaluate(chrome, page, 'document.querySelector("#who").textContent');
  return typeof got === 'string' ? got : '';
};

/** Every line Briefy said or planned, and the flow it kept, read for the value. */
const leaked = (r: Rig, store: Store, origin: string): readonly string[] => {
  const flow = store.flowOf('browser', origin, goalKey(GOAL));
  const rows = [...r.logged, ...r.planned, flow.ok && flow.value !== null ? flow.value.steps : ''];
  return rows.filter((l) => l.includes(PASSWORD));
};

/** After `/login`, the goal signs in with zero cards; the kept flow carries the word, never the value. */
const keptAndDone = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const { store, file } = await storeAt();
  const login = await loginKept(store, f.origin);
  const asked = login.events.filter((e) => e.type === 'question.asked');
  const answered = login.events.flatMap((e) => (e.type === 'question.answered' ? [e.answer] : []));
  const flows = createFlows();
  const r = rigOn(s, store, { flows });
  const done = asOutcome(await r.goals.do(GOAL, `${f.origin}/signin`));
  const who = await whoOf(chrome, f).catch(() => '');
  const kept = flows.get({ hands: 'browser', origin: f.origin, goal: GOAL });
  const onWire = r.calls.filter((c) => c.type === 'run' && JSON.stringify(c.steps).includes(PASSWORD)).length;
  const bytes = readFileSync(file, 'latin1');
  store.close();
  return held([
    [`/login kept it, the password on a secret card, masked on the bus: ${login.said}`, all([login.said.startsWith(`login: kept for ${f.origin} as ${USER}`), asked.length === TWO, asked[1]?.type === 'question.asked' && asked[1].secret === true, answered.every((a) => a !== PASSWORD), login.events.some((e) => e.type === 'login.kept')])],
    [`the goal is done with zero cards, on two planner turns (the ask, then the plan): ${done.line}`, all([done.done, r.cards.length === 0, r.planned.length === TWO])],
    [`the ask was the daemon's to answer: ${r.planned[1]?.includes('kept by the user and typed by Briefy') === true ? 'told the login is kept' : 'not told'}`, r.planned[1]?.includes('typed by Briefy') === true],
    [`signed in for real: ${who}`, who === `signed in as ${USER}`],
    [`the flow is kept with the word, not the value: ${kept === null ? 'not kept' : kept.steps.flatMap((x) => (x.step === 'type' ? [x.secret ?? 'text'] : [])).join(' · ')}`, kept !== null && kept.steps.some((x) => x.step === 'type' && x.secret === 'password') && !JSON.stringify(kept.steps).includes(PASSWORD)],
    [`the value is in no log line, no plan, no flow — on the wire into the page once: ${String(leaked(r, store, f.origin).length)} leaks, ${String(onWire)} wire call`, all([leaked(r, store, f.origin).length === 0, onWire === 1, r.logged.some((l) => l.includes('filled a secret'))])],
    [`the store holds no value in clear`, !bytes.includes(PASSWORD)],
  ]);
};

/** The same goal again replays the kept flow with no planner turn; forgotten, it reaches the person. */
const replayThenForget = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const { store } = await storeAt();
  await loginKept(store, f.origin);
  const flows = createFlows();
  const first = asOutcome(await rigOn(s, store, { flows }).goals.do(GOAL, `${f.origin}/signin`));
  await chrome.cdp.call('Storage.clearCookies').catch(() => undefined);
  const again = rigOn(s, store, { flows });
  const second = asOutcome(await again.goals.do(GOAL, `${f.origin}/signin`));
  const who = await whoOf(chrome, f).catch(() => '');
  const bus = createBus();
  const forgot = await loginSaid(['forget', f.origin], { store, bus, ask: () => Promise.resolve(''), now: Date.now });
  const asked: string[] = [];
  const none = rigOn(s, store, { flows: createFlows(), question: (what) => { asked.push(what); return ''; } });
  const third = asOutcome(await none.goals.do(GOAL, `${f.origin}/signin`));
  store.close();
  return held([
    [`first run done: ${first.line}`, first.done],
    [`the kept flow replays with no planner turn: ${second.line}`, all([second.done, again.planned.length === 0])],
    [`and signs in: ${who}`, who === `signed in as ${USER}`],
    [`forgotten: ${forgot}`, forgot === `login: forgotten for ${f.origin}`],
    [`with none kept the ask reaches the person: ${asked.join(' · ')} → ${third.line}`, all([!third.done, asked.length === 1, none.planned.length === 1, third.why.includes('needs')])],
  ]);
};

export const e126Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e126-kept-and-done', () => keptAndDone(s, chrome, f)],
  ['e126-replay-then-forget', () => replayThenForget(s, chrome, f)],
];
