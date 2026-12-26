// What `boot.ts` hands a constructor, read at the constructor (R20 pass 6). The constructor was right and tested and
// the boot line feeding it was wrong: the disposition was handed the dial *as asked for*, so a repo still in shadow
// merged on its own (B1). A test of the constructor cannot see that. These capture what the boot passed and ask it
// directly.
import { describe, expect, it, vi } from 'vitest';
import { openLaunch } from '../tools/session-launch.js';
import { mustBoot, NO_AUTH, switchFullAutoOn } from '../evals/scripted.js';
import { openableWorker, quietWorker } from '../evals/kit.js';
import type { Stamped } from '../core/events.js';
import { offlineCandidate } from '../providers/offline.js';
import { commitFiles, fixtureRepo, tempDir, tempRepo } from '../workers/fixture.js';
import type { Result } from '../core/result.js';
import { attachRepo, bootShared } from './boot.js';
import { handlersFor } from './handlers.js';
import type { FrontOptions } from './front.js';
import type { TaskRunnerOptions } from './legs.js';
import * as bootedDeps from './booted.js';
import * as goalConstructors from './goals.js';
import type { Profile } from './modes.js';
import { turnText } from './fixture.js';
import { workerFaces } from '../providers/index.js';
import type { PoolOptions } from '../workers/pool.js';
import { taskIn } from '../memory/store.js';
import { openedAt } from '../memory/fixture.js';
import { forOwner } from '../memory/curator.js';
import { keptHere } from '../memory/store-repo.js';
import { DECLARATION } from './checks.js';
import { err } from '../core/result.js';
import { ASKS_FIRST } from '../core/profile.js';
import * as jailBackend from '../workers/jail-backend.js';
import * as configFile from '../core/config.js';
import { paths } from '../core/paths.js';
import { holdSettings, settingIn } from '../core/setting.js';
import type { OfferDeps } from './offer-init.js';
import * as reviewConstructors from './review.js';
import * as transcriptConstructors from './keep-log.js';
import * as checkpointConstructors from './checkpoints.js';
import * as prConstructors from './pr-auto.js';
import type * as gates from './permissions.js';
import { join } from 'node:path';

vi.mock('../core/paths.js', async (real) => (await import('../core/paths-fixture.js')).ownConfig(real));

type Dial = (() => Profile) | null;
type Handed = { disposition: Dial; auto: (() => boolean) | null; gate: Dial; gateDial: Dial; answererDial: Dial; pool: Dial };
const handed: Handed = { disposition: null, auto: null, gate: null, gateDial: null, answererDial: null, pool: null };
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
let poolTraced: PoolOptions['traced'], poolOpen: PoolOptions['open'];
let dialledHere: (() => boolean) | undefined;
let poolContext: PoolOptions['context'];
let commandsUnasked: TaskRunnerOptions['commandsUnasked'];
let unfenced: Parameters<typeof gates.permissionGate>[0]['unfenced'];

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

/** What boot does to carry the settings of the folder a line was typed in to the project made for it. */
let carries: OfferDeps['carry'];
vi.mock('./offer-init.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./offer-init.js')>();
  return { ...actual, createOffer: (d: OfferDeps) => {
    carries = d.carry;
    return actual.createOffer(d);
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
      unfenced = deps.unfenced;
      dialledHere = deps.dialledHere;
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
      poolTraced = o.traced;
      poolContext = o.context;
      poolOpen = o.open;
      return actual.createPool(o);
    },
  };
});

vi.mock('./tasks.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tasks.js')>();
  return { ...actual, createTaskRunner: (o: Parameters<typeof actual.createTaskRunner>[0]) => {
    commandsUnasked = o.commandsUnasked;
    return actual.createTaskRunner(o);
  } };
});

/** The offline model — it answers every call, and spawns nothing — as the one chat a boot can pick. */
vi.mock('../providers/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../providers/index.js')>();
  return { ...actual, candidates: (): ReturnType<typeof actual.candidates> => [{ ...offlineCandidate(), id: 'unsealed:m', model: 'm', sealed: null }] };
});

const booted = async (adapter = openableWorker()): ReturnType<typeof mustBoot> => mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [adapter], preferred: 'unsealed:m' });
/** The tasks a line files, typed at this terminal or sent by a program. */
const filedOn = async (b: Awaited<ReturnType<typeof mustBoot>>, line: string, sender: 'typed' | 'program'): Promise<readonly string[]> => {
  const ran = await b.front.run(line, { as: 'task', sender, ...(sender === 'typed' ? { here: true } : { from: 'a program' }) });
  return ran.ok ? ran.value.filed : [ran.error];
};
/** A boot of a repo whose setting opens the user's own work, for as long as `then` runs on it. */
const whereOpen = async (then: (b: Awaited<ReturnType<typeof mustBoot>>) => unknown): Promise<void> => {
  vi.stubEnv('BRIEFY_JAIL', '');
  const b = await booted();
  try {
    holdSettings({ [b.repo]: { ownWork: 'open' } });
    await then(b);
  } finally { await b.stop(); holdSettings({}); vi.unstubAllEnvs(); }
};

const TEAM_RULE = 'never push to main';
const teamFile = (ask: readonly string[]): Record<string, string> => ({ [DECLARATION]: JSON.stringify({ checks: [], ask }) });
/** The rules open work is told and every rule, each with its reason, at a boot on that store; `then` runs on it first. */
const rulesAt = async (at: { readonly cwd: string; readonly db: string }, then: (b: Awaited<ReturnType<typeof mustBoot>>) => void = () => undefined): Promise<readonly unknown[]> => {
  const b = await mustBoot({ ...at, auth: NO_AUTH, workers: 'cold', adapters: [quietWorker()], preferred: 'unsealed:m' });
  try {
    then(b);
    return [keptHere(b.store, b.repo), b.store].map((from) => { const rows = from.byKind('rule', b.repo); return rows.ok ? rows.value.map((m) => [m.text, m.why]) : []; });
  } finally { await b.stop(); }
};
it('tells open work a rule the team’s file holds, whoever kept it first, and once its line leaves the file leaves it to them', async () => {
  const at = { cwd: await fixtureRepo(teamFile([TEAM_RULE]), 'the team’s rule'), db: join(await tempDir(), 'briefy.sqlite') }, store = openedAt(at.db);
  expect(store.insertMemory({ text: TEAM_RULE, kind: 'rule', source: 'turn:t1', why: 'WORDS OF ANOTHER' }).ok).toBe(true);
  store.close();
  expect(await rulesAt(at)).toEqual([[[TEAM_RULE, '']], [[TEAM_RULE, 'WORDS OF ANOTHER']]]);
  await commitFiles(at.cwd, teamFile([]), 'the rule goes');
  expect(await rulesAt(at)).toEqual([[], [[TEAM_RULE, 'WORDS OF ANOTHER']]]);
});
it('leaves the person a rule the team’s file held first and they then said too, once its line leaves the file', async () => {
  const at = { cwd: await fixtureRepo(teamFile([TEAM_RULE, 'never force']), 'the team’s rules'), db: join(await tempDir(), 'briefy.sqlite') };
  await rulesAt(at, (b) => { forOwner(b.curator, b.store).propose({ text: TEAM_RULE, kind: 'rule', source: 'turn:t1', why: 'ours', theirs: true }); });
  await commitFiles(at.cwd, teamFile([]), 'both go');
  expect(await rulesAt(at)).toEqual([[[TEAM_RULE, 'ours']], [[TEAM_RULE, 'ours']]]);
});

/** A repo whose owner moved the dial off the default and back to full-auto: full-auto in shadow until the card, as a
 *  folder nobody dialled is not (`switchedOn`). Waits for the moved dial to be saved, since the state reads it. */
const movedToFullAuto = async (b: Awaited<ReturnType<typeof mustBoot>>): Promise<void> => {
  b.tasks.setProfile('auto-edits');
  b.tasks.setProfile('full-auto');
  await vi.waitFor(() => { expect(b.tasks.shadow().state).toBe('shadow'); });
};

const valueOf = <T>(read: Result<T, string>): T => { if (!read.ok) throw new Error(read.error); return read.value; };
it('holds the dial as set at this machine until another client moves it, back to the same position included, and across a restart', async () => {
  const options = { cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold' as const, adapters: [quietWorker()], preferred: 'unsealed:m' };
  const shared = valueOf(await bootShared(options)), attached = async (): ReturnType<typeof mustBoot> => valueOf(await attachRepo(shared, options));
  const restarted = async (b: Awaited<ReturnType<typeof mustBoot>>): ReturnType<typeof mustBoot> => { await shared.save({}); await b.stop(); return attached(); };
  try {
    let b = await attached();
    const set = async (profile: Profile, who: 'here' | 'window' | 'program'): Promise<boolean | undefined> => { await handlersFor(b).handlers.get('profile.set')?.({ profile }, undefined, () => Promise.resolve(who)); return b.tasks.dialledHere(); };
    // The position a folder starts on was set by nobody, and stands.
    expect(b.tasks.dialledHere()).toBe(true);
    const stands = (): readonly unknown[] => [b.tasks.profile(), b.tasks.dialledHere(), b.tasks.shadow().state, b.tasks.shadow().elsewhere];
    const heard: unknown[] = [];
    b.bus.subscribe((e) => { if (e.type === 'shadow.changed') heard.push(e.elsewhere); });
    expect([await set('full-auto', 'here'), await set('full-auto', 'program')]).toEqual([true, true]);
    // Confirmed, not moved: full-auto stays switched on, and there is nothing new to hear.
    await shared.save({});
    expect([stands(), heard]).toEqual([['full-auto', true, 'live', undefined], []]);
    b = await restarted(b);
    expect(stands()).toEqual(['full-auto', true, 'live', undefined]);
    expect([await set('manual', 'program'), await set('full-auto', 'window')]).toEqual([false, false]);
    b = await restarted(b);
    expect([b.tasks.profile(), b.tasks.dialledHere()]).toEqual(['full-auto', false]);
    // A line typed at this terminal sets it; one sent there by a program only moves it.
    await b.front.run('/mode manual', { sender: 'typed', here: true });
    expect([b.tasks.dialledHere(), dialledHere?.()]).toEqual([true, true]);
    await b.front.run('/mode auto-edits', { sender: 'program', from: 'a program' });
    expect([b.tasks.profile(), b.tasks.dialledHere(), dialledHere?.()]).toEqual(['auto-edits', false, false]);
    // Moved away and back while the connection is checked: the position stands, and it is not the one set here.
    const checked = Promise.withResolvers<'here'>(), setting = handlersFor(b).handlers.get('profile.set')?.({ profile: 'manual' }, undefined, () => checked.promise);
    await set('plan', 'program');
    await set('manual', 'program');
    checked.resolve('here');
    await setting;
    expect([b.tasks.profile(), b.tasks.dialledHere()]).toEqual(['manual', false]);
    // Full-auto set here and not switched on is what the user confirmed; switched on from elsewhere, it is not.
    const confirm = (who: 'here' | 'program'): Promise<unknown> => Promise.resolve(handlersFor(b).handlers.get('profile.confirm')?.({}, undefined, () => Promise.resolve(who)));
    await set('full-auto', 'here');
    await shared.save({});
    expect(stands()).toEqual(['full-auto', true, 'shadow', undefined]);
    await confirm('program');
    expect(stands()).toEqual(['full-auto', false, 'live', true]);
    b = await restarted(b);
    expect(stands()).toEqual(['full-auto', false, 'live', true]);
    await b.stop();
  } finally { await shared.close(); }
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
    expect(said).toContain(`tasks run on: ${name}, but this folder is not a git repo yet — your first task makes it one`);
    expect(said).not.toContain('nothing ready here');
    // The overview says it in its few words (walk 3): what is needed, and that the first task offers it.
    expect(turnText(await b.front.run('/status')).split('\n')[1]).toMatch(/^Chat: .+ · Tasks: not a git repo yet — your first task makes it one$/u);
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
/** Every reader that acts on the dial **in force**, as one row, so a reader wired to the dial as asked for shows up. */
const acting = (): readonly unknown[] => [handed.disposition?.(), handed.gate?.(), handed.pool?.()];

describe('goal feedback controls', () => {
  it('compiles pool feedback with every feedback line', async () => {
    const cwd = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [] }) }, 'init');
    const b = await mustBoot({ cwd, db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [quietWorker()], preferred: 'unsealed:m' });
    try {
      b.store.insertMemory({ kind: 'feedback', text: 'keep the active owner correction', source: 'turn:owner' });
      b.store.insertMemory({ kind: 'feedback', text: 'an old review receipt', source: 'dismiss:57' });
      const feedback = workerRules?.(null).feedback;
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

  it('keeps for a project made for a line the sandbox of the folder it came from, and its choices for a line typed at this machine', async () => {
    const shared = valueOf(await bootShared({ cwd: process.cwd(), db: ':memory:', auth: NO_AUTH, workers: 'none' }));
    const before = shared.config();
    try {
      await shared.save({ dials: { '/typed': 'plan' }, efforts: { '/typed': 'high' } });
      expect((await configFile.keepSetting('/typed', { ownWork: 'sandbox' })).ok).toBe(true);
      await carries?.('/typed', '/made', { own: true, atMachine: true });
      await carries?.('/typed', '/sent', { own: false, atMachine: false });
      const inFile = await configFile.readConfig(paths.config);
      expect([inFile, shared.config()].map((c) => [c.dials['/made'], c.efforts['/made']])).toEqual([['plan', 'high'], ['plan', 'high']]);
      expect([inFile.prefer['/made'], settingIn('ownWork', '/made')]).toEqual([{ ownWork: 'sandbox' }, { value: 'sandbox', here: true }]);
      expect([inFile.dials['/sent'], inFile.efforts['/sent'], inFile.prefer['/sent']]).toEqual([undefined, undefined, { ownWork: 'sandbox' }]);
    } finally {
      await shared.save({ dials: before.dials, efforts: before.efforts, prefer: {} });
      await shared.close();
      holdSettings({});
    }
  });

  it('reports a failed boot preference write and boots with the last durable choices', async () => {
    const seed = { ...configFile.DEFAULT_CONFIG, nativeCodex: { ...configFile.DEFAULT_CONFIG.nativeCodex, enabled: true } };
    // A home's first start reads the config once more, to move the old dialog's rules under the limit in force
    // (`memory/dialog-rules.ts`). This is a start after it.
    const first = await bootShared({ cwd: process.cwd(), db: ':memory:', auth: NO_AUTH, workers: 'none' });
    if (!first.ok) throw new Error(first.error);
    await first.value.close();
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
        await expect(made.value.save({ review: 'off' })).rejects.toThrow('read-only home');
        expect(made.value.config().review).toBe(seed.review);
        expect(changed).not.toHaveBeenCalled();
      } finally { await made.value.close(); }
    } finally { read.mockRestore(); write.mockRestore(); log.mockRestore(); }
  });

  it('hands attached projects one durable consent setter and live readers', async () => {
    const options = { cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'none' as const, preferred: 'unsealed:m' };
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
      await shared.save({ keepChat: 'move' });
      expect(a.chat.answer()).toBe('move');
    } finally {
      await first.value.stop(); await second.value.stop(); await shared.close();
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
    expect([b.tasks.shadow().state, ...acting()]).toEqual(['live', 'full-auto', 'full-auto', 'full-auto']);
    b.tasks.setProfile('auto-edits');
    expect(acting()).toEqual(['auto-edits', 'auto-edits', 'auto-edits']);
    await movedToFullAuto(b);
    expect(acting()).toEqual(['auto-edits', 'auto-edits', 'auto-edits']);
    expect(handed.auto?.()).toBe(false);
    expect(await switchFullAutoOn(b)).toBe('');
    expect(b.tasks.shadow().state).toBe('live');
    expect(acting()).toEqual(['full-auto', 'full-auto', 'full-auto']);
    expect(handed.auto?.()).toBe(true);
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
    expect([b.tasks.shadow().state, ...acting()]).toEqual(['off', 'manual', 'manual', 'manual']);
    b.tasks.setProfile('full-auto');
    expect([b.tasks.shadow().state, ...acting()]).toEqual(['live', 'full-auto', 'full-auto', 'full-auto']);
    await b.stop();
  });

  it('has the commands of a worker with a sandbox run unasked on every dial but manual, and of one with none on no dial', async () => {
    const b = await booted(), unasked = (): readonly unknown[] => [commandsUnasked?.({}), commandsUnasked?.({ open: true })];
    expect(unasked()).toEqual([true, false]);
    b.tasks.setProfile('manual');
    expect(unasked()).toEqual([false, false]);
    await b.stop();
  });

  it('has the pool write a worker of the user’s own work the rules they or the repo’s files say, and any other every one', async () => {
    await whereOpen((b) => {
      for (const [text, own] of [['deploy on fridays', { owner: true }], ['deploy by hand', {}]] as const) b.store.insertMemory({ text, kind: 'rule', source: 'turn:t1', repo: b.repo, ...own });
      const ids = [{ ranAsPerson: true } as const, {}].map((facts) => b.store.addTaskFrom({ kind: 'typed', ref: 't1', facts }, 'tidy the parser', 'implement')).map((id) => (id.ok ? id.value : ''));
      expect([...ids, null].map((id) => ['deploy on fridays', 'deploy by hand'].map((text) => workerRules?.(id).rules.includes(text)))).toEqual([[true, false], [true, true], [true, true]]);
    });
  });

  // R20 pass 6, third review (blocker), and then the owner, 2026-09-14: the gate and the answerer must read one thing to
  // decide whether anyone is asked, or one raises a card the other would not. It was the shadow state; it is the
  // dial as asked for now, so full-auto asks nobody in shadow either.
  // Handed anything else — the dial in force, which reads auto-edits in shadow — the gate puts the push on a card.
  it('hands the pool whose work a task is and what an open worker starts with, and the gate which workers no sandbox holds', async () => {
    const b = await booted(), filed = (facts: { readonly ranAsPerson?: true }): string => {
      const id = b.store.addTaskFrom({ kind: 'typed', ref: 't1', facts }, 'tidy the parser', 'implement');
      if (!id.ok) throw id.error;
      return id.value;
    };
    expect(poolOpen).toBe(openLaunch);
    const ref = { workerId: 'w1', taskId: '1', mode: 'implement' } as const;
    vi.stubEnv('BRIEFY_JAIL', '');
    try {
      holdSettings({ '': { ownWork: 'sandbox' } });
      const shut = filed({ ranAsPerson: true });
      holdSettings({ [b.repo]: { ownWork: 'open' } });
      expect([shut, filed({ ranAsPerson: true }), filed({}), 'unknown'].map((id) => poolTraced?.(id))).toEqual([false, true, false, false]);
      expect([unfenced?.(ref), unfenced?.({ ...ref, open: true })]).toEqual([false, true]);
      vi.stubEnv('BRIEFY_JAIL', 'off');
      expect(unfenced?.(ref)).toBe(true);
    } finally { holdSettings({}); vi.unstubAllEnvs(); await b.stop(); }
  });

  it('gives the user’s own work the context servers they added at this terminal alone, and a spare or other work every one', async () => {
    await whereOpen(async (b) => {
      vi.spyOn(b.tasks, 'start').mockReturnValue(undefined);
      for (const [name, how] of [['mine', { here: true }], ['other', { sender: 'program', from: 'a program' }]] as const) expect((await b.front.run(`/context add ${name} index-server`, how)).ok).toBe(true);
      const ids = [...(await filedOn(b, 'tidy the parser', 'typed')), ...(await filedOn(b, 'tidy the lexer', 'program')), null];
      expect(ids.map((id) => poolContext?.(id).map((s) => s.name))).toEqual([['mine'], ['mine', 'other'], ['mine', 'other']]);
    });
  });

  it('says as a task of the user’s own is filed that it may ask first where another client moved the dial, and not where nobody did or they set it here', async () => {
    await whereOpen(async (b) => {
      const start = vi.spyOn(b.tasks, 'start').mockReturnValue(undefined), told: string[] = [];
      b.bus.subscribe((e) => { if (e.type === 'task.alert' && e.detail === ASKS_FIRST) told.push(e.taskId); });
      await filedOn(b, 'tidy the reader', 'typed');
      b.tasks.setProfile('auto-edits');
      const own = await filedOn(b, 'tidy the parser', 'typed');
      await filedOn(b, 'tidy the lexer', 'program');
      await vi.waitFor(() => { expect(start).toHaveBeenCalledTimes(3); });
      b.tasks.setProfile('full-auto', { here: true });
      await filedOn(b, 'tidy the printer', 'typed');
      await vi.waitFor(() => { expect(start).toHaveBeenCalledTimes(4); });
      expect(told).toEqual(own);
    });
  });

  it('has a line typed here kept as able to open where the setting opens this repo and an adapter there may open as it is filed', async () => {
    vi.stubEnv('BRIEFY_JAIL', '');
    const able = await booted(), unable = await booted(quietWorker());
    try {
      for (const b of [able, unable]) vi.spyOn(b.tasks, 'start').mockReturnValue(undefined);
      let lines = 0;
      const typed = async (b: typeof able, sender: 'typed' | 'program'): Promise<readonly unknown[]> => {
        return (await filedOn(b, `tidy parser ${String(lines += 1)}`, sender)).map((id) => taskIn(b.store, id)?.origin?.facts?.mayOpen);
      };
      expect(await typed(able, 'typed')).toEqual([true]);
      holdSettings({ '': { ownWork: 'sandbox' } });
      expect(await typed(able, 'typed')).toEqual([undefined]);
      holdSettings({ [able.repo]: { ownWork: 'open' }, [unable.repo]: { ownWork: 'open' } });
      expect([await typed(able, 'typed'), await typed(able, 'program'), await typed(unable, 'typed')]).toEqual([[true], [undefined], [undefined]]);
      // What confines a worker was found at boot: a probe that would fail now is neither made nor heeded.
      const probed = vi.spyOn(jailBackend, 'detectJailBackend').mockReturnValue(err('no jail here'));
      expect([await typed(able, 'typed'), probed.mock.calls.length]).toEqual([[true], 0]);
      probed.mockRestore();
    } finally { holdSettings({}); vi.unstubAllEnvs(); await able.stop(); await unable.stop(); }
  });

  it('hands the permission gate the answerer’s own dial, as asked for: full-auto in shadow and live alike', async () => {
    const b = await booted();
    await movedToFullAuto(b);
    expect([handed.gateDial === handed.answererDial, handed.gateDial?.(), handed.gate?.()]).toEqual([true, 'full-auto', 'auto-edits']);
    expect(await switchFullAutoOn(b)).toBe('');
    expect([handed.gateDial?.(), handed.gate?.()]).toEqual(['full-auto', 'full-auto']);
    await b.stop();
  });
});
