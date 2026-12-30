// A click answered in another document of the page than its own: a frame's button that tells only the top page, and a
// top button that answers only in a frame. Each is pressed once. A frame's button that only the browser's own press
// works, and that nothing else answers, is still pressed for real.
import { expect } from 'vitest';
import { evaluate } from '../evals/browser-fixture.js';
import { onAppPage, ranError } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { onHost } from '../workers/jail-fixture.js';

const PAGES = {
  '/': `<!doctype html><title>Page</title><main><p id="said"></p><button id="tell">Tell the frame</button><iframe src="/frame" title="Frame"></iframe></main><script>
addEventListener('message', (e) => { if (e.data === 'Sent') document.querySelector('#said').textContent = e.data; });
document.querySelector('#tell').onclick = () => { window.told = (window.told ?? 0) + 1; frames[0].document.querySelector('#got').textContent = 'Got it'; };
</script>`,
  '/frame': `<!doctype html><title>Frame</title><button id="send">Send</button><button id="only">Only real</button><p id="got"></p><script>
document.querySelector('#send').onclick = () => { top.sent = (top.sent ?? 0) + 1; parent.postMessage('Sent', '*'); };
document.querySelector('#only').onclick = (e) => { if (!e.isTrusted) return; top.real = (top.real ?? 0) + 1; document.querySelector('#got').textContent = 'Taken'; };
</script>`,
};
const until = (value: string) => ({ step: 'wait', signal: 'text', value, timeoutMs: 1000 }) as const;

onHost('a click the page answered in another of its documents is pressed once, and one nothing answers is pressed for real', async () => {
  expect(await onAppPage('click-elsewhere', { routes: PAGES }, 'answered', async ({ tab, look, chrome, page }) => {
    const ref = (name: string): string => look.kept.refs.find((r) => r.role === 'button' && r.name === name)?.ref ?? '';
    const errors = [];
    for (const [name, words] of [['Send', 'Sent'], ['Tell the frame', 'Got it'], ['Only real', 'Taken']] as const) errors.push(ranError(await tab.run([{ step: 'click', ref: ref(name) }, until(words)], look)));
    // The run after a real press goes on from the top page, so the frame's own words are not its to wait for.
    expect([errors.slice(0, 2), await evaluate(chrome, page, '[window.sent, window.told, window.real]')]).toEqual([['', ''], [1, 1, 1]]);
    return held([['each click is pressed once', true]]);
  })).toEqual([true]);
}, 120_000);
