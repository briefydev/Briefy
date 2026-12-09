// The three sites E102 drives (T9's gate): one login shape, three documents that share none of their DOM. `a`
// is a form with labelled fields and a `Sign in` button; `b` a card under a site header, its fields named by
// aria-label, a `Forgot?` link before its `Log in` button and a route of its own after; `c` a table with
// `for`-labelled cells, a `Remember me` box and a `Sign up` button ahead of `Sign in`. Each lets `ada@example.com`
// in with `hunter2`, moves its route and says `Welcome, ada`; anything else is `Wrong email or password`.
// Served on three loopback ports by node itself — three origins, so the flows are three sites' (T8's key).
import { serveApp, type Fixture } from '../app-fixture.js';
import { fixturePage as page } from '../list-app.js';

export const USER = 'ada@example.com';
export const PASSWORD = 'hunter2';
export const WELCOME = 'Welcome, ada';

/** The login, the same on every site: the two fields by id, the button by id, the route it moves to. */
const login = (to: string): string =>
  `document.querySelector('#go').addEventListener('click', () => { window.counts.clicks += 1; const ok = document.querySelector('#email').value === ${JSON.stringify(USER)} && document.querySelector('#pw').value === ${JSON.stringify(PASSWORD)}; if (!ok) { document.querySelector('#out').textContent = 'Wrong email or password'; return; } history.pushState({}, '', ${JSON.stringify(to)}); document.querySelector('main').innerHTML = '<h1>${WELCOME}</h1><p>You are in.</p>'; });`;

const a = page('Plain — fixture', `<main><h1>Sign in</h1><form id="f"><label>Email <input id="email"></label> <label>Password <input id="pw" type="password"></label> <button type="button" id="go">Sign in</button></form><p id="out"></p></main>`, login('/home'));

const b = page(
  'Card — fixture',
  `<header><nav aria-label="Site"><a href="/">Home</a> <a href="/pricing">Pricing</a></nav></header><main><div class="card"><h2>Welcome back</h2><p>Members only.</p><input aria-label="Username" placeholder="Username" id="email"> <input aria-label="Password" placeholder="Password" type="password" id="pw"> <a href="#" id="forgot">Forgot?</a> <button type="button" id="go">Log in</button><p id="out"></p></div></main>`,
  login('/dashboard'),
);

const c = page(
  'Table — fixture',
  `<main><section><h2>Members area</h2><table><tr><td><label for="email">Email address</label></td><td><input id="email"></td></tr><tr><td><label for="pw">Password</label></td><td><input id="pw" type="password"></td></tr></table><label><input type="checkbox" id="remember"> Remember me</label> <button type="button" id="signup">Sign up</button> <button type="button" id="go">Sign in</button><p id="out"></p></section></main>`,
  login('/app'),
);

export type Sites = { readonly a: Fixture; readonly b: Fixture; readonly c: Fixture; readonly close: () => Promise<void> };

/** The three sites, each on a free loopback port. */
export const serveSites = async (): Promise<Sites> => {
  const [sa, sb, sc] = await Promise.all([serveApp({ routes: { '/': a } }), serveApp({ routes: { '/': b } }), serveApp({ routes: { '/': c } })]);
  return { a: sa, b: sb, c: sc, close: async () => { await Promise.all([sa.close(), sb.close(), sc.close()]); } };
};
