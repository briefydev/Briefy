// The fixture E146 reads (2026-09-24, the LinkedIn faults): a feed whose posts sit under `display: contents`
// wrappers, as LinkedIn wraps every one, and a Featured list that draws only when its box comes into view — a
// spinner in a tab nobody can see, as LinkedIn's did behind the user's window.
import { serveApp, type Fixture } from '../app-fixture.js';
import { fixturePage as page } from '../list-app.js';

export const POSTS = ['Post one: shipped the engine', 'Post two: under two wrappers'];
export const FEATURED = 'lumen: Hedera Open Source prize';

const contents = page('Feed — fixture', `<main><h1>Feed</h1><div style="display:contents"><p>${POSTS[0] ?? ''}</p></div><div style="display:contents"><div style="display:contents"><p>${POSTS[1] ?? ''}</p></div></div></main>`);

// Drawn only once the page is shown: a hidden tab keeps its spinner. Headless Chrome still draws a hidden tab's
// frames, so an observer alone would fire there; the page's own word on whether it is seen is what holds it back,
// on every stand, as a covered window holds LinkedIn's list back.
const lazy = page(
  'Featured — fixture',
  `<main><h1>Featured</h1><div id="list">loading…</div></main>`,
  `const list = document.querySelector('#list'); const draw = () => { if (document.visibilityState !== 'visible') return; list.innerHTML = '<p>${FEATURED}</p><p>https://devshow.example</p>'; }; draw(); document.addEventListener('visibilitychange', draw);`,
);

/** The two pages, for another eval to serve beside its own (E148 reads the feed on Firefox). */
export const E146_ROUTES = { '/contents': contents, '/lazy': lazy } as const;
export const serveFixture = (): Promise<Fixture> => serveApp({ routes: E146_ROUTES });
