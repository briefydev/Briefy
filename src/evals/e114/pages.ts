// The fixture app E114 drives (T45's gate): E98's pages as they are — the six-act flow on `/list` is the clock
// — and three of its own. `/suggest` is a combobox whose options arrive `OPTIONS_AFTER_MS` after the typing, so a
// plan with no wait step reaches one only if the runner waited for it by name; `/pieces` renders two pieces on
// timers after a click — no request in flight, nothing on the screen for a while — so the frame rule (`idle`)
// returns before the second piece and the old rule (`quiet`) after it; `/slow` waits `VENDOR_MS` for a script
// the way a page waits for its bundle — long enough for the facts hook to be in on either backend — then
// fetches its words as it loads and shows them `SLOW_MS` later, so a navigate that settles on the load with its
// requests answered reads them a frame after, and one that waited for silence paid `IDLE_MS` more.
import { serveApp, type Fixture } from '../app-fixture.js';
import { E98_APP } from '../e98/pages.js';
import { fixturePage as page } from '../list-app.js';

/** How long the combobox takes to show its options once typed into: under `OPTIONS_MS`, past a frame. */
const OPTIONS_AFTER_MS = 120;
/** The two pieces `/pieces` renders after the click, on timers. */
const PIECE_ONE_MS = 200;
export const PIECE_TWO_MS = 700;
/** How long `/slow`'s page waits for its script before it runs, and how long its one request takes. */
export const VENDOR_MS = 150;
export const SLOW_MS = 300;

const suggest = page(
  'Suggest — fixture',
  `<main><h1>Suggest</h1><label>Item <input id="q" role="combobox" aria-autocomplete="list" aria-controls="opts" aria-expanded="false" autocomplete="off"></label><ul id="opts" role="listbox" aria-label="Suggestions"></ul><p id="out"></p></main>`,
  `const ITEMS = ['Milk', 'Mint', 'Muesli', 'Bread'];
const q = document.querySelector('#q');
const opts = document.querySelector('#opts');
q.addEventListener('input', () => {
  opts.innerHTML = '';
  q.setAttribute('aria-expanded', 'false');
  const want = q.value.trim().toLowerCase();
  if (want === '') return;
  setTimeout(() => {
    for (const item of ITEMS.filter((i) => i.toLowerCase().startsWith(want))) {
      const li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.setAttribute('tabindex', '-1');
      li.textContent = item;
      li.addEventListener('click', () => { window.counts.clicks += 1; document.querySelector('#out').textContent = 'Chose: ' + item; opts.innerHTML = ''; });
      opts.appendChild(li);
    }
    q.setAttribute('aria-expanded', 'true');
  }, ${String(OPTIONS_AFTER_MS)});
});`,
);

const pieces = page(
  'Pieces — fixture',
  `<main><h1>Pieces</h1><button type="button" id="load">Load</button><div id="out"></div></main>`,
  `const out = document.querySelector('#out');
const piece = (text) => { const p = document.createElement('p'); p.textContent = text; out.appendChild(p); };
document.querySelector('#load').addEventListener('click', () => {
  window.counts.clicks += 1;
  setTimeout(() => { piece('one'); }, ${String(PIECE_ONE_MS)});
  setTimeout(() => { piece('two'); }, ${String(PIECE_TWO_MS)});
});`,
);

/** The script the parser waits for answers `{}` after `VENDOR_MS`; refused or run, the wait is the point. */
const slow = page(
  'Slow — fixture',
  `<main><h1>Slow</h1><p id="out">Loading…</p></main><script src="/api/vendor"></script>`,
  `fetch('/api/slow').then((r) => r.json()).then((j) => { document.querySelector('#out').textContent = 'Loaded: ' + j.n; });`,
);

/** E98's app and the three pages on a free loopback port. */
export const serveFixture = (): Promise<Fixture> => serveApp({ ...E98_APP, apis: { ...E98_APP.apis, '/api/vendor': { ms: VENDOR_MS, body: {} }, '/api/slow': { ms: SLOW_MS, body: { n: 1 } } }, routes: { ...E98_APP.routes, '/suggest': suggest, '/pieces': pieces, '/slow': slow } });
