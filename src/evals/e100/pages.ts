// The fixture app E100 drives (T8's gate): served on a loopback port by node itself, so the eval owns every
// byte and can change its mind between two runs of one goal. `/list` is E98's list app — a known-shape flow
// across two panels. `/moved-a`, `/moved-b` and `/moved-c` are one screen three ways: the button as it was,
// the button moved to the footer with its words kept, the button shortened from "Continue now" to
// "Continue". `/items` fetches its rows from `/api/items` with the session cookie the page sets — the API
// answers 401 without it — and the eval can turn that API to 500 and the heading from "Items" to "Things".
import { serveApp, type Fixture } from '../app-fixture.js';
import { fixturePage as page, listPage as list } from '../list-app.js';

const SAVE_MS = 300;
const UNAUTHORISED = 401;
const OK = 200;
const COOKIE = 'session=e100; SameSite=Lax; Path=/';

/** What the eval can change under a kept flow. */
export type State = { items: number; heading: string };

const movedScript = `document.querySelector('#start').addEventListener('click', (e) => { window.counts.clicks += 1; e.target.disabled = true; document.querySelector('#out').textContent = 'started'; });
document.querySelector('#continue').addEventListener('click', () => { window.counts.clicks += 1; document.querySelector('#out').innerHTML = 'Done <a href="#" id="again">Again</a>'; });`;
const movedA = page('Moved — fixture', `<main><h1>Moved</h1><div id="box"><button type="button" id="start">Start</button> <button type="button" id="continue">Continue now</button></div><p id="out"></p></main>`, movedScript);
const movedB = page('Moved — fixture', `<main><h1>Moved</h1><div id="box"><button type="button" id="start">Start</button> <button type="button" id="undo">Undo</button></div><p id="out"></p></main><footer><button type="button" id="continue">Continue now</button></footer>`, movedScript);
const movedC = page('Moved — fixture', `<main><h1>Moved</h1><div id="box"><button type="button" id="start">Start</button> <button type="button" id="continue">Continue</button></div><p id="out"></p></main>`, movedScript);

const items = (heading: string): string =>
  page(
    'Items — fixture',
    `<main><h1 id="heading">${heading}</h1><ul id="items" aria-label="Items"></ul><p id="status"></p></main>`,
    `fetch('/api/items').then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then((rows) => { for (const row of rows) { const li = document.createElement('li'); li.textContent = row; document.querySelector('#items').appendChild(li); } }).catch((e) => { document.querySelector('#status').textContent = 'could not load: ' + e.message; });`,
  );

/** The app on a free loopback port, with the state the eval turns. */
export const serveFixture = async (): Promise<Fixture & { readonly state: State }> => {
  const state: State = { items: OK, heading: 'Items' };
  const f = await serveApp({
    spa: '/list',
    cookie: COOKIE,
    apis: {
      '/api/save': { ms: SAVE_MS, body: { saved: true } },
      '/api/items': (req) => (req.cookie.includes('session=e100') ? { status: state.items, body: state.items === OK ? ['Milk', 'Eggs'] : { error: 'down' } } : { status: UNAUTHORISED, body: { error: 'no session' } }),
    },
    routes: { '/list': list, '/moved-a': movedA, '/moved-b': movedB, '/moved-c': movedC, '/items': () => items(state.heading) },
  });
  return { ...f, state };
};
