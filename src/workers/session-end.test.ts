// The end of an open session's processes is answered only once a look finds none of them.
import { expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import type { Held, Sweeper } from './owned.js';
import { endSession } from './session-end.js';

const MARK = 'room-5 /home';
const row = (pid: number, o: Partial<Held> = {}): Held => ({ pid, ppid: 1, kb: 1, start: 100, mark: MARK, name: `p${String(pid)}`, ...o });
type Sent = readonly [pid: number, signal: NodeJS.Signals];
/** A machine that runs `runs` until each is signalled. `on` is called first with every signal, to throw or to start another. */
const machine = (runs: Held[], on: (sent: Sent, runs: Held[]) => void = () => undefined, look: (at: number) => Result<undefined, string> = () => ok(undefined)): { readonly m: Sweeper; readonly sent: Sent[]; readonly reads: () => number } => {
  const sent: Sent[] = [];
  let reads = 0;
  const end = (pid: number): void => { for (const p of runs.filter((each) => each.pid === pid || each.pgid === -pid)) runs.splice(runs.indexOf(p), 1); };
  return {
    sent, reads: () => reads,
    m: { self: 9, graceMs: 0, table: () => { const looked = look(reads++); return Promise.resolve(looked.ok ? ok([...runs]) : looked); }, kill: (pid, signal) => { sent.push([pid, signal]); on([pid, signal], runs); end(pid); } },
  };
};
const failing = (code: string): Error => Object.assign(new Error(`kill ${code}`), { code });

it('answers what it stopped once a second look finds none of it, and signals nothing where there is none', async () => {
  const some = machine([row(1), row(2, { name: 'vim notes.txt' }), row(3, { mark: null }), row(9)]), none = machine([row(3, { mark: null })]);
  expect(await endSession(MARK, some.m)).toEqual(ok(['p1', 'vim']));
  expect([some.sent, some.reads()]).toEqual([[[1, 'SIGTERM'], [2, 'SIGTERM']], 2]);
  expect([await endSession(MARK, none.m), none.sent]).toEqual([ok([]), []]);
});

it.each([0, 1])('is an error where look %i at the processes fails', async (at) => {
  const { m } = machine([row(1)], undefined, (look) => (look === at ? err('ps is gone') : ok(undefined)));
  expect(await endSession(MARK, m)).toEqual(err('ps is gone'));
});

it('is an error that names the program where a signal cannot be sent to it, though another is stopped', async () => {
  const { m, sent } = machine([row(1), row(2)], ([pid]) => { if (pid === 1) throw failing('EPERM'); }), said = await endSession(MARK, m);
  expect(said).toEqual(err('p1 would not stop; Briefy may not signal p1, so you have to stop it'));
  expect(sent.slice(0, 3)).toEqual([[1, 'SIGTERM'], [2, 'SIGTERM'], [1, 'SIGKILL']]);
});

it('is no error where the process had just ended', async () => {
  const { m } = machine([row(1)], (_sent, runs) => { runs.length = 0; throw failing('ESRCH'); });
  expect(await endSession(MARK, m)).toEqual(ok(['p1']));
});

it('stops what started while it waited, asked before it is killed', async () => {
  const { m, sent } = machine([row(1)], ([pid], runs) => { if (pid === 1) runs.push(row(2, { start: 105 })); });
  expect(await endSession(MARK, m)).toEqual(ok(['p1', 'p2']));
  expect(sent).toEqual([[1, 'SIGTERM'], [2, 'SIGTERM']]);
});

it('gives up on a program that starts itself again each time, and says so', async () => {
  const { m, sent } = machine([row(1)], ([pid], runs) => { runs.push(row(pid + 10, { name: 'respawner' })); });
  expect(await endSession(MARK, m)).toEqual(err('respawner would not stop'));
  expect(sent).toHaveLength(4);
});

it('kills what runs on after it was asked, once it had its time', async () => {
  const { m, sent } = machine([row(1)]);
  expect(await endSession(MARK, { ...m, kill: (pid, signal) => { if (signal === 'SIGTERM') sent.push([pid, signal]); else m.kill(pid, signal); } })).toEqual(ok(['p1']));
  expect(sent).toEqual([[1, 'SIGTERM'], [1, 'SIGKILL']]);
});

// Their numbers are above 1: group 1 is init's, which no signal is sent to.
it('takes the group of a leader whose environment cannot be read, and not that of one that carries no mark', async () => {
  const group = (unread: Pick<Held, 'unread'>): Held[] => [row(11, { mark: null, pgid: 11, name: 'zsh', ...unread }), row(12, { ppid: 11, pgid: 11 })];
  const hidden = machine(group({ unread: true })), known = machine(group({}));
  expect(await endSession(MARK, hidden.m)).toEqual(ok(['p12', 'zsh']));
  expect(hidden.sent).toEqual([[-11, 'SIGTERM']]);
  expect(await endSession(MARK, known.m)).toEqual(ok(['p12']));
  expect(known.sent).toEqual([[12, 'SIGTERM']]);
});

it('takes what runs under it where the environment cannot be read, and nothing under a process that is read and carries no mark', async () => {
  const hidden = (pid: number, ppid: number): Held => row(pid, { ppid, pgid: pid, mark: null, unread: true });
  // A daemon started from the session is another's parent: what runs under it is another task's.
  const { m, sent } = machine([row(11, { pgid: 11 }), hidden(12, 11), hidden(13, 12), row(14, { ppid: 11, pgid: 14, mark: null }), hidden(15, 14), row(16, { ppid: 15, pgid: 15, mark: null })]);
  expect(await endSession(MARK, m)).toEqual(ok(['p11', 'p12', 'p13']));
  expect(sent).toEqual([[-11, 'SIGTERM'], [-12, 'SIGTERM'], [-13, 'SIGTERM']]);
});

it.each([['its mark', {}], ['its name, where its environment cannot be read', { mark: null, unread: true }]] as const)('knows a process a slow table gives another start by %s: it is killed, and counted once', async (_by, o) => {
  const runs = [row(1), row(2, { ppid: 1, ...o })], { m, sent } = machine(runs);
  let reads = 0;
  const table = async (): Promise<Result<readonly Held[], string>> => { const read = await m.table(); reads += 1; return read.ok ? ok(read.value.map((p) => ({ ...p, start: p.start + 3 * reads }))) : read; };
  expect(await endSession(MARK, { ...m, table, kill: (pid, signal) => { if (pid === 2 && signal === 'SIGTERM') sent.push([pid, signal]); else m.kill(pid, signal); } })).toEqual(ok(['p1', 'p2']));
  expect(sent).toEqual([[1, 'SIGTERM'], [2, 'SIGTERM'], [2, 'SIGKILL']]);
});
