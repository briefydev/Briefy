// The fixture app E121 drives (T38's gate): E98's pages as they are, and `/framed` — a checkout whose card form
// lives in a same-origin iframe (`/pay`: a Card field and a Pay button; a submit says "Paid" in the frame and
// counts a save), whose order status lives in an iframe on a second server under a host of its own (E116's
// resolver rule: `fixture.example` on loopback, so the frame is cross-site and, in a Chrome that isolates sites,
// a process of its own), and whose third iframe points at a port nobody answers on — Chrome's error page, which
// no script can go into. The one fixture is two servers: `serveFramed` starts both and closes both.
import { serveApp, type Fixture } from '../app-fixture.js';
import { RESOLVER, under } from '../e116/pages.js';
import { E98_APP } from '../e98/pages.js';
import { fixturePage as page } from '../list-app.js';

export { RESOLVER };

const pay = page(
  'Pay — fixture',
  `<form id="card-form"><label>Card <input id="card"></label> <button type="submit" id="pay">Pay</button></form><p id="out"></p>`,
  `document.querySelector('#card-form').addEventListener('submit', (e) => { e.preventDefault(); window.counts.saves += 1; document.querySelector('#out').textContent = 'Paid ' + document.querySelector('#card').value; });`,
);

const status = page('Status — fixture', `<main><h1>Order 42</h1><p>Status: shipped</p><button type="button" id="track">Track</button></main>`, `document.querySelector('#track').addEventListener('click', () => { window.counts.clicks += 1; });`);

const framed = (statusOrigin: string): string => page(
  'Framed — fixture',
  `<main><h1>Checkout</h1><p>Your order is below.</p>
<iframe title="Payment" src="/pay" width="400" height="120"></iframe>
<iframe title="Status" src="${statusOrigin}/status" width="400" height="120"></iframe>
<iframe title="Dead" src="http://127.0.0.1:1/" width="200" height="60"></iframe>
<button type="button" id="done">Done</button><p id="out"></p></main>`,
  `document.querySelector('#done').addEventListener('click', () => { window.counts.clicks += 1; document.querySelector('#out').textContent = 'Done'; });`,
);

/** Both servers up: the checkout with E98's pages beside it, and the status app the checkout frames under its
 *  own host. `origin` is the checkout's; closing closes both. */
export const serveFramed = async (): Promise<Fixture> => {
  const statusApp = under(await serveApp({ routes: { '/status': status } }));
  const app = await serveApp({ ...E98_APP, routes: { ...E98_APP.routes, '/framed': framed(statusApp.origin), '/pay': pay } });
  return { origin: app.origin, close: async () => { await app.close(); await statusApp.close(); } };
};
