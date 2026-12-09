// The fixture E152 drives (2026-09-24, "beat Jev in every area"): a shop whose search is a GET form — `/shop` has the
// box, `/search?q=` draws "Results for …" and asks `/api/items?q=` for its items, as a site's own API; and `/lookup`,
// a search with no API — `/found?name=` draws the name from its address alone, so its answers carry no words.
import { serveApp, type Fixture } from '../app-fixture.js';
import { fixturePage as page } from '../list-app.js';

const shop = page('Shop — fixture', '<main><h1>Shop</h1><form action="/search" method="get" role="search"><input type="search" name="q" aria-label="Search the shop"> <button>Search</button></form></main>', '');

const search = page(
  'Search — fixture',
  '<main><h1 id="head"></h1><ul id="items" aria-label="Items"></ul></main>',
  `const q = new URLSearchParams(location.search).get('q') ?? '';
document.querySelector('#head').textContent = 'Results for ' + q;
fetch('/api/items?q=' + encodeURIComponent(q)).then((r) => r.json()).then((j) => { for (const t of j.items) { const li = document.createElement('li'); li.textContent = t; document.querySelector('#items').append(li); } });`,
);

const lookup = page('Lookup — fixture', '<main><h1>Lookup</h1><form action="/found" method="get"><input type="search" name="name" aria-label="Look up a name"> <button>Find</button></form></main>', '');
const found = page('Found — fixture', '<main><h1 id="head"></h1></main>', `document.querySelector('#head').textContent = 'Found ' + (new URLSearchParams(location.search).get('name') ?? '');`);

/** The pages on a free loopback port. */
export const serveFixture = (): Promise<Fixture> =>
  serveApp({
    routes: { '/shop': shop, '/search': search, '/lookup': lookup, '/found': found },
    apis: { '/api/items': ({ query }) => ({ status: 200, body: { items: [`${query.get('q') ?? ''} — size S`, `${query.get('q') ?? ''} — size M`] } }) },
  });
