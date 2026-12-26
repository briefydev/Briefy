// A page that listens for news keeps a request open that never ends. A wait passes it by, and still waits for what the
// page fetches as it loads and for what a press starts.
import { expect } from 'vitest';
import { serveApp } from '../evals/app-fixture.js';
import { onStand, ranError, tabRead } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { onHost } from '../workers/jail-fixture.js';

const NEVER_MS = 25_000, SLOW_MS = 3000;
const PAGE = `<!doctype html><title>Chat</title><main><ul id="list"></ul><input aria-label="Message"><button id="save">Save</button><button id="send">Send</button><p id="said"></p></main><script>
const say = (id, text) => { document.getElementById(id).append(Object.assign(document.createElement('li'), { textContent: text })); };
let news;
const listen = () => { news = new AbortController(); fetch('/news?at=' + Date.now(), { signal: news.signal }).catch(() => undefined); };
listen();
fetch('/list').then(() => say('list', 'Ada: morning'));
document.getElementById('save').addEventListener('click', () => { fetch('/save').then(() => say('said', 'Saved')); });
document.getElementById('send').addEventListener('click', () => { news.abort(); listen(); say('said', 'Sent'); });
</script>`;

onHost('a wait passes by the request a page keeps open, and waits for its list and for what a press starts', async () => {
  const served = () => serveApp({ routes: { '/': PAGE }, apis: { '/news': { ms: NEVER_MS, body: {} }, '/list': { ms: SLOW_MS, body: {} }, '/save': { ms: SLOW_MS, body: {} } } });
  const groups = await onStand('standing-requests', served, (s, _chrome, f) => [['one page', async () => {
    const opened = await tabRead(s, `${f.origin}/`);
    if (!opened.ok) throw new Error(opened.error);
    const { tab } = opened.value;
    const words = async (): Promise<string> => { const looked = await tab.look(); return looked.ok ? looked.value.text : looked.error; };
    const named = (role: string, name: string) => ({ role, name });
    const idle = { step: 'wait', signal: 'idle' } as const;
    try {
      expect(await words()).toContain('Ada: morning');
      expect(ranError(await tab.run([{ step: 'type', ...named('textbox', 'Message'), text: 'hello' }, idle]))).toBe('');
      expect(ranError(await tab.run([{ step: 'click', ...named('button', 'Save') }, idle]))).toBe('');
      expect(await words()).toContain('Saved');
      expect(ranError(await tab.run([{ step: 'click', ...named('button', 'Send') }, idle]))).toBe('');
      expect(await words()).toContain('Sent');
      return held([['the list, the save and the news', true]]);
    } finally { tab.close(); }
  }]]);
  expect(groups.flatMap((g) => g.samples.map((sample) => sample.ok))).toEqual([true]);
}, 120_000);
