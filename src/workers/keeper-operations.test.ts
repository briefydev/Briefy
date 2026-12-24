// What the holder answers for a session it is closing, and for one it does not hold.
import { expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import type { Worker } from './adapter.js';
import { channel } from '../core/channel.js';
import { capabilityNamed } from '../evals/kit.js';
import { blankScreen, rawSpawn, tempDir } from './fixture.js';
import { endOf, keeperOperations, type HeldRoom } from './keeper-operations.js';
import { keeperPacket } from './keeper-packet.js';
import { PROTOCOL } from './keeper-place.js';
import { keeperOpen } from './keeper-wire.js';

const INPUT = [['keys', Buffer.from('a').toString('base64')], ['type', 'a'], ['draft', { ask: 'a', evidence: 'b' }]] as const;
const packetIn = (cwd: string) => keeperPacket({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('deny') }), workerId: 'room-1' }, { session: 's', resume: false, cli: { file: '', version: '', note: '' }, token: null, told: () => undefined }, { adapter: 'copilot', jail: { backend: 'off', worktree: cwd, home: cwd, writable: [], guarded: [], denied: [], vendor: [], net: 'proxied' }, protocol: PROTOCOL });
const notAsked = () => Promise.resolve(err('not asked'));

it('takes no keys, text or draft for a session from the moment its close begins, and shows its screen until it ends', async () => {
  const cwd = await tempDir(), program = Promise.withResolvers<undefined>(), reached: string[] = [], dropped: string[] = [];
  const worker: Worker = {
    id: 'room-1', capability: capabilityNamed('copilot', 'plan'), send: () => channel(), interrupt: () => Promise.resolve(), close: () => program.promise,
    screen: { ...blankScreen(), type: (bytes) => { reached.push(bytes.toString()); } }, draft: ({ ask }) => { reached.push(`draft ${ask}`); return Promise.resolve(true); },
  };
  const data = keeperOpen.parse(packetIn(cwd));
  const room: HeldRoom = { worker, data, news: new Map(), open: true, told: new Set(), ...endOf(worker, () => { reached.push('proxy closed'); }) };
  const operate = keeperOperations(new Map([['room-1', room]]), notAsked, (id) => { dropped.push(id); });
  const send = () => Promise.all(INPUT.map(([method, value]) => operate(method, { workerId: 'room-1', value })));

  expect(await send()).toEqual([ok('typed'), ok('typed'), ok(true)]);
  const before = [...reached], closing = operate('close', { workerId: 'room-1' });
  expect(await send()).toEqual(INPUT.map(() => err('this session is closing')));
  expect((await operate('view', { workerId: 'room-1' })).ok).toBe(true);
  expect([reached, dropped]).toEqual([before, ['room-1']]);
  program.resolve(undefined);
  expect(await closing).toEqual(ok('closed'));
  expect(reached).toEqual([...before, 'proxy closed']);
  expect(await send()).toEqual(INPUT.map(() => err('this room is not held')));
});

it('drops the environment kept for a session that is closed though it holds no such session', async () => {
  const dropped: string[] = [], operate = keeperOperations(new Map(), notAsked, (id) => { dropped.push(id); });
  expect(await operate('close', { workerId: 'room-1' })).toEqual(err('this room is not held'));
  expect(dropped).toEqual(['room-1']);
});

it('closes a session’s program once however often its end is asked for, and again only where that failed', async () => {
  const closes = [() => Promise.reject(new Error('still there')), () => Promise.resolve()];
  let asked = 0;
  const { end, ending } = endOf({ close: () => closes[asked++]?.() ?? Promise.resolve() }, () => undefined);
  expect(ending()).toBe(false);
  expect(await Promise.allSettled([end(), end()])).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
  expect([asked, ending()]).toEqual([1, true]);
  await Promise.all([end(), end()]);
  await end();
  expect(asked).toBe(2);
});

it('runs the opens of one session one after another though they are asked together, a failed one included', async () => {
  const cwd = await tempDir(), did: string[] = [], first = Promise.withResolvers<undefined>();
  const operate = keeperOperations(new Map(), async () => {
    const n = did.push('began');
    await first.promise;
    did.push('ended');
    if (n === 1) throw new Error('it could not start');
    return ok(null);
  }, () => undefined);
  const open = () => operate('open', packetIn(cwd));
  const both = Promise.allSettled([open(), open()]);
  first.resolve(undefined);
  expect(await both).toMatchObject([{ status: 'rejected' }, { status: 'fulfilled', value: ok(null) }]);
  expect(did).toEqual(['began', 'ended', 'began', 'ended']);
});
