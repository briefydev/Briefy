// The fixture app E116 drives (T48's gate): E98's pages as they are, and `/wipe` — a list with a Delete all
// button, the press that cannot be taken back. The app is served on loopback, where nothing is irreversible
// (T51), and answers under a host of its own — a resolver rule on the Chrome's launch maps the name to
// loopback, no network — so the driver reads the press as a world change the way it would on a real site.
import { serveApp, type Fixture } from '../app-fixture.js';
import { E98_APP } from '../e98/pages.js';
import { fixturePage as page } from '../list-app.js';

const HOST = 'fixture.example';
/** The switch each stand's Chrome launches with: the host, answered by the fixture on loopback. */
export const RESOLVER: readonly string[] = [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`];
/** The fixture as the browser reaches it: the same port, under the host. */
export const under = (f: Fixture): Fixture => ({ ...f, origin: `http://${HOST}:${new URL(f.origin).port}` });

const wipe = page(
  'Wipe — fixture',
  `<main><h1>Wipe</h1><ul id="list" aria-label="Items"><li>milk</li><li>eggs</li></ul><button type="button" id="wipe">Delete all</button><p id="out"></p></main>`,
  `document.querySelector('#wipe').addEventListener('click', () => { window.counts.clicks += 1; document.querySelector('#list').innerHTML = ''; document.querySelector('#out').textContent = 'Gone'; });`,
);

/** E98's app and the wipe page on a free loopback port. */
export const serveFixture = (): Promise<Fixture> => serveApp({ ...E98_APP, routes: { ...E98_APP.routes, '/wipe': wipe } });
