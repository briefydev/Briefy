// `briefy say` (T26) over a daemon by script, and its wait (row 41): the board and the cards are the daemon's own
// state, moved by the script and said on the bus after it — the order the daemon keeps (`legs.ts announce`). A wait
// that would have hung is raced against a clock here, so a hang is a red check, never a test that never ends.
import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSay, sayLine } from './say.js';
import { LINE_SENT, LINE_WAITS } from '../ui/doing-words.js';
import { err, ok, type Result } from '../core/result.js';
import { createBus } from '../core/events.js';
import { encode, LINE_UNKNOWN, request, type BoardRow } from '../core/rpc.js';
import { connect, DISCONNECTED, LOST, type Client } from '../ui/client.js';
import { boardRow } from '../evals/board-fixture.js';
import { fakeClient } from '../evals/frame-fixture.js';
import { fakeTermIo, until, type FakeIo } from '../engine/loop-fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { settled } from '../harness/fixture.js';

type Card = { readonly questionId: string; readonly text: string; readonly options: readonly string[]; readonly taskId: string; readonly kind: 'permission' | 'question'; readonly secret?: true; readonly repo?: string };
const PUSH: Card = { questionId: 'q1', text: 'git push origin HEAD?', options: ['allow', 'deny', 'always'], taskId: '7', kind: 'permission', repo: '/r' };
const RETRY: Card = { questionId: 'q2', text: 'the checks failed twice: retry?', options: ['retry', 'accept', 'kill'], taskId: '9', kind: 'question', repo: '/r' };
const PASSWORD: Card = { questionId: 'q3', text: 'password for https://app.example.com', options: [], taskId: '7', kind: 'question', secret: true, repo: '/r' };

/** What the daemon says to an answer once its card is closed (`harness/ask.ts closedLine`): one card answered first. */
const ANSWERED = '#7\'s card is closed — it was already answered';

type End = 'done' | 'failed' | 'asked' | 'secret' | 'paused' | 'queued' | 'parked' | 'never';
/** A line the daemon took and has not answered, as `action.get` says one, with what it filed by now. */
const takenRow = (params: unknown, filed: readonly string[]): unknown => ({ ref: typeof params === 'object' && params !== null && 'ref' in params ? params.ref : '', input: 'add it', at: 1, phase: 'taken', answer: '', filed });
const PAUSED = 'paused by a restart — /resume 7';
const STRANDED = 'waiting — briefy restarted before anyone picked this up; /resume 7 starts it as you wrote it';
/** The row the front leaves a task it parks at filing (`harness/delegated.ts parked`): nothing but `/resume` starts it. */
const PARKED = "not started — .briefy.json doesn't read as a checks list (each entry needs a name and a run command): fix it and commit it, then `/resume 7`";

/** A daemon by script: `turn.run` files task 7 on a `delegate:` line and moves it to `end`; an answered card
 *  finishes it. `die` is the socket gone — the closers told, every later call refused as a dead socket's is. */
const daemonOf = (end: End, cards: Card[] = []) => {
  const bus = createBus();
  const rows = new Map<string, BoardRow>();
  const answers: unknown[] = [];
  const closers = new Set<(reason: string) => void>();
  /** `why`: the daemon's sentence for a card that closed (`question.why`, `harness/ask.ts closedLine`). */
  const state: { dead: boolean; refuse: string; why: string; /** What an answer that was taken is answered with. */ took: true | string } = { dead: false, refuse: '', why: ANSWERED, took: true };
  const move = (patch: Partial<BoardRow>): void => {
    const row = rows.get('7');
    if (row !== undefined) rows.set('7', { ...row, ...patch });
  };
  const finish = (): void => {
    move({ state: 'done', summary: 'added it' });
    bus.emit({ type: 'task.done', taskId: '7', summary: 'added it', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'briefy/7', firstDone: false, reviewOf: null });
  };
  const ask = (card: Card): void => {
    cards.push(card);
    bus.emit({ type: 'question.asked', ...card, options: [...card.options] });
  };
  const ending: Readonly<Record<End, () => void>> = {
    done: finish,
    failed: () => {
      move({ state: 'failed', summary: 'the test is red' });
      bus.emit({ type: 'task.failed', taskId: '7', message: 'the test is red' });
    },
    asked: () => { ask(PUSH); },
    secret: () => { ask(PASSWORD); },
    paused: () => {
      move({ state: 'paused', summary: PAUSED });
      bus.emit({ type: 'task.paused', taskId: '7', why: 'by a restart', lift: '/resume 7' });
    },
    queued: () => { move({ state: 'queued', workerId: null }); },
    parked: () => { move({ state: 'queued', workerId: null, lastAction: PARKED }); },
    never: () => undefined,
  };
  /** `/resume 7` taken as the daemon takes one (row 41): the row queued at once, said on the bus, and named in the
   *  turn's answer; its worker finishes it a moment later. */
  const resumed = (): unknown => {
    move({ state: 'queued', lastAction: '' });
    bus.emit({ type: 'task.resumed', taskId: '7' });
    setTimeout(finish, 10);
    return { text: 'task #7 resumes from its last checkpoint', filed: ['7'] };
  };
  const turn = (params: unknown): unknown => {
    const input = typeof params === 'object' && params !== null && 'input' in params ? String(params.input) : '';
    if (input === '/resume 7') return resumed();
    const filing = typeof params === 'object' && params !== null && 'kind' in params && params.kind === 'task';
    if (!input.startsWith('delegate:') && !filing) return { text: `you said ${input}` };
    rows.set('7', { ...boardRow(6, 'running'), summary: '', branch: 'briefy/7' });
    bus.emit({ type: 'task.created', taskId: '7', brief: input, compiled: null });
    setTimeout(ending[end], 10);
    return { text: '→ implement #7' };
  };
  /** Each line's answer by the ref it came under, for the socket that comes back for it (`harness/turn-join.ts`). */
  const kept = new Map<unknown, unknown>();
  const refOf = (params: unknown): unknown => (typeof params === 'object' && params !== null && 'ref' in params ? params.ref : undefined);
  /** `action.get`: the line sent under the ref, as the daemon kept it — `r-cut` a line a stopped daemon took. */
  const looked = (params: unknown): unknown => (refOf(params) === 'r-cut' ? { ref: 'r-cut', input: 'add it', at: 1, phase: 'cut', answer: '→ implement #7', filed: [] } : { ref: refOf(params), input: 'add it', at: 1, phase: 'answered', answer: '→ implement #7', filed: ['7'] });
  const answer = (method: string, params: unknown): unknown => {
    if (method === 'action.get') return looked(params);
    if (method === 'repo.attach' || method === 'status') return method === 'status' ? { candidate: 'c', prefixHash: 'h', busy: false, pending: cards } : { repo: '/r', folder: '', note: '' };
    if (method === 'board.list') return [...rows.values()];
    if (method === 'turn.run') return kept.set(refOf(params), turn(params)).get(refOf(params));
    if (method === 'turn.join') return kept.get(refOf(params));
    if (method === 'question.why') return state.why;
    if (method !== 'question.answer') return {};
    answers.push(params);
    cards.splice(0);
    setTimeout(finish, 10);
    return state.took;
  };
  /** An answer to a card that is no longer up is refused, as the daemon refuses it: in its own sentence. */
  const up = (params: unknown): boolean => typeof params === 'object' && params !== null && 'questionId' in params && cards.some((q) => q.questionId === params.questionId);
  const refuse = (method: string, params?: unknown): string | null => {
    if (state.dead) return DISCONNECTED;
    if (method === 'turn.join') return kept.has(refOf(params)) ? null : LINE_UNKNOWN;
    if (method !== 'question.answer') return null;
    if (state.refuse !== '') return state.refuse;
    return up(params) ? null : ANSWERED;
  };
  const fake = fakeClient(answer, refuse);
  bus.subscribe(fake.emit);
  const client: Client = {
    ...fake.client,
    onClose: (l) => {
      closers.add(l);
      return () => {
        closers.delete(l);
      };
    },
  };
  const die = (): void => {
    state.dead = true;
    for (const l of closers) l(DISCONNECTED);
  };
  return { client, calls: fake.calls, bus, rows, cards, answers, state, finish, die };
};
type Daemon = ReturnType<typeof daemonOf>;

/** The scripted daemon as a step-6b daemon is: its hello says it sends rows and hears topics, and every row it moves is
 *  said as a `task.row` (`harness/row-news.ts`). */
const listeningOf = (end: End, cards: Card[] = []): Daemon => {
  const d = daemonOf(end, cards);
  const set = d.rows.set.bind(d.rows);
  d.rows.set = (id: string, row: BoardRow): Map<string, BoardRow> => {
    set(id, row);
    d.bus.emit({ type: 'task.row', taskId: id, row });
    return d.rows;
  };
  const hello = { wire: 1, build: 'b', capabilities: ['rows', 'topics', 'resume'] };
  return { ...d, client: { ...d.client, call: (method, params) => (method === 'hello' ? Promise.resolve(ok(hello)) : d.client.call(method, params)) } };
};

type Run = { readonly wait?: boolean; readonly task?: true; readonly requestId?: string; readonly json?: boolean; readonly timeoutMs?: number; readonly tty?: FakeIo; readonly connect?: () => Promise<Result<Client, string>> };
/** Short rounds and two tries: the budget's rule, on a test's clock. */
const BUDGET = { roundMs: 30, tries: 2 };

const said = async (d: Daemon, line: string, o: Run = {}): Promise<{ readonly code: number; readonly out: string[] }> => {
  const out: string[] = [];
  const args = { line, wait: o.wait ?? false, json: o.json ?? false, ...(o.timeoutMs === undefined ? {} : { timeoutMs: o.timeoutMs }), ...(o.task === undefined ? {} : { task: o.task }), ...(o.requestId === undefined ? {} : { requestId: o.requestId }) };
  const code = await sayLine(args, { connect: o.connect ?? (() => Promise.resolve(ok(d.client))), cwd: process.cwd(), out: (l) => out.push(l), fail: (l) => out.push(`! ${l}`), budget: BUDGET, ...(o.tty === undefined ? {} : { tty: o.tty }) });
  return { code, out };
};

const HUNG = 'hung';
const WITHIN_MS = 3000;
type Said = Awaited<ReturnType<typeof said>>;
/** The run's end, which must come within `WITHIN_MS`: a wait that hangs is a red check here, never a test that does
 *  not end. */
const ended = async (run: Promise<Said>): Promise<Said> => {
  const r = await Promise.race([run, new Promise<typeof HUNG>((done) => setTimeout(() => { done(HUNG); }, WITHIN_MS))]);
  expect(r).not.toBe(HUNG);
  if (r === HUNG) throw new Error('the say did not end');
  return r;
};

/** Dials in turn: the first answer for the first dial, and so on; the last stands for every dial after it. */
const dials = (...answers: readonly Result<Client, string>[]): (() => Promise<Result<Client, string>>) => {
  let n = 0;
  return () => {
    n += 1;
    return Promise.resolve(answers[Math.min(n, answers.length) - 1] ?? err('no daemon'));
  };
};

/** A socket that ends with `why` under the line it carried, after its daemon took the line: the line reaches `d`'s
 *  turn, its answer never reaches the say. */
const lostUnder = (d: Daemon, why: string = DISCONNECTED): Client => ({
  ...d.client,
  call: async (method, params) => {
    const r = await d.client.call(method, params);
    return method === 'turn.run' ? err(why) : r;
  },
});
const sent = (d: Daemon, method: string): number => d.calls.filter((m) => m === method).length;

/** Return the supplied wire replies and let the scripted daemon handle the rest of the connection. */
const replying = (d: Daemon, calls: string[], replies: Readonly<Record<string, (params: unknown) => Result<unknown, string>>>): Client => ({
  ...d.client,
  call: (method, params) => {
    calls.push(method);
    const reply = replies[method];
    return reply === undefined ? d.client.call(method, params) : Promise.resolve(reply(params));
  },
});

/** A `say --wait --json` whose daemon dies under it;the daemon it reaches after holds task 7 as `row` says. */
const restarted = async (row: Partial<BoardRow>): Promise<{ readonly r: Said; readonly second: Daemon }> => {
  const first = daemonOf('never');
  const second = daemonOf('never');
  second.rows.set('7', { ...boardRow(6, 'running'), ...row });
  const run = said(first, 'delegate: add it', { wait: true, json: true, connect: dials(ok(first.client), ok(second.client)) });
  setTimeout(first.die, 60);
  return { r: await ended(run), second };
};

/** A wait on task 7 given `ms`, which runs out with the task still going: status working, exit 124. */
const ranOut = async (d: Daemon, ms: number): Promise<void> => {
  const r = await ended(said(d, 'delegate: add it', { wait: true, json: true, timeoutMs: ms }));
  expect(r.code).toBe(124);
  expect(JSON.parse(r.out[0] ?? '')).toMatchObject({ task: '7', status: 'working' });
};

const tty = (): FakeIo => fakeTermIo({ tty: true });
const drawn = (io: FakeIo): string => io.written.join('');
/** Until the terminal shows `text` — and then that it does, so a draw that never came is a red check. */
const shown = async (io: FakeIo, text: string): Promise<void> => {
  await until(() => drawn(io).includes(text));
  expect(drawn(io)).toContain(text);
};
/** A `say --wait` at a terminal on a task that raises a card, stopped there once the card is drawn. */
const atTheCard = async (end: End = 'asked', text = 'Yes, once'): Promise<{ readonly d: Daemon; readonly io: FakeIo; readonly run: Promise<Said> }> => {
  const d = daemonOf(end);
  const io = tty();
  const run = said(d, 'delegate: push it', { wait: true, tty: io });
  await shown(io, text);
  return { d, io, run };
};

describe('a line whose folder could not be attached', () => {
  it.each([['dubious ownership in repository', 1], [DISCONNECTED, 69]] as const)('is never run in another one: %s', async (why, exit) => {
    const fake = fakeClient(() => ({}), (method) => (method === 'repo.attach' ? why : null)), said: string[] = [];
    const code = await sayLine({ line: 'fix it', wait: false, json: false }, { connect: () => Promise.resolve(ok(fake.client)), cwd: '/r', out: (l) => said.push(l), fail: (l) => said.push(`! ${l}`) });
    expect([code, said, fake.asked.map((a) => a.method)]).toEqual([exit, [`! ${why}`], ['repo.attach']]);
  });
});

describe('briefy say (T26)', () => {
  it('parses the line and its flags; an empty line, a stray flag or a timeout that is not seconds is usage', () => {
    expect(parseSay(['fix', 'the', 'bug', '--wait'])).toEqual(ok({ line: 'fix the bug', wait: true, json: false }));
    expect(parseSay(['"say hi"', '--json'])).toEqual(ok({ line: '"say hi"', wait: false, json: true }));
    expect(parseSay(['fix', '--timeout', '30'])).toEqual(ok({ line: 'fix', wait: true, json: false, timeoutMs: 30_000 }));
    expect(parseSay(['fix', '--timeout=0.5', '--json'])).toEqual(ok({ line: 'fix', wait: true, json: true, timeoutMs: 500 }));
    expect(parseSay(['finish', 'task', '#1911', '--task'])).toEqual(ok({ line: 'finish task #1911', wait: false, json: false, task: true }));
    expect(parseSay([]).ok).toBe(false);
    expect(parseSay(['hi', '--now']).ok).toBe(false);
    expect(parseSay(['hi', '--timeout']).ok).toBe(false);
    expect(parseSay(['hi', '--timeout', 'soon']).ok).toBe(false);
    // Front-door E1: a script names its line, so a retry after a lost answer is answered once, never filed twice.
    expect(parseSay(['fix', 'it', '--task', '--request-id', 'r-7'])).toEqual(ok({ line: 'fix it', wait: false, json: false, task: true, requestId: 'r-7' }));
    expect(parseSay(['fix', '--request-id=r-8', '--timeout', '5'])).toEqual(ok({ line: 'fix', wait: true, json: false, timeoutMs: 5_000, requestId: 'r-8' }));
    expect(parseSay(['fix', '--request-id']).ok).toBe(false);
    expect(parseSay(['fix', '--request-id', '--json']).ok).toBe(false);
    // …and a request id with no line asks what became of the line sent under it.
    expect(parseSay(['--request-id', 'r-9', '--json'])).toEqual(ok({ line: '', wait: false, json: true, requestId: 'r-9' }));
  });

  // Front-door E1: a script that lost its answer asks what became of its line by its id — the line never sent again.
  it('a request id and no line: what became of that line, its task waited on with --wait, the line never sent', async () => {
    const d = daemonOf('done');
    const looked = await said(d, '', { requestId: 'r-9', json: true });
    expect([looked.code, JSON.parse(looked.out[0] ?? '')]).toEqual([0, { ref: 'r-9', input: 'add it', at: 1, phase: 'answered', answer: '→ implement #7', filed: ['7'] }]);
    expect(await said(d, '', { requestId: 'r-cut' })).toEqual({ code: 1, out: ['r-cut · cut\n→ implement #7'] });
    d.rows.set('7', { ...boardRow(6, 'running'), summary: '', branch: 'briefy/7' });
    setTimeout(d.finish, 10);
    const waited = await ended(said(d, '', { requestId: 'r-9', wait: true }));
    expect(waited.code).toBe(0);
    expect(waited.out[0]).toMatch(/^#7 done · briefy\/7 /u);
    expect(d.calls.filter((c) => c === 'turn.run')).toEqual([]);
  });

  it('a plain line: the reply, exit 0, no task', async () => {
    const r = await said(daemonOf('done'), 'hi', { json: true });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out[0] ?? '')).toEqual({ text: 'you said hi', task: null, status: 'answered', branch: '', sha: '' });
  });

  it('--wait: the task done is its branch; failed is exit 1', async () => {
    const done = await said(daemonOf('done'), 'delegate: add it', { wait: true });
    expect(done.code).toBe(0);
    expect(done.out[0]).toMatch(/^#7 done · briefy\/7 /u);
    const failed = await said(daemonOf('failed'), 'delegate: add it', { wait: true, json: true });
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.out[0] ?? '')).toMatchObject({ task: '7', status: 'failed', text: 'the test is red' });
  });

  // …and `--task` files the line whatever its words, never as chat (front-door E1: "Finish task #1911 on its branch"
  // went to the chat as a question and was dug at for 26 min).
  it('without --wait a delegating line, or any line with --task, comes back at once with the task named', async () => {
    for (const [line, run] of [['delegate: add it', {}], ['finish task #1911 on its branch', { task: true }]] as const) {
      const r = await said(daemonOf('done'), line, { json: true, ...run });
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out[0] ?? '')).toMatchObject({ task: '7', status: 'answered', text: '→ implement #7' });
    }
  });

  // Outside test, 2026-12-11: no model reached, `--json` printed nothing on stdout, only words on stderr.
  it('a line no model could answer fails in the shape asked for: its words on stderr, and --json a failed status', async () => {
    const d = daemonOf('never'), calls: string[] = [];
    const run = (o: { readonly json: boolean }): Promise<Said> => said(d, 'never touch the legacy folder', { ...o, connect: () => Promise.resolve(ok(replying(d, calls, { 'turn.run': () => err('no chat here yet') }))) });
    expect(await run({ json: false })).toEqual({ code: 1, out: ['! no chat here yet'] });
    const json = await run({ json: true });
    expect([json.code, json.out[0], JSON.parse(json.out[1] ?? '')]).toEqual([1, '! no chat here yet', { text: 'no chat here yet', task: null, status: 'failed', branch: '', sha: '' }]);
  });

  // Outside test, 2026-12-11: the first line in a new folder asked which CLI chats, and `say` sat on that card unsaid.
  it('a card the line\'s own turn stops on ends the say with where it is answered, exit 1; another repo\'s card does not', async () => {
    const d = daemonOf('never');
    const card = { type: 'question.asked', questionId: 'c1', text: 'Which installed CLI should provide chat for this repo?', options: ['First CLI', 'Second CLI'] } as const;
    const client: Client = { ...d.client, call: (method, params) => {
      if (method === 'action.get') return Promise.resolve(ok(takenRow(params, [])));
      if (method !== 'turn.run') return d.client.call(method, params);
      const ask = (questionId: string, repo: string): void => { const e = { ...card, questionId, repo, options: [...card.options] }; d.bus.emit(e); };
      setTimeout(() => { ask('c0', '/elsewhere'); ask('c1', '/r'); }, 10);
      return new Promise(() => undefined);
    } };
    const r = await ended(said(d, 'never touch the legacy folder', { json: true, requestId: 'r-held', connect: () => Promise.resolve(ok(client)) }));
    expect([r.code, JSON.parse(r.out[0] ?? '')]).toEqual([1, expect.objectContaining({ status: 'asked', task: null, request: 'r-held', question: card.text, options: card.options })]);
  });

  /** A daemon with a card of this folder's chat already open, whose `turn.run` is `run` and which keeps a line as `row`. */
  const cardOpen = (d: ReturnType<typeof daemonOf>, o: { readonly run?: () => Promise<Result<unknown, string>>; readonly row?: (params: unknown) => unknown }): Client => {
    const open = { questionId: 'c2', text: 'Which model answers in this folder?', options: ['codex', 'local'], repo: '/r' };
    return { ...d.client, call: (method, params) => {
      if (method === 'status') return Promise.resolve(ok({ candidate: 'c', prefixHash: 'h', busy: true, pending: [open] }));
      if (method === 'turn.run' && o.run !== undefined) return o.run();
      return method === 'action.get' && o.row !== undefined ? Promise.resolve(ok(o.row(params))) : d.client.call(method, params);
    } };
  };

  // The turn still waits in the daemon as the say lets go of its socket, and reads that as a socket that died.
  it('a say ended by a card opens no socket again, so its process ends', async () => {
    const d = daemonOf('never'), gone = Promise.withResolvers<Result<unknown, string>>();
    let opened = 0;
    const client: Client = { ...cardOpen(d, { run: () => gone.promise, row: (params) => takenRow(params, []) }), close: () => { gone.resolve(err(`${DISCONNECTED}: closed`)); } };
    const r = await ended(said(d, 'never touch the legacy folder', { json: true, requestId: 'r-held', connect: () => { opened += 1; return Promise.resolve(ok(client)); } }));
    await gone.promise;
    await settled();
    expect([r.code, opened]).toEqual([1, 1]);
  });

  it('a card already open here, which the line waits behind, ends the say the same way — naming the line the daemon took', async () => {
    const d = daemonOf('never');
    const r = await ended(said(d, 'add a readme', { connect: () => Promise.resolve(ok(cardOpen(d, { run: () => new Promise(() => undefined), row: (params) => takenRow(params, ['7']) }))), requestId: 'r-behind' }));
    expect(r.code).toBe(1);
    expect(r.out[0]).toContain('Which model answers in this folder?');
    expect(r.out[0]).toContain('your line was taken and filed #7 — briefy say --request-id r-behind says what became of it');
  });

  // A card open in the chat never held a `--task` line, which is filed at once: the say ended on that card, exit 1 and
  // no task named, while the daemon filed the task. And a card seen while the turn's answer is on its way never unsays
  // it: the line as the daemon kept it has answered.
  it.each([
    ['--task with a card already open in the chat files and names its task: the card is not its own', 'finish the importer', { task: true }, {}],
    ['a card seen as the line’s turn answers never unsays the answer: what the daemon kept of the line is the say’s', 'delegate: add it', {}, { run: () => new Promise<Result<unknown, string>>(() => undefined) }],
  ] as const)('%s', async (_name, line, run, script) => {
    const d = daemonOf('done');
    const r = await ended(said(d, line, { json: true, ...run, connect: () => Promise.resolve(ok(cardOpen(d, script))) }));
    expect([r.code, JSON.parse(r.out[0] ?? '')]).toEqual([0, expect.objectContaining({ task: '7', status: 'answered', text: '→ implement #7' })]);
  });
});

describe('briefy say --wait, when the daemon goes (row 41)', () => {
  it('a socket that closes for good ends the wait in one sentence, exit 69 — it never hangs', async () => {
    const d = daemonOf('never');
    const run = said(d, 'delegate: add it', { wait: true, json: true, connect: dials(ok(d.client), err('connect ENOENT /h/briefy.sock')) });
    setTimeout(d.die, 60);
    const r = await ended(run);
    expect(r.code).toBe(69);
    expect(JSON.parse(r.out[0] ?? '')).toMatchObject({ task: '7', status: 'unreachable' });
    expect(r.out[0]).toContain('the daemon cannot be reached — connect ENOENT');
  });

  it('a folder the new socket is refused ends the wait on why, never as a task that failed', async () => {
    const d = daemonOf('never'), refusing = fakeClient(() => ({}), (method) => (method === 'repo.attach' ? 'dubious ownership' : null));
    const run = said(d, 'delegate: add it', { wait: true, json: true, connect: dials(ok(d.client), ok(refusing.client)) });
    setTimeout(d.die, 60);
    const r = await ended(run);
    expect([r.code, r.out[0]?.includes('the daemon cannot be reached — dubious ownership')]).toEqual([69, true]);
    expect(new Set(refusing.asked.map((a) => a.method))).toEqual(new Set(['repo.attach']));
  });

  it('a socket that closes is opened again and the board read again: a task the new daemon paused ends the wait with how to resume it, exit 75', async () => {
    const { r, second } = await restarted({ state: 'paused', summary: PAUSED });
    expect(r.code).toBe(75);
    expect(JSON.parse(r.out[0] ?? '')).toMatchObject({ task: '7', status: 'paused', text: PAUSED });
    expect(second.calls).toContain('repo.attach');
  });

  it('a task the new daemon found queued and never started ends the wait with how to resume it too, exit 75', async () => {
    const { r } = await restarted({ state: 'queued', workerId: null, lastAction: STRANDED, summary: '' });
    expect(r.code).toBe(75);
    expect(JSON.parse(r.out[0] ?? '')).toMatchObject({ task: '7', status: 'paused', text: STRANDED });
  });

  it('a task queued with words that name no way back is only waiting its turn: the wait goes on', async () => {
    await ranOut(daemonOf('queued'), 120);
  });

  // Row 41: a task the front parked at filing — a `.briefy.json` that does not parse — is queued with no worker and
  // words that name its `/resume`, and nothing else starts it. Filed after the daemon booted, it read as a task
  // waiting its turn, and `say --wait` and `briefy mcp`'s `wait` waited on it for ever.
  it('a task parked at filing ends the wait with the words that start it, exit 75 — however long the daemon is up', async () => {
    const r = await ended(said(daemonOf('parked'), 'delegate: add it', { wait: true, json: true }));
    expect(JSON.parse(r.out[0] ?? '')).toMatchObject({ task: '7', status: 'paused', text: PARKED });
    expect(r.code).toBe(75);
  });

  // Row 41: the follow-up those words name. A resume is queued on its row the moment it is taken, so a row a restart
  // paused — or left stranded, no worker ever on it — no longer reads as stopped, and the wait goes on to its end.
  it('say --wait "/resume 7" waits on to done, from a row a restart paused or left stranded', async () => {
    for (const row of [{ state: 'paused', summary: PAUSED }, { state: 'queued', workerId: null, lastAction: STRANDED, summary: '' }]) {
      const d = daemonOf('never');
      d.rows.set('7', { ...boardRow(6, 'running'), ...row });
      const r = await ended(said(d, '/resume 7', { wait: true, json: true }));
      expect(JSON.parse(r.out[0] ?? '')).toMatchObject({ task: '7', status: 'done' });
      expect(r.code).toBe(0);
    }
  });

  it('a task paused while the say waits on it ends the wait too, with the words that carry it on: exit 75', async () => {
    const r = await said(daemonOf('paused'), 'delegate: add it', { wait: true });
    expect(r.code).toBe(75);
    expect(r.out.join('\n')).toBe(`#7 ${PAUSED}\nto carry it on from this shell: briefy say "/resume 7"`);
  });

  onHost('a daemon that is up but answers nothing is found dead by the socket\'s own clock: exit 69', async () => {
    const frozen = await frozenDaemon();
    const clocks = { deadAfterMs: 60, probeMs: 40 };
    const r = await ended(said(daemonOf('never'), 'delegate: add it', { wait: true, connect: () => connect(frozen.path, clocks) }));
    await frozen.close();
    expect(r.code).toBe(69);
  });

  it('--timeout ends a wait the task outlives: status working, exit 124', async () => {
    await ranOut(daemonOf('never'), 80);
  });
});

// 2026-10-17: a socket let go while its line answered — the daemon busy past its clock, a socket error — said
// "disconnected", exit 69, of a daemon that was alive and had run the line. The line goes out under a ref, and a
// socket opened again asks for that line's answer (`turn.join`): never the line sent again.
// Scale step 6b (design §4.6 "subscriptions replace polling"): on a daemon that sends rows, a wait asks for its task
// alone and judges each row as it comes — the board read once, and again only for a card or once a minute.
describe('briefy say --wait on a daemon that sends rows', () => {
  it('returns the exact browser answer when a goal finishes during the first read', async () => {
    const d = listeningOf('never');
    const calls: string[] = [];
    const client = replying(d, calls, {
      'turn.run': () => ok({ text: 'planning', filed: [], goal: 'g8' }),
      'goal.status': (params) => {
        expect(params).toEqual({ goalId: 'g8' });
        const first = calls.filter((m) => m === 'goal.status').length === 1;
        if (first) d.bus.emit({ type: 'goal.done', goalId: 'g8', done: 1, failed: 0, notes: 0, summary: 'read' });
        return ok({ id: 'g8', state: first ? 'planning' : 'done', text: first ? '' : 'RECEIPT-48', branch: '', card: null });
      },
    });
    const r = await ended(said(d, 'read a receipt', { wait: true, task: true, json: true, connect: dials(ok(client)) }));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out[0] ?? '')).toEqual({ task: 'g8', status: 'done', text: 'RECEIPT-48', branch: '', sha: '' });
    // A `--task` line reads no open cards: none of them is its own.
    expect(calls).toEqual(['repo.attach', 'turn.run', 'hello', 'goal.status', 'goal.status']);
  });

  it('a named browser goal survives a disconnect and resumes its wait without filing the line again', async () => {
    const d = listeningOf('never');
    const reads: string[] = [];
    const key = { ref: 'receipt', input: 'read it', at: 1, phase: 'answered', answer: 'planning', filed: [], goal: 'g8' };
    const goal = { id: 'g8', state: 'done', text: 'RECEIPT-48', branch: '', card: null };
    const client = (read: () => Result<unknown, string>): Client => replying(d, reads, { 'action.get': () => ok(key), 'goal.status': read });
    const first = client(() => err(DISCONNECTED));
    const next = client(() => ok(goal));
    const r = await ended(said(d, '', { wait: true, requestId: key.ref, connect: dials(ok(first), ok(next)) }));
    expect(r).toEqual({ code: 0, out: ['g8 done\nRECEIPT-48'] });
    expect(reads.filter((m) => m === 'goal.status')).toHaveLength(2);
    expect(reads).not.toContain('turn.run');
  });

  it('recovers the saved report for a named browser task when its headline omits the answer', async () => {
    const d = listeningOf('never');
    const report = { kind: 'report', summary: 'Page read', notes: 'Exact value 93' };
    const readReport = vi.fn<(params: unknown) => Result<unknown, string>>(() => ok(JSON.stringify(report)));
    const client = replying(d, [], { 'board.report': readReport });
    d.rows.set('7', { ...boardRow(6, 'done'), mode: 'browse', summary: 'Page read', reported: true, branch: null });
    const r = await ended(said(d, '', { requestId: 'r-9', json: true, wait: true, connect: dials(ok(client)) }));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out[0] ?? '')).toMatchObject({ task: '7', status: 'done', text: 'Page read\nExact value 93' });
    expect(readReport).toHaveBeenCalledExactlyOnceWith({ id: '7' });
    expect(sent(d, 'turn.run')).toBe(0);
  });

  it('ends on the row that says done or failed, the board read once', async () => {
    const d = listeningOf('done');
    const done = await ended(said(d, 'delegate: add it', { wait: true }));
    expect([done.code, sent(d, 'board.list')]).toEqual([0, 1]);
    expect(done.out[0]).toMatch(/^#7 done · briefy\/7 /u);
    const f = listeningOf('failed');
    const failed = await ended(said(f, 'delegate: add it', { wait: true, json: true }));
    expect([failed.code, sent(f, 'board.list'), failed.out[0]?.includes('"status":"failed"')]).toEqual([1, 1, true]);
  });

  it('reads the board again for a card on its task, and runs out on its clock with no reads between', async () => {
    const d = listeningOf('asked');
    const r = await ended(said(d, 'delegate: add it', { wait: true, json: true }));
    expect(JSON.parse(r.out[0] ?? '')).toMatchObject({ task: '7', status: 'asked' });
    expect(sent(d, 'board.list')).toBe(2);
    const quiet = listeningOf('never');
    await ranOut(quiet, 80);
    expect(sent(quiet, 'board.list')).toBe(1);
  });
});

/** Task 7's finished row, its review still out or not, as `board.list` answers it. */
const READ_BACK = { mode: 'implement', state: 'done', summary: 'added it', branch: 'briefy/7' } as const;
const inReview = (d: Daemon, at: Pick<BoardRow, 'reviewing'>): void => { d.rows.set('7', { ...boardRow(6, 'done'), ...READ_BACK, ...at }); };

// A task whose review is still out was answered `done`, and the sha the caller was given was replaced by the review's fix.
describe('briefy say --wait on finished work Briefy\'s own review is still reading', () => {
  it.each([['in rounds', daemonOf], ['listening', listeningOf]] as const)('goes on until the review lets go, %s', async (_how, make) => {
    const d = make('never');
    const client = { ...d.client, call: async (method: string, params?: unknown) => {
      const r = await d.client.call(method, params);
      return method === 'hello' && make === listeningOf ? ok({ wire: 1, build: 'b', capabilities: ['rows', 'topics', 'resume', 'reviews'] }) : r;
    } };
    const run = said(d, 'delegate: add it', { wait: true, json: true, connect: dials(ok(client)) });
    await until(() => sent(d, 'board.list') > 0);
    for (const reads of [1, 2]) {
      inReview(d, { reviewing: true });
      // The row as a `task.row` says it carries no word of the review: the board is read for it, and the wait goes on.
      await vi.waitFor(() => { expect(sent(d, 'board.list')).toBeGreaterThan(reads); });
    }
    inReview(d, {});
    const r = await ended(run);
    expect([r.code, JSON.parse(r.out[0] ?? '')]).toMatchObject([0, { task: '7', status: 'done', branch: 'briefy/7', text: 'added it' }]);
  });

  // A review out of rounds, or a merge it led to, asks on the finished row: a wait that had ended `done` before it stays so.
  it('a card that comes of the review never turns finished work into asked; one up before the wait is asked, as ever', async () => {
    const cards: Card[] = [];
    const d = daemonOf('never', cards);
    inReview(d, { reviewing: true });
    const run = said(d, '', { requestId: 'r-9', wait: true, json: true });
    await vi.waitFor(() => { expect(sent(d, 'board.list')).toBeGreaterThan(0); });
    cards.push(PUSH);
    const r = await ended(run);
    expect([r.code, JSON.parse(r.out[0] ?? '')]).toMatchObject([0, { task: '7', status: 'done', branch: 'briefy/7' }]);
    expect((await ended(said(d, '', { requestId: 'r-9', wait: true, json: true }))).code).toBe(1);
  });

  it('is still bounded by its own clock: working, exit 124', async () => {
    const d = daemonOf('never');
    inReview(d, { reviewing: true });
    const r = await ended(said(d, '', { requestId: 'r-9', wait: true, json: true, timeoutMs: 0 }));
    expect([r.code, JSON.parse(r.out[0] ?? '')]).toMatchObject([124, { task: '7', status: 'working' }]);
  });
});

/** A say whose line sets tasks 7 and 8 going: 8 done at once, 7 as `seven` says. */
const pair = (seven: Partial<BoardRow>, o: Run & { readonly answer?: { readonly tasks?: undefined }; readonly make?: typeof daemonOf } = {}, cards: Card[] = []): { readonly d: Daemon; readonly run: Promise<Said> } => {
  const d = (o.make ?? daemonOf)('never', cards);
  const both = { text: '→ implement #7 and #8', filed: ['7', '8'], tasks: ['7', '8'], ...o.answer };
  const client = replying(d, [], { 'turn.run': () => ok(both), 'action.get': () => ok({ ref: 'r', input: 'both', at: 1, phase: 'answered', answer: both.text, filed: both.filed, tasks: both.tasks }) });
  d.rows.set('7', { ...boardRow(6, 'running'), summary: '', branch: 'briefy/7', ...seven });
  d.rows.set('8', { ...boardRow(7, 'done'), summary: 'eight', branch: 'briefy/8' });
  return { d, run: ended(said(d, 'both', { wait: true, json: true, connect: dials(ok(client)), ...o })) };
};

describe('briefy say --wait on a line that set several tasks going', () => {
  it('is done once every one is, and names them all beside the last', async () => {
    const { d, run } = pair({});
    await until(() => sent(d, 'board.list') > 0);
    d.finish();
    const r = await run;
    expect([r.code, JSON.parse(r.out[0] ?? '')]).toMatchObject([0, { task: '8', tasks: ['7', '8'], status: 'done', branch: 'briefy/8', text: 'eight' }]);
    expect((await pair({ state: 'done' }, { json: false }).run).out[0]).toMatch(/^#8 done · briefy\/8 \neight\nalso done: #7$/u);
  });

  it.each([
    ['failed', { state: 'failed', summary: 'the test is red' }, [], 1],
    ['paused', { state: 'paused', summary: PAUSED }, [], 75],
    ['asked', {}, [PUSH], 1],
  ] as const)('%s ends it on the one that is, by its id', async (status, seven, cards, code) => {
    const r = await pair(seven, {}, [...cards]).run;
    expect([r.code, JSON.parse(r.out[0] ?? '')]).toMatchObject([code, { task: '7', tasks: ['7', '8'], status }]);
  });

  // What the daemon leaves out of `tasks` — a race's attempts, a task the same turn dropped — and an older daemon: main's answer.
  it('waits on the last alone where the daemon names no several, whatever became of the others', async () => {
    const r = await pair({ state: 'failed', summary: 'out of the race' }, { answer: { tasks: undefined } }).run;
    expect([r.code, JSON.parse(r.out[0] ?? '')]).toEqual([0, { text: 'eight', task: '8', status: 'done', branch: 'briefy/8', sha: '' }]);
  });

  it.each([['dropped', { state: 'dropped' }], ['taken off the board', { state: 'failed', dismissedAt: 1 }]] as const)('one %s since is nothing to wait on', async (_how, seven) => {
    expect((await pair(seven).run).code).toBe(0);
  });

  it('reads the board once a pass, a burst of rows heard meanwhile in one', async () => {
    const { d, run } = pair({}, { make: listeningOf });
    await until(() => sent(d, 'board.list') > 0);
    for (let i = 0; i < 5; i += 1) d.rows.set('7', { ...boardRow(6, 'running'), lastAction: `step ${String(i)}` });
    await vi.waitFor(() => { expect(sent(d, 'board.list')).toBeGreaterThan(1); });
    const reads = sent(d, 'board.list');
    d.rows.set('7', { ...boardRow(6, 'done') });
    expect((await run).code).toBe(0);
    expect([reads, sent(d, 'board.list'), sent(d, 'status')]).toEqual([2, 3, 4]);
  });

  it('is still working while one is, by its request id too', async () => {
    for (const named of [{}, { requestId: 'r' }]) {
      const { d, run } = pair({}, { timeoutMs: 0, ...named });
      const r = await run;
      expect([r.code, JSON.parse(r.out[0] ?? '')]).toMatchObject([124, { task: '8', tasks: ['7', '8'], status: 'working' }]);
      expect(sent(d, 'turn.run')).toBe(0);
    }
    expect((await pair({}, { timeoutMs: 0, json: false }).run).out[0]).toContain('#7, #8 are not all done');
  });
});

describe('briefy say, its socket lost under a line its daemon took', () => {
  /** The say, its first socket lost under the line and the second the same daemon's: the line sent once, joined once. */
  const rejoined = async (end: End, line: string, o: Run = {}): Promise<Said> => {
    const d = daemonOf(end);
    const r = await ended(said(d, line, { ...o, connect: dials(ok(lostUnder(d)), ok(d.client)) }));
    expect([sent(d, 'turn.run'), sent(d, 'turn.join')]).toEqual([1, 1]);
    return r;
  };

  it('opens the socket again and gets the line\'s own answer: one turn.run, exit 0', async () => {
    expect(await rejoined('never', 'hi')).toEqual({ code: 0, out: ['you said hi'] });
  });

  it('with --wait, waits on the task the line filed to its end, the line run once', async () => {
    const r = await rejoined('done', 'delegate: add it', { wait: true, json: true });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out[0] ?? '')).toMatchObject({ task: '7', status: 'done', text: 'added it' });
  });

  it('a daemon gone is exit 69 at once: no dial again, no join', async () => {
    const d = daemonOf('never');
    let n = 0;
    const r = await ended(said(d, 'hi', { connect: () => { n += 1; return Promise.resolve(ok(lostUnder(d, LOST))); } }));
    expect(r.code).toBe(69);
    expect([n, sent(d, 'turn.join')]).toEqual([1, 0]);
  });

  it('a daemon that cannot be reached again, or came back without the line, is exit 69 — the line never sent again', async () => {
    const d = daemonOf('never');
    const unreached = await ended(said(d, 'hi', { connect: dials(ok(lostUnder(d)), err('connect ENOENT /h/briefy.sock')) }));
    expect(unreached.code).toBe(69);
    expect(unreached.out.join('\n')).toContain('connect ENOENT');
    const next = daemonOf('never');
    const restarted = await ended(said(d, 'hi', { connect: dials(ok(lostUnder(d)), ok(next.client)) }));
    expect(restarted.code).toBe(69);
    expect(restarted.out.join('\n')).toContain(LINE_UNKNOWN);
    expect([sent(d, 'turn.run'), sent(next, 'turn.run'), sent(next, 'turn.join')]).toEqual([2, 0, 1]);
  });
});

describe('briefy say --wait and a card (row 41, the shell half)', () => {
  it('without a terminal: the card and its options, where the person answers it, and exit 1 — never "say the line again"', async () => {
    const human = await said(daemonOf('asked'), 'delegate: push it', { wait: true });
    expect(human.code).toBe(1);
    const text = human.out.join('\n');
    expect(text).toContain('git push origin HEAD?');
    expect(text).toContain('allow');
    expect(text).toMatch(/briefy/u);
    expect(text).toMatch(/phone/u);
    expect(text).not.toContain('say the line again');
    const json = await said(daemonOf('asked'), 'delegate: push it', { wait: true, json: true });
    expect(json.code).toBe(1);
    expect(JSON.parse(json.out[0] ?? '')).toMatchObject({ task: '7', status: 'asked', kind: 'permission', options: ['allow', 'deny', 'always'], question: 'git push origin HEAD?' });
  });

  it('at a terminal: says what Briefy is at until the answer, of its own line’s turn alone; a program hears the answer alone', async () => {
    const heard = async (o: { readonly tty?: FakeIo }): Promise<readonly string[]> => {
      const d = daemonOf('done');
      const call: Client['call'] = (method, params) => {
        if (method === 'turn.run') {
          d.bus.emit({ type: 'front.waiting', lines: [{ input: 'how is it', since: 0 }] });
          d.bus.emit({ type: 'front.waiting', lines: [{ input: 'how is it', from: 'briefy say', since: 0 }] });
          d.bus.emit({ type: 'turn.doing', turnId: 'other', text: 'waiting for git', before: true });
          d.bus.emit({ type: 'turn.started', turnId: 'other', kind: 'chat', input: 'another line' });
          d.bus.emit({ type: 'front.waiting', lines: [] });
          d.bus.emit({ type: 'turn.doing', turnId: 't1', text: 'waiting for git here', before: true });
          d.bus.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'how is it' });
          d.bus.emit({ type: 'turn.doing', turnId: 'other', text: 'elsewhere' });
          d.bus.emit({ type: 'turn.doing', turnId: 't1', text: 'I’ll check the board' });
          d.bus.emit({ type: 'turn.doing', turnId: 't1', text: 'I’ll check the board' });
          d.bus.emit({ type: 'turn.thinking', turnId: 'other', tokens: 0, ended: false });
          for (const ended of [false, false, true]) d.bus.emit({ type: 'turn.thinking', turnId: 't1', tokens: 0, ended });
        }
        return d.client.call(method, params);
      };
      return (await said(d, 'how is it', { ...o, connect: () => Promise.resolve(ok({ ...d.client, call })) })).out;
    };
    expect(await heard({ tty: tty() })).toEqual([`! … ${LINE_SENT}`, `! … ${LINE_WAITS}`, '! … waiting for git here', '! … Briefy has your line and is on it', '! … I’ll check the board', '! … thinking', 'you said how is it']);
    expect(await heard({})).toEqual(['you said how is it']);
  });

  it('at a terminal: the card drawn with the room\'s labels, a bare Enter does nothing, one key answers it, and the wait goes on to done', async () => {
    const { d, io, run } = await atTheCard();
    expect(drawn(io)).toContain('No, nothing runs');
    io.send('\r');
    io.send('q');
    expect(d.answers).toEqual([]);
    io.send('y');
    const r = await ended(run);
    expect(d.answers).toMatchObject([{ questionId: 'q1', answer: 'allow' }]);
    expect(r.code).toBe(0);
    expect(r.out.join('\n')).toMatch(/#7 done · briefy\/7/u);
    expect(drawn(io)).toContain('allowed once');
    expect(io.raw).toEqual([true, false]);
  });

  // Row 41: the shell read the cards first and said "answered elsewhere" of any card it no longer saw — a guess, and
  // wrong for one whose task was stopped. The daemon takes the first answer and says why it refuses a later one.
  it('at a terminal: a card answered elsewhere first is never answered twice, and the daemon says why', async () => {
    const { d, io, run } = await atTheCard();
    d.cards.splice(0);
    io.send('y');
    await until(() => d.calls.includes('question.answer'));
    d.finish();
    const r = await ended(run);
    expect(r.out.join('\n')).toContain(`! ${ANSWERED}`);
    expect(r.code).toBe(0);
    expect(d.answers).toEqual([]);
  });

  // Row 41: a card that came down with no key pressed was "answered elsewhere", whatever took it down — its task
  // stopped included. The daemon keeps why each card closed, and the shell says its sentence, never a guess.
  it('at a terminal: a card that comes down with no key pressed is said in the daemon’s own words', async () => {
    const { d, io, run } = await atTheCard();
    d.state.why = '#7\'s card is closed — its task was stopped';
    d.cards.splice(0);
    d.bus.emit({ type: 'question.answered', questionId: 'q1', answer: 'withdrawn: nothing is waiting on an answer' });
    await shown(io, '#7\'s card');
    d.finish();
    expect((await ended(run)).code).toBe(0);
    expect(drawn(io)).toContain('#7\'s card is closed — its task was stopped\n');
    expect(drawn(io)).not.toContain('answered elsewhere');
    expect(d.answers).toEqual([]);
  });

  it('at a terminal: an answer the daemon refuses is said as the error it is, and the wait goes on', async () => {
    const { d, io, run } = await atTheCard();
    d.state.refuse = '#7\'s card is closed — its task was stopped';
    io.send('n');
    await until(() => d.calls.includes('question.answer'));
    d.cards.splice(0);
    d.finish();
    const r = await ended(run);
    expect(r.out).toContain('! #7\'s card is closed — its task was stopped');
    expect(r.code).toBe(0);
  });

  it('at a terminal: a secret card takes its answer masked, and Enter on nothing sends nothing', async () => {
    const { d, io, run } = await atTheCard('secret', 'password for');
    io.send('\r');
    expect(d.answers).toEqual([]);
    io.send('hunter2');
    io.send('\r');
    expect((await ended(run)).code).toBe(0);
    expect(d.answers).toMatchObject([{ questionId: 'q3', answer: 'hunter2' }]);
    expect(drawn(io)).not.toContain('hunter2');
    expect(drawn(io)).toContain('•');
  });

  it('at a terminal: the words key opens a line on the card, and the words typed there are the answer', async () => {
    const { d, io, run } = await atTheCard();
    io.send('s');
    await shown(io, 'No, and tell it what to do differently — Enter sends it');
    io.send('push to my fork');
    io.send('\r');
    await ended(run);
    expect(d.answers).toMatchObject([{ questionId: 'q1', answer: 'push to my fork' }]);
    expect(drawn(io)).toContain('push to my fork');
  });

  it('at a terminal: text that went elsewhere than to the card is said as the daemon says it', async () => {
    const { d, io, run } = await atTheCard();
    d.state.took = '#7 is starting again in the sandbox with your text';
    io.send('y');
    await ended(run);
    expect(drawn(io)).toContain(d.state.took);
  });

  it('at a terminal: ^C at the card leaves it open, hands the terminal back and exits 130', async () => {
    const { d, io, run } = await atTheCard();
    io.send('\u0003');
    const r = await ended(run);
    expect(r.code).toBe(130);
    expect(d.answers).toEqual([]);
    expect(d.cards).toHaveLength(1);
    expect(io.raw).toEqual([true, false]);
    expect(r.out.join('\n')).toContain('! stopped waiting — #7\'s card is still open');
  });

  it('--json at a terminal is a program\'s: the card stops the wait, and nothing is drawn or answered', async () => {
    const d = daemonOf('asked');
    const io = tty();
    const r = await said(d, 'delegate: push it', { wait: true, json: true, tty: io });
    expect(r.code).toBe(1);
    expect(io.raw).toEqual([]);
    expect(d.answers).toEqual([]);
  });

  it('a bare answer at a terminal answers the one open card and says which; with two open it lists them and answers neither; piped it is a line', async () => {
    const one = daemonOf('never', [PUSH]);
    const r1 = await said(one, 'y', { tty: tty() });
    expect(one.answers).toMatchObject([{ questionId: 'q1', answer: 'allow' }]);
    expect(one.calls).not.toContain('turn.run');
    expect(r1.code).toBe(0);
    expect(r1.out.join('\n')).toContain('#7');
    expect(r1.out.join('\n')).toContain('allowed once');
    const two = daemonOf('never', [PUSH, RETRY]);
    const r2 = await said(two, 'deny', { tty: tty() });
    expect(two.answers).toEqual([]);
    expect(r2.code).toBe(1);
    expect(r2.out.join('\n')).toContain(PUSH.text);
    expect(r2.out.join('\n')).toContain(RETRY.text);
    const piped = daemonOf('never', [PUSH]);
    await said(piped, 'y');
    expect(piped.answers).toEqual([]);
    expect(piped.calls).toContain('turn.run');
  });

  // Every repo's `status` lists every repo's cards: a `y` typed here answered the one card open in another project.
  const PROJECT = { ...PUSH, questionId: 'q8', text: 'force push?', repo: '/c' };
  // A folder that is no repo asks on the machine's asker: its command's card, and the offer to make a folder a repo.
  const BARE: Card = { questionId: 'q9', text: 'run "make" on this machine, as you?', options: ['y', 'n'], taskId: '', kind: 'question', repo: '/b' };
  const UNPLACED: Card = { questionId: 'q10', text: BARE.text, options: BARE.options, taskId: '', kind: 'question' };
  const OLD: Card = { questionId: 'q11', text: 'push?', options: PUSH.options, taskId: '7', kind: 'permission' };
  const ELSEWHERE_SAID = '! a card is open in another project, and nothing was answered — answer it there, or on your phone';
  const UNPLACED_SAID = '! a card is open that names no folder, and nothing was answered — answer it in briefy, or on your phone';
  it.each([
    ['a project\'s', [PROJECT], 'y', ELSEWHERE_SAID],
    ['a bare folder\'s', [BARE], 'y', ELSEWHERE_SAID],
    ['a bare folder\'s beside a project\'s', [BARE, PROJECT], 'y', ELSEWHERE_SAID],
    ['a project\'s, with one here that takes words alone', [PASSWORD, PROJECT], 'y', ELSEWHERE_SAID],
    ['one that names no folder', [UNPLACED], 'y', UNPLACED_SAID],
    ['one that names no folder, with one here that takes it', [PUSH, UNPLACED], 'y', UNPLACED_SAID],
    ['an older daemon\'s, none of which names one', [OLD, UNPLACED], 'allow', UNPLACED_SAID],
  ])('a bare answer never reaches a card that is not this folder\'s, and says so: %s', async (_how, cards, line, why) => {
    const d = daemonOf('never', [...cards]);
    const r = await said(d, line, { tty: tty() });
    expect([r.code, d.answers, sent(d, 'turn.run'), r.out]).toEqual([1, [], 0, [why]]);
  });

  it.each([['/r', '', 'q1'], ['', '/b', 'q9']])('a bare answer takes the one card of the folder it is typed in, a repo or not (%s%s), whatever is open elsewhere', async (repo, folder, id) => {
    const d = daemonOf('never', [PROJECT, BARE, PUSH]);
    const client = replying(d, [], { 'repo.attach': () => ok({ repo, folder, note: '' }) });
    expect((await said(d, 'y', { tty: tty(), connect: dials(ok(client)) })).code).toBe(0);
    expect(d.answers).toMatchObject([{ questionId: id }]);
  });

  it('two cards open here are listed alone; a line no card takes is a line, whatever is open elsewhere', async () => {
    const d = daemonOf('never', [PUSH, RETRY, PROJECT]);
    const r = await said(d, 'deny', { tty: tty() });
    expect([r.code, d.answers, r.out.join('\n').includes('2 cards are open here'), r.out.join('\n').includes(PROJECT.text)]).toEqual([1, [], true, false]);
    const line = daemonOf('never', [PROJECT, UNPLACED]);
    expect(await said(line, 'hi', { tty: tty() })).toEqual({ code: 0, out: [`! … ${LINE_SENT}`, 'you said hi'] });
    expect(line.answers).toEqual([]);
  });
});

/** A daemon that answers the attach and the turn — the turn files task 7 — and then nothing, ever: a process that
 *  is alive and frozen. Its socket still takes every connection. */
const frozenDaemon = async (): Promise<{ readonly path: string; readonly close: () => Promise<void> }> => {
  const dir = await mkdtemp(join(tmpdir(), 'bsw-'));
  const path = join(dir, 'd.sock');
  let turned = false;
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    createInterface({ input: socket }).on('line', (line) => {
      const asked = request.safeParse(JSON.parse(line));
      if (turned || !asked.success) return;
      turned = asked.data.method === 'turn.run';
      if (turned) socket.write(encode({ method: 'event', params: { type: 'task.created', taskId: '7', brief: 'b', compiled: null, seq: 1, at: 1 } }));
      socket.write(encode({ id: asked.data.id, result: turned ? { text: '→ implement #7' } : { repo: '/r', folder: '', note: '' } }));
    });
  });
  await new Promise<void>((r) => server.listen(path, r));
  return {
    path,
    close: async () => {
      server.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
};
