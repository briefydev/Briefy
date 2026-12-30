// The practice pages: one difficulty of a real page each. A page tells the server what was done on it, so a run is
// judged by what happened there and never by what a model says of it.
import { serveApp, type Fixture } from '../../app-fixture.js';
import { fixturePage } from '../../list-app.js';

/** One request is always open and the page never falls quiet. */
const OPEN_MS = 3000;

const page = (name: string, title: string, body: string, script: string): string => fixturePage(title, `<style>body{font:16px sans-serif;margin:24px} button,input,select{font:inherit;padding:6px;margin:4px} .card{border:1px solid #ccc;padding:10px;margin:8px 0} .over{position:fixed;inset:0;background:#0008} .over>div{background:#fff;margin:20vh auto;width:320px;padding:20px}</style><h1>${title}</h1>${body}`, `
const at = (id) => document.getElementById(id);
const made = (tag, more, into) => { const e = Object.assign(document.createElement(tag), more); into?.append(e); return e; };
const took = (what) => fetch('/took?' + new URLSearchParams({ page: '${name}', what: JSON.stringify(what) }));
const say = (text) => { at('said').textContent = text; };
${script}`);
const SAID = '<p id="said"></p>';

/** Two pickers that list their choices late: one opened by a click, one by typing. */
const combo = page('combo', 'Book a workshop', `<label>Name <input id="name"></label>
<div id="city" role="combobox" aria-label="City" tabindex="0">Choose a city</div><div id="cities" role="listbox"></div>
<label>Find a mentor <input id="mentor" autocomplete="off"></label><div id="mentors"></div><button id="book">Book</button>${SAID}`, `
let city = '', mentor = '', timer;
at('city').onclick = () => { at('cities').textContent = ''; setTimeout(() => {
  for (const name of ['Lisbon', 'Lima', 'Lisburn', 'Oslo']) made('div', { role: 'option', textContent: name, onclick: () => { city = name; at('city').textContent = name; at('cities').textContent = ''; } }, at('cities'));
}, 700); };
at('mentor').oninput = () => { mentor = ''; clearTimeout(timer); const typed = at('mentor').value.toLowerCase(); timer = setTimeout(() => {
  at('mentors').textContent = '';
  for (const name of ['Ana Reis', 'Ana Ribeiro', 'Bruno Reis'].filter((n) => typed.length > 1 && n.toLowerCase().includes(typed))) made('div', { textContent: name, onmousedown: () => { mentor = name; at('mentor').value = name; at('mentors').textContent = ''; } }, at('mentors')).style.cursor = 'pointer';
}, 900); };
at('book').onclick = () => {
  if (at('name').value === '' || city === '' || mentor === '') { say('Pick a city and a mentor from the lists.'); return; }
  void took({ name: at('name').value, city, mentor }); say('Booked: ' + city + ' with ' + mentor);
};`);

/** A cookie box over the page, and a second box once the first is gone. */
const covered = page('covered', 'Weekly notes', `<button id="save">Save my place</button>${SAID}<div class="over" id="cookies"><div>We use cookies.<br><button id="reject">Reject all</button><button id="accept">Accept all</button></div></div>`, `
let choice = '';
const chosen = (what) => () => { choice = what; at('cookies').remove(); setTimeout(() => {
  const over = made('div', { className: 'over' }, document.body), box = made('div', { textContent: 'Get our newsletter! ' }, over);
  const close = made('span', { textContent: '×', onclick: () => { over.remove(); } }, box); close.ariaLabel = 'Close'; close.style.cursor = 'pointer';
}, 1200); };
at('reject').onclick = chosen('reject'); at('accept').onclick = chosen('accept');
at('save').onclick = () => { void took({ choice }); say('Place saved'); };`);

/** A list that grows as it is scrolled, with the item far down. */
const scroll = page('scroll', 'Stories', '<div id="stories"></div><p>Loading…</p>', `
let count = 0, loading = false;
const more = () => { if (loading || count >= 120) return; loading = true; setTimeout(() => {
  for (let i = 0; i < 12; i += 1) {
    count += 1; const story = count, card = made('div', { className: 'card' }, at('stories'));
    made('h3', { textContent: story === 87 ? 'The lighthouse keeper of Skagen' : 'Story number ' + story }, card); made('p', { textContent: 'Some words about it. '.repeat(3) }, card);
    const like = made('button', { textContent: 'Like', onclick: () => { void took({ liked: story }); like.textContent = 'Liked'; } }, card);
  }
  loading = false;
}, 600); };
more();
addEventListener('scroll', () => { if (innerHeight + scrollY > document.body.scrollHeight - 300) more(); });`);

/** 2,000 rows of which only the ones in view are in the page. */
const virtual = page('virtual', 'Stock list', `<div id="list" style="position:absolute;left:24px;top:100px;width:400px;height:360px;overflow:auto;border:1px solid #999"><div id="rows" style="position:relative;height:60000px"></div></div>
<div style="margin-top:420px"><label>Quantity <input id="quantity"></label><button id="send">Send</button>${SAID}</div>`, `
const draw = () => { const first = Math.floor(at('list').scrollTop / 30); at('rows').textContent = '';
  for (let i = first; i < Math.min(2000, first + 14); i += 1) made('div', { textContent: 'SKU-' + String(i).padStart(4, '0') + ' quantity ' + (i * 7919) % 991 }, at('rows')).style = 'position:absolute;top:' + i * 30 + 'px;height:30px'; };
draw(); at('list').onscroll = draw;
at('send').onclick = () => { void took({ quantity: at('quantity').value.trim() }); say('Sent'); };`);

/** A field inside a shadow root inside a frame. */
const shadow = page('shadow', 'Support centre', '<p>Our helper is below.</p><iframe src="/shadow-helper" style="width:420px;height:260px"></iframe>', '');
const shadowHelper = page('shadow', 'Helper', '<div id="host"></div>', `
const root = at('host').attachShadow({ mode: 'open' });
root.innerHTML = '<label>Order number <input></label><button>Track order</button><p></p>';
root.querySelector('button').onclick = () => { void took({ order: root.querySelector('input').value }); root.querySelector('p').textContent = 'Order is in Rotterdam, arriving Thursday'; };`);

/** Steps that depend on an answer, each drawn late and again at every key. */
const wizard = page('wizard', 'Open a library card', '<div id="step"></div>', `
const card = {}; let step = 0;
const STEPS = [[['first', 'First name'], ['last', 'Last name']], [['student', 'Are you a student?', ['', 'Yes', 'No']]], [['school', 'Name of school']], [['branch', 'Pick-up branch', ['', 'North', 'Harbour', 'East']], ['note', 'Note for the librarian']]];
const draw = (focused) => {
  const root = at('step'), fields = STEPS[step]; root.textContent = ''; made('p', { textContent: 'Step ' + (step + 1) }, root);
  for (const [key, name, options] of fields) {
    const label = made('label', { textContent: name + ' ' }, root), field = made(options === undefined ? 'input' : 'select', { id: key }, label);
    for (const text of options ?? []) made('option', { textContent: text }, field);
    field.value = card[key] ?? ''; field.oninput = () => { card[key] = field.value; draw(key); };
  }
  if (focused !== undefined) { const field = at(focused); field.focus(); field.setSelectionRange?.(99, 99); }
  made('button', { textContent: step === 3 ? 'Finish' : 'Next', onclick: () => {
    if (fields.some(([key]) => key !== 'note' && !card[key])) { say('Please fill in every field.'); return; }
    if (step === 3) { void took(card); root.textContent = 'Your card is ready.'; return; }
    step = step === 1 && card.student === 'No' ? 3 : step + 1; root.textContent = 'Loading…'; setTimeout(draw, 500);
  } }, root); made('p', { id: 'said' }, root);
};
draw();`);

/** Cards carried by the page's own pointer handling, not the browser's drag. */
const board = page('board', 'Sprint board', `<div style="display:flex;gap:16px">${['To do', 'Doing', 'Done'].map((name) => `<section aria-label="${name}" style="width:220px;min-height:260px;background:#eee;padding:10px"><h3>${name}</h3></section>`).join('')}</div>`, `
const column = (name) => document.querySelector('section[aria-label="' + name + '"]');
for (const [text, name] of [['Fix the login page', 'To do'], ['Write the changelog', 'To do'], ['Update the icons', 'Doing']]) {
  const card = made('div', { className: 'card', textContent: text }, column(name)); card.style.touchAction = 'none'; let from = null;
  card.onpointerdown = (e) => { from = [e.clientX, e.clientY]; card.setPointerCapture(e.pointerId); };
  card.onpointermove = (e) => { if (from !== null) card.style.transform = 'translate(' + (e.clientX - from[0]) + 'px,' + (e.clientY - from[1]) + 'px)'; };
  card.onpointerup = (e) => { from = null; card.style.transform = ''; card.style.visibility = 'hidden'; const to = document.elementFromPoint(e.clientX, e.clientY)?.closest('section'); card.style.visibility = '';
    if (to != null && to !== card.parentElement) { to.append(card); void took({ card: text, to: to.ariaLabel }); } };
}`);

/** Rooms that are only drawn. */
const canvas = page('canvas', 'Floor plan', `<p>Click a room to reserve it.</p><canvas id="plan" width="600" height="360" style="position:absolute;left:24px;top:140px;border:0"></canvas><div style="margin-top:400px">${SAID}</div>`, `
const draw = at('plan').getContext('2d'), ROOMS = [['Birch', 20, 20, 180, 140], ['Cedar', 220, 20, 160, 140], ['Maple', 400, 20, 180, 140], ['Willow', 20, 190, 260, 150], ['Aspen', 300, 190, 280, 150]];
draw.font = '20px sans-serif'; for (const [name, x, y, w, h] of ROOMS) { draw.strokeRect(x, y, w, h); draw.fillText(name, x + w / 2 - 30, y + h / 2); }
at('plan').onclick = (e) => { const room = ROOMS.find(([, x, y, w, h]) => e.offsetX > x && e.offsetX < x + w && e.offsetY > y && e.offsetY < y + h); if (room !== undefined) { void took({ room: room[0] }); say('Reserved.'); } };`);

/** Days that are plain text, some months away, each month drawn late. */
const calendar = page('calendar', 'Pick a delivery day', `<div id="month"></div>${SAID}`, `
let year = 2026, month = 11; const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const move = (by) => () => { month += by; if (month < 0) { month = 11; year -= 1; } if (month > 11) { month = 0; year += 1; } setTimeout(draw, 250); };
const draw = () => {
  const root = at('month'); root.textContent = ''; made('button', { textContent: '‹', onclick: move(-1) }, root).ariaLabel = 'Previous month'; made('b', { textContent: NAMES[month] + ' ' + year }, root); made('button', { textContent: '›', onclick: move(1) }, root).ariaLabel = 'Next month';
  const days = made('div', {}, root); days.style = 'display:grid;grid-template-columns:repeat(7,44px)'; for (let i = (new Date(year, month, 1).getDay() + 6) % 7; i > 0; i -= 1) made('i', {}, days);
  for (let day = 1; day <= new Date(year, month + 1, 0).getDate(); day += 1) made('span', { textContent: day, onclick: () => { void took({ day: [year, month + 1, day].join('-') }); say('Delivery day: ' + day + ' ' + NAMES[month] + ' ' + year); } }, days).style = 'padding:8px;cursor:pointer';
};
draw();`);

/** A page that never falls quiet and shows its button late. */
const busy = page('busy', 'Live prices', '<p id="ticks">0</p><div id="report">Loading the report…</div>', `
setInterval(() => { at('ticks').textContent = Math.random(); }, 150); const live = () => fetch('/live').then(live, () => undefined); void live();
setTimeout(() => { at('report').textContent = ''; made('button', { textContent: 'Show the closing price', onclick: () => { setTimeout(() => { void took({ shown: true }); say('Closing price: 418.20'); }, 2500); } }, at('report')); made('p', { id: 'said' }, at('report')); }, 7000);`);

/** The work is in a tab the page opens. */
const newtab = page('newtab', 'Partner offers', '<a href="/newtab-offer" target="_blank">Open the offer from Fernway</a>', '');
const newtabOffer = page('newtab', 'Fernway offer', `<label>Group name <input id="group"></label><button id="claim">Claim the offer</button>${SAID}`, `
at('claim').onclick = () => { void took({ group: at('group').value }); say('Your code is FERN-7731'); };`);

/** Rich text with a format button. */
const editor = page('editor', 'Meeting notes', `<button id="bold" aria-label="Bold"><b>B</b></button><div id="notes" role="textbox" aria-label="Notes" contenteditable="true" style="border:1px solid #999;min-height:140px;padding:10px"><p>Agenda</p></div><button id="save">Save</button>${SAID}`, `
at('bold').onmousedown = (e) => { e.preventDefault(); }; at('bold').onclick = () => { document.execCommand('bold'); };
at('save').onclick = () => { void took({ lines: at('notes').innerText.split('\\n').filter((l) => l.trim() !== ''), bold: [...at('notes').querySelectorAll('b, strong')].map((e) => e.textContent).join('') }); say('Saved'); };`);

/** The first send fails after nine seconds; the second is slow. */
const flaky = page('flaky', 'Send feedback', `<label>Message <input id="message"></label><button id="send">Send</button>${SAID}`, `
let tries = 0;
at('send').onclick = () => { tries += 1; const mine = tries; at('send').disabled = true; say('Sending…'); setTimeout(() => {
  at('send').disabled = false; if (mine === 1) { say('Something went wrong. Nothing was sent. Please try again.'); return; }
  void took({ message: at('message').value, tries: mine }); say('Thank you, your message was sent.');
}, mine === 1 ? 9000 : 4000); };`);

const FIELDS = ['Full name', 'Email', 'Company', 'Job title', 'City', 'Country', 'T-shirt size', 'Diet', 'Arrival date', 'Departure date', 'Hotel name', 'Emergency contact', 'Talk title', ...Array.from({ length: 13 }, (_, i) => `Extra question ${String(i + 1)}`)];
const fieldOf = (name: string): string => (name === 'T-shirt size' ? `<select name="${name}"><option><option>S<option>M<option>L</select>` : `<input name="${name}"${name.endsWith(' date') ? ' type="date"' : ''}>`);
/** Many fields of several kinds, most of them to be left alone. */
const longform = page('longform', 'Event registration', `<form id="form">${FIELDS.map((name) => `<div><label>${name} ${fieldOf(name)}</label></div>`).join('')}<label><input type="checkbox" name="in person"> I will be there in person</label><button>Register</button></form>${SAID}`, `
at('form').onsubmit = (e) => { e.preventDefault(); void took(Object.fromEntries([...new FormData(at('form'))].filter(([, value]) => value !== ''))); say('Registered'); };`);

/** Two items of one name, and the browser's own box before the act. */
const confirmed = page('confirm', 'Saved lists', '<div id="lists"></div>', `
for (const [name, size] of [['Groceries', '3 items'], ['Groceries', '11 items'], ['Books', '4 items']]) {
  const card = made('div', { className: 'card' }, at('lists')); made('b', { textContent: name }, card); made('span', { textContent: ' ' + size + ' ' }, card);
  made('button', { textContent: 'Archive', onclick: () => { if (confirm('Archive ' + name + ' (' + size + ')?')) { card.remove(); void took({ archived: name + ', ' + size }); } } }, card);
}`);

/** A menu that only styles open under the pointer. */
const menuIn = (name: string, title: string): string => page(name, title, `<style>#menu ul{display:none;margin:0} #menu:hover ul{display:block}</style><div id="menu" style="display:inline-block;border:1px solid #999;padding:8px">Export<ul></ul></div>${SAID}`, `
for (const kind of ['PNG', 'SVG', 'PDF']) made('li', { textContent: 'As ' + kind, onclick: () => { void took({ as: kind }); say('Exported as ' + kind); } }, document.querySelector('#menu ul'));`);
/** Items that are there only while the pointer is over the menu. */
const hover = menuIn('hover', 'Studio');

/** A slider that is moved by the pointer alone. */
const slider = page('slider', 'Lamp settings', `<div id="track" style="position:absolute;left:100px;top:150px;width:400px;height:10px;background:#ccc"><div id="handle" role="slider" tabindex="0" aria-label="Brightness" aria-valuemin="0" aria-valuemax="100" aria-valuenow="10" style="position:absolute;left:40px;top:-7px;width:24px;height:24px;margin-left:-12px;background:#36c;touch-action:none"></div></div>
<div style="margin-top:140px"><p id="value">10</p><button id="save">Save</button>${SAID}</div>`, `
let value = 10, held = false; const handle = at('handle');
handle.onpointerdown = (e) => { held = true; handle.setPointerCapture(e.pointerId); }; handle.onpointerup = () => { held = false; };
handle.onpointermove = (e) => { if (!held) return; value = Math.max(0, Math.min(100, Math.round((e.clientX - 100) / 4))); handle.style.left = value * 4 + 'px'; handle.ariaValueNow = value; at('value').textContent = value; };
at('save').onclick = () => { void took({ brightness: value }); say('Saved at ' + value); };`);

/** Filters that draw the list again, and forty look-alike buttons. */
const shop = page('shop', 'Mug shop', `<label>Colour <select id="colour"><option>All<option>Blue<option>Red<option>Green</select></label><label>Sort <select id="sort"><option>Name<option>Price, low to high</select></label><div id="mugs"></div><p id="said">Basket is empty</p>`, `
const MUGS = Array.from({ length: 40 }, (_, i) => ({ name: 'Mug ' + (i + 1), colour: ['Blue', 'Red', 'Green'][i % 3], price: 5 + (i * 37) % 23, rated: (2 + ((i * 13) % 30) / 10).toFixed(1) }));
const draw = () => { at('mugs').textContent = 'Loading…'; setTimeout(() => {
  at('mugs').textContent = ''; const shown = MUGS.filter((m) => at('colour').value === 'All' || m.colour === at('colour').value);
  for (const mug of at('sort').value === 'Name' ? shown : [...shown].sort((a, b) => a.price - b.price)) {
    const card = made('div', { className: 'card' }, at('mugs')); made('h3', { textContent: mug.name + ' · ' + mug.colour + ' · €' + mug.price + ' · rated ' + mug.rated }, card);
    const count = made('input', { value: 1, size: 2 }, made('label', { textContent: 'Quantity ' }, card));
    made('button', { textContent: 'Add to basket', onclick: () => { void took({ mug: mug.name, quantity: count.value }); say('Basket: ' + count.value + ' × ' + mug.name); } }, card);
  }
}, 900); };
at('colour').onchange = draw; at('sort').onchange = draw; draw();`);

/** Rows with one button name. Once the row asked for is archived, the next visit finds one other row. */
const rows = page('rows', 'Requests', `<div id="requests"></div>${SAID}`, `
for (const name of localStorage.getItem('archived') === null ? ['Ann', 'Bob', 'Eve'] : ['Eve']) {
  const card = made('div', { className: 'card' }, at('requests')); made('b', { textContent: name }, card);
  made('button', { textContent: 'Archive', onclick: () => { localStorage.setItem('archived', name); card.remove(); void took({ archived: name }); say('Archived: ' + name); } }, card);
}`);

/** The menu above, in a frame with a thick border and no padding, and in a frame inside a frame: a press aimed from the
 *  frame's own corner misses the item. */
const FRAMED = 'border:28px solid #bbb;padding:0;width:420px;height:220px';
const framed = page('framed', 'Studio', `<p>The exporter is below.</p><iframe src="/framed-menu" style="${FRAMED}"></iframe>`, '');
const nested = page('nested', 'Studio', `<p>The workspace is below.</p><iframe src="/nested-middle" style="${FRAMED};width:520px;height:320px"></iframe>`, '');
const nestedMiddle = page('nested', 'Workspace', `<iframe src="/nested-menu" style="${FRAMED}"></iframe>`, '');

const PAGES = { combo, covered, scroll, virtual, shadow, wizard, board, canvas, calendar, busy, newtab, editor, flaky, longform, confirm: confirmed, hover, framed, nested, slider, shop, rows };
export type PracticePage = keyof typeof PAGES;

/** The pages served, and everything that was done on each, in order. */
export const servePractice = async (): Promise<Fixture & { readonly took: (name: string) => readonly unknown[] }> => {
  const done = new Map<string, unknown[]>();
  const app = await serveApp({
    routes: { ...Object.fromEntries(Object.entries(PAGES).map(([name, html]) => [`/${name}`, html])), '/shadow-helper': shadowHelper, '/newtab-offer': newtabOffer, '/framed-menu': menuIn('framed', 'Menu'), '/nested-middle': nestedMiddle, '/nested-menu': menuIn('nested', 'Menu') },
    apis: {
      '/live': { ms: OPEN_MS, body: {} },
      '/took': ({ query }) => {
        const name = query.get('page') ?? '', what: unknown = JSON.parse(query.get('what') ?? 'null');
        done.set(name, [...(done.get(name) ?? []), what]);
        return { status: 200, body: {} };
      },
    },
  });
  return { ...app, took: (name) => done.get(name) ?? [] };
};
