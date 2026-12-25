// A daemon killed or restarted mid-turn leaves a `turn.started` in the store with nothing after it, and the
// store outlives every process: each client that attached afterwards folded that tail, read it as a turn in
// flight and dropped the line you typed into a queue only a `turn.done` drains (bugs.md #4, 2026-09-05). What
// the attach hands the room is the fix, so this drives the wire — `fetchAll` over a daemon stub — and then the
// real client loop on what came back (R29: the live path, not a seeded screen).
import { describe, expect, it } from 'vitest';
import { attachFolder, attachHere, fetchAll, statusOr } from './attach.js';
import { fakeClient } from '../evals/frame-fixture.js';
import { asStamped, type Stamped } from '../core/events.js';
import { removedNote } from '../core/repo.js';
import { initial, reduce } from '../ui/state.js';
import { mount, oneRun, send, stand } from './loop-fixture.js';
import { boardRow } from '../evals/board-fixture.js';
import { titleOf } from '../ui/work-title.js';
import { statusBackLine } from './status-again.js';
import { until } from '../workers/fixture.js';

const WAIT_MS = 20_000;

const STOPPED = 'the daemon stopped while this turn was answering — nothing came back; send the line again';
const USAGE = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };

/** What the store held on the drive that found this: one whole turn, the turn the daemon never finished, and
 *  the repo scan's memory behind it — so the dangling start is not the last row of the tail. */
const TAIL: readonly Stamped[] = [
  asStamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hello' }, { seq: 1 }),
  asStamped({ type: 'turn.delta', turnId: 't1', text: 'hi there' }, { seq: 2 }),
  asStamped({ type: 'turn.done', turnId: 't1', usage: USAGE, ttftMs: 5, totalMs: 9 }, { seq: 3 }),
  asStamped({ type: 'turn.started', turnId: 't2', kind: 'chat', input: 'why does the parser drop the last row' }, { seq: 4 }),
  asStamped({ type: 'turn.delta', turnId: 't2', text: 'looking' }, { seq: 5 }),
  asStamped({ type: 'memory.written', id: 1, kind: 'project', text: 'a card', source: 'scan', supersedes: null }, { seq: 6 }),
];

/** A daemon that hands that tail back and says, in `status`, whether anything is actually running. */
const wire = (o: { readonly busy: boolean }): ReturnType<typeof fakeClient> =>
  fakeClient((method) => (method === 'status' ? { candidate: 'fake:model', prefixHash: 'h', busy: o.busy, pending: [] } : method === 'transcript.tail' ? TAIL : method === 'board.list' ? [] : null));

/** The coloured lines the replay leaves in the room — the one place a client says a turn did not answer. */
const failures = (tail: readonly Stamped[]): readonly string[] => tail.reduce(reduce, initial('fake:model')).lines.flatMap((l) => (l.kind === 'failed' ? [l.text] : []));

describe('fetchAll', () => {
  it('closes a turn the transcript left open, once the daemon says nothing is running', async () => {
    const { replay } = await fetchAll(wire({ busy: false }).client);
    expect(replay.map((e) => e.type)).toEqual([...TAIL.map((e) => e.type), 'turn.error']);
    const screen = replay.reduce(reduce, initial('fake:model'));
    // The room is not answering, the partial reply is closed — so the ending landed on the open turn, not on
    // the one that already ended — and one line says what happened to it.
    expect(screen.busy).toBe(false);
    expect(screen.lines.flatMap((l) => (l.kind === 'reply' && l.turnId === 't2' ? [l.done] : []))).toEqual([true]);
    expect(failures(replay)).toEqual([STOPPED]);
  });

  // The owner's run, 2026-09-26: the folder became a repo mid-turn and the client re-attached while the old
  // attachment was still finishing that turn — its line already sent again — and the room said the daemon had stopped.
  it('ends quietly a turn begun since the daemon started: another attachment is finishing it, nothing stopped', async () => {
    const BOOT = 100;
    const tail = TAIL.map((e) => ({ ...e, at: BOOT + e.seq }));
    const { replay } = await fetchAll(fakeClient((method) => (method === 'status' ? { candidate: 'fake:model', prefixHash: 'h', busy: false, bootAt: BOOT, pending: [] } : method === 'transcript.tail' ? tail : method === 'board.list' ? [] : null)).client);
    expect(replay.at(-1)?.type).toBe('turn.done');
    expect(failures(replay)).toEqual([]);
    expect(replay.reduce(reduce, initial('fake:model')).busy).toBe(false);
  });

  it('closes a turn from before the daemon started though it is busy now, and one another turn ended beside', async () => {
    const turn = (id: string, seq: number): Stamped => ({ type: 'turn.started', turnId: id, kind: 'chat', input: 'go', seq, at: seq });
    const tail: readonly Stamped[] = [turn('old', 1), turn('beside', 2), { type: 'turn.done', turnId: 'beside', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 0, totalMs: 0, seq: 3, at: 3 }, turn('now', 20)];
    const { replay } = await fetchAll(fakeClient((method) => (method === 'status' ? { candidate: 'fake:model', prefixHash: 'h', busy: true, bootAt: 10, pending: [] } : method === 'transcript.tail' ? tail : method === 'board.list' ? [] : null)).client);
    expect(replay.slice(tail.length)).toMatchObject([{ type: 'turn.error', turnId: 'old' }]);
    expect(replay.reduce(reduce, initial('fake:model')).turn).toBe('now');
  });

  // A room that starts mid-conversation said nothing of the lines before it (the reference CLIs' "N previous messages"):
  // one event more than is kept is asked for, so a tail cut short says so and one that holds it all does not.
  it('says when the tail was cut short, and keeps only the tail’s own length', async () => {
    const held = (n: number): readonly Stamped[] => Array.from({ length: n }, (_, i) => asStamped({ type: 'memory.written', id: i, kind: 'project', text: `card ${String(i)}`, source: 'scan', supersedes: null }, { seq: i + 1 }));
    const store = (n: number): ReturnType<typeof fakeClient> => fakeClient((method, params) => {
      const limit = typeof params === 'object' && params !== null && 'limit' in params && typeof params.limit === 'number' ? params.limit : n;
      return method === 'status' ? { candidate: 'fake:model', prefixHash: 'h', busy: false, pending: [] } : method === 'transcript.tail' ? held(n).slice(-limit) : method === 'board.list' ? [] : null;
    });
    const long = await fetchAll(store(450).client);
    expect([long.older, long.replay.length, long.replay[0]?.seq]).toEqual([true, 400, 51]);
    const whole = await fetchAll(store(400).client);
    expect([whole.older, whole.replay.length]).toEqual([false, 400]);
  });

  // g52: the board came in one call that held the daemon for every row the repo ever filed. It comes a page at a time
  // now, every page asked by the cursor the last one gave, and the rows are the whole board in its order.
  it('reads the board a page at a time until the daemon says no page follows', async () => {
    const row = (id: string): Record<string, unknown> => ({ id, at: Number(id), updatedAt: 1, brief: `task ${id}`, mode: 'implement', state: 'queued', workerId: null, adapter: null, model: null, contextTokens: 0, costUsd: 0, lastAction: '', checkpoint: null, rulesHash: '', cardHash: '', summary: '' });
    const pages: Record<string, unknown> = { '': { rows: [row('1'), row('2')], next: '2:2' }, '2:2': { rows: [row('3')], next: null } };
    const fake = fakeClient((method, params) => (method === 'status' ? { candidate: 'fake:model', prefixHash: 'h', busy: false, pending: [] } : method === 'transcript.tail' ? [] : method === 'board.list' ? pages[typeof params === 'object' && params !== null && 'after' in params ? String(params.after) : ''] : null));
    const { rows } = await fetchAll(fake.client);
    expect(rows.map((r) => r.id)).toEqual(['1', '2', '3']);
    expect(fake.asked.filter((a) => a.method === 'board.list').map((a) => a.params)).toEqual([{ limit: 200 }, { limit: 200, after: '2:2' }]);
  });

  it('leaves the tail alone while the daemon says a turn is running: a second client still queues behind it', async () => {
    const { replay } = await fetchAll(wire({ busy: true }).client);
    expect(replay.map((e) => e.type)).toEqual(TAIL.map((e) => e.type));
    expect(replay.reduce(reduce, initial('fake:model')).busy).toBe(true);
    expect(failures(replay)).toEqual([]);
  });

  it('invents no ending when `status` did not answer at all', async () => {
    const { replay } = await fetchAll(fakeClient((method) => (method === 'transcript.tail' ? TAIL : null)).client);
    expect(replay.map((e) => e.type)).toEqual(TAIL.map((e) => e.type));
  });
});

describe('the room a poisoned store opens', () => {
  it('is not answering, and sends the line you type instead of queueing it for ever', async () => {
    const { replay } = await fetchAll(wire({ busy: false }).client);
    const { fake, term, frame } = mount({ tail: replay });
    expect(frame()).toContain('Ask Briefy, or / for commands');
    expect(frame()).not.toContain('Add a follow-up');
    send(term, 'fix the parser');
    await oneRun(fake);
    expect(frame()).not.toContain('queued');
  });
});

// Front-door E2: a `status` that did not answer on attach left the room's open cards and the waiting lines empty, and
// said nothing — a card waiting on you was not on the screen. The room says the read failed and when, reads it again,
// and the first answer puts the card back.
describe('a status read that failed on attach', () => {
  it('is said with when it failed, read again, and its open card put back once it answers', async () => {
    const at = new Date(2026, 9, 27, 23, 41).getTime();
    const card = { questionId: 'q-lost', text: 'May task #12 run npm install?', options: ['allow once', 'no'], taskId: '12', kind: 'permission' };
    const statuses = [null, { candidate: 'fake:model', prefixHash: 'h', busy: false, pending: [card], waiting: [{ input: '/merge 12', from: 'briefy say', since: at }] }];
    const { frame } = mount({ statusLost: { error: 'busy past 10 s', at } }, (method) => (method === 'status' ? statuses.shift() ?? null : null));
    expect(frame()).toContain('Status did not answer at 23:41 (busy');
    expect(await until(() => frame().includes('May task #12 run npm install?'), WAIT_MS)).toBe(true);
    expect(frame().toLowerCase()).toContain(statusBackLine(1).toLowerCase());
  });
});

// R20 review of repo-identity, row 6: the daemon answered a `briefy` started in a removed folder with why the row
// is gone and the two ways back (`removedNote`), and the launcher's own parse of `repo.attach` kept `repo` and
// `folder` and dropped the note — the seeded row vanished on the second frame with nothing said (§25.105 row 1
// claimed otherwise). The launcher's attach is the switch's attach: one parse, and the note comes through.
describe('attachHere', () => {
  const NOTE = removedNote('/Users/dev/Desktop/f_0', '/Users/dev');

  it('hands the launcher the note the daemon said on attach, and stamps the connection with the folder', async () => {
    const attached: string[] = [];
    const fake = fakeClient((method) => (method === 'repo.attach' ? { repo: '/Users/dev/Desktop/f_0', folder: '/Users/dev/Desktop/f_0', note: NOTE, candidate: 'fake:model', adapters: [] } : null));
    const client = { ...fake.client, attach: (where: string) => { attached.push(where); } };
    expect(await attachHere(client, '/Users/dev/Desktop/f_0')).toEqual({ repo: '/Users/dev/Desktop/f_0', folder: '/Users/dev/Desktop/f_0', note: NOTE });
    expect(attached).toEqual(['/Users/dev/Desktop/f_0']);
    expect(fake.asked).toEqual([{ method: 'repo.attach', params: { cwd: '/Users/dev/Desktop/f_0' } }]);
  });

  it('answers a bare folder as its own folder with nothing to say, and an answer it cannot read as nowhere', async () => {
    const bare = fakeClient((method) => (method === 'repo.attach' ? { repo: '', folder: '/Users/dev/scratch', candidate: 'fake:model', adapters: [] } : null));
    expect(await attachHere(bare.client, '/Users/dev/scratch')).toEqual({ repo: '', folder: '/Users/dev/scratch', note: '' });
    const attached: string[] = [];
    const broken = { ...fakeClient(() => 'not an attachment').client, attach: (where: string) => { attached.push(where); } };
    expect(await attachHere(broken, '/Users/dev/scratch')).toEqual({ repo: '', folder: '', note: '' });
    expect(attached).toEqual([]);
  });

  it('gives a line from a shell or a program the folder it names, or the daemon’s own refusal, and no other', async () => {
    const at: unknown[] = [];
    const refused = { ...fakeClient(() => ({}), () => 'dubious ownership in repository').client, attach: (where: string) => { at.push(where); } };
    expect(await attachFolder(refused, '/r')).toEqual({ ok: false, error: 'dubious ownership in repository' });
    const nowhere = fakeClient(() => ({ repo: '', folder: '', note: '' }));
    expect(await attachFolder(nowhere.client, '/r')).toEqual({ ok: false, error: 'cannot attach Briefy to /r' });
    expect(at).toEqual([]);
    const there = fakeClient(() => ({ repo: '/r', folder: '/r', note: '' }));
    expect(await attachFolder(there.client, '/r')).toMatchObject({ ok: true, value: { folder: '/r' } });
    expect(there.asked).toEqual([{ method: 'repo.attach', params: { cwd: '/r', here: true } }]);
  });

  // The repeat walk, 2026-11-28: reopened after many more turns, the goal's planning was older than the replayed tail, and
  // its tab titled the goal's own steps by its first task — `Plan · Skeleton: route a search command…`. `status` says
  // every goal's ask, so the room titles a goal the same however long ago it was planned.
  it('titles a goal and its own steps by the ask `status` said, past the reach of the replayed tail', () => {
    const goal = { goalId: 'g1', line: 'add a search command that finds links by words' };
    const asked = statusOr({ ok: true, value: { candidate: 'fake:model', prefixHash: 'h', busy: false, bootAt: 0, pending: [], waiting: [], quota: {}, card: '', adapters: [], terminals: [], theme: 'clay', relay: false, phone: false, shadow: { state: 'off', line: '', mayConfirm: false }, ready: [], update: null, asks: [goal] } }, { repo: '/demo', candidate: '', adapters: [], terminals: [] });
    const board = [{ ...boardRow(4, 'done'), brief: 'Read the code and plan goal g1', goalId: 'g1', mode: 'investigate', origin: { kind: 'answer', ref: 'g1' } }, { ...boardRow(7, 'done'), brief: 'Skeleton: route a search command to a stub', goalId: 'g1' }];
    const titled = (asks: typeof asked.asks): readonly string[] => {
      const { s } = stand({ props: { board, ...(asks === undefined ? {} : { asks }) } });
      return ['5', 'g1'].map((id) => titleOf(id, { tasks: s.state().tree.tasks, goals: s.state().screen.names }));
    };
    expect(titled(asked.asks)).toEqual([`Plan · ${goal.line}`, goal.line]);
    expect(titled(undefined)).toEqual(['Plan · Skeleton: route a search command to a stub', 'Skeleton: route a search command to a stub']);
  });
});
