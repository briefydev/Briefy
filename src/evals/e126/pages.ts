// The fixture E126 drives (T43's gate): a sign-in page with a username field, a password field and a Sign in
// button — the page itself checks the two against the one account it knows, sets the session cookie and moves to
// the account page, which reads the cookie back through `/api/me` and says who is signed in. The password the
// page expects lives in the page's own script, where no tree and no words read it.
import { serveApp, type Fixture } from '../app-fixture.js';
import { account, me, USER } from '../e104/pages.js';
import { fixturePage as page } from '../list-app.js';

export { USER };

/** The one password the page accepts — what `/login` keeps, and what must appear in no line of Briefy's. */
export const PASSWORD = 'correct horse battery staple 7';

const signin = page(
  'Sign in — fixture',
  `<main><h1>Sign in</h1><form id="f"><label>Username <input id="u" name="username" autocomplete="username"></label><label>Password <input id="p" name="password" type="password" autocomplete="current-password"></label><button type="submit">Sign in</button></form><p id="out"></p></main>`,
  `const f = document.querySelector('#f'); f.addEventListener('submit', (e) => { e.preventDefault(); const u = document.querySelector('#u').value; const p = document.querySelector('#p').value; if (u === ${JSON.stringify(USER)} && p === ${JSON.stringify(PASSWORD)}) { document.cookie = 'session=' + u + '; Path=/'; location.href = '/account'; } else { document.querySelector('#out').textContent = 'Wrong username or password.'; } });`,
);
export const serveFixture = (): Promise<Fixture> => serveApp({ routes: { '/signin': signin, '/account': account }, apis: { '/api/me': me } });
