// The fixture E151 drives (2026-09-24, the LinkedIn and DevShow Lisbon faults): `/featured` is a profile's Featured
// list with one card, "lumen", its Delete button taking the card away for good and an Add link form; `/pane` is
// an app whose window never scrolls — its main pane does, as LinkedIn's, Gmail's and Slack's do — with the
// Featured heading below the fold and a line that says how far the pane has moved.
import { serveApp, type Fixture } from '../app-fixture.js';
import { fixturePage as page } from '../list-app.js';

const featured = page(
  'Featured — fixture',
  `<main><h1>Featured</h1><ul id="cards" aria-label="Featured items"><li id="lumen">lumen: Hedera Open Source <button type="button" id="del">Delete lumen</button></li></ul>
<label>Link <input id="url"></label> <button type="button" id="add">Add link</button><p id="out"></p></main>`,
  `document.querySelector('#del').addEventListener('click', () => { document.querySelector('#lumen').remove(); document.querySelector('#out').textContent = 'Card removed'; });
document.querySelector('#add').addEventListener('click', () => { const li = document.createElement('li'); li.textContent = document.querySelector('#url').value; document.querySelector('#cards').append(li); });`,
);

const pane = page(
  'Pane — fixture',
  `<style>html,body{height:100%;margin:0;overflow:hidden}#pane{height:90vh;overflow-y:auto}</style>
<div id="pane" role="main"><h1>Profile</h1><p id="moved">pane at 0</p><div style="height:2600px">About me</div><h2>Featured</h2><p>lumen</p></div>`,
  `const pane = document.querySelector('#pane');
pane.addEventListener('scroll', () => { document.querySelector('#moved').textContent = 'pane at ' + Math.round(pane.scrollTop) + ', window at ' + Math.round(window.scrollY); });`,
);

/** An event page whose dashboard never goes quiet — a clock redrawn every frame, as a live page's is — with the
 *  status one tab away: the Dashboard link shows it. */
const event = page(
  'Event — fixture',
  `<main><h1>Lisbon</h1><nav aria-label="Event"><a href="/event" id="overview">Overview</a> <a href="/event/home" id="dash">Dashboard</a></nav><p>Apply to attend</p><p>Live <span id="clock"></span></p><p id="status"></p></main>`,
  `const tick = () => { document.querySelector('#clock').textContent = String(performance.now()); requestAnimationFrame(tick); };
requestAnimationFrame(tick);
document.querySelector('#dash').addEventListener('click', (e) => { e.preventDefault(); document.querySelector('#status').textContent = 'Your application is still being reviewed.'; });`,
);

/** The pages on a free loopback port. */
export const serveFixture = (): Promise<Fixture> => serveApp({ routes: { '/featured': featured, '/pane': pane, '/event': event } });
