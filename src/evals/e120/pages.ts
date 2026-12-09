// The fixture app E120 drives (T41's gate): E98's pages as they are, and two menus. `/menu` — a nav whose
// Products title navigates on click and whose submenu opens on hover, as a page's own script hears it
// (`mouseenter`); `/menu-css` — the same nav whose submenu opens on `:hover` alone, which no script's event can
// turn on: only the pointer, moved there by the browser itself. Picking an item says so in `#out` and is a
// click where E98 counts them; the title's page, `/menu/away`, is where a wrong click lands.
import { serveApp, type Fixture } from '../app-fixture.js';
import { E98_APP } from '../e98/pages.js';
import { fixturePage as page } from '../list-app.js';

const nav = (style: string): string => `<style>${style}</style><main><h1>Menu</h1>
<nav aria-label="Site"><ul class="menu"><li id="products"><a href="/menu/away" id="title">Products</a>
<ul id="sub"><li><a href="#" id="pricing">Pricing</a></li><li><a href="#" id="docs">Docs</a></li></ul></li></ul></nav>
<p id="out"></p></main>`;
const pick = `for (const a of document.querySelectorAll('#sub a')) a.addEventListener('click', (e) => { e.preventDefault(); window.counts.clicks += 1; document.querySelector('#out').textContent = a.textContent + ' chosen'; });`;

const menu = page('Menu — fixture', nav('#sub[hidden]{display:none}'), `document.querySelector('#sub').hidden = true;
document.querySelector('#products').addEventListener('mouseenter', () => { document.querySelector('#sub').hidden = false; });
${pick}`);
const menuCss = page('Menu (css) — fixture', nav('#sub{display:none} #products:hover > #sub{display:block}'), pick);
const away = page('Away — fixture', `<main><h1>You left the menu</h1></main>`);

/** E98's app and the two menus on a free loopback port. */
export const serveFixture = (): Promise<Fixture> => serveApp({ ...E98_APP, routes: { ...E98_APP.routes, '/menu': menu, '/menu-css': menuCss, '/menu/away': away } });
