// E101 — tests you never write (T7; D13 D9): a person's own browsing of their app, recorded in their Chrome by the
// vendored recorder with recording turned on for the app's origin — twelve steps across two panels, done over
// the DevTools wire as real presses and real input — becomes a session on the store when the tab closes, said
// on the bus and in the cockpit's browser row; replayed against the same build it finds nothing; against a build
// with one label and one route changed it reports exactly those two diffs, with no model door anywhere in the
// replay; a build whose button lost its words ends the replay with `could not verify` — a warning on a run
// task's report, never a failure; and the store never holds more than twenty of one app. Gated on the real
// extension in a throwaway Chrome against a fixture app the eval serves; the daemon's part real.
import { join } from 'node:path';
import { replayAll, replaySession, type Replayed } from '../../browser/replay.js';
import { createRecorder, type Recorder } from '../../browser/sessions.js';
import { sleep } from '../../core/time.js';
import { browseRun } from '../../harness/browse-run.js';
import { SESSIONS_PER_APP, type SessionRow } from '../../memory/store-sessions.js';
import { openStore, type Store } from '../../memory/store.js';
import type { Fixture } from '../app-fixture.js';
import { closePage, openPage, type Chrome } from '../browser-fixture.js';
import { goalRig, onStand, untilMs, type Stand } from '../browser-stand.js';
import { all, held, OK_COLUMN, runEval, write, type Checks } from '../kit.js';
import { serveFixture, type State } from './pages.js';
import { browse, FLUSH_MS, press, TWELVE, typeIn } from './user.js';

const CASE_COUNT = 4;
const REPO = '/home/me/app';
const APP = 'http://127.0.0.1';
const KEPT_WITHIN_MS = 5000;
const IN_WITHIN_MS = 3000;
const REPLAY_WITHIN_MS = 30_000;
const POLL_MS = 50;
const TWO = 2;
const STEP_SAVE = 7;
/** A viewport a recording might have been taken at, and how far off the tab may come to it. */
const VIEW = { w: 900, h: 620 };
const VIEW_SLACK = 2;
const STEP_SETTINGS = 5;

type Case = Checks & { readonly ok: boolean };
type F = Fixture & { readonly state: State; readonly store: Store };

const serve = async (): Promise<F> => {
  const f = await serveFixture();
  const store = openStore(join(process.env['TMPDIR'] ?? '/tmp', `e101-${String(process.pid)}.sqlite`));
  if (!store.ok) throw new Error(store.error.message);
  return { ...f, state: f.state, store: store.value, close: async () => { store.value.close(); await f.close(); } };
};

let recorder: Recorder | null = null;
/** The stand's recorder, one for every case: the link's, the fixture's store, the stand's bus; no pictures. */
const recorderOn = (s: Stand, f: F): Recorder => {
  recorder ??= createRecorder({ link: () => s.link(), store: () => f.store, bus: s.bus, shots: () => false, log: () => undefined });
  return recorder;
};
const rows = (f: F): readonly SessionRow[] => {
  const r = f.store.sessionsOf(APP, REPO);
  return r.ok ? r.value : [];
};
/** The recorder in the tab: asked again until the extension says it is in one — the same ask is idempotent. */
const inTab = async (s: Stand, origin: string): Promise<boolean> => {
  const end = Date.now() + IN_WITHIN_MS;
  while (Date.now() < end) {
    const a = await s.link().ask({ type: 'record', on: true, origin, shots: false });
    if (a.ok && a.value.of === 'record' && a.value.tabs > 0) return true;
    await sleep(POLL_MS);
  }
  return false;
};
/** A visit in the user's own tab: the page opened, the steps done, the tab closed; the session kept within the budget. */
const visit = async (chrome: Chrome, s: Stand, f: F, act: (page: Awaited<ReturnType<typeof openPage>>) => Promise<void>): Promise<number | null> => {
  const startedAt = Date.now();
  const page = await openPage(chrome, `${f.origin}/list`);
  await inTab(s, f.origin);
  await act(page);
  await sleep(FLUSH_MS);
  await closePage(chrome, page);
  return untilMs(() => rows(f).some((r) => r.at >= startedAt), KEPT_WITHIN_MS);
};

/** What the bus said of the visit: the steps, the repo, how many sessions the app has — or nothing. */
const busSaid = (s: Stand): { readonly steps: number; readonly repo: string; readonly sessions: number } => {
  for (const e of s.seen) if (e.type === 'browser.recorded') return { steps: e.steps, repo: e.repo ?? '', sessions: e.sessions };
  return { steps: -1, repo: '', sessions: -1 };
};
/** The kept row, the bus's word and the row's, read once the visit is over. */
const afterVisit = (s: Stand, f: F): { readonly kept: SessionRow | undefined; readonly said: ReturnType<typeof busSaid>; readonly word: string; readonly sidebar: string } => ({ kept: rows(f)[0], said: busSaid(s), word: s.link().status().recording, sidebar: s.screen().browser?.recording ?? '' });

/** Recording on for the app; twelve steps as a person; the session kept, said on the bus and on the row. */
const record = async (s: Stand, chrome: Chrome, f: F): Promise<Case> => {
  const r = recorderOn(s, f);
  const on = await r.on(`${f.origin}/list`, REPO);
  const took = await visit(chrome, s, f, (page) => browse(chrome, page, TWELVE));
  const a = afterVisit(s, f);
  return held([
    [`recording on: ${on.ok ? on.value : on.error}`, on.ok],
    [`the visit kept ${String(took)} ms after the tab closed: ${String(a.kept?.steps)} steps from ${a.kept?.href ?? '-'}`, all([took !== null, a.kept?.steps === TWELVE.length, a.kept?.href === `${f.origin}/list`, a.kept?.repo === REPO])],
    [`said on the repo's bus: ${String(a.said.steps)} steps · ${a.said.repo} · ${String(a.said.sessions)} session`, all([a.said.steps === TWELVE.length, a.said.repo === REPO, a.said.sessions === 1])],
    [`the browser row says it: "${a.word}" · sidebar "${a.sidebar}"`, all([/^recording · 1 · \d+ kB$/u.test(a.word), a.sidebar === a.word])],
    [`/record says: ${r.line(REPO)}`, r.line(REPO).startsWith(`recording ${f.origin} · 1 session ·`)],
  ]);
};

const deps = (s: Stand, f: F): Parameters<typeof replaySession>[0] => ({ link: s.link(), recorder: recorderOn(s, f), odiff: null, log: () => undefined });
const replayed = async (s: Stand, f: F): Promise<Replayed> => {
  const row = rows(f)[0];
  if (row === undefined) throw new Error('nothing recorded');

  const r = await replaySession(deps(s, f), row, f.origin);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

/** The same build: nothing differs. One label and one route changed: exactly those two diffs, no model asked. */
const replay = async (s: Stand, _chrome: Chrome, f: F): Promise<Case> => {
  const began = Date.now();
  const same = await replayed(s, f);
  const took = Date.now() - began;
  f.state.title = 'Todo list';
  f.state.settingsPath = '/list/preferences';
  const changed = await replayed(s, f);
  const diffs = changed.diffs.map((d) => `${String(d.at)} ${d.kind}: ${d.before} → ${d.after}`);
  write(`  clock: ${String(same.steps.length)} steps replayed in ${String(took)} ms on the same build`);
  const sized = await viewportOf(s, f);
  return held([
    [`the same build, ${String(same.steps.length)} steps replayed in ${String(took)} ms: ${String(same.diffs.length)} diffs, verified ${String(same.verified)}`, all([same.verified, same.diffs.length === 0, same.steps.length === TWELVE.length, took < REPLAY_WITHIN_MS])],
    [`one label and one route changed: exactly the two — ${diffs.join(' · ')}`, all([changed.verified, changed.diffs.length === TWO, diffs[0] === '0 dom: List → Todo list', diffs[1] === '5 route: /list/settings → /list/preferences'])],
    ['no model door in the replay: its deps hold the link and the recorder, and nothing that answers a prompt', !('once' in deps(s, f)) && !('cheap' in deps(s, f))],
    [`the reader tab sized to a recorded viewport for the pixels: asked ${String(VIEW.w)}×${String(VIEW.h)}, got ${sized}`, sized === `${String(VIEW.w)}×${String(VIEW.h)}`],
  ]);
};

/** The reader tab made a recording's size, as the pixel diff needs: what it came to, or the error. */
const viewportOf = async (s: Stand, f: F): Promise<string> => {
  const went = await s.link().ask({ type: 'navigate', url: `${f.origin}/list` });
  if (!went.ok || went.value.of !== 'navigate') return 'no tab';
  const sized = await s.link().ask({ type: 'viewport', tabId: went.value.tabId, width: VIEW.w, height: VIEW.h });
  if (!sized.ok || sized.value.of !== 'viewport') return sized.ok ? JSON.stringify(sized.value) : sized.error;
  const near = (got: number, want: number): number => (Math.abs(got - want) <= VIEW_SLACK ? want : got);
  return `${String(near(sized.value.width, VIEW.w))}×${String(near(sized.value.height, VIEW.h))}`;
};

/** The Save button lost its words: the replay ends there with `could not verify`, a warning on the report. */
const missing = async (s: Stand, _chrome: Chrome, f: F): Promise<Case> => {
  f.state.title = 'List';
  f.state.settingsPath = '/list/settings';
  f.state.save = 'Store';
  const out = await replayed(s, f);
  const port = Number(new URL(f.origin).port);
  const rig = goalRig(s, { plan: () => ({ steps: [], note: '' }) });
  const checks = await browseRun({ goals: rig.goals, brief: 'run it and test it', port, replay: (live) => replayAll(deps(s, f), { repo: REPO, live }) });
  const check = checks.find((c) => c.name.startsWith('browser: recording'));
  f.state.save = 'Save';
  const before = out.diffs.map((d) => `${String(d.at)} ${d.kind}: ${d.before} → ${d.after}`);
  return held([
    [`could not verify, not failed: ${out.why}`, all([!out.verified, out.why === `could not verify: step ${String(STEP_SAVE)} click "Save": nothing called button "Save" on this page — steps ${String(STEP_SAVE)}–${String(TWELVE.length)} not replayed`])],
    [`the diff before it stands — the button's words: ${before.join(' · ')}`, all([before.length === 1, before[0] === `${String(STEP_SETTINGS)} dom: Theme Light Dark Save → Theme Light Dark Store`])],
    [`on a run task's report, a warning that holds: ${JSON.stringify(check)}`, check?.ok === true && check.warning === true && check.evidence.includes('could not verify')],
  ]);
};

/** Twenty-one more visits, each a test of its own: the store keeps twenty, the first recording is gone. */
const cap = async (s: Stand, chrome: Chrome, f: F): Promise<Case> => {
  const first = rows(f)[0]?.id;
  let kept = 0;
  for (let i = 1; i <= SESSIONS_PER_APP + 1; i += 1) {
    const took = await visit(chrome, s, f, async (page) => {
      await typeIn(chrome, page, '#new', `item ${String(i)}`);
      await press(chrome, page, '#add');
    });
    if (took !== null) kept += 1;
  }
  const now = rows(f);
  await recorderOn(s, f).off(REPO);
  return held([
    [`${String(kept)} of ${String(SESSIONS_PER_APP + 1)} visits kept as they came`, kept === SESSIONS_PER_APP + 1],
    [`the store holds ${String(now.length)}: the first recording (id ${String(first)}) is gone`, now.length === SESSIONS_PER_APP && !now.some((r) => r.id === first)],
    [`recording off: ${s.link().status().recording === '' ? 'the row says tabs again' : s.link().status().recording}`, s.link().status().recording === ''],
  ]);
};

await runEval<Checks>({
  id: 'e101',
  casesPath: 'src/evals/sets/e101.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a 12-step session recorded in the user\'s own tab is kept on the store when the tab closes · replayed on the same build it finds nothing; one label and one route changed → exactly those two diffs, 0 model calls · an element gone → `could not verify`, a warning on the report, not a failure · never more than 20 sessions per app',
  run: () =>
    onStand('e101', serve, (s, chrome, f) => [
      ['e101-record', () => record(s, chrome, f)],
      ['e101-replay', () => replay(s, chrome, f)],
      ['e101-missing', () => missing(s, chrome, f)],
      ['e101-cap', () => cap(s, chrome, f)],
    ]),
});
