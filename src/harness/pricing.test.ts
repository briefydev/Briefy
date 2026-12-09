// The price list behind the daemon (task row 63): fetched only on a list a day old, one fetch at a time, kept for the
// next boot, and never in a test or an eval — the fetch is a stub here, and the environment says when it may run.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { loadPrices, NO_PRICES, prices, setPrices, type Prices } from '../providers/prices.js';
import { tempDir } from '../workers/fixture.js';
import { held } from './fixture.js';
import { PRICES_RETRY_MS, PRICES_STALE_MS, pricing } from './pricing.js';

const NOW = Date.parse('2026-10-04T12:00:00.000Z');
const LIST: Prices = { at: new Date(NOW).toISOString(), from: 'models.dev', models: { 'gpt-6.1-sol': { provider: 'openai', usdPerMTok: { input: 2, cachedInput: 0.1, output: 10 }, maxOutput: 128_000, context: 1_050_000, fastestEffort: 'low' } } };
/** A daemon's environment: no test runner, no eval set. */
const DAEMON = {};

/** The price list behind a daemon at `NOW`, on a list that answers `answer` when told; its file and its log lines. */
const daemon = async (answer: Result<Prices, string> = ok(LIST), env: NodeJS.ProcessEnv = DAEMON) => {
  const list = held(answer);
  const file = join(await tempDir(), 'prices.json');
  const logged: string[] = [];
  return { list, file, logged, p: pricing({ file, log: (l) => logged.push(l), fetch: list.call, clock: () => NOW, env }) };
};

afterEach(() => { setPrices(NO_PRICES); });

describe('the price list behind the daemon', () => {
  it('a list fetched within the day is not fetched again; none, or one a day old, is', async () => {
    const { list, p } = await daemon();
    setPrices({ ...LIST, at: new Date(NOW - PRICES_STALE_MS + 1).toISOString() });
    p.ifStale();
    expect(list.calls()).toBe(0);
    setPrices({ ...LIST, at: new Date(NOW - PRICES_STALE_MS).toISOString() });
    p.ifStale();
    expect(list.calls()).toBe(1);
  });

  it('one fetch at a time; what landed is current and kept for the next boot', async () => {
    const { list, file, p } = await daemon();
    p.ifStale();
    p.now();
    expect(list.calls()).toBe(1);
    list.land();
    await expect.poll(async () => (await loadPrices(file)).from).toBe('models.dev');
    expect(prices().models['gpt-6.1-sol']?.fastestEffort).toBe('low');
    p.ifStale();
    expect(list.calls()).toBe(1);
  });

  it('a list that does not answer is a line in the log, and the kept list stands', async () => {
    const { list, logged, p } = await daemon(err('models.dev: offline; LiteLLM: offline'));
    setPrices({ ...LIST, at: new Date(NOW - PRICES_STALE_MS).toISOString() });
    p.ifStale();
    list.land();
    await expect.poll(() => logged).toEqual(['prices: no list answered — models.dev: offline; LiteLLM: offline']);
    expect(prices().from).toBe('models.dev');
  });

  // 2026-11-27: the daemon fetched about 5 MB from a public list each day, with no word of it and no way to stop it.
  it('fetches nothing while the owner’s switch is off, and fetches once it is on again', async () => {
    const list = held(ok(LIST));
    let on = false;
    const p = pricing({ file: join(await tempDir(), 'prices.json'), log: () => undefined, fetch: list.call, clock: () => NOW, env: DAEMON, on: () => on });
    p.ifStale();
    expect(list.calls()).toBe(0);
    on = true;
    p.ifStale();
    expect(list.calls()).toBe(1);
    list.land();
  });

  it('a fetch that did not land is tried again an hour after it began — not on every read of the list (row 63 review)', async () => {
    let now = NOW;
    const list = held(err('models.dev: offline; LiteLLM: offline'));
    const p = pricing({ file: join(await tempDir(), 'prices.json'), log: () => undefined, fetch: list.call, clock: () => now, env: DAEMON });
    p.ifStale();
    list.land();
    await expect.poll(() => list.calls()).toBe(1);
    await Promise.resolve();
    now = NOW + PRICES_RETRY_MS - 1;
    p.ifStale();
    expect(list.calls()).toBe(1);
    now = NOW + PRICES_RETRY_MS;
    p.ifStale();
    expect(list.calls()).toBe(2);
  });

  it('never fetches under a test runner or in an eval', async () => {
    for (const env of [{ VITEST: 'true' }, { BRIEFY_EVAL_SET: 'ci' }]) {
      const { list, p } = await daemon(ok(LIST), env);
      p.now();
      expect(list.calls()).toBe(0);
    }
  });
});
