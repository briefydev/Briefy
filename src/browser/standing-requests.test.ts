// A page that listens for news keeps a request open that never ends. A wait passes it by, and still waits for what the
// page fetches as it loads and for what a press starts. Whatever a page may pass to its own requests still answers.
// The page's script follows one that takes a second to come, as an app's does: Briefy counts what starts once it is in
// the page, and the page says whether it was. Each request has its own address: Chrome answers one address in turn.
import { expect } from 'vitest';
import { serveApp } from '../evals/app-fixture.js';
import { onStand, ranError, tabRead, type Eyes } from '../evals/browser-stand.js';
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
const link = Object.assign(document.createElement('a'), { href: '/list?link' });
for (const [name, asked] of [['location', location], ['link', link], ['frame URL', new frame.URL('/list?url', location.href)], ['frame Request', new frame.Request(new URL('/list?request', location.href))]])
  fetch(asked).then((r) => say('list', name + ' answered ' + r.status), (e) => say('list', name + ' failed ' + e));
document.getElementById('save').addEventListener('click', () => { fetch('/save').then(() => say('said', 'Saved')); });
document.getElementById('send').addEventListener('click', () => { news.abort(); listen(); say('said', 'Sent'); });
</script>`;

const tabOn = async (s: Eyes, url: string) => {
  const read = await tabRead(s, url);
  if (read.ok) return read.value.tab;
  throw new Error(read.error);
};

onHost('a wait passes by the request a page keeps open, and waits for its list and for what a press starts', async () => {
  const served = () => serveApp({ routes: { '/': PAGE }, apis: { '/library': { ms: SCRIPT_MS, body: {} }, '/news': { ms: NEVER_MS, body: {} }, '/list': { ms: SLOW_MS, body: {} }, '/save': { ms: SLOW_MS, body: {} } } });
  const groups = await onStand('standing-requests', served, (s, _chrome, f) => ['/', '/?xhr'].map((path) => [path, async () => {
    const tab = await tabOn(s, `${f.origin}${path}`);
    const words = async (): Promise<string> => { const looked = await tab.look(); return looked.ok ? looked.value.text : looked.error; };
    const named = (role: string, name: string) => ({ role, name });
    const idle = { step: 'wait', signal: 'idle' } as const;
    const read = await words();
    for (const line of ['Briefy counts: true', 'Ada: morning', ...['location', 'link', 'frame URL', 'frame Request'].map((name) => `${name} answered 200`)]) expect(read).toContain(line);
    expect(ranError(await tab.run([{ step: 'type', ...named('textbox', 'Message'), text: 'hello' }, idle]))).toBe('');
    expect(ranError(await tab.run([{ step: 'click', ...named('button', 'Save') }, idle]))).toBe('');
    expect(await words()).toContain('Saved');
    expect(ranError(await tab.run([{ step: 'click', ...named('button', 'Send') }, idle]))).toBe('');
    expect(await words()).toContain('Sent');
    tab.close();
    return held([['the list, the save and the news', true]]);
  }] as const));
  expect(groups.map((g) => g.samples.map(({ ok }) => ok))).toEqual([[true, true]]);
}, 120_000);
