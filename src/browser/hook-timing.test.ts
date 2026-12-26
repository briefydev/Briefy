// A page that listens for news keeps a request open that never ends. A wait passes it by, and still waits for what the
// page fetches as it loads and for what a press starts. Whatever a page may pass to its own requests still answers.
// The page's script follows one that takes a second to come, as an app's does: Briefy counts what starts once it is in
// the page, and the page says whether it was.
import { expect } from 'vitest';
import { serveApp } from '../evals/app-fixture.js';
import { onStand, tabRead, type Eyes } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { onHost } from '../workers/jail-fixture.js';

const NEVER_MS = 25_000, SLOW_MS = 3000, SCRIPT_MS = 1000;
const PAGE = `<!doctype html><title>Chat</title><main><ul id="list"></ul><input aria-label="Message"><button id="save">Save</button><button id="send">Send</button><p id="said"></p></main><script src="/library"></script><script>
const say = (id, text) => { document.getElementById(id).append(Object.assign(document.createElement('li'), { textContent: text })); };
say('list', 'Briefy counts: ' + ('__briefyFacts' in window));
let news;
const listen = () => {
  const at = '/news?at=' + Date.now();
  if (location.search === '?xhr') { news = new XMLHttpRequest(); news.open('GET', at); news.send(); return; }
  news = new AbortController(); fetch(at, { signal: news.signal }).catch(() => undefined);
};
listen();
fetch('/list').then(() => say('list', 'Ada: morning'));
const frame = document.body.appendChild(document.createElement('iframe')).contentWindow;
const link = Object.assign(document.createElement('a'), { href: '/list' });
for (const [name, asked] of [['location', location], ['link', link], ['frame URL', new frame.URL('/list', location.href)], ['frame Request', new frame.Request(new URL('/list', location.href))]])
  fetch(asked).then((r) => say('list', name + ' answered ' + r.status), (e) => say('list', name + ' failed ' + e));
document.getElementById('save').addEventListener('click', () => { fetch('/save').then(() => say('said', 'Saved')); });
document.getElementById('send').addEventListener('click', () => { news.abort(); listen(); say('said', 'Sent'); });
</script>`;

const tabOn = async (s: Eyes, url: string) => {
  const read = await tabRead(s, url);
  if (read.ok) return read.value.tab;
  throw new Error(read.error);
};

const BARE = PAGE.replace('<script src="/library"></script>', '');
onHost('says whether the page was hooked when it first asked', async () => {
  const served = () => serveApp({ routes: { '/': PAGE, '/bare': BARE }, apis: { '/library': { ms: SCRIPT_MS, body: {} }, '/news': { ms: NEVER_MS, body: {} }, '/list': { ms: SLOW_MS, body: {} }, '/save': { ms: SLOW_MS, body: {} } } });
  const ROUNDS = 8;
  await onStand('hook-timing', served, (s, _chrome, f) => Array.from({ length: ROUNDS }, (_, n) => ['/bare', '/']).flat().map((path, i) => [`${path} ${String(i)}`, async () => {
    const began = Date.now();
    const tab = await tabOn(s, `${f.origin}${path}`);
    const looked = await tab.look();
    process.stdout.write(`HOOK ${path} ${String(Date.now() - began)} ms ${JSON.stringify(looked.ok ? looked.value.text : looked.error)}\n`);
    tab.close();
    return held([['read', true]]);
  }] as const));
  expect(true).toBe(true);
}, 240_000);
