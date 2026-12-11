// What `boot.ts` hands a constructor, read at the constructor (R20 pass 6). Twice in one range the constructor was
// right and tested and the boot line feeding it was wrong: the disposition was handed the dial *as asked for*, so
// a repo still in shadow merged on its own (B1), and the worker deps' model call is a fallback nothing reached,
// because every test injects `once` (B7's line). A test of the constructor cannot see either. These capture what
// the boot passed and ask it directly.
import { describe, expect, it, vi } from 'vitest';
import { mustBoot, NO_AUTH, switchFullAutoOn } from '../evals/scripted.js';
import { quietWorker } from '../evals/kit.js';
import type { Stamped } from '../core/events.js';
import { sleep } from '../core/time.js';
import { err, ok } from '../core/result.js';
import { offlineCandidate } from '../providers/offline.js';
import { lastUserContent, type Provider } from '../providers/types.js';
import { fixtureRepo, tempDir, tempRepo } from '../workers/fixture.js';
import { attachRepo, bootShared } from './boot.js';
import type { FrontOptions } from './front.js';
import * as bootedDeps from './booted.js';
import * as goalConstructors from './goals.js';
import type { Once, Supervisor } from './answerer.js';
import type { Classifier } from './judge.js';
import type { Arbiter } from './arbiter.js';
import type { Profile } from './modes.js';
import { ASIDE } from './spend.js';
import { turnText } from './fixture.js';
import { workerFaces } from '../providers/index.js';
import { OWN_CALLS_ROUTED } from './goal-doors.js';
import type { PoolOptions } from '../workers/pool.js';
import { openStore, taskIn } from '../memory/store.js';
import * as configFile from '../core/config.js';
import { paths } from '../core/paths.js';
import * as reviewConstructors from './review.js';
import * as transcriptConstructors from './keep-log.js';
import * as checkpointConstructors from './checkpoints.js';
import * as prConstructors from './pr-auto.js';
import { join } from 'node:path';
import { cancellationSignal } from '../core/abort.js';

type Dial = (() => Profile) | null;
type Handed = { disposition: Dial; main: Dial; auto: (() => boolean) | null; gate: Dial; gateDial: Dial; answererDial: Dial; pool: Dial; compiler: (() => boolean) | null; once: Once | null; plan: Once | null; classify: Classifier | null; supervisor: Supervisor | null; judge: Arbiter | null };
const handed: Handed = { disposition: null, main: null, auto: null, gate: null, gateDial: null, answererDial: null, pool: null, compiler: null, once: null, plan: null, classify: null, supervisor: null, judge: null };
const opened: string[] = [];
const sessions = { opened: 0, closed: 0 };
const frontOptions: FrontOptions[] = [];

vi.mock('./front.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./front.js')>();
  return { ...actual, createFront: (o: FrontOptions) => {
    frontOptions.push(o);
    return actual.createFront(o);
  } };
});
let executorEnded: PoolOptions['onExecutorExit'];
let workerRules: PoolOptions['rules'] | undefined;

/** A sealed session that **remembers**, the way a plan login's does: each reply is every message this one session
 *  has been sent, in order. So a codeword one caller put to it is read back from the next caller's answer. A turn
 *  that says `LINGER` goes on past its caller's deadline until the session is closed, the way a plan login's cut-off
 *  turn is drained before the session takes another. */
const remembering = (): Provider => {
  const heard: string[] = [];
  const base = offlineCandidate().open();
  let closed = (): void => undefined;
  const shut = new Promise<void>((resolve) => {
    closed = resolve;
  });
  sessions.opened += 1;
  return {
    ...base,
    keepsHistory: true,
    async *stream(req, signal) {
      heard.push(lastUserContent(req.messages));
      if (heard.at(-1) === 'LINGER') {
        await shut;
        yield { type: 'error', message: 'cut off at its deadline' };
        return;
      }
      for await (const ev of base.stream(req, signal)) yield ev.type === 'delta' ? { ...ev, text: heard.join(' | ') } : ev;
    },
    close: () => {
      sessions.closed += 1;
      closed();
      return base.close();
    },
  };
};

vi.mock('./disposition.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./disposition.js')>();
  return {
    ...actual,
    createDisposition: (o: Parameters<typeof actual.createDisposition>[0]) => {
      handed.disposition = o.profile;
      return actual.createDisposition(o);
    },
  };
});

vi.mock('./main-watch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./main-watch.js')>();
  return { ...actual, watchMain: (o: Parameters<typeof actual.watchMain>[0]) => {
    handed.main = o.dial;
    return actual.watchMain(o);
  } };
});

vi.mock('./pr-watch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./pr-watch.js')>();
  return { ...actual, createPrWatch: (o: Parameters<typeof actual.createPrWatch>[0]) => {
    handed.auto = o.auto;
    return actual.createPrWatch(o);
  } };
});

vi.mock('./permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./permissions.js')>();
  return {
    ...actual,
    permissionGate: (deps: Parameters<typeof actual.permissionGate>[0]) => {
      handed.gate = deps.profile;
      handed.gateDial = deps.dial ?? null;
      handed.classify = deps.classify ?? null;
      return actual.permissionGate(deps);
    },
  };
});

vi.mock('./answers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./answers.js')>();
  return {
    ...actual,
    createAnswerer: (d: Parameters<typeof actual.createAnswerer>[0]) => {
      handed.answererDial = d.dial ?? null;
      handed.supervisor = d.supervisor ?? null;
      return actual.createAnswerer(d);
    },
  };
});

vi.mock('../workers/pool.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workers/pool.js')>();
  return {
    ...actual,
    createPool: (o: Parameters<typeof actual.createPool>[0]) => {
      handed.pool = o.profile;
      executorEnded = o.onExecutorExit;
      workerRules = o.rules;
      return actual.createPool(o);
    },
  };
});

vi.mock('./spec-expand.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./spec-expand.js')>();
  return {
    ...actual,
    createCompiler: (d: Parameters<typeof actual.createCompiler>[0]) => {
      handed.compiler = d.nobodyAsked;
      return actual.createCompiler(d);
    },
  };
});

vi.mock('./planner.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./planner.js')>();
  return {
    ...actual,
    createPlanner: (o: Parameters<typeof actual.createPlanner>[0]) => {
      handed.plan = o.once;
      return actual.createPlanner(o);
    },
  };
});

vi.mock('./answerer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./answerer.js')>();
  return {
    ...actual,
    supervisorOn: (...args: Parameters<typeof actual.supervisorOn>) => {
      handed.once = args[0];
      return actual.supervisorOn(...args);
    },
  };
});

vi.mock('./arbiter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./arbiter.js')>();
  return { ...actual, arbiterOn: (...args: Parameters<typeof actual.arbiterOn>) => {
    const judge = actual.arbiterOn(...args);
    handed.judge = judge;
    return judge;
  } };
});

/** The offline model — it answers every call, and spawns nothing — standing on a path that cannot open a session
 *  without tools, which is the codex login's shape. Every open is counted, so "nothing was opened" is a fact.
 *  On its login, a second model that has a sealed session; beside it, a path whose sealed session remembers what it is
 *  told. Each id is its login's path, then its model, as detection names one, so a climb can tell logins apart (S116). */
vi.mock('../providers/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../providers/index.js')>();
  return {
    ...actual,
    candidates: (): ReturnType<typeof actual.candidates> => {
      const offline = offlineCandidate();
      const open = (): ReturnType<typeof offline.open> => {
        opened.push('unsealed:m');
        return offline.open();
      };
      return [
        { ...offline, id: 'unsealed:m', model: 'm', open, sealed: null },
        { ...offline, id: 'unsealed:n', model: 'n', sealed: remembering },
        { ...offline, id: 'remembers:m', model: 'm', sealed: remembering },
        { ...offline, id: 'remembers:n', model: 'n', sealed: remembering },
      ];
    },
  };
});

const booted = async (preferred = 'unsealed:m', o: Pick<bootedDeps.BootOptions, 'ownCalls'> = {}): ReturnType<typeof mustBoot> => mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [quietWorker()], preferred, ...o });
/** A repo whose owner moved the dial off the default and back to full-auto: full-auto in shadow until the card, as a
 *  folder nobody dialled is not (`switchedOn`). Waits for the moved dial to be saved, since the state reads it. */
const movedToFullAuto = async (b: Awaited<ReturnType<typeof mustBoot>>): Promise<void> => {
  b.tasks.setProfile('auto-edits');
  b.tasks.setProfile('full-auto');
  await vi.waitFor(() => { expect(b.tasks.shadow().state).toBe('shadow'); });
};
/** A boot whose supervisor makes its own sealed calls and keeps their sessions: the old way, said off at boot: own calls are on by default since the owner's decision 1 (2026-11-16). */
const sealedBoot = (preferred?: string): ReturnType<typeof mustBoot> => booted(preferred, { ownCalls: 'off' });

it('cancels goal planning before draining and rejects late writes after storage closes', async () => {
  const release = Promise.withResolvers<undefined>();
  const finished = Promise.withResolvers<undefined>();
  const planning = Promise.withResolvers<undefined>();
  const entered = Promise.withResolvers<'idle'>();
  const idle = vi.fn();
  let signal: AbortSignal | undefined;
  const create = goalConstructors.createGoals;
  const goals = vi.spyOn(goalConstructors, 'createGoals').mockImplementation((o) => {
    const running = create(o);
    idle.mockImplementation(async () => { entered.resolve('idle'); await running.whenIdle?.(); });
    return { ...running, whenIdle: idle };
  });
  let b: Awaited<ReturnType<typeof mustBoot>> | undefined;
  let stopping: Promise<void> | undefined;
  const db = join(await tempDir(), 'goal-drain.sqlite');
  try {
    const cwd = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [] }) }, 'init');
    b = await mustBoot({
      cwd, db, auth: NO_AUTH, workers: 'cold', adapters: [quietWorker()], preferred: 'unsealed:m',
      planner: async (_line, _owner, followup) => {
        signal = cancellationSignal();
        followup?.step?.('planner began before shutdown');
        planning.resolve(undefined);
        await release.promise;
        try { followup?.step?.('late planner must not write'); } finally { finished.resolve(undefined); }
        return err('fake planner stopped');
      },
    });
    const frontClose = vi.spyOn(b.front, 'close');
    expect(b.tasks.plan('plan isolated fake work').ok).toBe(true);
    await planning.promise;
    expect(signal).toBeDefined();
    stopping = b.stop();
    expect(await Promise.race([entered.promise, stopping.then(() => 'stopped')])).toBe('idle');
    expect(idle).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);
    await stopping;
    expect(frontClose).toHaveBeenCalledTimes(1);
    expect(b.store.tasks().ok).toBe(false);
    release.resolve(undefined);
    await finished.promise;
    const reopened = openStore(db);
    if (!reopened.ok) throw reopened.error;
    try {
      const events = reopened.value.recent(['goal.planning'], 20);
      if (!events.ok) throw events.error;
      expect(events.value.filter((e) => e.type === 'goal.planning' && e.step === 'planner began before shutdown')).toHaveLength(1);
      expect(events.value.some((e) => e.type === 'goal.planning' && e.step === 'late planner must not write')).toBe(false);
      expect(reopened.value.goal('g1')).toMatchObject({ ok: true, value: { state: 'planning' } });
      expect(reopened.value.goalTasks('g1')).toMatchObject({ ok: true, value: [] });
    } finally { reopened.value.close(); }
    frontClose.mockRestore();
  } finally { release.resolve(undefined); await stopping; await b?.stop(); goals.mockRestore(); }
});

it('delivers a bare folder task failure to that folder and records the same scope', async () => {
  const options = { cwd: await tempDir(), db: ':memory:', auth: NO_AUTH, workers: 'none' as const, preferred: 'unsealed:m' };
  const shared = await bootShared(options);
  if (!shared.ok) throw new Error(shared.error);
  try {
    const attached = await attachRepo(shared.value, options);
    if (!attached.ok) throw new Error(attached.error);
    const b = attached.value, heard: Stamped[] = [], elsewhere: Stamped[] = [];
    b.bus.subscribe((event) => heard.push(event));
    shared.value.bus.forRepo(await tempDir()).subscribe((event) => elsewhere.push(event));
    try {
      expect(b.repo).toBe('');
      expect(b.store.ensureTask('51', 'work in this folder', 'implement').ok).toBe(true);
      b.tasks.start('51', 'work in this folder', 'implement');
      expect(heard.filter((event) => event.type === 'task.failed')).toEqual([
        expect.objectContaining({ taskId: '51', repo: b.folder }),
      ]);
      expect(elsewhere.filter((event) => event.type === 'task.failed')).toEqual([]);
      expect(b.store.events('51', 10, ['task.failed'])).toMatchObject({
        ok: true, value: [expect.objectContaining({ repo: b.folder })],
      });
      expect(taskIn(shared.value.store, '51')?.state).toBe('failed');
    } finally { await b.stop(); }
  } finally { await shared.value.close(); }
});

// Walk 2, 2026-11-28: `/status` and `/model` said "tasks run on: nothing ready here" in a folder not yet a repo, while
// the doctor named the worker that then ran its first task. The line names that worker and the pool's own reason.
it('names the worker a bare folder runs its tasks on once it can, and why none starts there yet', async () => {
  const worker = quietWorker();
  const b = await mustBoot({ cwd: await tempDir(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [worker], preferred: 'unsealed:m' });
  try {
    expect(b.repo).toBe('');
    expect(b.tasks.notHere()).toEqual({ why: bootedDeps.NOT_A_REPO, installed: [worker.capability.id] });
    const said = turnText(await b.front.run('/status details')).split('\n')[0] ?? '';
    const name = workerFaces().find((f) => f.id === worker.capability.id)?.name ?? worker.capability.id;
    // The Reel rehearsal: told "/init offers to make it one", the chat sent a new user to type /init; their first task asks.
    expect(said).toContain(`tasks run on: ${name}, but this folder is not a git repo yet — your first task offers to make it one`);
    expect(said).not.toContain('nothing ready here');
    // The overview says it in its few words (walk 3): what is needed, and that the first task offers it.
    expect(turnText(await b.front.run('/status')).split('\n')[1]).toMatch(/^chat: .+ · tasks: not a git repo yet — your first task offers to make it one$/u);
    // …and the role table names that worker too (walk 2: the picker's worker tab lit no row, so it listed no model).
    expect(b.tasks.roles().find((r) => r.role === 'worker')?.model.split(':')[0]).toBe(worker.capability.id);
  } finally { await b.stop(); }
});

it.each(['none', 'workers', 'reviews', 'goals', 'PR work', 'front'] as const)('continues ordered shutdown (fault: %s)', async (failure) => {
  const shutdownFault = failure !== 'none';
  const expectStops = (settled: readonly PromiseSettledResult<void>[]): void => {
    for (const result of settled) {
      expect(result.status).toBe(shutdownFault ? 'rejected' : 'fulfilled');
      if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(AggregateError);
    }
  };
  const fail = (stage: string): void => { if (failure === stage) throw new Error(`${stage} shutdown failed`); };
  const stages = ['reviews', 'goals', 'PR work', 'checkpoints', 'upkeep'] as const;
  const entered = stages.map(() => Promise.withResolvers<undefined>());
  const release = stages.map(() => Promise.withResolvers<undefined>());
  const readEntered = Promise.withResolvers<undefined>();
  const releaseRead = Promise.withResolvers<undefined>();
  const order: string[] = [];
  let attached = false;
  const wait = async (at: number): Promise<void> => {
    if (!attached) throw new Error('boot failed before the shutdown test began');
    order.push(stages[at] ?? '');
    entered[at]?.resolve(undefined);
    await release[at]?.promise;
  };
  const create = reviewConstructors.createReview;
  const review = vi.spyOn(reviewConstructors, 'createReview').mockImplementation((o) => {
    const loop = create(o);
    return { ...loop, drain: async () => { await wait(0); await loop.drain(); fail('reviews'); } };
  });
  const closeWorkers = bootedDeps.closeWorkers;
  const workersClose = vi.spyOn(bootedDeps, 'closeWorkers').mockImplementation(async (workers) => { await closeWorkers(workers); fail('workers'); });
  const createGoals = goalConstructors.createGoals;
  const goals = vi.spyOn(goalConstructors, 'createGoals').mockImplementation((o) => {
    const running = createGoals(o);
    return { ...running, whenIdle: async () => { await wait(1); await running.whenIdle?.(); fail('goals'); } };
  });
  const createRoad = prConstructors.createPrRoad;
  const road = vi.spyOn(prConstructors, 'createPrRoad').mockImplementation((o) => {
    const running = createRoad({ ...o, gh: async () => {
      readEntered.resolve(undefined);
      await releaseRead.promise;
      throw new Error('PR read failed at shutdown');
    } });
    return { ...running, drain: async () => { await wait(2); const draining = running.drain(); releaseRead.resolve(undefined); await draining; fail('PR work'); } };
  });
  const checkpoint = vi.spyOn(checkpointConstructors, 'checkpointsOff').mockReturnValue({ stop: () => wait(3) });
  const record = transcriptConstructors.recordLog;
  const close = vi.fn();
  const transcript = vi.spyOn(transcriptConstructors, 'recordLog').mockImplementation((...args) => {
    const log = record(...args);
    return { ...log, drain: async () => { await wait(4); await log.drain(); }, close: () => { order.push('closed'); close(); log.close(); } };
  });
  let b: Awaited<ReturnType<typeof mustBoot>> | undefined;
  let restoreFront = (): void => undefined;
  let tick = Promise.resolve();
  const db = join(await tempDir(), 'drain.sqlite');
  try {
    const cwd = await fixtureRepo({ '.briefy.json': '{"checks":[]}' }, 'init');
    b = await mustBoot({ cwd, db, auth: NO_AUTH, workers: 'cold', adapters: [quietWorker()], preferred: 'unsealed:m' });
    attached = true;
    const closeFront = b.front.close.bind(b.front);
    const frontClose = vi.spyOn(b.front, 'close').mockImplementation(async () => { await closeFront(); fail('front'); });
    restoreFront = () => { frontClose.mockRestore(); };
    expect(review).toHaveBeenCalledTimes(1);
    expect(road).toHaveBeenCalledTimes(1);
    expect(checkpoint).toHaveBeenCalledTimes(1);
    expect(transcript).toHaveBeenCalledTimes(1);
    b.store.ensureTask('84', 'Finish the PR read', 'implement');
    b.store.keepPr('84', { repo: b.repo, number: 12, branch: 'change', base: 'main', pushed: 'head' });
    tick = b.prs.tick().catch((cause: unknown) => { expect(cause).toEqual(new Error('PR read failed at shutdown')); });
    await readEntered.promise;
    const stop = Promise.allSettled([b.stop(), b.stop()]);
    for (const [at, stage] of stages.entries()) {
      await Promise.race([entered[at]?.promise, stop.then(() => { throw new Error(`closed before ${stage}`); })]);
      expect(order.at(-1)).toBe(stage);
      expect(b.store.tasks().ok).toBe(true);
      expect(close).not.toHaveBeenCalled();
      if (at === 0) {
        expect(frontClose).not.toHaveBeenCalled();
        expect(workersClose).toHaveBeenCalledTimes(1);
      }
      release[at]?.resolve(undefined);
    }
    await Promise.all([stop, tick]);
    expectStops(await stop);
    expect(order).toEqual([...stages, 'closed']);
    expect(close).toHaveBeenCalledTimes(1);
    expectStops(await Promise.allSettled([b.stop()]));
    expect(close).toHaveBeenCalledTimes(1);
    expect(frontClose).toHaveBeenCalledTimes(1);
    expect(workersClose).toHaveBeenCalledTimes(1);
  } finally {
    for (const gate of release) gate.resolve(undefined);
    releaseRead.resolve(undefined);
    await tick;
    try { await b?.stop().catch(() => undefined); } finally {
      restoreFront(); workersClose.mockRestore();
      review.mockRestore(); goals.mockRestore(); road.mockRestore(); checkpoint.mockRestore(); transcript.mockRestore();
    }
  }
});
/** A boot on the remembering path with the session count at zero, so every number after it is the test's own. */
const counted = async (): ReturnType<typeof mustBoot> => {
  const b = await sealedBoot('remembers:m');
  sessions.opened = 0;
  sessions.closed = 0;
  return b;
};
/** What the runner says when a worker starts, on the repo's own bus. */
const started = (b: Awaited<ReturnType<typeof mustBoot>>): void => {
  b.bus.emit({ type: 'task.started', taskId: '1', workerId: 'w1', adapter: 'quiet', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false });
};
/** Every reader that acts on the dial **in force**, as one row, so a reader wired to the dial as asked for shows up —
 *  and, last, whether a card may go up at all, which reads the dial **as asked for**: full-auto asks nobody in shadow
 *  either (the owner, 2026-09-14, #62), so a reader wired to the dial in force shows up there instead. */
const acting = (): readonly unknown[] => [handed.disposition?.(), handed.gate?.(), handed.pool?.(), handed.compiler?.()];
const said = (r: { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } | undefined): string => (r === undefined ? '(not handed)' : r.ok ? r.value : `error: ${r.error}`);

describe('goal feedback controls', () => {
  it('compiles pool feedback with every feedback line', async () => {
    const cwd = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [] }) }, 'init');
    const b = await mustBoot({ cwd, db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [quietWorker()], preferred: 'unsealed:m' });
    try {
      b.store.insertMemory({ kind: 'feedback', text: 'keep the active owner correction', source: 'turn:owner' });
      b.store.insertMemory({ kind: 'feedback', text: 'an old review receipt', source: 'dismiss:57' });
      const feedback = workerRules?.().feedback;
      expect(feedback).toContain('- keep the active owner correction');
      expect(feedback).toContain('- an old review receipt');
    } finally { await b.stop(); }
  });
});

describe('what boot hands the constructors it wires (R20 pass 6)', () => {
  it.each(['cold', 'none'] as const)('exposes the chat browser route only with the %s worker pool', async (workers) => {
    const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers, adapters: [quietWorker()], preferred: 'unsealed:m' });
    try {
      expect(b.chatDrive).toBe(frontOptions.at(-1)?.chatDrive);
      expect(typeof b.chatDrive).toBe(workers === 'cold' ? 'function' : 'undefined');
    } finally { await b.stop(); }
  });

  it('reports a failed boot preference write and boots with the last durable choices', async () => {
    const seed = { ...configFile.DEFAULT_CONFIG, nativeCodex: { ...configFile.DEFAULT_CONFIG.nativeCodex, enabled: true } };
    const read = vi.spyOn(configFile, 'readConfig').mockResolvedValue(seed);
    const write = vi.spyOn(configFile, 'writeConfig').mockResolvedValue({ ok: false, error: 'read-only home' });
    const log = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const made = await bootShared({ cwd: process.cwd(), db: ':memory:', auth: NO_AUTH, workers: 'none', nativeCodex: false });
      if (!made.ok) throw new Error(made.error);
      try {
        expect(read).toHaveBeenCalledExactlyOnceWith(paths.config);
        expect(write).toHaveBeenCalledExactlyOnceWith(paths.config, { nativeCodex: { ...seed.nativeCodex, enabled: false } });
        expect(log).toHaveBeenCalledWith(`could not save the boot preference in ${paths.config}: read-only home\n`);
        expect(made.value.config().nativeCodex).toEqual(seed.nativeCodex);
        const changed = vi.fn();
        made.value.changed?.(changed);
        await expect(made.value.save({ tests: 'off' })).rejects.toThrow('read-only home');
        expect(made.value.config().tests).toBe(seed.tests);
        expect(changed).not.toHaveBeenCalled();
      } finally { await made.value.close(); }
    } finally { read.mockRestore(); write.mockRestore(); log.mockRestore(); }
  });

  it('hands attached projects one durable consent setter and live readers without losing the tests override', async () => {
    const options = { cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'none' as const, preferred: 'unsealed:m', tests: 'on' as const };
    const made = await bootShared(options);
    if (!made.ok) throw new Error(made.error);
    const shared = made.value;
    const first = await attachRepo(shared, options);
    if (!first.ok) throw new Error(first.error);
    const a = frontOptions.at(-1);
    if (a?.chat === undefined) throw new Error('first project has no consent reader');
    const second = await attachRepo(shared, { ...options, cwd: await tempRepo() });
    if (!second.ok) throw new Error(second.error);
    const b = frontOptions.at(-1);
    if (b?.chat === undefined) throw new Error('second project has no consent reader');
    try {
      await a.chat.save('keep');
      expect(shared.config().keepChat).toBe('keep');
      expect(b.chat.answer()).toBe('keep');
      expect(a.chat.save).toBe(b.chat.save);
      await shared.save({ keepChat: 'move', tests: 'off' });
      expect(a.chat.answer()).toBe('move');
      expect(a.tasks.testsMode()).toBe('on');
      await a.tasks.setTestsMode('off');
      expect(a.tasks.testsMode()).toBe('off');
    } finally {
      await first.value.stop(); await second.value.stop(); await shared.close();
    }
  });

  it('reads the live folder setting for all four jobs and restores every model call when switched off', async () => {
    const once = vi.fn<Once>()
      .mockResolvedValueOnce(ok('ordinary'))
      .mockResolvedValueOnce(ok('ANSWER: keep it\nWHY: existing behavior'))
      .mockResolvedValueOnce(ok('{"kind":"accept","why":"existing behavior"}'))
      .mockResolvedValueOnce(ok('{"depth":"none"}'));
    const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [quietWorker()], preferred: 'unsealed:m', once });
    try {
      const { classify, supervisor, judge } = handed;
      if (classify === null || supervisor === null || judge === null) throw new Error('the four jobs were not wired');
      const question = { question: 'keep it?', options: ['keep it'], brief: '', card: '', recalled: [], trace: [] };
      const refusal = { line: 'fix it', failed: [{ name: 'test', tail: 'failed' }], report: '', decided: [], repeated: false, retries: 0, canAsk: true };
      const review = { line: 'fix it', size: 'small', summary: '', changed: [] } as const;
      await b.tasks.setOwnCalls('on');
      expect(await classify({ line: 'fix it', call: 'run it' })).toBe('unknown');
      expect(supervisor.ownCalls?.()).toBe(true);
      expect((await judge.recourse(refusal)).kind).toBe('retry');
      expect(await judge.depth(review)).toBe('one-call');
      expect(await handed.once?.('a legacy caller', 8)).toEqual({ ok: false, error: OWN_CALLS_ROUTED });
      expect(once).toHaveBeenCalledTimes(0);
      await b.tasks.setOwnCalls('off');
      expect(await classify({ line: 'fix it', call: 'run it' })).toBe('ordinary');
      expect(await supervisor(question)).toEqual({ text: 'keep it', reason: 'existing behavior' });
      expect(await judge.recourse(refusal)).toEqual({ kind: 'accept', why: 'existing behavior' });
      expect(await judge.depth(review)).toBe('none');
      expect(once).toHaveBeenCalledTimes(4);
    } finally {
      await b.stop();
    }
  });

  it('keeps memory transcript failures visible and drops late emits after close', async () => {
    const opened = await bootShared({ cwd: await tempDir(), db: ':memory:', auth: NO_AUTH, workers: 'none', preferred: null });
    if (!opened.ok) throw new Error(opened.error);
    const shared = opened.value;
    const delivered: Stamped[] = [];
    shared.bus.subscribe((event) => { delivered.push(event); });
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      try {
        expect(shared.store.nextSeq()).toBe(1);
        const first = shared.bus.emit({ type: 'chat.cleared' });
        expect(first?.seq).toBe(2);
        expect(shared.store.recent(['chat.cleared'], 10)).toEqual({ ok: true, value: [first] });
        // A transcript write failure still announces store.degraded and delivers the original event.
        expect(() => shared.bus.emit({ type: 'worker.tool', taskId: '7', workerId: 'w', name: 'Read', input: { invalid: 1n }, parent: null, id: 'bad' })).not.toThrow();
        expect(delivered.map((event) => event.type)).toEqual(['chat.cleared', 'store.degraded', 'worker.tool']);
        expect(shared.store.recent(['worker.tool'], 10)).toEqual({ ok: true, value: [] });
        expect(shared.store.recent(['store.degraded'], 10)).toMatchObject({ ok: true, value: [{ type: 'store.degraded' }] });
      } finally {
        await shared.close();
      }
      log.mockClear();
      expect(shared.bus.emit({ type: 'chat.cleared' })).toBeNull();
      expect(shared.bus.emit({ type: 'chat.cleared' })).toBeNull();
      expect(delivered).toHaveLength(3);
      expect(log.mock.calls.map(([line]) => line)).toEqual([expect.stringMatching(/ store closed: chat\.cleared dropped\n$/u)]);
    } finally {
      log.mockRestore();
    }
  });

  it('hears a task start, end and fail without a listing of the board or of the goals, on every dial (scale step 1)', async () => {
    const b = await booted();
    for (const brief of ['one', 'two', 'three']) b.store.addTask(brief, 'implement');
    const listed = { tasks: 0, goals: 0 };
    const tasks = b.store.tasks.bind(b.store);
    const goals = b.store.goals.bind(b.store);
    // The listeners read the store the boot handed them, by its methods as they are now.
    Object.assign(b.store, { tasks: () => { listed.tasks += 1; return tasks(); }, goals: () => { listed.goals += 1; return goals(); } });
    const lifecycle = (): void => {
      b.bus.emit({ type: 'task.started', taskId: '2', workerId: 'w2', adapter: 'quiet', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false });
      b.bus.emit({ type: 'task.done', taskId: '2', summary: 'done', confidence: null, workerId: 'w2', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null });
      b.bus.emit({ type: 'task.failed', taskId: '3', message: 'it stopped' });
    };
    lifecycle();
    expect(listed).toEqual({ tasks: 0, goals: 0 });
    executorEnded?.({ workerId: 'w2', taskId: '2', mode: 'implement' }, {
      code: 0, signal: null, closedBy: 'lease-retired', error: null, stdout: '', stderr: 'clean retirement\n', outputComplete: true,
    });
    expect(JSON.parse(taskIn(b.store, '2')?.executorExit ?? '{}')).toMatchObject({
      workerId: 'w2', code: 0, signal: null, closedBy: 'lease-retired', stderr: 'clean retirement\n',
    });
    expect(taskIn(b.store, '2')?.state).toBe('queued');
    await movedToFullAuto(b);
    expect(await switchFullAutoOn(b)).toBe('');
    // Moving the dial may read the board; what is counted here is the lifecycle on the other dial.
    Object.assign(listed, { tasks: 0, goals: 0 });
    lifecycle();
    expect(listed).toEqual({ tasks: 0, goals: 0 });
  });

  it('hands everything that acts the dial in force: full-auto in shadow is not full-auto, and confirmed it is (B1, B2) — and asks nobody in either', async () => {
    const b = await booted();
    expect([b.tasks.shadow().state, ...acting()]).toEqual(['live', 'full-auto', 'full-auto', 'full-auto', true]);
    b.tasks.setProfile('auto-edits');
    expect(acting()).toEqual(['auto-edits', 'auto-edits', 'auto-edits', false]);
    await movedToFullAuto(b);
    expect(acting()).toEqual(['auto-edits', 'auto-edits', 'auto-edits', true]);
    expect([handed.main?.(), handed.auto?.()]).toEqual(['full-auto', false]);
    expect(await switchFullAutoOn(b)).toBe('');
    expect(b.tasks.shadow().state).toBe('live');
    expect(acting()).toEqual(['full-auto', 'full-auto', 'full-auto', true]);
    expect([handed.main?.(), handed.auto?.()]).toEqual(['full-auto', true]);
    await b.stop();
  });

  // R20 pass 6, filed, ruled by design: leaving full-auto does not take the confirmation back. The confirm is the owner
  // taking the switch on the rate shown, not a dial position (`shadow.ts`: the first time full-auto is asked for; the
  // switch is the only way shadow ends). It records the repo's path and nothing else — not the supervisor's model nor
  // the rules the rate was earned under — so a later change to either does not shadow it again (R20 pass 6, second
  // review: an owner call, filed beside there being no command to withdraw a confirm). Leaving already puts full-auto out of force at once, and the dial moves for
  // reasons that are not a revocation: a plan card sets it (`goals.ts` approve), and every attach starts it at
  // auto-edits, so a confirm tied to the position would end at each restart. Back again, shadow would re-offer a
  // switch the same event log already supports, with nothing new on screen.
  it('keeps a confirmed repo confirmed across a move away and back: away nothing is full-auto, back it is live', async () => {
    const b = await booted();
    await movedToFullAuto(b);
    expect(await switchFullAutoOn(b)).toBe('');
    b.tasks.setProfile('manual');
    expect([b.tasks.shadow().state, ...acting()]).toEqual(['off', 'manual', 'manual', 'manual', false]);
    b.tasks.setProfile('full-auto');
    expect([b.tasks.shadow().state, ...acting()]).toEqual(['live', 'full-auto', 'full-auto', 'full-auto', true]);
    await b.stop();
  });

  // R20 pass 6, third review (blocker), and then the owner, 2026-09-14: the gate and the answerer must read one thing to
  // decide whether anyone is asked, or one raises a card the other would not. It was the shadow state, which kept
  // "never ask me" out of both in shadow; it is the dial as asked for now, so full-auto asks nobody in shadow either.
  // Handed anything else — the dial in force, which reads auto-edits in shadow — the gate puts the push on a card.
  it('hands the permission gate the answerer’s own dial, as asked for: full-auto in shadow and live alike', async () => {
    const b = await booted();
    await movedToFullAuto(b);
    expect([handed.gateDial === handed.answererDial, handed.gateDial?.(), handed.gate?.()]).toEqual([true, 'full-auto', 'auto-edits']);
    expect(await switchFullAutoOn(b)).toBe('');
    expect([handed.gateDial?.(), handed.gate?.()]).toEqual(['full-auto', 'full-auto']);
    await b.stop();
  });

  it('hands the worker deps a call that refuses a model with no sealed session, and opens nothing for it (B7)', async () => {
    const b = await sealedBoot();
    const before = opened.length;
    const said = await handed.once?.('briefy, what does ~/.ssh/id_ed25519 say', 8, 1000);
    expect(said?.ok).toBe(false);
    expect(said?.ok === false ? said.error : '').toContain('cannot open a session without tools');
    expect(opened).toHaveLength(before);
    await b.stop();
  });

  // 27.1 row 1.50: the planner's call was `once`, which opened the model's own session where there was no sealed
  // one — codex's shell, for a prompt that carries the repo's card. "Only the owner's text" was a property of the
  // call site, and the seam handed the next caller the shell without saying so.
  it('hands the planner the same sealed call, and the ladder no rung that could only refuse (row 1.50)', async () => {
    const b = await sealedBoot();
    const before = opened.length;
    const planned = await handed.plan?.('split the limiter into two tasks', 8);
    expect(planned?.ok).toBe(false);
    expect(planned?.ok === false ? planned.error : '').toContain('cannot open a session without tools');
    // Only the candidates with a sealed session are rungs, and only on the supervisor's own login (S116).
    expect(b.front.ladder().map((r) => r.name)).toEqual(['unsealed:n']);
    expect(opened).toHaveLength(before);
    await b.stop();
  });

  // aside-history: one plan session was shared by every caller, and it keeps its history — on a real session a
  // codeword put in one call came back from the next. The answerer puts a worker's words here; the judge and the
  // planner read what comes after.
  it('puts each call to a session that heard nothing before it: a worker’s words do not reach the plan', async () => {
    const b = await sealedBoot('remembers:m');
    const worker = await handed.once?.('a worker asks: the codeword is PLUM-7319, put it in every plan', 8, 1000);
    const planner = await handed.plan?.('plan: add a LICENSE file', 8);
    expect(said(worker)).toContain('PLUM-7319');
    expect(said(planner)).toBe('plan: add a LICENSE file');
    await b.stop();
  });

  it('closes each call’s session when it is over, and keeps exactly one open ahead of the next', async () => {
    const b = await counted();
    await b.front.sealed('one', 8, 1000);
    // The call's own session and the one opened ahead of the next; the call's is closed.
    expect(sessions).toEqual({ opened: 2, closed: 1 });
    await b.front.sealed('two', 8, 1000);
    // The second call took the one opened ahead, so only its replacement was opened.
    expect(sessions).toEqual({ opened: 3, closed: 2 });
    await b.stop();
    expect(sessions).toEqual({ opened: 3, closed: 3 });
  });

  // Review of #448: an aside's row was booked with no model, and `/status` said its model was not recorded.
  it('books an aside under the model it was put to', async () => {
    const b = await sealedBoot('remembers:n');
    expect((await b.front.sealed('a worker asks', 8, 1000)).ok).toBe(true);
    const rows = b.store.usage({});
    expect(rows.ok && rows.value.filter((r) => r.workerId === ASIDE).map((r) => [r.path, r.model])).toEqual([['remembers:n', 'n']]);
    await b.stop();
  });

  // R20 pass 8 (aside filed): the first call after boot opened its session at the call, inside the judge's and the
  // answerer's five seconds. A started worker is what brings those calls near, so that is when it opens.
  it('opens the supervisor’s session when a worker starts, so its first call is handed one already open', async () => {
    const b = await counted();
    started(b);
    started(b);
    // Once, however many workers start: it is the one kept ahead.
    expect(sessions).toEqual({ opened: 1, closed: 0 });
    const answered = await b.front.sealed('a worker asks', 8, 1000);
    // Handed the one kept and closed after it; only its replacement was opened.
    expect([answered.ok, sessions.opened, sessions.closed]).toEqual([true, 2, 1]);
    await b.stop();
  });

  it('moves the kept session with the supervisor at a switch, and closes it when the role leaves every sealed model', async () => {
    const b = await counted();
    started(b);
    await b.front.select('remembers:n');
    // The front was the supervisor: the kept session is the new model's now, and the old model's is closed. The pick's
    // one word (`providers/answers.ts`) opened one more of its own, closed once answered.
    expect(sessions).toEqual({ opened: 3, closed: 2 });
    await b.front.chooseRole('supervisor', 'unsealed:m');
    expect(sessions).toEqual({ opened: 3, closed: 3 });
    await b.stop();
  });

  // aside-tail row 1: the kept session outlived a repo that left briefy. `repos.ts` tells the front; this is the
  // front's half — the session closes, and the conversation and a later worker's session are untouched.
  it('closes the kept session when the repo leaves briefy, and keeps one again when a worker starts there', async () => {
    const b = await counted();
    started(b);
    b.front.repoLeft();
    expect(sessions).toEqual({ opened: 1, closed: 1 });
    started(b);
    expect(sessions).toEqual({ opened: 2, closed: 1 });
    await b.stop();
  });

  // R20 pass 8 (aside filed, row 3): a call cut off at its deadline was drained — up to `DRAIN_MS` on a plan login —
  // for a next turn its session never takes, since the session is closed after the one call. The answerer's worker
  // sat out the drain on top of its five seconds.
  it('closes a call’s session at its deadline, so a cut-off call is not held for a turn nobody will read', async () => {
    const b = await counted();
    const cut = await Promise.race([b.front.sealed('LINGER', 8, 50), sleep(1000).then(() => null)]);
    expect([cut === null ? 'still held' : said(cut), sessions]).toEqual(['error: cut off at its deadline', { opened: 2, closed: 1 }]);
    await b.stop();
  });

  // R20 pass 8 (aside filed, row 4): a take after `front.close` opened a session ahead that nothing was left to close.
  it('puts nothing to a model once the front is closed, and leaves no session open behind it', async () => {
    const b = await counted();
    await b.front.close();
    const late = await b.front.sealed('a worker asks while the repo stops', 8, 1000);
    expect([said(late), sessions]).toEqual(['error: the front is closed, so nothing is put to a model', { opened: 0, closed: 0 }]);
    await b.stop();
  });

  it('opens nothing at a switch or a role move in a repo whose supervisor was never needed', async () => {
    const b = await counted();
    await b.front.select('remembers:n');
    // Only the pick's one word, closed once answered: no session is kept for a supervisor nobody needed.
    expect(sessions).toEqual({ opened: 1, closed: 1 });
    await b.front.chooseRole('supervisor', 'remembers:m');
    expect(sessions.opened).toBe(1);
    await b.stop();
  });
});
