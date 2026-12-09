// The fixtures E104 drives (T11's gate): E97's app and E98's app, served as they are, so their cases run
// unchanged on the own Chrome; a login page that sets a cookie and an account page that says who the cookie
// is, for the login that has to survive a restart; and an app on 5173, the port a run task's dev server takes,
// for the run-mode check that has to reach it with no extension anywhere.
import { serveApp, type Fixture } from '../app-fixture.js';
import type { Checks } from '../kit.js';
import type { Chrome } from '../browser-fixture.js';
import type { Eyes } from '../browser-stand.js';
import { e97Cases } from '../e97/cases.js';
import { e98Cases } from '../e98/cases.js';
import { serveFixture as serveE97 } from '../e97/pages.js';
import { serveFixture as serveE98 } from '../e98/pages.js';
import { fixturePage as page } from '../list-app.js';

const OK = 200;
const DAY_S = 86_400;
/** The port a run task's dev server is expected on (the spec's gate). */
export const RUN_PORT = 5173;
export const USER = 'ada';
const COOKIE = `session=${USER}; Path=/; Max-Age=${String(DAY_S)}`;

const login = page('Login — fixture', `<main><h1>Login</h1><p>You are signed in now.</p></main>`);
/** The account page: who the cookie says, read back through `/api/me` (E126 signs in to it too). */
export const account = page(
  'Account — fixture',
  `<main><h1>Account</h1><p id="who">checking…</p></main>`,
  `fetch('/api/me').then((r) => r.json()).then((me) => { document.querySelector('#who').textContent = me.who === 'nobody' ? 'not signed in' : 'signed in as ' + me.who; });`,
);
const app = page('Dev server — fixture', `<main><h1>Welcome</h1><p>The dev server on ${String(RUN_PORT)} answers.</p></main>`);

/** Who the cookie says, or nobody. */
export const me = (req: { readonly cookie: string }): { readonly status: number; readonly body: unknown } => ({ status: OK, body: { who: req.cookie.includes(`session=${USER}`) ? USER : 'nobody' } });

export type Fixtures = { readonly e97: Fixture; readonly e98: Fixture; readonly mine: Fixture; readonly run: Fixture | null; readonly close: () => Promise<void> };

/** Every fixture up; the one on 5173 null when the port is taken on this machine, which the case then says. */
export const serveAll = async (): Promise<Fixtures> => {
  const e97 = await serveE97();
  const e98 = await serveE98();
  const mine = await serveApp({ routes: { '/login': login, '/account': account }, apis: { '/api/me': me }, cookie: COOKIE, cookiePath: '/login' });
  const run = await serveApp({ routes: { '/': app }, port: RUN_PORT }).catch(() => null);
  return { e97, e98, mine, run, close: async () => { await Promise.all([e97.close(), e98.close(), mine.close(), run?.close()]); } };
};

/** E97's four cases and E98's eight, on whichever stand (E104: the own Chrome; E124: the door), unchanged. */
export const sharedCases = (s: Eyes, chrome: Chrome, f: Fixtures): readonly (readonly [string, () => Promise<Checks & { readonly ok: boolean }>])[] => [...e97Cases(s, chrome, f.e97), ...e98Cases(s, chrome, f.e98)];
