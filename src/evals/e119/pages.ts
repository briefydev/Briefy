// The fixture app E119 drives (T47's gate): E98's pages as they are, and `/renamed` — a note field and a Save
// whose first press replaces it with a new button called "Keep": no word in common, so text match cannot find
// it, and the only way to the second press without a re-plan is to pick it off the tree. A save is a save, the
// press on Keep is a click, and `#out` says what happened.
import { serveApp, type Fixture } from '../app-fixture.js';
import { E98_APP } from '../e98/pages.js';
import { fixturePage as page } from '../list-app.js';

const renamed = page(
  'Renamed — fixture',
  `<main><h1>Renamed</h1><label>Note <input id="note"></label> <span id="slot"><button type="button" id="save">Save</button></span><p id="out"></p></main>`,
  `const slot = document.querySelector('#slot');
document.querySelector('#save').addEventListener('click', () => {
  window.counts.saves += 1;
  document.querySelector('#out').textContent = 'Saved';
  slot.innerHTML = '<button type="button" id="keep">Keep</button>';
  document.querySelector('#keep').addEventListener('click', () => { window.counts.clicks += 1; document.querySelector('#out').textContent = 'Saved · Kept'; });
});`,
);

/** E98's app and the renamed page on a free loopback port. */
export const serveFixture = (): Promise<Fixture> => serveApp({ ...E98_APP, routes: { ...E98_APP.routes, '/renamed': renamed } });
