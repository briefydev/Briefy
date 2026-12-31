// **A second line waits its turn** (row 41, 2026-10-01). Ten `briefy say` at once came back nine "a turn is
// already running", exit 1, and a phone's, Telegram's or the panel's line typed while a turn answered was lost the
// same way: a guard from the first REPL milestone, while the front had run its turns one at a time through a lane of
// its own all along. Driven through the handler table on the offline front, so no model is paid: a `!` line that
// waits on a file holds the lane for exactly as long as a case wants it held.
import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FRONT } from '../core/budgets.js';
import { EMPTY_USAGE } from '../providers/types.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { LINE_UNKNOWN, requestRow, statusResult, turnResult } from '../core/rpc.js';
import { oneAtATime } from '../core/serialize.js';
import { sleep } from '../core/time.js';
import { TAKEN } from '../core/words.js';
import { observe, quietWorker, untilEvent } from '../evals/kit.js';
import { saidOnTheBus } from '../ui/client.js';
import { CUT_ALREADY, UNKNOWN_ALREADY } from '../core/relay.js';
import { tempDir, tempRepo, until } from '../workers/fixture.js';
import { ended, onHost, signalPid } from '../workers/jail-fixture.js';
import { bootFront, type Booted } from './boot.js';
import { NO_AUTH } from '../evals/scripted.js';
import { AT_WINDOW, freshStore, offlineFront, recording } from './fixture.js';
import { handlersFor } from './handlers.js';
import { cutFiled, keptLines, REF_CUT, REF_TAKEN, type KeptLines } from './turn-join.js';
import { NO_REQUEST, requestHandlers } from './request-look.js';
import { fileParentGoal } from './accounting-parent.js';
import { createLane } from './front-lane.js';
import { createActions, createLater, endedNews, laterRunning } from './front-actions.js';
import { local } from './front-local.js';
import { openDb } from '../memory/db.js';
import { laterId, laterStore } from '../memory/store-later.js'; import { CUT_OFF } from '../core/cut-off.js';
import { NO_INSTALLED_CHAT } from '../providers/logins.js';

const WAIT_MS = 10_000;
const KEPT = 'remember that tables beat prose';

type Answer = Promise<Result<unknown, string>>;
type Table = { readonly call: (method: string, params?: unknown, signal?: AbortSignal) => Answer; readonly busy: () => Promise<boolean> };
type Held = { readonly input: string; readonly started: string; readonly go: () => void };

/** One attachment's table, called as the socket calls it: the params off the wire, and the caller's lifetime. */
const tableOf = (b: Booted): Table => {
  const { handlers } = handlersFor(b);
  const call: Table['call'] = (method, params, signal) => handlers.get(method)?.(params, signal, AT_WINDOW) ?? Promise.resolve(err(`unknown method: ${method}`));
  const busy = async (): Promise<boolean> => {
    const s = await call('status');
    return statusResult.parse(s.ok ? s.value : null).busy;
  };
  return { call, busy };
};

/** A line that holds the lane until it is let go: a `!` line — the developer's own shell, no model — waiting on a
 *  file in the repo; the front starts it as typed (row 89). */
const held = (b: Booted, file: string): Held => {
  const command = `while [ ! -e ${file} ]; do sleep 0.02; done`;
  return { input: `!${command}`, started: `!${command}`, go: () => { writeFileSync(join(b.repo, file), ''); } };
};

/** The lines the front started, in order: what ran, and when. */
const startedOn = (b: Booted): readonly string[] => {
  const lines: string[] = [];
  b.bus.subscribe((e) => {
    if (e.type === 'turn.started') lines.push(e.input);
  });
  return lines;
};

/** A daemon — the offline front, where a case does not bring one — with one held line already answering: every line a
 *  case sends now waits behind it. */
const answering = async (booted?: Booted): Promise<{ readonly b: Booted; readonly t: Table; readonly started: readonly string[]; readonly first: Held; readonly running: Answer }> => {
  const b = booted ?? (await offlineFront());
  const t = tableOf(b);
  const started = startedOn(b);
  const first = held(b, 'one');
  const running = t.call('turn.run', { input: first.input });
  expect(await until(() => started.length === 1, WAIT_MS)).toBe(true);
  return { b, t, started, first, running };
};

/** A line whose caller leaves the moment it is sent, while the line still waits its turn. */
const leftBehind = (t: Table, params: object): Answer => {
  const caller = new AbortController();
  const waiting = t.call('turn.run', params, caller.signal);
  caller.abort();
  return waiting;
};

const filedBy =(r: Result<unknown, string>): readonly string[] | undefined => (r.ok ? turnResult.parse(r.value).filed : undefined);
const refusalOf = (r: Result<unknown, string>): string => (r.ok ? '' : r.error);

/** The immediate answer a deferred command hands back to its caller. */
const answerNow = async (now: () => Promise<Result<string, string>>): Promise<Result<{ readonly text: string }, string>> => {
  const r = await now();
  return r.ok ? ok({ text: r.value }) : r;
};

/** The commands taken for later that the store keeps for this repo: what a restart would leave the next daemon. */
const kept = (b: Booted): readonly string[] => {
  const left = b.store.laterIn(b.repo);
  return left.ok ? left.value.map((k) => k.input) : [];
};

/** The stops the store keeps, in the order they came, read at each one while it is open: `b.stop()` closes it. */
const stopsKept = (b: Booted): (() => readonly string[]) => {
  let stops: readonly string[] = [];
  b.bus.subscribe((e) => {
    if (e.type !== 'turn.error') return;
    const recent = b.store.recent(['turn.error'], 5);
    if (recent.ok) stops = recent.value.map((r) => (r.type === 'turn.error' ? r.message : ''));
  });
  return () => stops;
};

/** The goal a `/merge` names is there, whatever its id: a merge of no goal is refused before it is kept (outside first-run
 *  test, 2026-12-11), so a test of what happens after it is kept stands one real goal's row behind every id. */
const aGoalIn = (store: ReturnType<typeof freshStore>): void => {
  const goal = store.addGoal('ship it', 'a goal');
  if (!goal.ok) throw goal.error;
  const row = store.goal(goal.value);
  vi.spyOn(store, 'goal').mockReturnValue(row);
};

describe('turn.run while another turn answers', () => {
  // 2026-10-28: four held `!` lines outlived their test daemons by a day, forking sleep 50 times a second.
  onHost('stops a held shell line and its whole process group before the daemon closes, and says which line stopped', async () => {
    const b = await offlineFront();
    const first = held(b, 'one');
    const input = `!trap '' TERM; sleep 600 & echo "$$ $!" > shell.pids; ${first.input.slice(1)}`;
    const pidsAt = join(b.repo, 'shell.pids');
    const stops = stopsKept(b);
    const t = tableOf(b);
    const running = t.call('turn.run', { input });
    const waiting = t.call('turn.run', { input: '!touch after-stop' });
    let pids: number[] = [];
    let closed = false;
    try {
      expect(await until(() => existsSync(pidsAt) && readFileSync(pidsAt, 'utf8').trim().split(/\s+/u).length === 2, WAIT_MS)).toBe(true);
      pids = readFileSync(pidsAt, 'utf8').trim().split(/\s+/u).map(Number);
      expect(pids.map((pid) => ended(pid))).toEqual([false, false]);
      await b.stop();
      closed = true;
      expect(await until(() => pids.every((pid) => ended(pid)), WAIT_MS)).toBe(true);
      expect(refusalOf(await running)).toBe(`Stopped at daemon shutdown: ${input}`);
      expect(refusalOf(await waiting)).toBe('Chat stopped');
      // The line waiting behind it never ran, and says so after it (`shell.ts` run).
      expect(stops()).toEqual([`Stopped at daemon shutdown: ${input}`, 'Stopped at daemon shutdown: !touch after-stop']);
      expect(existsSync(join(b.repo, 'after-stop'))).toBe(false);
    } finally {
      first.go();
      for (const pid of pids) if (!ended(pid)) attempt(() => signalPid(pid, 'SIGKILL'));
      await running;
      await waiting;
      if (!closed) await b.stop();
    }
  });

  // Review of task #2651 (shell.ts:28): the exit hook fired whenever sh exited, not only at shutdown, so a line's own
  // detached job — `!nohup server >/dev/null 2>&1 &` — died the instant its line finished, long before the daemon did.
  onHost('leaves a line’s own detached job running once the line ends on its own, unlike one stopped at shutdown', async () => {
    const b = await offlineFront();
    const pidAt = join(b.repo, 'bg.pid');
    const input = '!sleep 600 & echo $! > bg.pid';
    const t = tableOf(b);
    try {
      expect(refusalOf(await t.call('turn.run', { input }))).toBe('');
      expect(await until(() => existsSync(pidAt), WAIT_MS)).toBe(true);
      const pid = Number(readFileSync(pidAt, 'utf8').trim());
      await sleep(200);
      expect(ended(pid)).toBe(false);
      attempt(() => signalPid(pid, 'SIGKILL'));
    } finally { await b.stop(); }
  });

  // Review of task #2651 (shell.ts:67): a queued `!` line rejected with 'Chat stopped' once the daemon had already
  // begun closing emitted nothing, so nothing said that line, too, never ran because the daemon stopped.
  onHost('records a line still waiting its turn, not only the one running, as stopped when the daemon closes', async () => {
    const { b, t, first, running } = await answering();
    const stops = stopsKept(b);
    const input = '!echo queued';
    const waiting = t.call('turn.run', { input });
    await b.stop();
    expect(refusalOf(await waiting)).toBe('Chat stopped');
    expect(stops()).toContain(`Stopped at daemon shutdown: ${input}`);
    first.go();
    await running;
  });

  // A turn's line: a rule was the cheap one here until the rules became actions (front-door E1, below).
  it('answers a line sent meanwhile, after the line ahead of it', async () => {
    const { b, t, started, first, running } = await answering();
    const next = t.call('turn.run', { input: '!true' });
    first.go();
    expect(refusalOf(await running)).toBe('');
    expect(refusalOf(await next)).toBe('');
    expect(started).toEqual([first.started, '!true']);
    await b.stop();
  });

  // Another agent's `briefy say` lines must not be drawn as the user's own. The daemon says who sent each.
  it('says on each line\'s start who sent it, and nothing for the person\'s own composer', async () => {
    const b = await offlineFront();
    const t = tableOf(b);
    const from: (string | undefined)[] = [];
    b.bus.subscribe((e) => { if (e.type === 'turn.started') from.push(e.from); });
    expect(refusalOf(await t.call('turn.run', { input: '/status', via: 'say' }))).toBe('');
    expect(refusalOf(await t.call('turn.run', { input: '!true', via: 'mcp' }))).toBe('');
    expect(refusalOf(await t.call('turn.run', { input: '/status' }))).toBe('');
    expect(from).toEqual(['briefy say', 'an agent', undefined]);
    await b.stop();
  });

  // Front-door E1 (docs/research/front-door-2026-10-27.md): on 2026-10-27 the one lane held 41 `/merge` turns for
  // 86 min in a day and 13 lines behind one chat turn that dug for 26 min. A line no model answers is an action now,
  // answered at once while the turn ahead still runs; only a turn's own lines wait for it.
  // …and news, said at once and never put to a model (front-door E3: 129 news turns held the lane 22 min that day).
  it('answers an action at once while the turn ahead still runs: a command, a filing, the news; a line for the model waits', async () => {
    const { b, t, started, first, running } = await answering();
    expect(refusalOf(await t.call('turn.run', { input: '/status' }))).toBe('');
    const filed = await t.call('turn.run', { input: 'add a file named three.txt', kind: 'task' });
    const rows = b.store.tasks();
    expect(filedBy(filed)).toEqual([rows.ok ? (rows.value.find((r) => r.brief.includes('three.txt'))?.id ?? '') : '']);
    // A line to keep is the chat model's to read, so it waits its turn like any other.
    const kept = t.call('turn.run', { input: KEPT });
    expect(started.slice(0, 2)).toEqual([first.started, '/status']);
    await b.front.wake('event: task #3 failed — verifier: test failed');
    expect(started.at(-1)).toBe('event: task #3 failed — verifier: test failed');
    expect(started).not.toContain(KEPT);
    first.go();
    expect(refusalOf(await running)).toBe('');
    expect(refusalOf(await kept)).toContain(NO_INSTALLED_CHAT);
    expect(started.at(-1)).toBe(KEPT);
    await b.stop();
  });

  // Front-door E1: 41 `/merge` turns held their callers 86 min on 2026-10-27, up to 10.2 min each. A merge that is
  // still running — here, waiting on the checkout another merge holds — is answered as taken, and how it ended comes
  // as news once it is over; nothing waits on its caller.
  it('answers a /merge still running as taken, and says how it ended as news; a merge of no task fails at once', async () => {
    const b = await offlineFront();
    const [t, started] = [tableOf(b), startedOn(b)];
    const task = b.store.addTask('add it', 'implement');
    if (!task.ok) throw task.error;
    const merge = `/merge ${task.value}`;
    let release = (): void => undefined;
    const checkout = oneAtATime(b.repo, () => new Promise<void>((resolve) => { release = resolve; }));
    const answer = await Promise.race([t.call('turn.run', { input: merge }), new Promise<null>((resolve) => { setTimeout(() => { resolve(null); }, WAIT_MS / 2); })]);
    expect(answer === null ? 'still held' : turnResult.parse(answer.ok ? answer.value : null).text).toBe(`${merge} ${TAKEN}`);
    // Outside test, 2026-12-11: behind a merge like that one, `/merge 99` read "taken" too, and `briefy say` exited 0.
    const none = await t.call('turn.run', { input: '/merge 99' });
    expect(none.ok ? turnResult.parse(none.value).text : none.error).toContain('no task #99');
    // Kept from the moment it is taken until it ends, so a restart meanwhile leaves it to the next daemon.
    expect(kept(b)).toEqual([merge]);
    release();
    await checkout;
    // Its refusal's own words, which name the work: no `/merge N` echo for the chat to draw as the next command.
    expect(await until(() => started.some((l) => l.startsWith('event: ') && l.includes(`#${task.value}`) && !l.includes(merge)), WAIT_MS)).toBe(true);
    expect(kept(b)).toEqual([]);
    await b.stop();
  });

  // 2026-10-28 (briefy-5a): `/merge g188` was answered as taken at 13:19, the restart for main at 13:25 dropped it, and
  // no news or queue entry ever came. What a daemon before this one took and never saw end is taken up again and how it
  // ended said for each acceptance. Work already merged is not run again; each request still needs its news — but one
  // whose own merge event already spoke ends saying nothing (the sixth walk, 2026-11-29: "⏺ /merge 3" under its merge).
  it.each([
    { title: 'named work', brief: 'An older task ask', name: 'Refresh cached results', ask: 'Ship cached results', taskNotice: '“Refresh cached results”', workNotice: '“Ship cached results”' },
    { title: 'missing titles', brief: '', name: '', ask: '', taskNotice: '“#1”', workNotice: '“g1”' },
  ])('takes up a /merge a Briefy before this one took and never saw end, and says how it ended: $title', async ({ brief, name, ask, taskNotice, workNotice }) => {
    const b = await offlineFront();
    const started = startedOn(b);
    const landed = b.store.addTask(brief, 'implement');
    if (!landed.ok) throw landed.error;
    b.store.updateTask(landed.value, { state: 'merged', name });
    const goal = b.store.addGoal(ask, 'its landing news was cut');
    if (!goal.ok) throw goal.error;
    b.store.updateGoal(goal.value, { state: 'merged' });
    const receipts: string[] = [];
    const notices: { readonly turnId: string; readonly text: string }[] = [];
    b.bus.subscribe((e) => {
      if (e.type === 'turn.delta') { receipts.push(e.turnId); notices.push({ turnId: e.turnId, text: e.text }); }
    });
    for (const [id, input] of [['cut-1', '/merge 99'], ['cut-2', '/merge 99'], ['cut-3', `/merge ${landed.value}`], ['cut-4', `/merge ${goal.value}`], ['cut-5', `/merge ${landed.value}`]] as const) b.store.keepLater(id, b.repo, input);
    b.store.finishLater('cut-5', { news: null });
    b.front.again();
    await vi.waitFor(() => { expect(kept(b)).toEqual([]); });
    // A refusal is its own words, naming the work — never led by the command, whose `/merge 99` became the chip.
    expect(started.filter((l) => l.startsWith('event: ') && l.includes('#99') && !l.includes('/merge 99'))).toHaveLength(2);
    expect(notices.filter((n) => ['cut-3', 'cut-4', 'cut-5'].includes(n.turnId)).sort((a, z) => a.turnId.localeCompare(z.turnId))).toEqual([
      { turnId: 'cut-3', text: `${taskNotice} landed before the daemon restarted` },
      { turnId: 'cut-4', text: `${workNotice} landed before the daemon restarted` },
    ]);
    expect(receipts.sort()).toEqual(['cut-1', 'cut-2', 'cut-3', 'cut-4']);
    b.front.again();
    expect(receipts).toHaveLength(4);
    await b.stop();
  });

  it.each([
    { state: 'held', result: err('held: the carried review is still running'), text: '/merge g217 did not land — held: the carried review is still running' },
    { state: 'sent back', result: err('sent back: the merged-tree lint failed'), text: '/merge g217 did not land — sent back: the merged-tree lint failed' },
    { state: 'landed', result: ok('goal g217 landed through the merge queue'), text: 'goal g217 landed through the merge queue' },
  ])('keeps a completed goal merge until its news is recorded: $state survives reopening without merging again', async ({ result, text }) => {
    const path = join(await tempDir(), 'merge-news.sqlite');
    const repo = 'merge-news-recovery';
    const store = freshStore(path);
    const { bus } = recording(store);
    const run = vi.fn(() => Promise.resolve(result));
    let release = (): void => undefined;
    const writing = new Promise<void>((resolve) => { release = resolve; });
    const say = vi.fn(async () => { await writing; });
    store.keepLater('cut-g217', repo, '/merge g217');
    const before = createLater(createActions(bus), { store, repo, run, ending: (input) => ({ news: (r) => r.ok ? r.value : `${input} did not land — ${r.error}`, say }) });
    before.again();
    try {
      await vi.waitFor(() => { expect(say).toHaveBeenCalledOnce(); });
      const kept = store.laterIn(repo);
      expect(kept.ok ? kept.value.map((row) => row.input) : kept.error).toEqual(['/merge g217']);
    } finally {
      // Simulate a process cut while its news write is outstanding.
      vi.useFakeTimers();
      store.close();
      release();
    }
    try {
      await vi.waitFor(() => { expect(laterRunning(repo)).toEqual([]); });
    } finally {
      // A cut daemon cannot leave a live retry timer in the replacement daemon.
      vi.clearAllTimers();
      vi.useRealTimers();
    }
    const after = freshStore(path);
    const replay = recording(after);
    const mergeAgain = vi.fn(() => Promise.resolve(ok('a different result')));
    const recovered = createLater(createActions(replay.bus), {
      store: after, repo, run: mergeAgain,
      ending: (input) => ({
        news: (r) => r.ok ? r.value : `${input} did not land — ${r.error}`,
        say: async (news, id) => { await local({ bus: replay.bus.forRepo(repo) }, id ?? 'missing-request-id', { kind: 'event', input: `event: ${news}`, answer: () => news }); },
      }),
    });
    recovered.again();
    await vi.waitFor(() => { expect(after.laterIn(repo)).toEqual(ok([])); });
    expect(mergeAgain).not.toHaveBeenCalled();
    expect(replay.seen.filter((e) => e.type === 'turn.delta')).toMatchObject([
      { turnId: 'cut-g217', text },
    ]);
    recovered.again();
    expect(replay.seen.filter((e) => e.type === 'turn.delta')).toHaveLength(1);
    await vi.waitFor(() => { expect(laterRunning(repo)).toEqual([]); });
    after.close();
  });

  describe('of a phone that is cut off', () => {
    /** A repo with one task, a `/merge` of it as its sender's line takes it, and what its merges and its news were. */
    const merges = (store = freshStore()) => {
      const { bus } = recording(store), repo = 'merge-of-a-cut-phone', actions = createActions(bus), said: string[] = [], began: string[] = [];
      const task = store.addTask('add it', 'implement'), input = `/merge ${task.ok ? task.value : ''}`;
      const [hold, free] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
      /** An earlier action on the checkout, until `free`. */
      const busy = () => actions.line(['checkout'], undefined, async () => { await free.promise; return ok({}); });
      const later = createLater(actions, {
        store, repo,
        run: async (line, door) => { began.push(door); await hold.promise; return ok(`${line} merged`); },
        ending: () => ({ news: (r) => (r.ok ? r.value : r.error), say: (line, id) => { said.push(line); void local({ bus: bus.forRepo(repo) }, id ?? '', { kind: 'event', input: line, answer: () => line }); } }),
      });
      const take = (sender: string) => later.take(input, 'remote', (now) => now().then((r) => (r.ok ? ok({ text: r.value }) : r)), laterId(sender));
      return { store, repo, busy, free, input, later, take, hold, said, began };
    };

    it('does not run once its turn comes, says so, and leaves the user’s own to run', async () => {
      const m = merges(), first = m.busy();
      const theirs = m.take('phone'), own = m.take('typed');
      expect(m.store.cutLater()).toEqual(ok(undefined));
      m.free.resolve(undefined);
      m.hold.resolve(undefined);
      await Promise.all([first, theirs, own]);
      expect([await theirs, m.began]).toEqual([err(CUT_OFF), ['remote']]);
      await vi.waitFor(() => { expect(m.store.laterIn(m.repo)).toEqual(ok([])); });
      m.store.close();
    });

    it('does not run after a restart, whose daemon says so', async () => {
      const m = merges();
      m.store.keepLater(laterId('phone'), m.repo, m.input);
      m.store.keepLater(laterId('typed'), m.repo, m.input);
      m.store.cutLater();
      m.hold.resolve(undefined);
      m.later.again();
      await vi.waitFor(() => { expect(m.said).toHaveLength(2); });
      expect(m.said.sort()).toEqual([`${m.input} merged`, `${m.input}: the phone that sent it was cut off, so it is not taken up again`].sort());
      expect(m.began).toEqual(['here']);
      m.store.close();
    });

    it('does not run where a restart took it up and it still waits', async () => {
      const m = merges(), first = m.busy();
      m.store.keepLater(laterId('phone'), m.repo, m.input);
      m.later.again();
      m.store.cutLater();
      m.free.resolve(undefined);
      await first;
      await vi.waitFor(() => { expect(m.said).toEqual([CUT_OFF]); });
      expect(m.began).toEqual([]);
      m.store.close();
    });

    it('finishes where it is under way, with its own outcome', async () => {
      const m = merges(), theirs = m.take('phone');
      await vi.waitFor(() => { expect(m.began).toEqual(['remote']); });
      m.store.cutLater();
      m.hold.resolve(undefined);
      expect(await theirs).toMatchObject(ok({ text: `${m.input} merged` }));
      m.store.close();
    });
  });

  it('does not repeat recorded outcome news when a restart cuts removal of the deferred row', async () => {
    const store = freshStore();
    const { bus, seen } = recording(store);
    const repo = 'merge-news-already-recorded';
    store.keepLater('said-g165', repo, '/merge g165');
    store.finishLater('said-g165', { news: 'goal g165 held: its review is running' });
    await local({ bus: bus.forRepo(repo) }, 'said-g165', { kind: 'event', input: 'event: goal g165 held: its review is running', answer: () => 'goal g165 held: its review is running' });
    const run = vi.fn(() => Promise.resolve(ok('should not merge again')));
    const say = vi.fn();
    const after = createLater(createActions(bus), { store, repo, run, ending: () => ({ news: (r) => r.ok ? r.value : r.error, say }) });
    after.again();
    await vi.waitFor(() => { expect(laterRunning(repo)).toEqual([]); });
    expect(store.laterIn(repo)).toEqual(ok([]));
    expect(run).not.toHaveBeenCalled();
    expect(say).not.toHaveBeenCalled();
    expect(seen.filter((e) => e.type === 'turn.delta')).toHaveLength(1);
    store.close();
  });

  it.each(['publication', 'receipts'] as const)('retries failed recovery %s without another merge or duplicate news', async (fault) => {
    vi.useFakeTimers();
    const store = freshStore();
    try {
      const { bus, seen } = recording(store);
      const repo = `merge-retry-${fault}`;
      const id = `retry-${fault}`;
      const news = 'goal g165 held: its review is running';
      store.keepLater(id, repo, '/merge g165');
      store.finishLater(id, { news });
      if (fault === 'receipts') await local({ bus: bus.forRepo(repo) }, id, { kind: 'event', input: `event: ${news}`, answer: () => news });
      const read = vi.spyOn(store, 'recent');
      if (fault === 'receipts') read.mockReturnValueOnce(err(new Error('receipts unavailable'))).mockReturnValueOnce(err(new Error('receipts still unavailable')));
      let failures = fault === 'publication' ? 2 : 0;
      const say = vi.fn(async (text: string, turnId?: string) => {
        if (failures-- > 0) throw new Error('news unavailable');
        await local({ bus: bus.forRepo(repo) }, turnId ?? 'missing-id', { kind: 'event', input: `event: ${text}`, answer: () => text });
      });
      const run = vi.fn(() => Promise.resolve(ok('must not run')));
      const later = createLater(createActions(bus), { store, repo, run, ending: () => ({ news: (r) => r.ok ? r.value : r.error, say }) });
      later.again();
      await vi.waitFor(() => { expect(laterRunning(repo)).toEqual([]); });
      expect(say).toHaveBeenCalledTimes(fault === 'publication' ? 2 : 0);
      expect(store.laterIn(repo)).toMatchObject(ok([{ id, outcome: { news } }]));
      // The daemon retries on its own; no second again() or restart supplies the missing attempt.
      await vi.runOnlyPendingTimersAsync();
      expect(store.laterIn(repo)).toEqual(ok([]));
      expect(say).toHaveBeenCalledTimes(fault === 'publication' ? 3 : 0);
      expect(run).not.toHaveBeenCalled();
      expect(seen.filter((e) => e.type === 'turn.delta')).toMatchObject([{ turnId: id, text: news }]);
      expect(seen.filter((e) => e.type === 'turn.delta')).toHaveLength(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      store.close();
    }
  });

  it('refuses acceptance when saving fails and reports unreadable restart recovery as news', async () => {
    const store = freshStore();
    const bus = recording(store).bus;
    const run = vi.fn(() => Promise.resolve(ok('must not run')));
    const say = vi.fn();
    const kept = vi.spyOn(store, 'keepLater').mockReturnValue(err(new Error('disk full')));
    aGoalIn(store);
    const later = createLater(createActions(bus), { store, repo: 'merge-storage-error', run, ending: () => ({ news: (r) => r.ok ? r.value : r.error, say }) });
    const answer = await later.take('/merge g165', 'here', answerNow);
    expect(answer).toEqual(err('/merge g165 was not taken: could not save it for restart — disk full'));
    expect(run).not.toHaveBeenCalled();
    kept.mockRestore();
    expect(store.laterIn('merge-storage-error')).toEqual(ok([]));
    const read = vi.spyOn(store, 'laterIn').mockReturnValue(err(new Error('cannot read deferred commands')));
    later.again();
    expect(say).toHaveBeenCalledExactlyOnceWith('/merge recovery held — cannot read deferred commands');
    read.mockRestore();
    store.close();
  });

  it.each(['heard', 'publish', 'run', 'endLater'] as const)('reports a recovery failure at %s without losing or repeating its outcome', async (fault) => {
    const store = freshStore();
    const { bus, seen } = recording(store);
    const repo = `merge-recovery-${fault}`;
    const id = `cut-${fault}`;
    store.keepLater(id, repo, '/merge g165');
    const run = vi.fn(() => fault === 'run' ? Promise.reject(new Error('merge worker stopped')) : Promise.resolve(ok('goal g165 landed through the merge queue')));
    const read = vi.spyOn(store, 'recent');
    const remove = vi.spyOn(store, 'endLater');
    if (fault === 'heard') read.mockReturnValueOnce(err(new Error('cannot read news receipts')));
    if (fault === 'endLater') remove.mockReturnValueOnce(err(new Error('cannot remove receipt')));
    let failed = false;
    const say = vi.fn(async (news: string, turnId?: string) => {
      if (fault === 'publish' && !failed) { failed = true; throw new Error('news writer stopped'); }
      await local({ bus: bus.forRepo(repo) }, turnId ?? 'missing-id', { kind: 'event', input: `event: ${news}`, answer: () => news });
    });
    const later = createLater(createActions(bus), { store, repo, run, ending: (input) => ({ news: (r) => r.ok ? r.value : `${input} did not land — ${r.error}`, say }) });
    later.again();
    await vi.waitFor(() => { expect(laterRunning(repo)).toEqual([]); });
    const text = fault === 'heard' ? '/merge g165 recovery held — Error: deferred merge storage failed: cannot read news receipts' : fault === 'run' ? '/merge g165 did not land — merge worker stopped' : 'goal g165 landed through the merge queue';
    expect(seen.filter((e) => e.type === 'turn.delta')).toMatchObject([{ turnId: id, text }]);
    later.again();
    await vi.waitFor(() => { expect(store.laterIn(repo)).toEqual(ok([])); });
    expect(seen.filter((e) => e.type === 'turn.delta')).toHaveLength(1);
    expect(run).toHaveBeenCalledTimes(fault === 'heard' ? 0 : 1);
    store.close();
  });

  it('publishes the landed result of an accepted merge even when saving its outcome fails', async () => {
    const store = freshStore();
    const { bus, seen } = recording(store);
    const repo = 'merge-finish-failure';
    const save = vi.spyOn(store, 'finishLater').mockReturnValue(err(new Error('disk full')));
    aGoalIn(store);
    let release: (r: Result<string, string>) => void = () => undefined;
    const result = new Promise<Result<string, string>>((resolve) => { release = resolve; });
    const later = createLater(createActions(bus), {
      store, repo, run: () => result,
      ending: () => ({
        news: (r) => endedNews('/merge g217', r, store),
        say: async (news, id) => { await local({ bus: bus.forRepo(repo) }, id ?? 'missing-id', { kind: 'event', input: `event: ${news}`, answer: () => news }); },
      }),
    });
    const taken = await later.take('/merge g217', 'here', answerNow);
    expect(taken).toEqual(ok({ text: `/merge g217 ${TAKEN}`, filed: [] }));
    release(ok('goal g217 landed through the merge queue'));
    await vi.waitFor(() => { expect(laterRunning(repo)).toEqual([]); });
    expect(save).toHaveBeenCalledOnce();
    expect(seen.filter((e) => e.type === 'turn.delta')).toMatchObject([{ text: 'goal g217 landed through the merge queue' }]);
    expect(store.laterIn(repo)).toEqual(ok([]));
    store.close();
  });

  it.each([false, true])('opens the deferred store with one schema call, preserving legacy rows: %s', (legacy) => {
    const db = openDb(':memory:');
    if (legacy) db.exec("CREATE TABLE later (id TEXT PRIMARY KEY, repo TEXT NOT NULL, input TEXT NOT NULL, at INTEGER NOT NULL); INSERT INTO later VALUES ('cut', 'repo', '/merge g217', 1)");
    const exec = vi.spyOn(db, 'exec');
    const store = laterStore(db, { writes: true });
    expect(exec).toHaveBeenCalledTimes(1);
    if (!legacy) expect(store.keepLater('cut', 'repo', '/merge g217')).toEqual(ok(undefined));
    expect(store.finishLater('cut', { news: 'goal g217 landed' })).toEqual(ok(undefined));
    exec.mockClear();
    const reopened = laterStore(db, { writes: true });
    expect(exec).toHaveBeenCalledTimes(1);
    expect(reopened.laterIn('repo')).toMatchObject(ok([{ id: 'cut', input: '/merge g217', outcome: { news: 'goal g217 landed' } }]));
    exec.mockClear();
    expect(laterStore(db, { writes: false }).laterRepos()).toEqual(ok(['repo']));
    expect(exec).not.toHaveBeenCalled();
    exec.mockImplementationOnce(() => { throw new Error('schema write refused'); });
    expect(() => laterStore(db, { writes: true })).toThrow('schema write refused');
    db.close();
  });

  // …and one that ends at once answers in its own words, as it always has: a refusal is still a refusal.
  it('answers a /merge that ends at once with its own words', async () => {
    const b = await offlineFront();
    const refused = refusalOf(await tableOf(b).call('turn.run', { input: '/merge 99' }));
    expect(refused).not.toBe('');
    expect(refused).not.toContain(TAKEN);
    await b.stop();
  });

  it('keeps unnamed intake identities distinct across a front restart', async () => {
    const cwd = await tempRepo(), db = join(await tempDir(), 'front-requests.sqlite');
    const options = { cwd, db, preferred: null, auth: { ...NO_AUTH, codexLogin: false } };
    const first = await bootFront(options);
    if (!first.ok) throw new Error(first.error);
    await first.value.front.run('what model are you running on');
    const before = first.value.store.requestsIn(first.value.repo, {});
    expect(before).toMatchObject({ ok: true, value: { rows: [expect.objectContaining({ input: 'what model are you running on' })] } });
    await first.value.stop();
    const next = await bootFront(options);
    if (!next.ok) throw new Error(next.error);
    try {
      await next.value.front.run('what model are you running on');
      const after = next.value.store.requestsIn(next.value.repo, {});
      expect(after).toMatchObject({ ok: true, value: { rows: [expect.objectContaining({ input: 'what model are you running on' }), expect.objectContaining({ input: 'what model are you running on' })] } });
      if (!after.ok) throw after.error;
      expect(new Set(after.value.rows.map((row) => row.ref)).size).toBe(2);
    } finally { await next.value.stop(); }
  });

  // Front-door E1: `briefy say --request-id` names a line, so a script's retry after a lost answer files once.
  it('runs a line sent twice under one request id once, and refuses that id on other words', async () => {
    const b = await offlineFront();
    const t = tableOf(b);
    const line = { input: 'add a file named once.txt', kind: 'task', ref: 'req-1' };
    const [one, two] = await Promise.all([t.call('turn.run', line), t.call('turn.run', line)]);
    const rows = b.store.tasks();
    expect(rows.ok ? rows.value.filter((r) => r.brief.includes('once.txt')).length : 0).toBe(1);
    expect(filedBy(two)).toEqual(filedBy(one));
    const joined = await t.call('turn.join', { ref: line.ref });
    expect(filedBy(joined)).toEqual(filedBy(one));
    expect(joined.ok ? joined.value : null).not.toHaveProperty('messages');
    expect(refusalOf(await t.call('turn.run', { ...line, input: 'add a file named other.txt' }))).toBe(`${REF_TAKEN}: req-1`);
    await b.stop();
  });

  // Front-door E1: a line's name lived in the daemon's memory, so a script's retry after a restart filed the work again.
  // Two handler tables on one store are the daemon before the restart and the one after it.
  it('answers a request id a Briefy before this one took from the store: the filing made once, a cut line never run again', async () => {
    const b = await offlineFront();
    const line = { input: 'add a file named restarted.txt', kind: 'task', ref: 'req-restart' };
    const first = await tableOf(b).call('turn.run', line);
    const after = tableOf(b);
    const again = await after.call('turn.run', line);
    const rows = b.store.tasks();
    expect(rows.ok ? rows.value.filter((r) => r.brief.includes('restarted.txt')).length : 0).toBe(1);
    expect(filedBy(again)).toEqual(filedBy(first));
    expect(filedBy(await after.call('turn.join', { ref: 'req-restart' }))).toEqual(filedBy(first));
    expect(refusalOf(await after.call('turn.run', { ...line, input: 'add a file named other.txt' }))).toBe(`${REF_TAKEN}: req-restart`);
    b.store.takeRequest(b.repo, 'req-cut', 'add a file named cut.txt');
    expect(refusalOf(await after.call('turn.run', { input: 'add a file named cut.txt', kind: 'task', ref: 'req-cut' }))).toBe(REF_CUT);
    const later = b.store.tasks();
    expect(later.ok ? later.value.some((r) => r.brief.includes('cut.txt')) : true).toBe(false);
    await b.stop();
  });

  it('recovers a planned goal from an older answer through retry, join and lookup in the original folder', async () => {
    const b = await offlineFront();
    try {
      const ref = 'receipt';
      const input = 'Read the browser receipt';
      const bind = (repo: string): string => {
        const take = b.store.takeRequest(repo, ref, input);
        if (!take.ok) throw take.error;
        const goal = fileParentGoal(b.store, { origin: { kind: 'typed', ref }, line: input, owner: input, parent: { repo, ref, at: take.value.request.at, origin: 'front' } });
        if (!goal.ok) throw goal.error;
        const receipt = { text: 'planning', filed: [], usage: EMPTY_USAGE, finish: 'stop', ttftMs: null, totalMs: 1 };
        expect(b.store.answerRequest(repo, ref, JSON.stringify(ok(receipt))).ok).toBe(true);
        return goal.value;
      };
      const id = bind(b.repo);
      const other = bind('/another-folder');
      const t = tableOf(b);
      for (const method of ['turn.run', 'turn.join', 'action.get']) {
        const read = await t.call(method, { ref, input });
        if (!read.ok) throw new Error(`${method}: ${read.error}`);
        expect(read.value).toMatchObject({ goal: id, filed: [] });
      }
      expect(await t.call('goal.status', { goalId: id })).toMatchObject({ ok: true, value: { id, state: 'planning', card: null } });
      expect(await t.call('goal.status', { goalId: other })).toEqual(ok(null));
      expect(b.store.tasks()).toEqual(ok([]));
    } finally {
      await b.stop();
    }
  });

  // Front-door E1: a script that lost its answer could only send the line again to learn what became of it. It asks by
  // its request id instead, and nothing is run: where the line is, what it answered, the task it filed — newest first.
  it('says what became of each named line — taken, answered with its task, cut — and pages them newest first', async () => {
    const b = await offlineFront();
    const t = tableOf(b);
    const rowOf = async (ref: string): Promise<unknown> => { const r = await t.call('action.get', { ref }); return r.ok ? requestRow.parse(r.value) : r.error; };
    expect(await t.call('action.list', {})).toEqual({ ok: true, value: { rows: [], next: null } });
    const filing = await t.call('turn.run', { input: 'add a file named looked.txt', kind: 'task', ref: 'req-look' });
    const answered = turnResult.parse(filing.ok ? filing.value : null);
    expect(await rowOf('req-look')).toMatchObject({ ref: 'req-look', input: 'add a file named looked.txt', phase: 'answered', answer: answered.text, filed: answered.filed });
    b.store.takeRequest(b.repo, 'req-gone', 'add a file named gone.txt');
    expect(await rowOf('req-gone')).toMatchObject({ phase: 'cut', answer: REF_CUT, filed: [] });
    const lane = held(b, 'held-look');
    const holding = t.call('turn.run', { input: lane.input, ref: 'req-held' });
    const waiting = t.call('turn.run', { input: '!true', ref: 'req-wait' });
    expect(await until(() => { const r = b.store.findRequest(b.repo, 'req-wait'); return r.ok && r.value !== null; }, WAIT_MS)).toBe(true);
    expect(await rowOf('req-wait')).toMatchObject({ phase: 'taken', answer: '', filed: [] });
    expect(await rowOf('req-never')).toBe(`${NO_REQUEST}: req-never`);
    const first = await t.call('action.list', { limit: 2 });
    const page = first.ok ? first.value : null;
    expect(page).toMatchObject({ rows: [{ ref: 'req-wait' }, { ref: 'req-held' }] });
    const next = typeof page === 'object' && page !== null && 'next' in page ? page.next : null;
    expect(await t.call('action.list', { limit: 2, after: next })).toMatchObject({ ok: true, value: { rows: [{ ref: 'req-gone' }, { ref: 'req-look' }], next: null } });
    lane.go();
    await Promise.all([holding, waiting]);
    expect(await rowOf('req-wait')).toMatchObject({ phase: 'answered', input: '!true' });
    await b.stop();
  });

  // Front-door E1 ("recover the same operation without repeating the filing"): a line a Briefy took and stopped under
  // before it answered was only "cut" — though it had filed a task, and a script's retry learnt nothing of which. Each
  // task a named line files is kept under its name as it goes; the answer, when it comes, is written over it.
  it('names the task a line a stopped Briefy took had filed, to a retry and to action.get, and files nothing again', async () => {
    const b = await offlineFront();
    const lane = createLane(b.bus);
    const line = { ref: 'req-cut-filed', input: 'file it, then talk on' };
    const before = keptLines({ store: b.store, repo: b.repo });
    void before.run(line, undefined, (caller) => lane.line(caller, () => {
      lane.own()(() => { b.bus.emit({ type: 'task.created', taskId: '7', brief: 'the work', compiled: null }); });
      return new Promise<never>(() => undefined);
    }));
    const look = (kept: KeptLines) => async (): Promise<unknown> => {
      const get = requestHandlers(b.store, b.repo, kept).find(([name]) => name === 'action.get')?.[1];
      const r = await get?.({ ref: line.ref }, undefined);
      return r?.ok === true ? requestRow.parse(r.value) : r;
    };
    expect(await until(() => { const r = b.store.findRequest(b.repo, line.ref); return r.ok && r.value?.answer !== null; }, WAIT_MS)).toBe(true);
    expect(await look(before)()).toMatchObject({ phase: 'taken', answer: '', filed: ['7'] });
    const after = keptLines({ store: b.store, repo: b.repo });
    let ran = 0;
    const again = await after.run(line, undefined, () => { ran += 1; return Promise.resolve(err('run again')); });
    expect([again, ran]).toEqual([{ ok: true, value: { text: cutFiled(['7']), filed: ['7'] } }, 0]);
    expect(await look(after)()).toMatchObject({ phase: 'cut', answer: cutFiled(['7']), filed: ['7'] });
    await b.stop();
  });

  // Front-door E2: on 2026-10-27 13 lines waited 26 min behind one chat turn and no screen said so. The daemon says the
  // lines waiting — on `status` for a screen that attaches, on the bus as the list changes — and who sent each.
  it('says the lines waiting behind the turn and who sent them, and none once their turn came', async () => {
    const { b, t, first, running } = await answering();
    const said: (readonly unknown[])[] = [];
    b.bus.subscribe((e) => { if (e.type === 'front.waiting') said.push(e.lines); });
    const next = t.call('turn.run', { input: '!true', via: 'say' });
    const status = await t.call('status');
    expect(statusResult.parse(status.ok ? status.value : null).waiting).toMatchObject([{ input: '!true', from: 'briefy say' }]);
    first.go();
    expect((await Promise.all([running, next])).map(refusalOf)).toEqual(['', '']);
    const after = await t.call('status');
    expect(statusResult.parse(after.ok ? after.value : null).waiting).toEqual([]);
    expect(said).toMatchObject([[{ input: '!true', from: 'briefy say' }], []]);
    await b.stop();
  });

  it('names under each line the task that line filed, never the one the line ahead filed', async () => {
    const b = await offlineFront();
    const t = tableOf(b);
    const [one, two] = await Promise.all([t.call('turn.run', { input: 'add a file named one.txt', kind: 'task' }), t.call('turn.run', { input: 'add a file named two.txt', kind: 'task' })]);
    const rows = b.store.tasks();
    const idOf = (name: string): string => (rows.ok ? (rows.value.find((r) => r.brief.includes(name))?.id ?? '') : '');
    expect(idOf('one.txt')).not.toBe('');
    expect(filedBy(one)).toEqual([idOf('one.txt')]);
    expect(filedBy(two)).toEqual([idOf('two.txt')]);
    // A line that filed nothing says so: nothing, not the task of the line before it.
    expect(filedBy(await t.call('turn.run', { input: '/status' }))).toEqual([]);
    await b.stop();
  });

  // Row 41: a line names what its own turn set going, and nothing else. It named every `task.created` and
  // `task.resumed` on the repo's bus while the turn ran, so a filing the daemon made on its own in that while — the
  // review loop's, a goal's tasks, a watch's fix — or a task dragged to running on the board was the line's, and
  // `briefy say --wait` waited on a review.
  it('names nothing the daemon set going while the line answered: a filing of its own, a board drag', async () => {
    const { b: worked } = await observe(quietWorker());
    worked.store.ensureTask('1', 'write a note', 'implement');
    worked.store.updateTask('1', { state: 'paused', summary: 'paused by a restart — /resume 1' });
    const { b, t, first, running } = await answering(worked);
    const over = untilEvent(b, (e) => e.type === 'task.done' && e.taskId === '1');
    // The review loop files as it always has — the row, then the news — and the board drags task 1 to running.
    const review = b.store.addTask('review the change of task #1', 'review');
    if (!review.ok) throw review.error;
    b.bus.emit({ type: 'task.created', taskId: review.value, brief: 'review the change of task #1', compiled: null });
    expect(refusalOf(await t.call('task.resume', { taskId: '1' }))).toBe('');
    first.go();
    expect(filedBy(await running)).toEqual([]);
    await over;
    await b.stop();
  });

  it('runs a line whose caller left while it waited, so nothing typed vanishes', async () => {
    const { b, t, started, first, running } = await answering();
    const waiting = leftBehind(t, { input: '!touch gone' });
    first.go();
    expect(refusalOf(await running)).toBe('');
    expect(refusalOf(await waiting)).toBe('');
    expect(started).toEqual([first.started, '!touch gone']);
    expect(existsSync(join(b.repo, 'gone'))).toBe(true);
    await b.stop();
  });

  // 2026-10-17: a line under a ref outlives its socket (`turn-join.ts`) — `briefy say` comes back for its answer.
  it('keeps a ref\'d line\'s answer for the socket that comes back for it, the line run once', async () => {
    const b = await offlineFront();
    const t = tableOf(b);
    const started = startedOn(b);
    const line = held(b, 'one');
    const caller = new AbortController();
    const running = t.call('turn.run', { input: line.input, ref: 'r1' }, caller.signal);
    expect(await until(() => started.length === 1, WAIT_MS)).toBe(true);
    caller.abort();
    const joined = t.call('turn.join', { ref: 'r1' });
    line.go();
    const [ran, back] = await Promise.all([running, joined]);
    expect(refusalOf(back)).toBe('');
    expect(back).toEqual(ran);
    expect(started).toEqual([line.started]);
    expect(refusalOf(await t.call('turn.join', { ref: 'r0' }))).toBe(LINE_UNKNOWN);
    await b.stop();
  });

  it('runs a ref\'d line whose caller left while it waited, once its socket came back for it', async () => {
    const { b, t, started, first, running } = await answering();
    const waiting = leftBehind(t, { input: '!touch kept', ref: 'r2' });
    // The join comes on another socket, so in a later turn of the loop than the line it asks about.
    await sleep(0);
    const joined = t.call('turn.join', { ref: 'r2' });
    first.go();
    expect((await Promise.all([running, waiting, joined])).map(refusalOf)).toEqual(['', '', '']);
    expect(started).toEqual([first.started, '!touch kept']);
    expect(existsSync(join(b.repo, 'kept'))).toBe(true);
    await b.stop();
  });

  // Changed on purpose (2026-10-27): the cap counted every line in flight, and since actions answer beside the chat
  // (front-door E1) a burst of them — 13 `say --task` and 13 `/status` at once — was refused past sixteen though none
  // of them waited. The cap is on the lines waiting for the conversation; an action is answered past it.
  it(`holds ${String(FRONT.linesWaiting)} lines behind the one answering, refuses the next in the words a client says itself, and never an action`, async () => {
    const { b, t, first, running } = await answering();
    const waiting = Array.from({ length: FRONT.linesWaiting }, () => t.call('turn.run', { input: '!true' }));
    const refused = refusalOf(await t.call('turn.run', { input: '!true' }));
    // A refusal that never became a turn is the caller's to say: the bus never carries it (`saidOnTheBus`).
    expect(refused.startsWith('a turn is already running')).toBe(true);
    expect(saidOnTheBus('turn.run', refused)).toBe(false);
    // A line sent again that the daemon cut short or cannot place has no event: the caller says it.
    expect([CUT_ALREADY, UNKNOWN_ALREADY].map((e) => saidOnTheBus('turn.run', e))).toEqual([false, false]);
    const actions = await Promise.all(Array.from({ length: FRONT.linesWaiting }, () => t.call('turn.run', { input: '/status', via: 'say' })));
    expect(actions.map(refusalOf)).toEqual(actions.map(() => ''));
    first.go();
    const answered = await Promise.all([running, ...waiting]);
    expect(answered.map(refusalOf)).toEqual(answered.map(() => ''));
    await b.stop();
  });

  it('says busy while any line answers or waits, and idle once the last is answered', async () => {
    const { b, t, started, first, running } = await answering();
    const second = held(b, 'two');
    const next = t.call('turn.run', { input: second.input });
    expect(await t.busy()).toBe(true);
    first.go();
    expect(await until(() => started.length === 2, WAIT_MS)).toBe(true);
    // The first line's end is not the queue's: the second is answering now.
    expect(await t.busy()).toBe(true);
    second.go();
    expect((await Promise.all([running, next])).map(refusalOf)).toEqual(['', '']);
    expect(await t.busy()).toBe(false);
    await b.stop();
  });
});
