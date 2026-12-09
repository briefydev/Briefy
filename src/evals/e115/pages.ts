// The fixture app E115 drives (T37's gate): E98's pages as they are, and `/covered` — a settings page whose
// Save button lies under a cookie banner: a fixed dialog across the top of the page, with its own OK button that
// takes it away. The Save button's words are in a span of their own, so a press that lands within the element
// is the other shape a hit-test has to let through. What each button did is counted where E98 counts it.
import { serveApp, type Fixture } from '../app-fixture.js';
import { E98_APP } from '../e98/pages.js';
import { fixturePage as page } from '../list-app.js';

const covered = page(
  'Covered — fixture',
  `<main><h1>Covered</h1><p>Your settings are below.</p><button type="button" id="save"><span>Save</span></button><p id="out"></p></main>
<div role="dialog" aria-label="Cookies" id="consent" style="position:fixed;top:0;left:0;right:0;height:240px;background:#fff;border-bottom:1px solid #999"><p>We use cookies.</p><button type="button" id="ok">OK</button></div>`,
  `document.querySelector('#save').addEventListener('click', () => { window.counts.saves += 1; document.querySelector('#out').textContent = 'Saved'; });
document.querySelector('#ok').addEventListener('click', () => { window.counts.clicks += 1; document.querySelector('#consent').remove(); });`,
);

/** E98's app and the covered page on a free loopback port. */
export const serveFixture = (): Promise<Fixture> => serveApp({ ...E98_APP, routes: { ...E98_APP.routes, '/covered': covered } });
