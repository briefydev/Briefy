// What a second Codex thread in a process of its own costs: time to open, time to the first word, memory at rest and
// processes, on the pinned CLI and a stand-in model on loopback (`src/providers/second-thread-fixture.ts`). No login is
// read, and any call off the machine is sent to a closed port. Linux only: memory is read from `/proc`.
//
//   bun scripts/second-thread-timed.mts          about two minutes; the tables, and under each what went wrong
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Held, Peer, Place, Resumed, Said, Tools } from '../src/providers/second-thread-fixture.js';

// Set before any module of Briefy's reads them: throwaway homes, no key of this shell's, and no way off the machine.
const root = mkdtempSync(join(tmpdir(), 'briefy-second-'));
for (const [name, dir] of [['HOME', 'home'], ['BRIEFY_HOME', 'briefy']] as const) { process.env[name] = join(root, dir); mkdirSync(join(root, dir)); }
for (const name of Object.keys(process.env)) if (name.endsWith('_KEY') || name.endsWith('_TOKEN')) Reflect.deleteProperty(process.env, name);
for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) for (const as of [name, name.toLowerCase()]) process.env[as] = 'http://127.0.0.1:9';
for (const as of ['NO_PROXY', 'no_proxy']) process.env[as] = '127.0.0.1,localhost';
const { heldBy, limitProbe, LIMITS, openPeer, serversFor, standFor, stopAll } = await import('../src/providers/second-thread-fixture.js');

const RUNS = 5;
const LANES = 3;
const REST_MS = 5000;
const WHOLE_MS = 170_000;
const KB_PER_MB = 1024;

type Row = {
  readonly name: string; readonly processes: 1 | 2; readonly tools: Tools;
  readonly open: number[]; readonly cold: number[]; readonly warm: number[]; readonly held: Held[];
  tried: number; opened: number; answered: number; readonly said: Map<string, number>;
};
const row = (name: string, processes: 1 | 2, tools: Tools): Row => ({ name, processes, tools, open: [], cold: [], warm: [], held: [], tried: 0, opened: 0, answered: 0, said: new Map() });
const rows = [
  row('1  one process', 1, 'none'), row('2  two processes', 2, 'none'), row('3a one process, two servers', 1, 'two'),
  row('3b two processes, two servers', 2, 'two'), row('4  two processes, one server runs once', 2, 'once'),
];
const limits: string[] = [];

/** Whatever is timed runs alone; only the rests of the lanes overlap. */
let last: Promise<unknown> = Promise.resolve();
const alone = <T,>(work: () => Promise<T>): Promise<T> => { const mine = last.then(work); last = mine.catch(() => undefined); return mine; };

const note = (r: Row, what: string): void => {
  // A line's own time, process and port would make each one new.
  const same = what.replaceAll(/\d{4,}[\d:.TZ-]*/gu, '#');
  r.said.set(same, (r.said.get(same) ?? 0) + 1);
};
const closeAll = async (peers: readonly Peer[]): Promise<void> => { await Promise.all(peers.map((p) => p.close())); };
/** A set of the row's processes, each opened once the one before it runs whole, as a second chat is; its last is measured. */
const opened = async (r: Row, place: Place): Promise<{ readonly peers: readonly Peer[]; readonly newest: Peer }> => {
  const servers = await serversFor(r.tools, place, root), peers: Peer[] = [];
  r.tried += 1;
  try {
    if (r.processes === 2) {
      const first = await openPeer(root, place, servers);
      peers.push(first);
      if (!(await first.settled())) note(r, 'a server of the first process neither started nor failed');
      for (const line of first.complaints()) note(r, `first process, ${line}`);
    }
    const newest = await openPeer(root, place, servers);
    r.opened += 1;
    return { peers: [...peers, newest], newest };
  } catch (cause) { await closeAll(peers); throw cause; }
};
const heard = (r: Row, times: number[], { first, why }: Said): void => {
  if (first !== null) times.push(first);
  if (why === '' && first !== null) r.answered += 1;
  else note(r, `no whole answer: ${why === '' ? 'it had no word' : why}`);
};
const lined = async (r: Row, times: number[], { peers, newest }: Awaited<ReturnType<typeof opened>>): Promise<void> => {
  try {
    heard(r, times, await newest.say('Go.'));
    await newest.settled();
    for (const line of newest.complaints()) note(r, `measured process, ${line}`);
  } finally { await closeAll(peers); }
};

const measured = async (r: Row, place: Place): Promise<void> => {
  await alone(async () => { const set = await opened(r, place); r.open.push(set.newest.openMs); await lined(r, r.cold, set); });
  const set = await alone(() => opened(r, place));
  await sleep(REST_MS);
  try { const held = heldBy(set.peers); if (held !== null) r.held.push(held); } catch (cause) { note(r, `memory not read: ${String(cause)}`); }
  await alone(() => lined(r, r.warm, set));
};

const limitRows = async (place: Place): Promise<void> => {
  const probe = await limitProbe(root, place);
  try {
    for (const [from, to] of [['low', 'low'], ['high', 'high'], ['high', 'low'], ['low', 'high']] as const) {
      const runs: Resumed[] = [];
      for (let n = 0; n < RUNS; n += 1) runs.push(await probe.run(from, to));
      const of = (test: (r: Resumed) => boolean): string => `${String(runs.filter(test).length)}/${String(RUNS)}`;
      limits.push(`opened at ${String(LIMITS[from])}, resumed at ${String(LIMITS[to])}: compacted in the first turn ${of((r) => r.before)}, after the resume ${of((r) => r.after)}; the server names: ${[...new Set(runs.map((r) => r.tells))].join(' | ')}`);
    }
  } finally { await probe.close(); }
};

const spread = (of: readonly number[]): readonly [string, string] => { const sorted = of.toSorted((a, b) => a - b), said = (n: number | undefined): string => (n === undefined ? '-' : String(Math.round(n))); return [said(sorted[Math.floor(sorted.length / 2)]), said(sorted.at(-1))]; };
const cells = (r: Row): readonly string[] => [
  r.name, String(r.held.length), ...spread(r.open), ...spread(r.cold), ...spread(r.warm),
  ...spread(r.held.map((h) => h.pssKb / KB_PER_MB)), ...spread(r.held.map((h) => h.rssKb / KB_PER_MB)), ...spread(r.held.map((h) => h.processes)),
  `${String(r.opened)}/${String(r.tried)}`, `${String(r.answered)}/${String(r.tried)}`,
];
const print = (): void => {
  const table = [['row', 'runs', 'open med', 'max', 'cold med', 'max', 'warm med', 'max', 'PSS med', 'max', 'RSS med', 'max', 'procs', 'max', 'opened', 'answered'], ...rows.map(cells)];
  const widths = (table[0] ?? []).map((_, i) => Math.max(...table.map((r) => r[i]?.length ?? 0)));
  for (const r of table) console.log(r.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join('  ').trimEnd());
  for (const r of rows) for (const [line, times] of r.said) console.log(`${r.name}: ×${String(times)} ${line}`);
  console.log('\n5  which limit applies after archive and resume');
  for (const line of limits) console.log(line);
};
const finish = (): never => {
  print();
  stopAll();
  process.exit(limits.length === 4 && rows.every((r) => r.answered === RUNS * 2) ? 0 : 1);
};

setTimeout(() => { console.log(`stopped after ${String(WHOLE_MS / 1000)} s`); finish(); }, WHOLE_MS);
const { places, version } = await standFor(root, LANES);
console.log(version);
const work = Array.from({ length: RUNS }, () => rows).flat();
/** One lane's sets, taken from the one list. Its first is thrown away: a home and a program read for the first time. */
const lane = async (place: Place): Promise<void> => {
  const first = row('first', 1, 'two');
  await alone(async () => { await lined(first, first.cold, await opened(first, place)); }).catch((cause: unknown) => { console.log(`the first set, thrown away, failed: ${String(cause)}`); });
  for (let r = work.shift(); r !== undefined; r = work.shift()) { const at = r; await measured(at, place).catch((cause: unknown) => { note(at, String(cause)); }); }
};
await Promise.all(places.map(lane));
const [place] = places;
if (place !== undefined) await limitRows(place).catch((cause: unknown) => { limits.push(`not measured: ${String(cause)}`); });
finish();
