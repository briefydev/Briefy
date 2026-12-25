// The holder stays for a program that a closed session left running, and `briefy stop` succeeds all the same.
import { mkdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { paths } from '../core/paths.js';
import { err, ok, type Result } from '../core/result.js';
import { stopCommand } from '../stop.js';
import { onSocket } from './jail-fixture.js';
import { holderAt } from './keeper-fixture.js';
import { leftAsking } from './keeper-left.js';
import { keeperPeer } from './keeper-peer.js';
import { holderEnd } from './keeper-stop.js';
import { sessionMark, type Held } from './owned.js';

/** A holder with no session, whose closed one left what `names` says running. */
const holder = (names: readonly string[]) => {
  const did: string[] = [], at: { table: Result<readonly string[], string> } = { table: ok(names) }, mark = sessionMark('room-1');
  const rows = (of: readonly string[]): readonly Held[] => of.map((name, i) => ({ pid: i + 1, ppid: 1, kb: 1, start: 100, mark, name }));
  const left = leftAsking(() => Promise.resolve(at.table.ok ? ok(rows(at.table.value)) : at.table));
  left.keep('room-1', () => { did.push('ask over'); });
  const end = holderEnd({ rooms: new Map(), left, forget: () => { did.push('forgot'); }, over: () => { did.push('ended'); }, quiet: () => { did.push('daemon dropped'); return Promise.resolve(); } });
  return { did, at, left, end };
};

it('refuses a daemon that leaves an older holder while a left program can ask, and says that the holder is to end', async () => {
  const { did, at, left, end } = holder(['node']);
  await left.look();
  const refused = await end.stop({ force: false });
  expect(refused.ok ? '' : refused.error).toContain('left running');
  expect([did, end.wanted(), end.stopping()]).toEqual([[], true, false]);
  at.table = ok([]);
  await left.look();
  expect([did, left.any()]).toEqual([['ask over'], false]);
});

it('stays for `briefy stop`, with the names of what was left, and ends every ask with --force', async () => {
  const { did, at, end } = holder(['node', 'sh', 'node']);
  expect(await end.stop({ force: false, leave: true })).toEqual(ok({ left: ['node', 'sh'] }));
  expect([did, end.wanted(), end.stopping()]).toEqual([['daemon dropped', 'forgot'], false, false]);
  at.table = err('ps is gone');
  expect(await end.stop({ force: false, leave: true })).toEqual(ok({ left: ['node', 'sh'] }));
  expect(await end.stop({ force: true, leave: true })).toEqual(ok('stopped'));
  expect(did.slice(-2)).toEqual(['ask over', 'ended']);
});

it('ends for `briefy stop` where nothing that was left still runs', async () => {
  const { did, end } = holder([]);
  expect(await end.stop({ force: false, leave: true })).toEqual(ok('stopped'));
  expect(did).toEqual(['daemon dropped', 'forgot', 'ask over', 'ended']);
});

onSocket.each([[['node', 'sh'], 'left node, sh running'], [[], 'left programs, their names not read, running']])('says in `briefy stop` what sessions left running: %j', async (left, said) => {
  mkdirSync(paths.home, { recursive: true });
  const asked: unknown[] = [], server = await holderAt(paths.home, (socket) => {
    keeperPeer(socket, (_method, value) => { asked.push(value); return Promise.resolve(ok({ left })); }, () => undefined);
  });
  try {
    const stopped = await stopCommand({ verb: 'stop', force: false, start: () => Promise.resolve(err('not started')) });
    for (const part of [said, 'refused while Briefy is stopped and asked about again once Briefy is open']) expect(stopped.ok ? stopped.value : '').toContain(part);
    expect(asked).toEqual([{ force: false, leave: true }]);
  } finally { server.close(); }
});
