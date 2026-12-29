// The fixture app E97 reads (T4's gate): served on a loopback port by node itself, so the eval owns every byte.
// `/app` is a small single-page app — a nav that swaps the panel with `pushState`, a form, a modal, a virtual list
// that renders a window of a thousand rows, buttons that fetch, fail a fetch, and say something on the console;
// `/docs` is a docs page with the chrome a docs page has — a header with its nav, a sidebar, a footer — around a
// short article; `/table` is a page whose content is one table; `/many` has more buttons than a snapshot lists.
import { serveApp, type Fixture } from '../../app-fixture.js';

const SLOW_MS = 1500;
const ROWS = 1000;
const WINDOW = 30;
export const MANY = 1000;
const TABLE_ROWS = 6;
const PRICE_STEP = 10;
const SEAT_STEP = 5;

const page = (title: string, body: string, script = ''): string => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>[hidden]{display:none}</style></head><body>${body}<script>${script}</script></body></html>`;

const app = page(
  'Fixture app',
  `<header><nav aria-label="Site"><a href="/app" data-panel="home">Home</a> <a href="/app/reports" data-panel="reports">Reports</a> <a href="/app/settings" data-panel="settings">Settings</a></nav></header>
<main>
<h1 id="title">Home</h1>
<section id="panel-home">
<form aria-label="Profile">
<label>Name <input id="name" value="Ada"></label>
<label for="email">Email</label><input id="email" type="email" placeholder="you@example.com">
<label>Password <input id="password" type="password" value="hunter2"></label>
<label><input id="news" type="checkbox" checked> Newsletter</label>
<label>Plan <select id="plan"><option>Free</option><option selected>Pro</option></select></label>
<label>Notes <textarea id="notes">a note</textarea></label>
<button type="button" id="save">Save</button>
<button type="button" id="open">Open dialog</button>
<button type="button" id="grow">Grow the list</button>
<button type="button" id="slow">Slow fetch</button>
<button type="button" id="missing">Missing fetch</button>
<button type="button" id="shout">Shout</button>
</form>
<dialog id="modal"><p>Are you sure?</p><button type="button" id="yes">Yes</button><button type="button" id="no">No</button></dialog>
</section>
<section id="panel-reports" hidden><h2>Reports</h2><p>Nothing to report.</p><a href="/app/reports/1">Report 1</a></section>
<section id="panel-settings" hidden><h2>Settings</h2><label>Theme <select id="theme"><option>Light</option><option>Dark</option></select></label></section>
<ul id="list" aria-label="Rows"></ul>
</main>
<footer><a href="/about">About</a></footer>`,
  `const list = document.querySelector('#list');
let from = 0;
const render = () => { list.innerHTML = ''; for (let i = from; i < Math.min(${String(ROWS)}, from + ${String(WINDOW)}); i += 1) { const li = document.createElement('li'); li.innerHTML = '<button type="button">Row ' + i + '</button>'; list.appendChild(li); } };
render();
const show = (name) => { for (const s of document.querySelectorAll('section[id^="panel-"]')) s.hidden = s.id !== 'panel-' + name; document.querySelector('#title').textContent = name[0].toUpperCase() + name.slice(1); };
for (const a of document.querySelectorAll('nav a')) a.addEventListener('click', (e) => { e.preventDefault(); history.pushState({}, '', a.getAttribute('href')); show(a.dataset.panel); });
document.querySelector('#open').addEventListener('click', () => document.querySelector('#modal').showModal());
document.querySelector('#yes').addEventListener('click', () => document.querySelector('#modal').close());
document.querySelector('#no').addEventListener('click', () => document.querySelector('#modal').close());
document.querySelector('#grow').addEventListener('click', () => { let n = 0; const t = setInterval(() => { const li = document.createElement('li'); li.textContent = 'grown ' + n; list.appendChild(li); window.lastGrowAt = Date.now(); n += 1; if (n === 10) clearInterval(t); }, 50); });
document.querySelector('#slow').addEventListener('click', () => { fetch('/api/slow').then((r) => r.json()).then((j) => { document.querySelector('#title').textContent = j.word; }); });
document.querySelector('#missing').addEventListener('click', () => { fetch('/api/missing').catch(() => {}); });
document.querySelector('#shout').addEventListener('click', () => { console.error('boom', 42); });
window.scrollList = (start) => { from = start; render(); };`,
);

const docs = page(
  'Getting started — Fixture docs',
  `<header><a href="/">Fixture</a><nav aria-label="Docs"><a href="/docs">Guide</a><a href="/api">API</a><a href="/blog">Blog</a></nav><input type="search" placeholder="Search the docs"></header>
<aside><nav aria-label="Sidebar"><ul>${Array.from({ length: 12 }, (_, i) => `<li><a href="/docs/${String(i)}">Chapter ${String(i + 1)}</a></li>`).join('')}</ul></nav></aside>
<main><article><h1>Getting started</h1><p>Install the tool with one command and run it in your project.</p><pre>npm install -g fixture
fixture init</pre><h2>Configuration</h2><p>The config file is <code>fixture.json</code> at the root.</p><ul><li>port: where the server listens</li><li>token: what a client must show</li></ul><p>That is all there is to it.</p></article></main>
<footer><p>© Fixture · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></p></footer>`,
);

const table = page(
  'Plans — Fixture',
  `<nav><a href="/">Home</a></nav><main><h1>Plans</h1><table><tr><th>Plan</th><th>Price</th><th>Seats</th></tr>${Array.from({ length: TABLE_ROWS }, (_, i) => `<tr><td>Plan ${String(i + 1)}</td><td>$${String((i + 1) * PRICE_STEP)}</td><td>${String((i + 1) * SEAT_STEP)}</td></tr>`).join('')}</table></main>`,
);

const many = page('Many buttons', `<main>${Array.from({ length: MANY }, (_, i) => `<button type="button">Button ${String(i + 1)}</button>`).join('')}</main>`);

const ROUTES: Readonly<Record<string, string>> = { '/app': app, '/docs': docs, '/table': table, '/many': many };

export type { Fixture } from '../../app-fixture.js';

/** The app on a free loopback port. */
export const serveFixture = (): Promise<Fixture> => serveApp({ routes: ROUTES, spa: '/app', apis: { '/api/slow': { ms: SLOW_MS, body: { word: 'Fetched' } } } });
