// The phone link as every client is told it (2026-11-24): the dial says `relay.changed` on the daemon's own bus, and each
// attachment listened on its folder's, so `status.relay` was false for all of them, the link up or not.
import { expect } from 'vitest';
import { createBus } from '../core/events.js';
import { isObject } from '../core/schema.js';
import { onHost } from '../workers/jail-fixture.js';
import { until } from '../workers/fixture.js';
import { offlineFront } from '../harness/fixture.js';
import { handlersFor } from '../harness/handlers.js';
import { startRelayDial } from '../harness/relay-dial.js';
import { commandMemory, localRelay, TEST_TOKENS } from '../harness/relay-fixture.js';

const DIALED_MS = 5_000;

onHost('status says the dial up or down to an attachment made before it came up, and to one made after', async () => {
  const stub = await localRelay();
  const b = await offlineFront();
  const bus = createBus();
  const heard: boolean[] = [];
  bus.subscribe((e) => { if (e.type === 'relay.changed') heard.push(e.up); });
  const relayOf = async ({ handlers }: ReturnType<typeof handlersFor>): Promise<unknown> => {
    const status = await handlers.get('status')?.({});
    return status?.ok === true && isObject(status.value) ? status.value['relay'] : null;
  };
  const before = handlersFor(b);
  expect(await relayOf(before)).toBe(false);
  const dial = startRelayDial({ url: stub.url, id: 'mac', ...TEST_TOKENS, token: TEST_TOKENS.daemonToken, bus, route: () => null, log: () => undefined, once: commandMemory() });
  await until(() => heard.length > 0, DIALED_MS);
  const after = handlersFor(b);
  expect([await relayOf(before), await relayOf(after)]).toEqual([true, true]);
  dial.stop();
  expect([await relayOf(before), await relayOf(after), await relayOf(handlersFor(b))]).toEqual([false, false, false]);
  expect(heard).toEqual([true, false]);
  await b.stop();
  await stub.close();
}, 15_000);

onHost('status says what was billed in the last 24 hours, and the ceiling it is held against', async () => {
  const b = await offlineFront();
  const day = async (): Promise<unknown> => { const s = await handlersFor(b).handlers.get('status')?.({}); return s?.ok === true && isObject(s.value) ? s.value['day'] : null; };
  const { dayUsd } = b.front.settings.fleet().view.limits;
  expect(await day()).toEqual({ spentUsd: 0, ceilingUsd: dayUsd });
  expect(b.store.addUsage({ taskId: null, workerId: 'raw-openai-1', path: 'worker', role: '', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 1.5 }).ok).toBe(true);
  expect(await day()).toEqual({ spentUsd: 1.5, ceilingUsd: dayUsd });
  await b.stop();
});
