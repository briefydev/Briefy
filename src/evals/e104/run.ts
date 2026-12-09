// E104 — the own-Chrome fallback backend (T11): with no extension anywhere, the same step programs run in a
// Chrome the daemon launches, and nothing above the backend changes. Gated on a real Chrome found on this
// machine, launched by the daemon's own code on a profile under the eval's home, with E97's four cases and
// E98's eight run *unchanged* on it — the page as data, `do(goal)` — then the calls the fallback adds: a
// capture of the tab for the eye, a run task's check reaching the dev server on 5173, and a login that
// survives the Chrome closed and launched again on its profile, which is what a daemon restart does to it.
import { readPage, type Page } from '../../browser/read.js';
import { browserLink } from '../../clients/browser.js';
import type { Result } from '../../core/result.js';
import { browseRun } from '../../harness/browse-run.js';
import { goalRig } from '../browser-stand.js';
import { listening, opened } from '../e97/cases.js';
import { all, held, OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome, type OwnStand } from '../own-stand.js';
import { RUN_PORT, serveAll, sharedCases, USER, type Fixtures } from './pages.js';

const CASE_COUNT = 15;
const VIEW = { w: 900, h: 600 } as const;
/** A JPEG's first bytes, base64: what every capture must begin with. */
const JPEG_HEAD = '/9j/';

type Case = Checks & { readonly ok: boolean };
const linesOf = (r: Result<Page, string>): readonly string[] => (r.ok && 'lines' in r.value ? r.value.lines : []);
const captured = async (s: OwnStand, tabId: number): Promise<{ readonly head: string; readonly w: number; readonly h: number }> => {
  const shot = await s.link().ask({ type: 'capture', tabId });
  return shot.ok && shot.value.of === 'capture' ? { head: shot.value.image.slice(0, JPEG_HEAD.length), w: shot.value.width, h: shot.value.height } : { head: shot.ok ? shot.value.of : shot.error, w: 0, h: 0 };
};

/** The tab as a picture: a JPEG the size of the viewport, and the size the viewport is asked to be. */
const capture = async (s: OwnStand, f: Fixtures): Promise<Case> => {
  const tabId = await opened(s, listening(s), `${f.e97.origin}/app`);
  const first = await captured(s, tabId);
  const sized = await s.link().ask({ type: 'viewport', tabId, width: VIEW.w, height: VIEW.h });
  const second = await captured(s, tabId);
  return held([
    [`a capture is a JPEG of the viewport: ${first.head} ${String(first.w)}×${String(first.h)}`, all([first.head === JPEG_HEAD, first.w > 0, first.h > 0])],
    [`the viewport sized ${String(VIEW.w)}×${String(VIEW.h)}: ${sized.ok && sized.value.of === 'viewport' ? `${String(sized.value.width)}×${String(sized.value.height)}` : 'no'}`, sized.ok && sized.value.of === 'viewport' && sized.value.width === VIEW.w],
    [`and the next capture is that size: ${String(second.w)}×${String(second.h)}`, all([second.w === VIEW.w, second.h === VIEW.h])],
    ['the extension is absent: the link says not paired, the own Chrome has the tab', all([browserLink()?.status().state === 'not paired', s.own.tabs() > 0])],
  ]);
};

/** A run task's check at its report (`browse-run.ts`) reaches the dev server on 5173 through the fallback:
 *  the brief as a test, one finding that holds, said by the picker's own Chrome. */
const runPort = async (s: OwnStand, f: Fixtures): Promise<Case> => {
  if (f.run === null) return held([[`port ${String(RUN_PORT)} is taken on this machine — the run-mode check could not be made`, false]]);
  const r = goalRig(s, { plan: () => ({ steps: [{ step: 'expect', fact: 'text', value: 'Welcome' }] }) });
  const checks = await browseRun({ goals: r.goals, brief: 'run the app and test that it says Welcome', port: RUN_PORT });
  return held([
    [`the checks hold, none a warning: ${checks.map((c) => `${c.name} — ${c.evidence}`).join(' · ')}`, all([checks.length > 0, checks.every((c) => c.ok && c.warning !== true)])],
    [`the goal opened the app on :${String(RUN_PORT)}`, r.calls.some((c) => c.type === 'navigate' && c.url.startsWith(`http://127.0.0.1:${String(RUN_PORT)}`))],
    [`the own Chrome did it: ${s.logged.find((l) => l.includes('own Chrome')) ?? 'nothing logged'}`, s.logged.some((l) => l.includes('own Chrome up'))],
  ]);
};

/** The login page sets a cookie; the Chrome is closed and launched again on its profile — a daemon restart —
 *  and the account page still says who. */
const loginSurvives = async (s: OwnStand, f: Fixtures): Promise<Case> => {
  const login = await readPage(s.link(), `${f.mine.origin}/login`);
  const before = await readPage(s.link(), `${f.mine.origin}/account`);
  const ups = s.logged.filter((l) => l.includes('own Chrome up')).length;
  await s.own.stop();
  const tabsDown = s.own.tabs();
  const after = await readPage(s.link(), `${f.mine.origin}/account`);
  const relaunched = s.logged.filter((l) => l.includes('own Chrome up')).length;
  return held([
    [`signed in: ${linesOf(login).join(' / ')}`, login.ok && linesOf(login).includes('You are signed in now.')],
    [`the account page knows: ${linesOf(before).join(' / ')}`, linesOf(before).includes(`signed in as ${USER}`)],
    [`the Chrome closed (${String(tabsDown)} tabs) and launched again on its profile (${String(relaunched - ups)} launch)`, all([tabsDown === 0, relaunched === ups + 1, s.own.tabs() > 0])],
    [`and still knows: ${linesOf(after).join(' / ')}`, linesOf(after).includes(`signed in as ${USER}`)],
  ]);
};

await runEval<Checks>({
  id: 'e104',
  casesPath: 'src/evals/sets/e104.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: every E97 and E98 case passes on the own Chrome with the extension absent · a capture is a JPEG of the viewport · a run-mode check reaches :5173 · a login survives the Chrome closed and launched again on its profile',
  run: () =>
    onOwnChrome('e104', serveAll, (s, chrome, f) => [
      ...sharedCases(s, chrome, f),
      ['e104-capture', () => capture(s, f)],
      ['e104-run-port', () => runPort(s, f)],
      ['e104-login-survives', () => loginSurvives(s, f)],
    ]),
});
