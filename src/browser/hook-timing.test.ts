// Test-only: how early a page's own requests are counted, by how long its first script takes to come.
import { expect } from 'vitest';
import { serveApp } from '../evals/app-fixture.js';
import { onStand, tabRead } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { onHost } from '../workers/jail-fixture.js';

const DELAYS = [0, 10, 20, 40, 80, 160, 320], ROUNDS = 12;
const page = (ms: number): string => `<!doctype html><title>App</title><main><p id="said"></p></main><script src="/library${String(ms)}"></script><script>
document.getElementById('said').textContent = 'counts: ' + ('__briefyFacts' in window);
</script>`;

onHost('says whether the page was hooked when its script ran', async () => {
  const served = () => serveApp({ routes: Object.fromEntries(DELAYS.map((ms) => [`/after${String(ms)}`, page(ms)])), apis: Object.fromEntries(DELAYS.map((ms) => [`/library${String(ms)}`, { ms, body: {} }])) });
  const counted = new Map<number, number>();
  await onStand('hook-timing', served, (s, _chrome, f) => Array.from({ length: ROUNDS }, () => DELAYS).flat().map((ms, i) => [`${String(ms)} ${String(i)}`, async () => {
    const read = await tabRead(s, `${f.origin}/after${String(ms)}`);
    if (!read.ok) throw new Error(read.error);
    const looked = await read.value.tab.look();
    if (looked.ok && looked.value.text.includes('counts: true')) counted.set(ms, (counted.get(ms) ?? 0) + 1);
    read.value.tab.close();
    return held([['read', true]]);
  }] as const));
  process.stdout.write(`HOOK ${DELAYS.map((ms) => `${String(ms)}ms:${String(counted.get(ms) ?? 0)}/${String(ROUNDS)}`).join(' ')}\n`);
  expect(true).toBe(true);
}, 300_000);
