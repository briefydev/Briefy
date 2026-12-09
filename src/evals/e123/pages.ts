// The fixture app E123 drives (T40's gate): E98's pages as they are, and `/dialogs` — a page whose buttons
// open the browser's own boxes. Save `confirm`s and saves only on OK; Rename `prompt`s for a name; Notice
// `alert`s; Leave is a link to `/list` behind a `beforeunload` handler, so leaving asks "leave this page?" —
// once the page has had a real press, since the browser shows that box only after a person has touched the
// page. What each box was answered with is said in `#out` and counted where E98 counts it.
import { serveApp, type Fixture } from '../app-fixture.js';
import { E98_APP } from '../e98/pages.js';
import { fixturePage as page } from '../list-app.js';

const dialogs = page(
  'Dialogs — fixture',
  `<main><h1>Dialogs</h1>
<button type="button" id="save">Save</button> <button type="button" id="rename">Rename</button> <button type="button" id="notice">Notice</button> <a id="leave" href="/list">Leave</a>
<p id="out"></p></main>`,
  `const out = document.querySelector('#out');
document.querySelector('#save').addEventListener('click', () => { const ok = confirm('Save it?'); if (ok) window.counts.saves += 1; out.textContent = ok ? 'Saved' : 'Not saved'; });
document.querySelector('#rename').addEventListener('click', () => { const name = prompt('New name?', 'Untitled'); out.textContent = name === null ? 'Not renamed' : 'Renamed to ' + name; });
document.querySelector('#notice').addEventListener('click', () => { alert('Heads up'); window.counts.clicks += 1; out.textContent = 'Noticed'; });
window.addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = 'leave?'; });`,
);

/** E98's app and the dialogs page on a free loopback port. */
export const serveFixture = (): Promise<Fixture> => serveApp({ ...E98_APP, routes: { ...E98_APP.routes, '/dialogs': dialogs } });
