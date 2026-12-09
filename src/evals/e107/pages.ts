// The fixture app E107 drives (T6's gate): served on a loopback port by node itself, so the eval owns every
// byte and no real site is touched.
//
// `/look`     a page where **no name tells anything apart**: two buttons called Save, two called Delete, two
//             switches called toggle, two gear icons. Only what a person sees separates them — the colour, the
//             text beside it, where it stands — which is exactly what rows 1 and 2 put on the line, off the
//             page's own styles and the app's own code, with no picture taken.
// `/icons`    three buttons with no accessible name at all, each named only by what the app's code left on it:
//             a React fiber, a test id, an icon set's class.
// `/trusted`  a button that ignores a click the page did not believe — `isTrusted`, as a bank's does.
// `/nameless` one icon with no name and nothing in the code to call it: the only thing here that costs a look.
import { serveApp, type Fixture } from '../app-fixture.js';
import { fixturePage as page } from '../list-app.js';

const BLUE = '#1a73e8';
const RED = '#d93025';
const GREY = '#e0e0e0';

/** A switch drawn as one: wider than it is tall, which is how `content-look.ts` knows a switch by sight. */
const SWITCH = 'width:40px;height:20px;appearance:none;background:#888;border-radius:10px';
const ICON = '<svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="currentColor"></circle></svg>';
const FLAT = 'background:transparent;border:0;color:#555';

const look = page(
  'Billing — fixture',
  `<header style="display:flex;justify-content:space-between;padding:8px;background:#eee">
<span>Billing</span>
<button type="button" id="gear" data-testid="gear" style="${FLAT}">${ICON}</button>
</header>
<main style="padding:16px;min-height:70vh">
<div><span>Auto-renew</span> <input type="checkbox" role="switch" id="renew" data-testid="toggle" style="${SWITCH}"></div>
<div><span>Email receipts</span> <input type="checkbox" role="switch" id="receipts" data-testid="toggle" style="${SWITCH}"></div>
<p><button type="button" id="save" style="background:${BLUE};color:#fff;border:0;padding:8px">Save</button>
<button type="button" id="save-draft" style="background:${GREY};color:#333;border:0;padding:8px">Save</button></p>
<p><button type="button" id="delete" style="background:${RED};color:#fff;border:0;padding:8px">Delete</button>
<button type="button" id="delete-draft" style="background:${GREY};color:#333;border:0;padding:8px">Delete</button></p>
<p id="out"></p>
</main>
<footer style="padding:8px;background:#eee">
<button type="button" id="gear2" data-testid="gear" style="${FLAT}">${ICON}</button>
</footer>`,
  `const said = [];
const say = (what) => { said.push(what); document.querySelector('#out').textContent = said.join(', '); window.counts.clicks += 1; };
const on = (id, what) => { document.querySelector('#' + id).addEventListener('click', () => { say(what); }); };
on('save', 'saved');
on('save-draft', 'draft saved');
on('delete', 'deleted');
on('delete-draft', 'draft deleted');
on('gear', 'settings');
on('gear2', 'about');
document.querySelector('#renew').addEventListener('change', () => { say('auto-renew changed'); });
document.querySelector('#receipts').addEventListener('change', () => { say('receipts changed'); });`,
);

/** The three nameless icons, each named by the code alone. The first is given the expando React leaves on a
 *  host element in a development build — the key and the shape are React's, so the reader is asked the real
 *  question without a bundler in an eval (R3: no new dependency for a fixture). */
const icons = page(
  'Icons — fixture',
  `<main>
<button type="button" id="one" style="${FLAT}">${ICON}</button>
<button type="button" id="two" data-testid="delete account" style="${FLAT}">${ICON}</button>
<button type="button" id="three" class="lucide lucide-trash lg" style="${FLAT}">${ICON}</button>
<p id="out"></p>
</main>`,
  `document.querySelector('#one')['__reactFiber$briefy'] = { type: { displayName: 'ExportInvoice' }, return: null };
for (const b of document.querySelectorAll('button')) b.addEventListener('click', () => { document.querySelector('#out').textContent = b.id; window.counts.clicks += 1; });`,
);

const trusted = page(
  'Trusted — fixture',
  `<main><h1>Transfer</h1><button type="button" id="send" style="background:${BLUE};color:#fff;border:0;padding:8px">Send</button><p id="out"></p></main>`,
  `document.querySelector('#send').addEventListener('click', (e) => {
  // What a site that does not take a script's word for a press does, and nothing more.
  if (!e.isTrusted) return;
  window.counts.clicks += 1;
  document.querySelector('#out').textContent = 'Sent';
});`,
);

const nameless = page(
  'Nameless — fixture',
  `<main><h1>Report</h1><button type="button" id="mystery" style="${FLAT}">${ICON}</button><p id="out"></p></main>`,
  `document.querySelector('#mystery').addEventListener('click', () => { document.querySelector('#out').textContent = 'Exported'; window.counts.clicks += 1; });`,
);

export const serveFixture = (): Promise<Fixture> => serveApp({ routes: { '/look': look, '/icons': icons, '/trusted': trusted, '/nameless': nameless } });
