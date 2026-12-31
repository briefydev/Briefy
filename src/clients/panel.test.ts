import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Peer, PeerEnd } from '../browser/channel.js';
import { boardRow } from '../core/board-row.js';
import type { Stamped } from '../core/events.js';
import type { Job } from '../core/job.js';
import { err, ok, type Result } from '../core/result.js';
import { boardResult, encode } from '../core/rpc.js';
import { fetchAll } from '../engine/attach.js';
import { sessionOn } from '../engine/loop-fixture.js';
import { holderOf } from '../engine/reconnect.js';
import { resumeRoom } from '../engine/resume-room.js';
import { boardRow as fixtureRow } from '../evals/board-fixture.js';
import { freshen } from '../freshen.js';
import { readLine, type Client } from '../ui/client.js';
import { emptyTree, reduceTree, restoreTree } from '../ui/tree.js';
import * as listed from '../providers/acp-effort.js';
import { served } from './mcp.js';
import { panelDoor, panelOf, rowsOf } from './panel.js';
import { modelList, scriptedClient as fakeClient } from './panel-fixture.js';
import { modelsOf } from './panel-models.js';

const stamp = { seq: 1, at: 0, repo: '' };
const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

type Said = Record<string, unknown>;
/** A peer the test holds both ends of: what the daemon said to it, and a way to speak and to hang up. */
const fakePeer = (): { readonly peer: Peer; readonly said: Said[]; readonly closed: number[]; readonly speak: (m: unknown) => void; readonly hangUp: () => void } => {
  const said: Said[] = [];
  const closed: number[] = [];
  const ears: { text: (t: string) => void; close: (end: PeerEnd) => void } = { text: () => undefined, close: () => undefined };
  const peer: Peer = {
    origin: 'chrome-extension://abc',
    path: '/front',
    send: (text) => {
      const parsed: unknown = JSON.parse(text);
      said.push(typeof parsed === 'object' && parsed !== null ? Object.fromEntries(Object.entries(parsed)) : {});
    },
    close: (code = 1000) => closed.push(code),
    onText: (l) => (ears.text = l),
    onClose: (l) => (ears.close = l),
  };
  return { peer, said, closed, speak: (m) => { ears.text(JSON.stringify(m)); }, hangUp: () => { ears.close({ by: 'peer', code: null }); } };
};

const STATUS = { candidate: 'c', prefixHash: 'h', busy: false, pending: [{ questionId: 'q1', text: 'merge?', options: ['yes', 'no'], consequences: { yes: 'lands it' } }], quota: {}, card: '', adapters: [], terminals: [], theme: 'clay', relay: false, profile: 'manual', shadow: { state: 'off' } };
const BOARD = [
  { id: '1', at: 0, updatedAt: 0, brief: 'first line\nsecond', mode: 'implement', state: 'done', workerId: null, adapter: null, model: null, contextTokens: 0, costUsd: 0, lastAction: '', checkpoint: null, rulesHash: '', cardHash: '', summary: '' },
  { id: '2', at: 0, updatedAt: 0, brief: 'running one', mode: 'implement', state: 'running', workerId: null, adapter: null, model: null, contextTokens: 0, costUsd: 0, lastAction: '', checkpoint: null, rulesHash: '', cardHash: '', summary: '' },
];

const seated = async (front: () => Promise<Result<Client, string>>): Promise<ReturnType<typeof fakePeer>> => {
  const p = fakePeer();
  panelDoor({ front, log: () => undefined }, p.peer);
  await tick();
  return p;
};

/** A panel already seated on a daemon that answers the two calls the seat itself makes, and whatever else the
 *  case names. One helper because most cases below open exactly this way, and jscpd is a gate. */
const onDaemon = async (answers: Readonly<Record<string, unknown>> = {}): Promise<{ readonly c: ReturnType<typeof fakeClient>; readonly p: ReturnType<typeof fakePeer> }> => {
  const c = fakeClient({ status: STATUS, 'board.list': [], ...answers });
  return { c, p: await seated(() => Promise.resolve(ok(c.client))) };
};

/** A panel on a chat whose front is `front`, in a project at an effort that `to` moves as any client would. */
const atEffort = async (front: string, word: string, answers: Readonly<Record<string, unknown>> = {}) => {
  const c = fakeClient({ status: STATUS, 'board.list': [], 'front.list': modelList(front), get 'settings.get'() { return { effort: word }; }, 'settings.set': '', ...answers });
  const p = await seated(() => Promise.resolve(ok(c.client)));
  return {
    c, p, effort: (): unknown => p.said.findLast((m) => m['type'] === 'models')?.['effort'],
    to: async (next: string): Promise<void> => {
      word = next;
      c.emit({ type: 'settings.changed', what: '/effort', ...stamp });
      await tick();
    },
  };
};

describe('panelOf', () => {
  it('maps a turn and its reply, a card taken, and the phone\'s lines; nothing else', () => {
    expect(panelOf({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hi', ...stamp })).toEqual({ type: 'turn', turnId: 't1', kind: 'chat', input: 'hi', stops: true, seq: 1 });
    // Front-door E2: another sender's line is never drawn as yours — the panel draws `kind: event` in the daemon's voice.
    expect(panelOf({ type: 'turn.started', turnId: 't2', kind: 'chat', input: 'hi', from: 'briefy say', ...stamp })).toEqual({ type: 'turn', turnId: 't2', kind: 'event', input: 'the command line › hi', stops: true, seq: 1 });
    expect(panelOf({ type: 'turn.delta', turnId: 't1', text: 'he', ...stamp })).toEqual({ type: 'delta', turnId: 't1', text: 'he' });
    expect(panelOf({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, ...stamp })).toEqual({ type: 'done', turnId: 't1' });
    expect(panelOf({ type: 'question.answered', questionId: 'q', answer: 'y', ...stamp })).toEqual({ type: 'answered', questionId: 'q', answer: 'y' });
    expect(panelOf({ type: 'question.asked', questionId: 'q', text: 'merge?', options: ['y', 'n'], ...stamp })).toEqual({ type: 'line', text: 'merge?', options: ['y', 'n'], questionId: 'q' });
    // A card with nothing to press has no buttons here either: a line typed in the panel is a turn, not its answer.
    expect(panelOf({ type: 'question.asked', questionId: 'q', text: 'which checks?', options: ['lint', 'types'], several: true, ...stamp })).toEqual({ type: 'line', text: 'which checks?', options: ['lint', 'types'], several: true, questionId: 'q' });
    expect(panelOf({ type: 'question.asked', questionId: 'q', text: 'which database?', options: [], ...stamp })).toEqual({ type: 'line', text: 'which database?\nanswer it in Briefy, in words — a message here is not its answer', questionId: 'q' });
    expect(panelOf({ type: 'task.failed', taskId: '3', message: 'no', ...stamp })).toEqual({ type: 'line', text: 'task #3 failed: No' });
    expect(panelOf({ type: 'browser.changed', state: 'connected', tabs: 1, port: 1, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0, ...stamp })).toBeNull();
  });
});

describe('rowsOf', () => {
  it('lists the finished last few and every live task by the brief\'s first line; junk is no rows', () => {
    expect(rowsOf(BOARD)).toEqual({ rows: [
      { id: '1', state: 'done', brief: 'first line' },
      { id: '2', state: 'running', brief: 'running one' },
    ] });
    expect(rowsOf('junk')).toEqual({ rows: [] });
    // Past the last few finished, the panel is told how many of how many they are.
    const many = rowsOf([...Array.from({ length: 5 }, (_, i) => ({ ...BOARD[0], id: `d${String(i)}` })), ...BOARD.slice(1)]);
    expect([many.rows.map((r) => r.id), many.finished]).toEqual([['d2', 'd3', 'd4', '2'], { shown: 3, total: 5 }]);
  });

  it('keeps older and fact-bearing board rows compatible across every g144 reader', async () => {
    const older = { ...fixtureRow(0, 'running'), brief: 'compatibility row' };
    const facts = {
      change: { added: 12, removed: 3, files: 2 },
      review: { state: 'reviewed', blocking: 1, other: 2, confidence: 0.8, upTo: 'abc123' },
      plan: { done: 2, total: 5 },
    };
    // A review state this build has no name for is a newer build's word: the row still reads, the word kept as sent.
    expect(boardRow.parse({ ...older, ...facts, review: { ...facts.review, state: 'done' } }).review?.state).toBe('unknown:done');
    expect(boardRow.safeParse({ ...older, ...facts, review: { ...facts.review, blocking: -1 } }).success).toBe(false);
    for (const raw of [older, { ...older, ...facts }]) {
      // The eval fixture produces rows; boardRow and the RPC/event readers parse them.
      const parsed = boardRow.parse(raw);
      expect(parsed).toStrictEqual(raw);
      expect([parsed.change, parsed.review, parsed.plan]).toEqual(raw === older ? [undefined, undefined, undefined] : [facts.change, facts.review, facts.plan]);
      const events: Stamped[] = [];
      const replies: unknown[] = [];
      const reader = {
        answer: (_id: number, r: Result<unknown, string>): void => { if (r.ok) replies.push(boardResult.parse(r.value)); },
        event: (e: Stamped): void => { events.push(e); },
      };
      const event = { type: 'task.row', taskId: '1', row: raw, ...stamp };
      readLine(encode({ id: 1, result: [raw] }), reader);
      readLine(encode({ method: 'event', params: event }), reader);
      expect(replies).toStrictEqual([[raw]]);
      expect(events).toStrictEqual([event]);

      // tree.rowed and tree-board have no parser: they consume the event's stampedSchema result.
      // Cover both restoreRow/taskPatch and the already-held row's livePatch.
      for (const tree of [emptyTree(), restoreTree(boardResult.parse([{ ...raw, state: 'queued' }]))]) {
        expect(events.reduce(reduceTree, tree).tasks['1']).toMatchObject({
          brief: 'compatibility row', state: 'running', branch: 'briefy/task-1', summary: 'did the piece it was given',
        });
      }
      const answers = {
        hello: { wire: 1, build: 'older build', capabilities: ['rows', 'topics'] },
        status: { ...STATUS, pending: [] },
        'repo.attach': { repo: '/r', folder: '/r', note: '' },
        'board.list': [raw],
        'board.since': { rows: [raw], ids: ['1'] },
        'transcript.since': { events: [], more: false },
        'transcript.tail': [event],
        'prs.list': [],
        'daemon.update': 'after this task',
      };
      // attach delegates rows to readBoard: drive its legacy-array and boardPage parsers,
      // plus attach's own stampedSchema parse of a task.row in the tail.
      for (const reply of [[raw], { rows: [raw], next: null }]) {
        const fetched = await fetchAll(fakeClient({ ...answers, 'board.list': reply }).client);
        expect(fetched.rows).toStrictEqual([raw]);
        expect(fetched.replay).toStrictEqual([event]);
      }
      const c = fakeClient(answers);
      const session = sessionOn(c.client, { repo: '/r', folder: '/r' });
      const heard = vi.spyOn(session, 'event');
      expect(await resumeRoom(holderOf(c.client), session, { seq: 1, at: 1 })).toBe(true);
      expect(heard.mock.calls.flatMap(([e]) => e.type === 'task.row' ? [e.row] : [])).toStrictEqual([raw]);
      expect(session.state().tree.tasks['1']?.state).toBe('running');
      heard.mockRestore();

      const mcp = await served({ cwd: '/r', connect: () => Promise.resolve(ok(fakeClient(answers).client)), waitMs: 0, budget: { roundMs: 1, tries: 0 } });
      expect(await mcp.dispatch('board', {})).toEqual(ok({
        tasks: [{ id: '1', state: 'running', brief: 'compatibility row', branch: 'briefy/task-1', checkout: '/w', summary: 'did the piece it was given', pr: null }], total: 1, cards: [],
      }));
      // MCP wait invokes waitOn's own boardResult snapshot parser; a missing/rejected row fails this.
      expect(await mcp.dispatch('wait', { task: '1' })).toEqual(ok({
        text: 'still working — wait again', task: '1', status: 'working', branch: '', sha: '',
      }));
      expect(rowsOf([raw])).toEqual({ rows: [{ id: '1', state: 'running', brief: 'compatibility row' }] });
      // The negotiated relay uses keptBoard.fill's separate boardResult call, then typed events.
      const panel = await onDaemon(answers);
      try {
        expect(panel.p.said).toEqual([{ type: 'takes', pictures: true }, { type: 'rows', rows: [{ id: '1', state: 'running', brief: 'compatibility row' }] }]);
        readLine(encode({ method: 'event', params: { ...event, row: { ...raw, state: 'verifying' } } }), { ...reader, event: panel.c.emit });
        await tick(150);
        expect(panel.p.said.at(-1)).toEqual({ type: 'rows', rows: [{ id: '1', state: 'verifying', brief: 'compatibility row' }] });
        expect(panel.c.calls.filter((call) => call.method === 'board.list')).toHaveLength(1);
      } finally {
        panel.p.hangUp();
      }
      // freshen has no parser: use the shared RPC parse, and prove its busy-row path avoids repos.list.
      const updating = fakeClient(answers);
      const fresh = await freshen({ client: updating.client, build: 'an older build', board: boardResult.parse([raw]), env: {}, start: () => Promise.resolve(err('must keep the busy daemon')) });
      expect([fresh.restarted, fresh.note]).toEqual([false, 'a newer briefy is installed: after this task']);
      // It asks first which reminders an update now would keep from running.
      expect(updating.calls.map((call) => call.method)).toEqual(['daemon.timers', 'daemon.update']);
    }
  });
});

describe('modelsOf', () => {
  it('says each row in the words of `/model`, a signed-out one with where to sign in, and none that only runs tasks', () => {
    expect(modelsOf(modelList('acme:cli'))).toEqual([
      { id: 'acme:cli', name: 'Acme', group: 'installed CLIs', said: 'Max plan', agent: 'acme:cli', on: true },
      { id: 'acp:cursor', name: 'Cursor', group: 'installed CLIs', said: 'uses its own sign-in', agent: 'acp:cursor' },
      { id: 'acp:copilot', name: 'Copilot', group: 'installed CLIs', said: 'sign in from the terminal', agent: 'acp:copilot', off: true },
      { id: 'acme:big-1', name: 'big-1', group: 'Acme models', said: '', agent: 'acme:cli' },
      { id: 'acp:cursor:a-model-with-a-very-long-name', name: 'a-model-with-a-very-long-name-that-goes-on', group: 'Cursor models', said: '', agent: 'acp:cursor' },
      { id: 'openai:gpt-b', name: 'gpt-b', group: 'API keys', said: '', agent: 'api', billed: true },
    ]);
  });

  it('says beside a name that two rows have what tells them apart', () => {
    const { fronts } = modelList('acme:cli'), twins = fronts.filter((f) => f.id === 'acme:big-1').flatMap((f) => [{ ...f, apart: 'fast' }, { ...f, id: 'acme:big-1b', apart: 'fast off' }]);
    expect(modelsOf({ fronts: twins }).map((m) => [m.name, m.apart])).toEqual([['big-1', 'fast'], ['big-1', 'fast off']]);
  });

  it('marks what is paid by use, an installed CLI on a key and its models among it, and a CLI that offers no effort', () => {
    vi.spyOn(listed, 'listedOn').mockImplementation((id) => (id === 'acp:cursor' ? [] : undefined));
    const fronts = modelList('acme:cli').fronts.map((f) => (f.id === 'acme:cli' ? { ...f, login: { signedIn: true, billing: 'api' as const, plan: null } } : f)), models = modelsOf({ fronts });
    expect(models.filter((m) => m.billed === true).map((m) => m.id)).toEqual(['acme:cli', 'acme:big-1', 'openai:gpt-b']);
    expect(models.filter((m) => m.ownEffort === true).map((m) => m.id)).toEqual(['acp:cursor']);
    vi.restoreAllMocks();
  });
});

describe('panelDoor', () => {
  it('says why when the daemon\'s socket does not answer, and closes', async () => {
    const p = await seated(() => Promise.resolve(err('ECONNREFUSED')));
    expect(p.said).toEqual([{ type: 'error', code: 'front', text: 'the daemon\'s socket did not answer — ECONNREFUSED' }]);
    expect(p.closed).toEqual([1000]);
  });

  it('seats the panel: that it takes pictures, the cards waiting and the board on hello, then the bus as it comes', async () => {
    const c = fakeClient({ status: STATUS, 'board.list': BOARD });
    const p = await seated(() => Promise.resolve(ok(c.client)));
    expect(p.said).toEqual([
      { type: 'takes', pictures: true },
      { type: 'line', text: 'merge?\nyes — lands it', options: ['yes', 'no'], questionId: 'q1' },
      { type: 'rows', rows: [{ id: '1', state: 'done', brief: 'first line' }, { id: '2', state: 'running', brief: 'running one' }] },
    ]);
    c.emit({ type: 'turn.delta', turnId: 't1', text: 'x', ...stamp });
    expect(p.said.at(-1)).toEqual({ type: 'delta', turnId: 't1', text: 'x' });
    // A task event is the board read once more, once per burst.
    c.emit({ type: 'task.failed', taskId: '2', message: 'no', ...stamp });
    c.emit({ type: 'task.dismissed', taskId: '2', ...stamp });
    await tick(150);
    expect(c.calls.filter((x) => x.method === 'board.list')).toHaveLength(2);
    expect(p.said.at(-1)?.['type']).toBe('rows');
  });

  // Scale step 6b: where the daemon sends rows, the board is read once and each `task.row` kept — never read whole again.
  it('keeps the board from each row as it changes, where the daemon says it sends rows', async () => {
    const c = fakeClient({ hello: { wire: 1, build: 'b', capabilities: ['rows'] }, status: STATUS, 'board.list': BOARD });
    const p = await seated(() => Promise.resolve(ok(c.client)));
    const running = boardResult.parse(BOARD)[1];
    if (running === undefined) throw new Error('the board fixture holds two rows');
    c.emit({ type: 'task.row', taskId: '2', row: { ...running, state: 'verifying' }, ...stamp });
    c.emit({ type: 'task.row', taskId: '1', row: null, ...stamp });
    c.emit({ type: 'task.failed', taskId: '2', message: 'no', ...stamp });
    await tick(150);
    expect(c.calls.filter((x) => x.method === 'board.list')).toHaveLength(1);
    expect(p.said.at(-1)).toEqual({ type: 'rows', rows: [{ id: '2', state: 'verifying', brief: 'running one' }] });
  });

  it.each([['kept row by row', { hello: { wire: 1, build: 'b', capabilities: ['rows'] } }], ['read per burst', {}]])('lists as many finished tasks as the panel asked for, from then on, on a board %s', async (_, hello) => {
    const many = Array.from({ length: 5 }, (_task, i) => ({ ...BOARD[0], id: `d${String(i)}`, at: i }));
    const { c, p } = await onDaemon({ 'board.list': many, ...hello });
    const last = (): unknown => { const said = p.said.at(-1); return [Array.isArray(said?.['rows']) ? said['rows'].length : null, said?.['finished']]; };
    expect(last()).toEqual([3, { shown: 3, total: 5 }]);
    p.speak({ type: 'finished', rows: 4 });
    await tick();
    expect(last()).toEqual([4, { shown: 4, total: 5 }]);
    c.emit({ type: 'task.dismissed', taskId: 'x', ...stamp });
    const newest = boardResult.parse(many)[4];
    if (newest === undefined) throw new Error('the board fixture holds five rows');
    c.emit({ type: 'task.row', taskId: 'd4', row: newest, ...stamp });
    await tick(150);
    expect(last()).toEqual([4, { shown: 4, total: 5 }]);
    p.speak({ type: 'finished', rows: 24 });
    await tick();
    expect(last()).toEqual([5, undefined]);
  });

  it('says hello before a line typed while its seat was still being taken', async () => {
    const c = fakeClient({ status: STATUS, 'board.list': [], 'turn.run': { text: 'ok' } });
    const seat = Promise.withResolvers<Result<Client, string>>();
    const p = await seated(() => seat.promise);
    p.speak({ type: 'turn', input: 'typed early' });
    seat.resolve(ok(c.client));
    await tick();
    expect(c.calls.map((x) => x.method).slice(0, 2)).toEqual(['hello', 'turn.run']);
  });

  it('passes a line’s pictures on with it, and says why the daemon refused them', async () => {
    const picture = { mediaType: 'image/png', data: 'iVBORw0KGgo=' }, why = 'the pictures are too large to send together: send fewer, or smaller ones';
    const { c, p } = await onDaemon({ 'turn.run': { text: 'ok' } });
    p.speak({ type: 'turn', input: 'what is this', ref: 'r1', images: [picture] });
    p.speak({ type: 'turn', input: 'no pictures' });
    await tick();
    expect(c.calls.filter((x) => x.method === 'turn.run').map((x) => x.params)).toMatchObject([{ input: 'what is this', ref: 'r1', images: [picture] }, { input: 'no pictures' }]);
    expect(c.calls.findLast((x) => x.method === 'turn.run')?.params).not.toHaveProperty('images');
    const refusing = fakeClient({ status: STATUS, 'board.list': [] });
    const q = await seated(() => Promise.resolve(ok({ ...refusing.client, call: (method, params) => (method === 'turn.run' ? Promise.resolve(err(why)) : refusing.client.call(method, params)) })));
    q.speak({ type: 'turn', input: 'look', ref: 'r2', images: [picture] });
    await tick();
    expect(q.said.at(-1)).toEqual({ type: 'settled', ref: 'r2', why });
  });

  it('a line typed is turn.run, a button is question.answer, an error comes back as a line', async () => {
    const c = fakeClient({ status: STATUS, 'board.list': [], 'turn.run': { text: 'ok' } });
    const p = await seated(() => Promise.resolve(ok(c.client)));
    p.speak({ type: 'turn', input: 'hello there' });
    p.speak({ type: 'answer', questionId: 'q1', answer: 'yes' });
    await tick();
    expect(c.calls.map((x) => x.method)).toEqual(['hello', 'status', 'board.list', 'front.list', 'settings.get', 'turn.run', 'question.answer']);
    expect(c.calls[5]?.params).toMatchObject({ input: 'hello there' });
    expect(c.calls[5]?.params).toHaveProperty('toolOwner', expect.any(String));
    expect(c.calls[6]?.params).toEqual({ questionId: 'q1', answer: 'yes' });
    expect(p.said.at(-1)).toEqual({ type: 'line', text: 'error: unknown method: question.answer' });
  });

  it('says where the text of an answer went when its card had come down', async () => {
    const went = '#7 is starting again in the sandbox with your text', c = fakeClient({ status: STATUS, 'board.list': [], 'question.answer': went });
    const p = await seated(() => Promise.resolve(ok(c.client)));
    p.speak({ type: 'answer', questionId: 'q1', answer: 'use pnpm' });
    await tick();
    expect(p.said.at(-1)).toEqual({ type: 'line', text: went });
  });

  it('says a turn that refused once — the bus carries that one', async () => {
    // 2026-09-22 row 7: a command that refuses is a `turn.error` now, so `/merge 2` that did not land reaches
    // the panel twice — once off the call's own answer and once off the bus — unless the caller keeps quiet.
    const { c, p } = await onDaemon();
    p.speak({ type: 'turn', input: '/merge 2' });
    await tick();
    c.emit({ type: 'turn.error', turnId: 't1', message: 'task #2 did not merge', ...stamp });
    await tick();
    expect(p.said.filter((s) => typeof s['text'] === 'string' && s['text'].includes('did not merge'))).toEqual([{ type: 'line', text: 'error: task #2 did not merge' }]);
    // …while a call the bus says nothing about is still the caller's to report.
    expect(p.said.some((s) => s['text'] === 'error: unknown method: turn.run')).toBe(false);
  });

  it('stops the turn it is told by its id, and no other call is made for it', async () => {
    const { c, p } = await onDaemon({ 'turn.cancel': true });
    const before = p.said.length;
    p.speak({ type: 'stop', turnId: 't1' });
    p.speak({ type: 'stop' });
    await tick();
    expect(c.calls.slice(5)).toEqual([{ method: 'turn.cancel', params: { turnId: 't1' } }]);
    expect(p.said).toHaveLength(before);
  });

  it.each([
    ['that found no such turn', { 'turn.cancel': false }, []],
    ['that failed', {}, [{ type: 'line', text: 'error: unknown method: turn.cancel' }]],
  ])('says of a stop %s that the turn was not stopped', async (_, answers, said) => {
    const { p } = await onDaemon(answers);
    const before = p.said.length;
    p.speak({ type: 'stop', turnId: 't1' });
    await tick();
    expect(p.said.slice(before)).toEqual([...said, { type: 'unstopped', turnId: 't1' }]);
  });

  it('says a turn\'s calls as steps in the terminal\'s words, and its end by id where it failed', async () => {
    const { c, p } = await onDaemon();
    const before = p.said.length;
    const call = (callId: string, name: string, input: unknown): void => { c.emit({ type: 'tool.called', turnId: 't1', callId, name, input, ...stamp }); };
    const back = (callId: string, name: string, output: unknown): void => { c.emit({ type: 'tool.result', turnId: 't1', callId, name, output, ms: 1, ...stamp }); };
    const CALLS = [
      ['read_file', { path: 'src/upload.ts' }, 'Reading upload.ts', 'Read upload.ts'],
      ['search', { pattern: 'limit' }, 'Searching for limit', 'Searched for limit'],
      ['edit', { path: 'src/upload.ts' }, 'Changing upload.ts', 'Changed upload.ts'],
      ['shell', { command: 'npm test' }, 'Running tests', 'Ran tests'],
      ['browser', { read: 'https://two.example/a' }, 'Reading two.example', 'Read two.example'],
    ] as const;
    for (const [name, input] of CALLS) {
      call(name, name, input);
      back(name, name, 'ok');
    }
    expect(p.said.slice(before)).toEqual(CALLS.flatMap(([callId, , doing, did]) => [
      { type: 'step', turnId: 't1', callId, state: 'running', text: doing },
      { type: 'step', turnId: 't1', callId, state: 'done', text: did },
    ]));

    const rest = p.said.length;
    c.emit({ type: 'turn.doing', turnId: 't1', text: ' I look at the page first ', ...stamp });
    // Words said before the turn began are of no reply.
    c.emit({ type: 'turn.doing', turnId: 't1', text: 'waiting', before: true, ...stamp });
    call('b', 'browser', { task: 'find the price' });
    c.emit({ type: 'tool.progress', turnId: 't1', callId: 'b', text: 'open /search', ...stamp });
    back('b', 'browser', { error: 'the page did not open' });
    call('r', 'read_file', { path: 'a.ts' });
    back('r', 'read_file', { error: 'not in this folder', refused: true });
    // A question is its card; a result whose call was never heard has no words.
    call('q', 'ask_user', { question: 'which?' });
    back('q', 'ask_user', 'this one');
    back('x', 'shell', 'ok');
    call('late', 'shell', { command: 'npm test' });
    c.emit({ type: 'turn.error', turnId: 't1', message: 'stopped — you interrupted it', stopped: true, ...stamp });
    back('late', 'shell', 'ok');
    const step = (callId: string, state: string, text: string): Said => ({ type: 'step', turnId: 't1', callId, state, text });
    expect(p.said.slice(rest)).toEqual([
      { type: 'doing', turnId: 't1', text: 'I look at the page first' },
      step('b', 'running', 'Working in your browser'),
      { ...step('b', 'running', 'Working in your browser'), now: 'open /search' },
      step('b', 'failed', 'Could not work in your browser'),
      step('r', 'running', 'Reading a.ts'),
      step('r', 'failed', 'Could not read a.ts'),
      step('late', 'running', 'Running tests'),
      { type: 'done', turnId: 't1' },
      { type: 'line', text: 'stopped — you interrupted it' },
    ]);
  });

  it('passes a goal’s list on with its step, takes up one already under way, and after its turn says only how it ended', async () => {
    const { c, p } = await onDaemon();
    const list = (over: Partial<Job> = {}): Job => ({ site: 'app.example', sites: ['app.example'], ms: 5, steps: [], ...over });
    const told = (turnId: string, job?: Job): void => { c.emit({ type: 'tool.progress', turnId, callId: 'b', text: 'reading the page', ...(job === undefined ? {} : { job }), ...stamp }); };
    const step = (turnId: string, o: object): Said => ({ type: 'step', turnId, callId: 'b', state: 'running', text: 'Working in your browser', ...o });
    const now = 'reading the page', before = p.said.length;
    // Both turns began before this panel listened; only a goal says enough of itself to be taken up.
    told('t7');
    told('t8', list());
    c.emit({ type: 'tool.result', turnId: 't8', callId: 'b', name: 'browser', output: 'ok', ms: 1, ...stamp });
    expect(p.said.slice(before)).toEqual([step('t8', { now, job: list(), joined: true }), step('t8', { state: 'done', text: 'Worked in your browser', job: list(), joined: true })]);

    const rest = p.said.length;
    c.emit({ type: 'tool.called', turnId: 't9', callId: 'b', name: 'browser', input: { do: 'find it' }, ...stamp });
    told('t9', list());
    c.emit({ type: 'turn.error', turnId: 't9', message: 'stopped — you interrupted it', stopped: true, ...stamp });
    told('t9', list({ ms: 6 }));
    told('t9', list({ ms: 7, end: 'stopped' }));
    const steps = p.said.slice(rest).filter((m) => m['type'] === 'step');
    expect(steps.map((m) => [m['state'], m['job']])).toEqual([['running', undefined], ['running', list()], ['running', list({ ms: 7, end: 'stopped' })]]);
  });

  it('names a line by the ref the panel gave it, from its turn’s first event on, and says when it is over or was not taken', async () => {
    let end: (r: unknown) => void = () => undefined;
    const { c, p } = await onDaemon({ get 'turn.run'() { return new Promise((r) => { end = r; }); } });
    const before = p.said.length, since = (): readonly Said[] => p.said.slice(before);
    p.speak({ type: 'turn', input: 'joo', ref: 'r1' });
    await tick();
    expect(c.calls.findLast((x) => x.method === 'turn.run')?.params).toMatchObject({ input: 'joo', ref: 'r1' });
    c.emit({ type: 'turn.doing', turnId: 't1', text: '', before: true, ref: 'r1', ...stamp });
    // A line of another client's is no line of this panel's.
    c.emit({ type: 'turn.doing', turnId: 't2', text: '', before: true, ref: 'theirs', ...stamp });
    c.emit({ type: 'question.asked', questionId: 'q7', text: 'reach it?', options: ['y', 'n'], taskId: '4', ...stamp });
    c.emit({ type: 'question.answered', questionId: 'q7', answer: 'withdrawn: nothing is waiting on an answer', ...stamp });
    c.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'joo', ...stamp });
    end({ text: 'ok' });
    await tick();
    expect(since()).toEqual([
      { type: 'begins', ref: 'r1', turnId: 't1' },
      { type: 'line', text: 'reach it?', options: ['y', 'n'], questionId: 'q7', task: true },
      { type: 'answered', questionId: 'q7', answer: 'withdrawn: nothing is waiting on an answer', closed: true },
      { type: 'turn', turnId: 't1', kind: 'chat', input: 'joo', stops: true, seq: 5, ref: 'r1' },
      { type: 'settled', ref: 'r1' },
    ]);
    const full = 'a turn is already running and 20 lines wait behind it', refusing = fakeClient({ status: STATUS, 'board.list': [] });
    const q = await seated(() => Promise.resolve(ok({ ...refusing.client, call: (method, params) => (method === 'turn.run' ? Promise.resolve(err(full)) : refusing.client.call(method, params)) })));
    q.speak({ type: 'turn', input: 'more', ref: 'r2' });
    await tick();
    expect(q.said.at(-1)).toEqual({ type: 'settled', ref: 'r2', why: full });
  });

  it('says that the model thinks as it begins and as it ends', async () => {
    const { c, p } = await onDaemon();
    const before = p.said.length;
    for (const [tokens, ended] of [[0, false], [40, false], [40, true]] as const) c.emit({ type: 'turn.thinking', turnId: 't1', tokens, ended, ...stamp });
    expect(p.said.slice(before)).toEqual([{ type: 'doing', turnId: 't1', text: 'Thinking' }, { type: 'doing', turnId: 't1', text: '' }]);
  });

  it('"this tab" rides every turn until let go, and one said before the seat was taken is heard', async () => {
    const c = fakeClient({ status: STATUS, 'board.list': [], 'turn.run': { text: 'ok' } });
    const seat: { take: (r: Result<Client, string>) => void } = { take: () => undefined };
    const p = fakePeer();
    panelDoor({ front: () => new Promise((r) => { seat.take = r; }), log: () => undefined }, p.peer);
    const context = { url: 'https://x/a', title: 'A', selection: 'some words', ref: null };
    p.speak({ type: 'context', tabId: 7, context });
    await tick();
    expect(c.calls).toEqual([]);
    seat.take(ok(c.client));
    await tick();
    p.speak({ type: 'turn', input: 'what is this?' });
    await tick();
    expect(c.calls.find((x) => x.method === 'turn.run')?.params).toMatchObject({ input: 'what is this?', context });
    p.speak({ type: 'context', tabId: 7, context: null });
    p.speak({ type: 'turn', input: 'and now?' });
    await tick();
    expect(c.calls.filter((x) => x.method === 'turn.run').at(-1)?.params).toMatchObject({ input: 'and now?' });
    expect(c.calls.filter((x) => x.method === 'turn.run').at(-1)?.params).not.toHaveProperty('context');
    const owners = c.calls.filter((x) => x.method === 'turn.run').map((x) => z.object({ toolOwner: z.string().min(32) }).parse(x.params).toolOwner);
    expect(new Set(owners).size).toBe(2);
  });

  it('lists what the chat can be on, and says it again as the chat moves, wherever that was chosen', async () => {
    let on = 'acme:cli';
    const c = fakeClient({ status: STATUS, 'board.list': [], get 'front.list'() { return modelList(on); } });
    const p = await seated(() => Promise.resolve(ok(c.client)));
    expect(p.said.at(-1)).toEqual({ type: 'models', models: modelsOf(modelList(on)) });
    on = 'acp:cursor';
    c.emit({ type: 'front.selected', candidate: on, reason: 'chosen by the user', ...stamp });
    await tick();
    expect(p.said.at(-1)).toEqual({ type: 'models', models: modelsOf(modelList(on)) });
  });

  it('chooses a model in its turn and with no line in the chat, and names it as next until then; a refused one is said and leaves the old name', async () => {
    let on = 'acme:cli', answered = Promise.withResolvers<unknown>();
    const c = fakeClient({ status: STATUS, 'board.list': [], get 'front.list'() { return modelList(on); }, get 'front.select'() { return answered.promise; } });
    const p = await seated(() => Promise.resolve(ok(c.client)));
    const models = (): unknown => p.said.findLast((m) => m['type'] === 'models');
    const before = modelsOf(modelList(on)), opened = p.said.length;
    const drawn = (): readonly unknown[] => p.said.slice(opened).flatMap((m) => (m['type'] === 'line' || m['type'] === 'turn' ? [m['text'] ?? m['input']] : []));
    p.speak({ type: 'use', id: 'acme:big-1' });
    await tick();
    expect(c.calls.findLast((x) => x.method === 'front.select')?.params).toEqual({ id: 'acme:big-1', queued: true });
    expect(models()).toEqual({ type: 'models', models: before, next: 'big-1' });
    answered.reject(new Error('No chat model named that'));
    await tick();
    expect(drawn()).toEqual(['error: No chat model named that']);
    expect(models()).toEqual({ type: 'models', models: before });

    answered = Promise.withResolvers();
    p.speak({ type: 'use', id: 'acme:big-1' });
    p.speak({ type: 'use', id: 'acp:cursor' });
    await tick();
    expect(models()).toMatchObject({ next: 'Cursor' });
    on = 'acp:cursor';
    answered.resolve('Chat model is now Cursor');
    await tick();
    expect(models()).toEqual({ type: 'models', models: modelsOf(modelList(on)) });
    expect(drawn()).toHaveLength(1);
    expect(c.calls.filter((x) => x.method === 'turn.run')).toEqual([]);
  });

  it('shows the project’s effort beside the models, sets it as a setting, and reads it anew wherever it changed', async () => {
    const { c, p, effort, to } = await atEffort('acme:cli', 'own');
    expect(effort()).toMatchObject({ on: 'own' });
    p.speak({ type: 'effort', word: 'high' });
    await to('high');
    expect(effort()).toMatchObject({ on: 'high', asked: 'high' });
    expect(effort()).not.toHaveProperty('next');
    // Nothing but a level: the words after it could agree to what is billed.
    p.speak({ type: 'effort', word: 'fast yes' });
    await tick();
    expect(c.calls.filter((x) => x.method === 'settings.set' || x.method === 'turn.run').map((x) => x.params)).toEqual([{ effort: 'high' }]);
  });

  it('says a level chosen while an answer runs as the next line’s, and as in force once the answer ends', async () => {
    const answered = Promise.withResolvers<unknown>();
    const { c, p, effort, to } = await atEffort('acme:cli', 'high', { 'settings.set': answered.promise });
    c.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hi', ...stamp });
    p.speak({ type: 'effort', word: 'low' });
    await to('low');
    expect(effort()).toMatchObject({ on: 'low', next: 'low' });
    c.emit({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, ...stamp });
    await tick();
    expect(effort()).toMatchObject({ on: 'low' });
    expect(effort()).not.toHaveProperty('next');
    answered.resolve('');
  });

  it('gives a CLI’s own sentence on its level until the level or the model changes', async () => {
    const { c, effort, to } = await atEffort('acp:cursor', 'max');
    c.emit({ type: 'turn.unmodeled', turnId: 't1', kind: 'effort', text: 'Effort is high.', ...stamp });
    expect(effort()).toMatchObject({ said: 'Effort is high.' });
    await to('low');
    expect(effort()).toMatchObject({ on: 'low', said: 'This CLI decides which of these its model takes' });
  });

  it('the panel hanging up closes its seat', async () => {
    const { c, p } = await onDaemon();
    expect(c.closed()).toBe(false);
    p.hangUp();
    expect(c.closed()).toBe(true);
    c.emit({ type: 'turn.delta', turnId: 't1', text: 'x', ...stamp });
    expect(p.said.some((m) => m['type'] === 'delta')).toBe(false);
  });
});
