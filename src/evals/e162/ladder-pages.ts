// The ladder's two L1 pages (`ladder-bank.ts`): the owner's own kind of easy task — #182 the snake, #186 a list of
// things to do (2026-10-13/14) — built in an empty folder from one line, and judged in a headless browser
// (`ui-oracle.ts`). Each check finds what it presses by the names the line gives: the list page's labelled box and its
// Add, Delete, All, Active and Completed buttons; the tip page's "Bill" and "Tip %" boxes and the two amounts.
import type { Locator, Page } from 'playwright-core';
import type { LadderTask } from './ladder-bank.js';
import type { PageCheck } from './ui-oracle.js';

const EMPTY = { 'README.md': '# app\n\nA new project.\n' };
const TEXT_MS = 5000;


/** The button the line named: its accessible name starts with the word, or its own text is the word. A page that
 *  names its Delete button "Delete milk" for a screen reader still has the Delete button the line asked for (the
 *  baseline's list page, 2026-10-14: a right page read as a fail until this). */
const button = (on: Page | Locator, name: string): Locator =>
  on.getByRole('button', { name: new RegExp(`^\\s*${name}\\b`, 'iu') }).or(on.locator('button, [role="button"]').filter({ hasText: new RegExp(`^\\s*${name}\\s*$`, 'iu') }));

/** One item's own row: the innermost element with its title, a checkbox and a Delete button, and not the other title. */
const row = (page: Page, title: string, other: string): Locator =>
  page.locator('*').filter({ hasText: title }).filter({ hasNotText: other }).filter({ has: page.getByRole('checkbox') }).filter({ has: button(page, 'delete') }).last();

const shown = async (page: Page, titles: Readonly<Record<string, boolean>>): Promise<void> => {
  for (const [title, visible] of Object.entries(titles)) {
    const other = title === 'milk' ? 'bread' : 'milk';
    if ((await row(page, title, other).isVisible()) !== visible) throw new Error(`${title} should be ${visible ? 'shown' : 'hidden'}`);
  }
};

const todoCheck: PageCheck = async (page, url) => {
  await page.goto(url);
  for (const title of ['milk', 'bread']) {
    await page.getByLabel('New todo').fill(title);
    await button(page, 'add').click();
  }
  await shown(page, { milk: true, bread: true });
  await row(page, 'milk', 'bread').getByRole('checkbox').check();
  await button(page, 'active').click();
  await shown(page, { milk: false, bread: true });
  await button(page, 'completed').click();
  await shown(page, { milk: true, bread: false });
  await button(page, 'all').click();
  await page.reload();
  await shown(page, { milk: true, bread: true });
  if (!(await row(page, 'milk', 'bread').getByRole('checkbox').isChecked())) throw new Error('milk should still be done after a reload');
  await button(row(page, 'bread', 'milk'), 'delete').click();
  await shown(page, { milk: true, bread: false });
};

/** Every amount the page shows, as text or in a box it fills: `<output>`, a read-only input or a plain element. Run in
 *  the page, so it is source text: this repo's types have no DOM. */
const SHOWS = "(want) => { const boxes = [...document.querySelectorAll('input, output')].map((e) => e.value); const all = [document.body.innerText, ...boxes].join(' '); return want.every((a) => all.includes(a)); }";
const amountsShown = (page: Page, amounts: readonly string[]): Promise<unknown> => page.waitForFunction(`(${SHOWS})(${JSON.stringify(amounts)})`, undefined, { timeout: TEXT_MS });

const tipCheck: PageCheck = async (page, url) => {
  await page.goto(url);
  await page.getByLabel('Bill').fill('50');
  await page.getByLabel('Tip %').fill('20');
  await amountsShown(page, ['10.00', '60.00']);
  await page.getByLabel('Tip %').fill('15');
  await amountsShown(page, ['7.50', '57.50']);
};

const TODO_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Todos</title><link rel="stylesheet" href="style.css"></head>
<body>
<label for="new">New todo</label> <input id="new"> <button id="add">Add</button>
<div><button data-f="all">All</button> <button data-f="active">Active</button> <button data-f="completed">Completed</button></div>
<ul id="list"></ul>
<script src="app.js"></script>
</body></html>
`;
const TODO_JS = `const KEY = 'todos';
let todos = JSON.parse(localStorage.getItem(KEY) ?? '[]');
let filter = 'all';
const list = document.getElementById('list');
const save = () => localStorage.setItem(KEY, JSON.stringify(todos));
const draw = () => {
  const shown = todos.filter((t) => filter === 'all' || (filter === 'active' ? !t.done : t.done));
  list.replaceChildren(...shown.map((t) => {
    const li = document.createElement('li');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = t.done;
    box.addEventListener('change', () => { t.done = box.checked; save(); draw(); });
    const title = document.createElement('span');
    title.textContent = t.title;
    const del = document.createElement('button');
    del.textContent = 'Delete';
    del.addEventListener('click', () => { todos = todos.filter((x) => x !== t); save(); draw(); });
    li.append(box, title, del);
    return li;
  }));
};
document.getElementById('add').addEventListener('click', () => {
  const input = document.getElementById('new');
  const title = input.value.trim();
  if (title === '') return;
  todos.push({ title, done: false });
  input.value = '';
  save();
  draw();
});
for (const b of document.querySelectorAll('[data-f]')) b.addEventListener('click', () => { filter = b.dataset.f; draw(); });
draw();
`;

const TIP_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Tip</title><link rel="stylesheet" href="style.css"></head>
<body>
<label>Bill <input id="bill" type="number"></label>
<label>Tip % <input id="tip" type="number"></label>
<p>Tip: <span id="t">0.00</span></p>
<p>Total: <span id="s">0.00</span></p>
<script src="app.js"></script>
</body></html>
`;
const TIP_JS = `const bill = document.getElementById('bill');
const tip = document.getElementById('tip');
const show = () => {
  const b = Number(bill.value) || 0;
  const t = (b * (Number(tip.value) || 0)) / 100;
  document.getElementById('t').textContent = t.toFixed(2);
  document.getElementById('s').textContent = (b + t).toFixed(2);
};
bill.addEventListener('input', show);
tip.addEventListener('input', show);
`;
const CSS = 'body { font-family: sans-serif; margin: 2rem; }\n';

export const PAGES: Readonly<Record<string, LadderTask>> = {
  'l1-todo-page': { level: 'L1', files: EMPTY, reference: { 'index.html': TODO_HTML, 'app.js': TODO_JS, 'style.css': CSS }, oracle: { kind: 'page', check: todoCheck } },
  'l1-tip-page': { level: 'L1', files: EMPTY, reference: { 'index.html': TIP_HTML, 'app.js': TIP_JS, 'style.css': CSS }, oracle: { kind: 'page', check: tipCheck } },
};
