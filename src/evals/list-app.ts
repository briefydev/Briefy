// The list app two browser evals drive (E98, E100; R7): a small app with a known-shape flow across two panels —
// add an item, then save a setting under a route the first snapshot cannot see — and the planner's script for
// it: six acts on one turn, the second panel's elements named by their words.
import { refIn } from './kit.js';

const page = (title: string, body: string, script = ''): string => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>[hidden]{display:none}</style></head><body>${body}<script>window.counts = { adds: 0, saves: 0, clicks: 0 };${script}</script></body></html>`;

/** A page of a fixture app: its title, its body, its script, with the counts every page keeps. */
export const fixturePage = page;

/** What E101 changes between a recording and its replay (T7): the heading, and where Settings lives. */
export type ListApp = { readonly title: string; readonly settingsPath: string; readonly save: string };

export const listApp = (o: ListApp): string => page(
  'List — fixture',
  `<main>
<h1 id="title">${o.title}</h1>
<nav aria-label="Site"><a href="/list" data-panel="home">Home</a> <a href="${o.settingsPath}" data-panel="settings">Settings</a></nav>
<section id="panel-home">
<label>New item <input id="new"></label> <button type="button" id="add">Add</button>
<ul id="list" aria-label="Items"></ul>
</section>
<section id="panel-settings" hidden>
<h2>Settings</h2>
<label>Theme <select id="theme"><option>Light</option><option>Dark</option></select></label>
<button type="button" id="save">${o.save}</button>
<p id="saved"></p>
</section>
</main>`,
  `const show = (name) => { for (const s of document.querySelectorAll('section[id^="panel-"]')) s.hidden = s.id !== 'panel-' + name; };
for (const a of document.querySelectorAll('nav a')) a.addEventListener('click', (e) => { e.preventDefault(); history.pushState({}, '', a.getAttribute('href')); show(a.dataset.panel); });
document.querySelector('#add').addEventListener('click', () => { const v = document.querySelector('#new').value.trim(); if (v === '') return; const li = document.createElement('li'); li.textContent = v; document.querySelector('#list').appendChild(li); document.querySelector('#new').value = ''; window.counts.adds += 1; });
document.querySelector('#save').addEventListener('click', () => { fetch('/api/save').then((r) => r.json()).then(() => { document.querySelector('#saved').textContent = 'Saved: ' + document.querySelector('#theme').value; window.counts.saves += 1; }); });`,
);

/** The list app as E98 and E100 drive it. */
export const listPage = listApp({ title: 'List', settingsPath: '/list/settings', save: 'Save' });

/** The planner's answer for the list app, with the refs read off the tree the prompt carries. */
export const listFlow = (p: string): unknown => ({
  steps: [
    { step: 'type', ref: refIn(p, /textbox "New item" \[(e\d+)\]/u), text: 'Buy milk' },
    { step: 'click', ref: refIn(p, /button "Add" \[(e\d+)\]/u) },
    { step: 'wait', signal: 'idle' },
    { step: 'expect', fact: 'text', value: 'Buy milk' },
    { step: 'click', ref: refIn(p, /link "Settings" \[(e\d+)\]/u) },
    { step: 'wait', signal: 'route', value: '/list/settings' },
    { step: 'select', name: 'Theme', value: 'Dark' },
    { step: 'click', name: 'Save', role: 'button' },
    { step: 'wait', signal: 'idle' },
    { step: 'expect', fact: 'text', value: 'Saved: Dark' },
  ],
});
