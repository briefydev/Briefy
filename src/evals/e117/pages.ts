// The fixture app E117 drives (T46's gate): E98's pages as they are, and `/relabel` — a list of people, a Delete
// in every row, a note field and a Save. The first Delete does what a framework keyed by index does: the rows
// left are re-rendered in place — the same `<li>`s, the same buttons, the next names written into them — so a
// button's ref lives on while the row it deletes is another person's; and the Save says "Save changes" from
// then on, the same button under a new label. What each button did is counted where E98 counts it: a delete is
// a click, the names deleted are in `#out`, a save is a save.
import { serveApp, type Fixture } from '../app-fixture.js';
import { E98_APP } from '../e98/pages.js';
import { fixturePage as page } from '../list-app.js';

const relabel = page(
  'Relabel — fixture',
  `<main><h1>People</h1>
<ul id="people"><li><span>Alice</span> <button type="button" class="del">Delete</button></li><li><span>Bob</span> <button type="button" class="del">Delete</button></li><li><span>Carol</span> <button type="button" class="del">Delete</button></li></ul>
<label>Note <input id="note"></label> <button type="button" id="save">Save</button>
<p id="out"></p></main>`,
  `let people = ['Alice', 'Bob', 'Carol'];
const deleted = [];
const render = () => {
  const rows = [...document.querySelectorAll('#people li')];
  rows.forEach((li, i) => { if (i < people.length) li.querySelector('span').textContent = people[i]; else li.remove(); });
};
for (const b of document.querySelectorAll('.del')) b.addEventListener('click', () => {
  window.counts.clicks += 1;
  deleted.push(b.parentElement.querySelector('span').textContent);
  people = people.filter((p) => !deleted.includes(p));
  document.querySelector('#out').textContent = deleted.join(', ');
  document.querySelector('#save').textContent = 'Save changes';
  render();
});
document.querySelector('#save').addEventListener('click', () => { window.counts.saves += 1; document.querySelector('#out').textContent += ' · Saved'; });`,
);

/** E98's app and the relabel page on a free loopback port. */
export const serveFixture = (): Promise<Fixture> => serveApp({ ...E98_APP, routes: { ...E98_APP.routes, '/relabel': relabel } });
