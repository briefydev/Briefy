// Git goes on asking at each push of a closed session's while a process that session started runs.
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { until } from './fixture.js';
import { onHost, signalGroup } from './jail-fixture.js';
import { leftAsking } from './keeper-left.js';
import { sessionMark, sessionTable, type Held } from './owned.js';
import { gone, markedProgram } from './session-fixture.js';

const row = (id: string): Held => ({ pid: 1000 + Number(id.slice('room-'.length)), ppid: 1, kb: 1, start: 100, mark: sessionMark(id), name: 'node' });
/** Two closed sessions, each ask of which says when it ended, on a machine that runs what `runs` names. */
const kept = () => {
  const ended: string[] = [], at: { runs: Result<readonly string[], string> } = { runs: ok(['room-1', 'room-2']) };
  const left = leftAsking(() => Promise.resolve(at.runs.ok ? ok(at.runs.value.map(row)) : at.runs));
  for (const id of ['room-1', 'room-1', 'room-2']) left.keep(id, () => { ended.push(id); });
  return { left, ended, at };
};

it('ends each of a session’s asks once nothing it started runs, and none where that cannot be read', async () => {
  const { left, ended, at } = kept();
  await left.look();
  at.runs = err('ps is gone');
  await left.look();
  expect([ended, left.any()]).toEqual([[], true]);
  at.runs = ok(['room-2']);
  await left.look();
  expect([ended, left.any()]).toEqual([['room-1', 'room-1'], true]);
  at.runs = ok([]);
  for (let i = 0; i < 2; i += 1) await left.look();
  expect({ ended, any: left.any() }).toEqual({ ended: ['room-1', 'room-1', 'room-2'], any: false });
});

it('keeps what it last saw of a session where the note at its close cannot be read', async () => {
  const { at, ended, left } = kept();
  await left.look();
  at.runs = err('no table');
  await left.closing('room-1');
  expect({ ended, any: left.any(), names: left.names() }).toEqual({ ended: [], any: true, names: ['node'] });
});

it('ends those of a session whose task is no longer the user’s own, and all as the holder stops', () => {
  const { left, ended } = kept();
  left.drop('room-1');
  expect([ended, left.any()]).toEqual([['room-1', 'room-1'], true]);
  left.clear();
  expect([ended, left.any()]).toEqual([['room-1', 'room-1', 'room-2'], false]);
});

const WAIT_MS = 15_000;
/** Whether nothing of this process's group runs: the `sleep` a script ran may outlast its shell. */
const groupOver = (leader: number): boolean => { try { signalGroup(leader, 0); return false; } catch { return true; } };

// A system may withhold a shell's environment, so only the program that started it says whose it is.
onHost('keeps it for a shell script that outlives the program that started it, until the script ends', async () => {
  const script = "const c = require('node:child_process').spawn('/bin/sh', ['-c', 'while :; do sleep 0.2; done'], { detached: true, stdio: 'ignore' }); process.stdout.write(String(c.pid)); setInterval(() => {}, 1000);";
  const program = markedProgram(sessionMark('room-1'), script), said: unknown = await once(program.stdout, 'data'), shell = Number(String(said)), over = once(program, 'close');
  // An ask is kept where a process of the script still runs, and where the table cannot be read: a red says which.
  let saw = '';
  const left = leftAsking(async () => {
    const table = await sessionTable();
    saw = table.ok ? `the script's group in the table: ${JSON.stringify(table.value.filter((p) => p.pgid === shell))}` : `no table: ${table.error}`;
    return table;
  }), ended: string[] = [];
  try {
    await left.closing('room-1');
    program.kill('SIGKILL');
    await over;
    left.keep('room-1', () => { ended.push('room-1'); });
    for (let i = 0; i < 2; i += 1) await left.look();
    expect([gone(shell), ended, left.any()], saw).toEqual([false, [], true]);
    signalGroup(shell, 'SIGKILL');
    expect(await until(() => groupOver(shell), WAIT_MS)).toBe(true);
    await left.look();
    expect([ended, left.any()], saw).toEqual([['room-1'], false]);
  } finally { program.kill('SIGKILL'); if (!gone(shell)) signalGroup(shell, 'SIGKILL'); }
}, 60_000);
