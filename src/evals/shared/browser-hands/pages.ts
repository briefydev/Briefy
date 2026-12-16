// The fixture E150 drives (2026-09-24, "it should be able to do anything"): one page with a place for every hand
// a script cannot be — a file picker behind a styled label with its input hidden at 0×0, a drop zone, a paste box,
// a signature pad (a canvas that counts the moves of a held pointer), a card the page's own HTML drag carries to a
// column, a context menu, a double-click, a map that hears the wheel, and a key listener. Each writes one line of
// what it heard, with whether the browser said the event was a person's (`isTrusted`), and the case reads the lines.
import { randomUUID } from 'node:crypto';
import { serveApp, type Fixture } from '../../app-fixture.js';
import { fixturePage as page } from '../../list-app.js';

/** The file the page saves: named for this eval, so the one it leaves in Downloads is known and taken away, and for
 *  this run — main's full run and a gate's ran it at once on 2026-10-27 23:11, and one run's clean-up took the other's
 *  file out of the shared Downloads before it was read. */
export const INVOICE = `briefy-e150-invoice-${randomUUID()}.txt`;
const BOX = 'display:block;width:240px;height:70px;margin:6px;border:1px solid #888';

const body = `<main><h1>Hands</h1>
<label role="button" tabindex="0" for="file" style="padding:6px;border:1px solid #444">Upload CV</label>
<input id="file" type="file" style="position:absolute;width:0;height:0;opacity:0">
<div role="region" aria-label="Drop zone" id="drop" style="${BOX}">Drop files here</div>
<div role="textbox" aria-label="Paste box" id="paste" contenteditable="true" style="${BOX}"></div>
<div role="button" aria-label="Signature pad" style="${BOX};padding:0"><canvas id="pad" width="240" height="70"></canvas></div>
<div role="button" aria-label="Card A" id="card" draggable="true" style="${BOX}">Card A</div>
<div role="button" aria-label="Done column" id="col" style="${BOX}">Done column</div>
<button type="button" id="ctx">Right-click me</button> <button type="button" id="dbl">Double-click me</button>
<div role="button" aria-label="Map" id="map" style="${BOX};overflow:hidden">Map</div>
<a href="/docs" target="_blank">Open docs</a> <button type="button" id="signin">Sign in</button> <a href="/invoice" download="${INVOICE}">Download invoice</a>
<div id="log" aria-label="Heard"></div></main>`;

const script = `
const log = (line) => { const p = document.createElement('p'); p.textContent = line; document.querySelector('#log').append(p); };
document.querySelector('#file').addEventListener('change', (e) => { for (const f of e.target.files) log('upload: ' + f.name + ' ' + f.size + ' bytes'); });
const drop = document.querySelector('#drop');
drop.addEventListener('dragover', (e) => e.preventDefault());
drop.addEventListener('drop', (e) => { e.preventDefault(); for (const f of e.dataTransfer.files) log('drop: ' + f.name); });
document.querySelector('#paste').addEventListener('paste', (e) => {
  const d = e.clipboardData; for (const f of d.files) log('paste file: ' + f.name + ' ' + f.type);
  const t = d.getData('text/plain'); if (t !== '' && d.files.length === 0) { e.preventDefault(); log('paste text: ' + t); } else if (d.files.length > 0) e.preventDefault();
});
let held = false, moves = 0, trusted = true;
const pad = document.querySelector('#pad');
pad.addEventListener('pointerdown', (e) => { held = true; moves = 0; trusted = e.isTrusted; });
pad.addEventListener('pointermove', (e) => { if (held) { moves += 1; trusted = trusted && e.isTrusted; } });
pad.addEventListener('pointerup', () => { held = false; log('stroke: ' + moves + ' moves ' + (trusted ? 'trusted' : 'scripted')); });
const col = document.querySelector('#col');
document.querySelector('#card').addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', 'Card A'));
col.addEventListener('dragover', (e) => e.preventDefault());
col.addEventListener('drop', (e) => { e.preventDefault(); log('moved: ' + e.dataTransfer.getData('text/plain')); });
document.querySelector('#ctx').addEventListener('contextmenu', (e) => { e.preventDefault(); log('context ' + (e.isTrusted ? 'trusted' : 'scripted')); });
document.querySelector('#dbl').addEventListener('dblclick', (e) => log('dbl ' + (e.isTrusted ? 'trusted' : 'scripted')));
document.querySelector('#map').addEventListener('wheel', (e) => { e.preventDefault(); log('wheel: ' + Math.round(e.deltaY)); }, { passive: false });
document.querySelector('#signin').addEventListener('click', () => { window.open('/popup', 'signin', 'width=420,height=360'); });
window.addEventListener('message', (e) => { if (e.data === 'allowed') log('signed in'); });
document.addEventListener('keydown', (e) => { if (e.key === 'Meta' || e.key === 'Control') return; log('key: ' + ((e.metaKey || e.ctrlKey) ? 'mod+' : '') + e.key + ' ' + (e.isTrusted ? 'trusted' : 'scripted')); });
`;

const docs = page('Docs — fixture', '<main><h1>Docs page</h1><p>Opened in a tab of its own.</p></main>');
const popup = page('Sign in — fixture', '<main><h1>Allow access?</h1><button type="button" id="allow">Allow</button></main>', `document.querySelector('#allow').addEventListener('click', () => { window.opener?.postMessage('allowed', '*'); setTimeout(() => window.close(), 50); });`);

/** Google Flights' "Where to?": the field's click opens a dialog over it with a search box of its own, focused. */
const where = page('Where — fixture', '<main><h1>Flights</h1><input aria-label="Where to?" id="to" readonly> <div id="log"></div></main>', `
const log = (line) => { const p = document.createElement('p'); p.textContent = line; document.querySelector('#log').append(p); };
document.querySelector('#to').addEventListener('click', () => {
  const d = document.createElement('div'); d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', 'Enter your destination');
  d.style.cssText = 'position:fixed;inset:0;background:#fff';
  d.innerHTML = '<input aria-label="Destination search" id="search">'; document.body.append(d);
  const s = d.querySelector('#search'); s.focus(); s.addEventListener('input', () => { log('searching: ' + s.value); });
});`);

export const serveFixture = (): Promise<Fixture> => serveApp({ routes: { '/hands': page('Hands — fixture', body, script), '/docs': docs, '/popup': popup, '/invoice': 'invoice 42: paid', '/where': where } });
