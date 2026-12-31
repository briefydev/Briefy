// A worker starts open only where everything it takes holds: each input alone turned away from that is the sandbox.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capabilityNamed } from '../evals/kit.js';
import { seedStore } from '../memory/fixture.js';
import { ownWorkIn } from '../memory/store-goals.js';
import { holdSettings, settingPatchSchema } from '../core/setting.js';
import { createBus } from '../core/events.js';
import { forRepo } from '../memory/store-repo.js';
import type { Who } from '../core/hello.js';
import { asPersonFor, filedWhere, type Origin, type RanAs, type Speaker } from '../memory/work-origin.js';
import { err, ok, tryCatch } from '../core/result.js';
import type { WorkerAdapter } from './adapter.js';
import { claudeCodeAdapter, claudeCodeKeyAdapter } from './claude-code.js';
import type { Way, WorkerGitResult } from './worker-git.js';
import { roomOnlyAdapters } from './index.js';
import { tempDir } from './fixture.js';
import { launchWith, terminalWith } from './terminal-env-fixture.js';
import { couldOpen, opensOn } from './sandbox-for.js';
import type { TerminalEnvironment } from './terminal-env.js';

type Pool = Parameters<typeof opensOn>[0];
type Start = Parameters<ReturnType<typeof opensOn>['opens']>[0];
const REPO = '/repo';
const GIT = { ok: true, value: { file: '/usr/bin/git', version: 'git version 2.55.0' } } as const;
/** A git that asks by its config, and one that does by a hooks folder. */
const CONFIG = ok<Way>('config'), FOLDER = ok<Way>('folder');
const LAUNCH: NonNullable<Pool['open']> = { way: () => Promise.resolve(CONFIG), others: () => Promise.resolve([]), launch: (_cwd, onPermission) => ({ onPermission }) };
const POOL: Pool = { jail: 'seatbelt', repo: REPO, bus: createBus(), traced: (id) => id === '1', open: LAUNCH };
const CLI = capabilityNamed('claude-code', 'plan');
const ADAPTER = { capability: { ...CLI, mayOpen: '/bin/sh' } } as const;
const START: Start = { adapter: ADAPTER, taskId: '1', mode: 'implement' };
const ROOM: NonNullable<Start['room']> = { door: { resident: true, own: () => Promise.reject(new Error('not read')) } }, SHUT_ROOM = { door: { resident: true } } as const;

/** A reading of the workers' git, which puts what it is given to that git. */
const reads = (git: WorkerGitResult = GIT): Parameters<ReturnType<typeof opensOn>['readGit']>[1] => async (asks) => {
  if (!git.ok || asks === undefined) return git;
  const way = await tryCatch(() => asks(git.value.file, { env: {}, each: [] }));
  return { ok: true, value: { ...git.value, way: way.ok ? way.value : err(way.error.message) } };
};
/** Whether a start opens once its task's git was read, as a claim reads it. */
const opened = async (pool: Pool, start: Start): Promise<boolean> => {
  const starts = opensOn(pool);
  await starts.readGit(start, reads());
  return starts.opens(start);
};

afterEach(() => { holdSettings({}); vi.unstubAllEnvs(); });

describe('whether a worker starts open', () => {
  it('is so for the user’s own work, on an adapter that may open, where they set nothing or no sandbox', async () => {
    expect(await opened(POOL, START)).toBe(true);
    holdSettings({ '': { ownWork: 'sandbox' }, [REPO]: { ownWork: 'open' } });
    expect(await opened(POOL, START)).toBe(true);
  });

  it.each<{ readonly but: string; readonly pool?: Partial<typeof POOL>; readonly start?: Partial<typeof START>; readonly setting?: 'sandbox' }>([
    { but: 'the machine confines nothing', pool: { jail: 'off' } },
    { but: 'the setting is another project’s', pool: { repo: '/other' } },
    { but: 'the task is not known to be theirs', pool: { traced: () => false } },
    { but: 'its adapter does not say it may', start: { adapter: { capability: CLI } } },
    { but: 'it is a session of a CLI that cannot open', start: { room: SHUT_ROOM } },
    { but: 'it is a session of work not known to be theirs', pool: { traced: () => false }, start: { room: ROOM } },
    { but: 'it is a review', start: { mode: 'review' } },
    { but: 'it answers from the checkout', start: { answer: true } },
    { but: 'it is a spare, with no task', pool: { traced: () => true }, start: { taskId: null } },
    { but: 'the setting is the sandbox', setting: 'sandbox' },
  ])('is not where $but', async ({ pool, start, setting }) => {
    holdSettings({ '': { ownWork: 'sandbox' }, [REPO]: { ownWork: setting ?? 'open' } });
    expect(await opened({ ...POOL, ...pool }, { ...START, ...start })).toBe(false);
  });

  /** A start of this CLI's tab, by the adapter Briefy has for it. */
  const tabOf = (cli: string): Start => {
    const adapter = roomOnlyAdapters().find((a) => a.capability.id === cli);
    return { ...START, adapter, ...(adapter?.room === undefined ? {} : { room: { door: adapter.room } }) };
  };
  it.each(['aider', 'amp'])('is so for the user’s own %s tab, and not for another sender’s or where the setting is the sandbox', async (cli) => {
    const start = tabOf(cli);
    const opens = (ownWork: 'open' | 'sandbox', pool: Partial<Pool> = {}): Promise<boolean> => { holdSettings({ [REPO]: { ownWork } }); return opened({ ...POOL, ...pool }, start); };
    expect([await opens('open'), await opens('open', { traced: () => false }), await opens('sandbox')]).toEqual([true, false, false]);
  });

  it.each(['aider', 'amp'])('is so for an %s tab opened at this machine, and for none opened or spoken to by anybody else', async (cli) => {
    holdSettings({ [REPO]: { ownWork: 'open' } });
    const store = seedStore([]), own = ownWorkIn(() => store, () => undefined), room: Origin = { kind: 'room', ref: '' };
    const filed = (who?: Who): string => { const id = store.addTaskFrom(filedWhere(asPersonFor(who)?.(room) ?? room, () => true), 'an agent', 'implement'); if (!id.ok) throw id.error; return id.value; };
    const opens = (taskId: string): Promise<boolean> => opened({ ...POOL, traced: own.traced }, { ...tabOf(cli), taskId });
    const spokenTo = (from: Speaker): string => { const id = filed('here'); own.heard(from)(id, () => ok('told')); return id; };
    expect(await opens(filed('here'))).toBe(true);
    // The phone, Slack and Telegram open one over the relay, which no terminal is known for.
    const others = [filed(), filed('window'), filed('child'), filed('program'), ...(['phone', 'slack', 'telegram', 'say', 'mcp', 'program'] as const).map(spokenTo)];
    expect(await Promise.all(others.map(opens))).toEqual(others.map(() => false));
    store.close();
  });

  it('is not where nobody tells the pool whose work it is, or what an open worker starts with', async () => {
    holdSettings({ [REPO]: { ownWork: 'open' } });
    const { jail, repo, bus, traced, open } = POOL, untold: Pool = { jail, repo, bus, ...(open === undefined ? {} : { open }) }, launchless: Pool = { jail, repo, bus, ...(traced === undefined ? {} : { traced }) };
    expect([await opened(untold, START), await opened(launchless, START)]).toEqual([false, false]);
  });

  /** A pool whose user opens their own work, with the notes its starts leave: each its task and its words. */
  const noted = (open: Partial<typeof LAUNCH> = {}, pool: Partial<Pool> = {}): { readonly starts: ReturnType<typeof opensOn>; readonly notes: (readonly [string, string])[] } => {
    holdSettings({ [REPO]: { ownWork: 'open' } });
    const bus = createBus(), notes: (readonly [string, string])[] = [];
    bus.subscribe((e) => { if (e.type === 'task.alert') notes.push([e.taskId, e.detail]); });
    return { starts: opensOn({ ...POOL, ...pool, bus, traced: () => true, open: { ...LAUNCH, ...open }, ...pool }), notes };
  };
  const MUTE = 'this git asks at no push', NO = err(MUTE), SANDBOXED = 'This task runs in Briefy’s sandbox: ';

  it.each<{ readonly where: string; readonly git?: WorkerGitResult; readonly way?: typeof LAUNCH.way; readonly why: string }>([
    { where: 'that git does not ask at a push', way: () => Promise.resolve(NO), why: MUTE },
    { where: 'git’s own words hold a secret, hidden there,', way: () => Promise.resolve(err('fatal: bad config AKIAIOSFODNN7EXAMPLE')), why: 'fatal: bad config [secret hidden]' },
    { where: 'the reading fails', way: () => Promise.reject(new Error('no temp folder')), why: 'no temp folder' },
    { where: 'there is no git', git: { ...err('no git on the PATH'), missing: 'git' }, why: 'no git on the PATH' },
  ])('is not where $where, which the row says once', async ({ git, way, why }) => {
    const { starts, notes } = noted(way === undefined ? {} : { way });
    await starts.readGit(START, reads(git));
    expect([starts.opens(START), starts.runsOf(START).run, starts.runsOf(START).run]).toEqual([false, {}, {}]);
    expect(notes).toEqual([['1', `${SANDBOXED}${why}`]]);
  });

  it.each<{ readonly where: string; readonly git: WorkerGitResult; readonly times: number }>([
    { where: 'a slow login shell, already asked twice,', git: { ...err('/bin/zsh did not answer'), slow: true }, times: 1 },
    { where: 'any other failure', git: err('license refused'), times: 2 },
  ])('reads the git of an open start once more after $where only as often as it needs', async ({ git, times }) => {
    const { starts } = noted();
    let read = 0;
    await starts.readGit(START, (asks) => { read += 1; return reads(git)(asks); });
    expect([read, starts.opens(START)]).toEqual([times, false]);
  });

  it('is not where its CLI’s own settings keep a command from asking, read once git is, for each repository', async () => {
    const WHY = '/etc/codex/managed_config.toml sets when Codex asks', seen: string[] = [];
    const unasked = { read: (repo: string) => { seen.push(repo); return Promise.resolve(null); }, why: (repo: string) => (repo === REPO ? WHY : null) };
    const start: Start = { ...START, adapter: { ...START.adapter, capability: { ...CLI, mayOpen: '/bin/sh' }, unasked } }, { starts, notes } = noted();
    await starts.readGit(start, reads(err('no git on the PATH')));
    expect(seen).toEqual([]);
    await starts.readGit(start, reads());
    expect([seen, starts.opens(start), starts.runsOf(start).run]).toEqual([[REPO], false, {}]);
    expect(notes).toEqual([['1', `${SANDBOXED}${WHY}`]]);
  });

  it('is not where its CLI’s settings were read for another task’s start alone', async () => {
    const start: Start = { ...START, adapter: { ...ADAPTER, unasked: { read: () => Promise.resolve(null), why: () => null } } }, { starts, notes } = noted();
    await starts.readGit(start, reads());
    expect([starts.opens(start), starts.opens({ ...start, taskId: '2' })]).toEqual([true, false]);
    expect(notes).toEqual([['2', `${SANDBOXED}the settings of its CLI are read as a task starts, and this one had started`]]);
  });

  it('is so where another git does not ask, which each task’s row names once', async () => {
    const ANOTHER = 'another git asks at no push', { starts, notes } = noted({ others: () => Promise.resolve([ANOTHER]) });
    for (const taskId of ['1', '1', '2']) {
      await starts.readGit({ ...START, taskId }, reads());
      expect(starts.opens({ ...START, taskId })).toBe(true);
    }
    await vi.waitFor(() => { expect(notes).toEqual([['1', ANOTHER], ['2', ANOTHER]]); });
  });

  it('starts where git asks from a hooks folder, says so once on each task’s row, and asks its other gits for that way', async () => {
    const others = vi.fn<typeof LAUNCH.others>(() => Promise.resolve([])), launch = vi.fn(LAUNCH.launch), { starts, notes } = noted({ way: () => Promise.resolve(FOLDER), others, launch });
    for (const taskId of ['1', '1', '2']) {
      const start = { ...START, taskId };
      await starts.readGit(start, reads());
      const { run, launch: spawned } = starts.runsOf(start);
      spawned('/w', () => Promise.resolve('deny'));
      expect(run).toEqual({ open: true, hooksFolder: true });
    }
    const said: unknown = expect.stringContaining('a command or a check of this task that installs git hooks may fail');
    expect(notes.filter(([, text]) => text.includes('hooks'))).toEqual([['1', said], ['2', said]]);
    expect([launch.mock.lastCall?.[2], others.mock.lastCall?.[1]]).toEqual([{ open: true, hooksFolder: true }, 'folder']);
  });

  it('is not where git asks from a hooks folder and its CLI’s own sandbox is on, which the row says once, and is on a git that needs no such folder', async () => {
    const ownSandbox = vi.fn(() => Promise.resolve('on by the setting x')), boxed: Start = { ...START, adapter: { ...ADAPTER, ownSandbox } }, off: Start = { ...boxed, adapter: { ...ADAPTER, ownSandbox: () => Promise.resolve(undefined) } };
    const older = noted({ way: () => Promise.resolve(FOLDER) }), newer = noted();
    await newer.starts.readGit(boxed, reads());
    expect(ownSandbox).not.toHaveBeenCalled();
    await older.starts.readGit(boxed, reads());
    expect([older.starts.runsOf(boxed).run, older.starts.runsOf(boxed).run, newer.starts.runsOf(boxed).run]).toEqual([{}, {}, { open: true }]);
    expect(older.notes).toEqual([['1', expect.stringMatching(/^This task runs in Briefy’s sandbox: .* the CLI’s own sandbox, on by the setting x, may keep git from reading\. Git 2\.54 or later needs no such folder$/u)]]);
    await older.starts.readGit(off, reads());
    expect(older.starts.runsOf(off).run).toEqual({ open: true, hooksFolder: true });
  });

  it('leaves that to the holder of a session, which reads the project’s settings too', async () => {
    const session: Start = { ...START, room: ROOM, adapter: { ...ADAPTER, ownSandbox: () => Promise.reject(new Error('not read')) } }, { starts, notes } = noted({ way: () => Promise.resolve(FOLDER) });
    await starts.readGit(session, reads());
    expect([starts.opens(session), notes]).toEqual([true, []]);
  });

  it('goes by the switch in the settings that CLI’s workers read, for each way it is paid for', async () => {
    const dir = await tempDir();
    vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
    for (const adapter of [claudeCodeAdapter, claudeCodeKeyAdapter]) {
      const start: Start = { ...START, adapter }, opens: boolean[] = [];
      for (const enabled of [true, false]) {
        writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sandbox: { enabled } }));
        const { starts } = noted({ way: () => Promise.resolve(FOLDER) });
        await starts.readGit(start, reads());
        opens.push(starts.opens(start));
      }
      expect(opens).toEqual([false, true]);
    }
  });

  const SHUT = 'Briefy cannot run claude-code outside it yet';
  it.each<{ readonly what: string; readonly start: Partial<Start>; readonly reason: string }>([
    { what: 'adapter', start: { adapter: { capability: CLI } }, reason: SHUT }, { what: 'session’s CLI', start: { room: SHUT_ROOM }, reason: SHUT },
    { what: 'session’s CLI at this version', start: { room: { ...ROOM, spawn: { cli: { boxed: 'Codex 0.165.0 cannot' } } } }, reason: 'Codex 0.165.0 cannot' },
  ])('is not where its $what cannot open yet, which the row says once', ({ start, reason }) => {
    const { starts, notes } = noted(), shut: Start = { ...START, ...start };
    expect([starts.opens(shut), starts.runsOf(shut).run, starts.runsOf(shut).run]).toEqual([false, {}, {}]);
    expect(notes).toEqual([['1', `${SANDBOXED}${reason}`]]);
  });

  it('is not where the settings of a session’s CLI keep Briefy from asking, as they were last read', async () => {
    let why: string | null = 'its settings turn hooks off';
    const { starts, notes } = noted(), session: Start = { ...START, room: { door: { ...ROOM.door, boxes: () => Promise.resolve(why) } } }, open: boolean[] = [];
    for (const next of [why, null]) {
      why = next;
      await starts.readGit(session, reads());
      open.push(starts.opens(session));
    }
    expect([open, notes]).toEqual([[false, true], [['1', `${SANDBOXED}its settings turn hooks off`]]]);
  });

  it.each<{ readonly what: string; readonly pool?: Partial<Pool>; readonly boxed?: string; readonly git?: WorkerGitResult; readonly asked: boolean }>([
    { what: 'would open', asked: true },
    { what: 'ran in the sandbox before', pool: { ranSandboxed: () => true }, asked: false },
    { what: 'has a CLI too old for it', boxed: 'too old', asked: false },
    { what: 'has a git that cannot be read', git: { ok: false, error: 'no git' }, asked: false },
    { what: 'goes on with a program that runs', pool: { liveAs: () => Promise.resolve(ok('open')) }, asked: false },
  ])('gives a session’s CLI a way to ask the user only where that changes the start: one that $what', async ({ pool, boxed, git, asked }) => {
    const permit = vi.fn(() => Promise.resolve(null)), given: unknown[] = [], cli = { file: '', version: '', note: '', ...(boxed === undefined ? {} : { boxed }) };
    const { starts } = noted({}, pool), door = { ...ROOM.door, boxes: (at: { readonly ask?: unknown; readonly keyed?: boolean }) => { given.push([at.ask === permit, at.keyed]); return Promise.resolve(null); } };
    await starts.readGit({ ...START, room: { door, spawn: { cli, permit, token: 'kept' } } }, reads(git));
    expect(given).toEqual([[asked, true]]);
  });

  it.each<{ readonly what: string; readonly start: Partial<Start> }>([
    { what: 'a review', start: { mode: 'review' } },
    { what: 'an answer', start: { answer: true } },
  ])('says nothing of $what, which its kind keeps in the sandbox', ({ start }) => {
    const { starts, notes } = noted();
    for (const adapter of [START.adapter, { capability: CLI }]) starts.runsOf({ ...START, ...start, adapter });
    expect(notes).toEqual([]);
  });

  const session: Start = { ...START, adapter: { capability: CLI }, room: ROOM };

  it('is so for a session whose CLI can, where git asks in the shell its checks run in, and its checks alone are launched here', async () => {
    const terminal = terminalWith(), shells: unknown[] = [], others: unknown[] = [];
    const { starts, notes } = noted({
      way: (_git, { each }) => { shells.push(...each.map(({ shell }) => shell)); return Promise.resolve(CONFIG); },
      others: (_folder, _way, of) => { others.push(of === terminal); return Promise.resolve(['another git asks at no push']); },
    }, { terminalOf: () => terminal });
    await starts.readGit(session, reads());
    const { run, launch, checks, joins } = starts.runsOf(session), ask = (): Promise<'allow'> => Promise.resolve('allow');
    expect([run, launch('/', ask), checks('/', ask).terminal === terminal, joins]).toEqual([{ open: true }, {}, true, false]);
    expect([[...new Set(shells)], others]).toEqual([['/bin/sh'], [true]]);
    await vi.waitFor(() => { expect(notes).toEqual([['1', 'another git asks at no push']]); });
  });

  it('has a session’s checks ask from the hooks folder where git asks from one', async () => {
    const launch = vi.fn(LAUNCH.launch), { starts } = noted({ way: () => Promise.resolve(FOLDER), launch });
    await starts.readGit(session, reads());
    const { run, checks } = starts.runsOf(session);
    checks('/', () => Promise.resolve('allow'));
    expect([run, launch.mock.lastCall?.[2]]).toEqual([{ open: true }, { hooksFolder: true }]);
  });

  it('is not for a session where git asks at no push in the shell its checks run in, and the row says so', async () => {
    const { starts, notes } = noted({ way: () => Promise.resolve(NO) });
    await starts.readGit(session, reads());
    expect([starts.runsOf(session).run, notes]).toEqual([{}, [['1', `${SANDBOXED}${MUTE}`]]]);
  });

  it('is kept for a session once its holder has said how it runs, and before its start where it is sandboxed', async () => {
    const told: (readonly [string, string])[] = [], { starts } = noted({}, { started: (id, as) => { told.push([id, as]); } });
    starts.runsOf(session);
    await starts.readGit(session, reads());
    starts.runsOf(session);
    expect(told).toEqual([['1', 'sandboxed']]);
  });

  it.each<{ readonly what: string; readonly live: RanAs | null; readonly run: object; readonly kept: boolean | undefined; readonly next: object }>([
    { what: 'open', live: 'open', run: { open: true }, kept: true, next: { open: true } },
    { what: 'sandboxed', live: 'sandboxed', run: {}, kept: false, next: {} },
    { what: 'nowhere', live: null, run: {}, kept: false, next: {} },
  ])('is what the holder says of a session whose row does not say how it ran, and that is kept: it runs $what', async ({ live, run, kept: says, next }) => {
    const { store, taskId, own } = kept(), of = { ...session, taskId };
    expect(store.updateTask(taskId, { branch: 'feat/tidy' }).ok).toBe(true);
    const { starts } = noted({}, { ...own(), liveAs: (id) => Promise.resolve(ok(id === taskId ? live : null)) });
    await starts.readGit(of, reads());
    expect(starts.runsOf(of).run).toEqual(run);
    const row = store.task(taskId);
    expect(row.ok ? row.value?.origin?.facts?.open : row.error).toBe(says);
    const after = noted({}, own()).starts;
    await after.readGit(of, reads());
    expect(after.runsOf(of).run).toEqual(next);
    store.close();
  });

  it('is only what runs now, for an open session of work that ran in the sandbox or whose git no longer asks: no new one opens', async () => {
    for (const [open, pool] of [[{}, { ranSandboxed: () => true }], [{ way: () => Promise.resolve(NO) }, {}]] as const) {
      const { starts } = noted(open, { ...pool, liveAs: () => Promise.resolve(ok('open')) });
      await starts.readGit(session, reads());
      expect([starts.runsOf(session).run, starts.runsOf(session).joins]).toEqual([{ open: true }, true]);
    }
  });

  it('is decided of no session whose holder does not answer: the start fails with that, and nothing is kept', async () => {
    const told: unknown[] = [], { starts } = noted({}, { started: (id, as) => { told.push([id, as]); }, liveAs: () => Promise.resolve(err('the holder did not answer')) });
    expect(await starts.readGit(session, reads())).toEqual({ ok: false, error: 'how this session runs could not be read: the holder did not answer' });
    expect(told).toEqual([]);
  });

  it('is not where no claim read its git, and the row says so', () => {
    const { starts, notes } = noted();
    expect(starts.runsOf(START).run).toEqual({});
    expect(notes).toEqual([['1', expect.stringContaining('is read as a task starts')]]);
  });

  it('reads it in the shell the claim’s CLI runs commands in, for that shell alone', async () => {
    const run = (): never => { throw new Error('not run'); }, each = [{ shell: '/bin/sh', run }, { shell: '$SHELL', run }] as const, read: string[] = [];
    const { starts, notes } = noted({ way: (_git, shells) => { read.push(...shells.each.map(({ shell }) => shell)); return Promise.resolve(CONFIG); } });
    await starts.readGit(START, async (asks) => ({ ok: true, value: { file: 'git', version: '', way: await asks?.('git', { env: {}, each }) ?? CONFIG } }));
    const other = { ...START, adapter: { capability: { ...CLI, mayOpen: '$SHELL' as const } } };
    expect([read, starts.opens(START), starts.opens(other)]).toEqual([['/bin/sh'], true, false]);
    expect(notes).toHaveLength(1);
  });

  it.each([['both ask', [], true], ['only its commands’ shell asks', ['/bin/sh'], false], ['only its checks’ shell asks', ['$SHELL'], false]] as const)('is read in the shell its CLI names and in the one its checks run in: %s', async (_what, silent, opens) => {
    const run = (): never => { throw new Error('not run'); }, each = [{ shell: '/bin/sh', run }, { shell: '$SHELL', run }] as const;
    const { starts, notes } = noted({ way: (_git, shells) => Promise.resolve(shells.each.some(({ shell }) => silent.some((one) => one === shell)) ? NO : CONFIG) });
    const start: Start = { ...START, adapter: { capability: { ...CLI, mayOpen: '$SHELL' } } };
    await starts.readGit(start, async (asks) => ({ ok: true, value: { file: 'git', version: '', way: await asks?.('git', { env: {}, each }) ?? CONFIG } }));
    expect([starts.opens(start), notes]).toEqual([opens, opens ? [] : [['1', `${SANDBOXED}${MUTE}`]]]);
  });

  it('goes by no answer of one shell before the other has given its own', async () => {
    const late = Promise.withResolvers<typeof CONFIG>(), { starts } = noted({ way: (_git, { each }) => (each[0]?.shell === '/bin/sh' ? late.promise : Promise.resolve(CONFIG)) });
    const run = (): never => { throw new Error('not run'); }, start: Start = { ...START, adapter: { capability: { ...CLI, mayOpen: '$SHELL' } } };
    const read = starts.readGit(start, async (asks) => ({ ok: true, value: { file: 'git', version: '', way: await asks?.('git', { env: {}, each: [{ shell: '/bin/sh', run }, { shell: '$SHELL', run }] }) ?? CONFIG } }));
    await new Promise((passed) => { setImmediate(passed); });
    expect(starts.opens(start)).toBe(false);
    late.resolve(CONFIG);
    await read;
    expect(starts.opens(start)).toBe(true);
  });

  it('is not where the shell its CLI runs commands in is not there, though git answers in another', async () => {
    const run = (): never => { throw new Error('not run'); }, { starts, notes } = noted(), start = { ...START, adapter: { capability: { ...CLI, mayOpen: '$SHELL' as const } } };
    await starts.readGit(start, async (asks) => ({ ok: true, value: { file: 'git', version: '', way: await asks?.('git', { env: {}, each: [{ shell: '/bin/sh', run }] }) ?? CONFIG } }));
    expect(starts.opens(start)).toBe(false);
    expect(notes).toEqual([['1', expect.stringContaining('no bash or zsh')]]);
  });

  it('says it on each task a reading keeps in the sandbox, whichever task’s claim made that reading', async () => {
    const { starts, notes } = noted({ way: () => Promise.resolve(NO) });
    await starts.readGit(START, reads());
    starts.runsOf(START);
    starts.runsOf({ ...START, taskId: '2' });
    expect(notes).toEqual([['1', `${SANDBOXED}${MUTE}`], ['2', `${SANDBOXED}${MUTE}`]]);
  });

  it('reads git for the checks of work as a whole in the shell checks run in, at each checkout of theirs', async () => {
    holdSettings({ [REPO]: { ownWork: 'open' } });
    const terminal = terminalWith({ SHELL: '/bin/bash' }), asked: (readonly string[])[] = [], said: ReturnType<typeof err<string>>[] = [];
    const open: typeof LAUNCH = { ...LAUNCH, launch: (_cwd, onPermission) => ({ onPermission, asYou: launchWith({ start: () => Promise.reject(new Error('not started')) }) }), way: (_git: string, { each }: { readonly each: readonly { readonly shell: string }[] }) => { asked.push(each.map((one) => one.shell)); return Promise.resolve(said.shift() ?? CONFIG); } };
    const starts = opensOn({ ...POOL, open, terminalOf: () => terminal, sharedRun: () => ({ terminal }), onPermission: () => Promise.resolve('deny') });
    await starts.readGit({ ...START, adapter: { capability: { ...CLI, mayOpen: '$SHELL' } } }, reads());
    const held: unknown = expect.objectContaining({ terminal }), opens: unknown = expect.objectContaining({ opened: held });
    asked.length = 0; said.push(err('it asks at no push'));
    expect([await starts.shared(['1']), await starts.shared(['1'])]).toEqual([{ boxed: 'it asks at no push' }, opens]);
    expect(asked).toEqual([['/bin/sh'], ['/bin/sh']]);
  });

  it('is told of each worker that may change the task, as it is started, and of none that only reads', async () => {
    holdSettings({ [REPO]: { ownWork: 'open' } });
    const told: (readonly [string, string])[] = [], starts = opensOn({ ...POOL, started: (id, as) => { told.push([id, as]); } });
    // Not read yet, so in the sandbox.
    starts.runsOf(START);
    await starts.readGit(START, reads());
    starts.runsOf(START);
    for (const only of [{ mode: 'review' }, { answer: true }, { taskId: null }] as const) starts.runsOf({ ...START, ...only });
    starts.opens({ ...START, taskId: '2' });
    // The CLI of a session, sandboxed whoever it is for.
    starts.runsOf({ ...START, taskId: '1', room: SHUT_ROOM });
    expect(told).toEqual([['1', 'sandboxed'], ['1', 'open'], ['2', 'sandboxed'], ['1', 'sandboxed']]);
  });

  it('reads the git on the PATH of the terminal a task was typed in, and goes by that reading for that terminal alone', async () => {
    holdSettings({ [REPO]: { ownWork: 'open' } });
    const bin = await tempDir(), git = join(bin, 'git'), read: (readonly [string, string | undefined])[] = [];
    writeFileSync(git, '#!/bin/sh\n', { mode: 0o755 });
    const terminals: Readonly<Record<string, TerminalEnvironment>> = { 1: terminalWith({ PATH: bin }), 2: terminalWith() };
    const starts = opensOn({ ...POOL, traced: () => true, terminalOf: ([id = '']) => terminals[id], open: { ...LAUNCH, way: (file, { env }) => { read.push([file, env['PATH']]); return Promise.resolve(file === git ? NO : CONFIG); } } });
    const second = { ...START, taskId: '2' };
    await starts.readGit(START, reads());
    await starts.readGit(second, reads());
    expect(read).toEqual([[git, bin], [expect.not.stringContaining(bin), process.env['PATH']]]);
    expect([START, second].map((s) => starts.opens(s))).toEqual([false, true]);
  });

  it('reads the git a command finds, by a PATH entry that is relative to the checkout too', async () => {
    const repo = await tempDir(), bin = join(repo, 'node_modules', '.bin'), read: string[] = [];
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'git'), '#!/bin/sh\n', { mode: 0o755 });
    holdSettings({ [repo]: { ownWork: 'open' } });
    const starts = opensOn({ ...POOL, repo, traced: () => true, terminalOf: () => terminalWith({ PATH: `node_modules/.bin:${process.env['PATH'] ?? ''}` }), open: { ...LAUNCH, way: (file) => { read.push(file); return Promise.resolve(CONFIG); } } });
    await starts.readGit(START, reads());
    expect(read).toEqual([join(bin, 'git')]);
  });

  it('is not where the terminal’s PATH has no git, though the workers’ own has', async () => {
    const terminal = terminalWith({ PATH: '/nowhere' }), { starts, notes } = noted({}, { terminalOf: () => terminal });
    await starts.readGit(START, reads());
    expect(starts.opens(START)).toBe(false);
    expect(notes).toEqual([['1', expect.stringContaining('no git on the PATH of the terminal')]]);
  });

  it.each<{ readonly but: string; readonly start?: Partial<Start>; readonly setting?: 'sandbox' }>([
    { but: 'the work is not theirs', start: { taskId: '2' } },
    { but: 'its adapter does not say it may open', start: { adapter: { capability: CLI } } },
    { but: 'the setting is the sandbox', setting: 'sandbox' },
  ])('reads no git where $but', async ({ start, setting }) => {
    holdSettings({ [REPO]: { ownWork: setting ?? 'open' } });
    let read = 0;
    const starts = opensOn({ ...POOL, open: { ...LAUNCH, way: () => { read += 1; return Promise.resolve(CONFIG); } } });
    await starts.readGit({ ...START, ...start }, reads());
    expect(read).toBe(0);
  });

  it('opens the user’s own task on a home with nothing set, and no task from Slack or filed before Briefy kept whether it may', async () => {
    const store = seedStore([]), own = ownWorkIn(() => store, () => undefined), here = forRepo(store, REPO, REPO, () => couldOpen({ jail: ok('seatbelt'), repo: REPO, adapters: () => [ADAPTER] }));
    const line = { kind: 'typed', ref: 't1' } as const, ids = [here.addTaskFrom(own.asPerson(line), 'tidy the parser', 'implement'), here.addTaskFrom({ kind: 'slack', ref: 't2' }, 'tidy the lexer', 'implement'), store.addTaskFrom(own.asPerson(line), 'tidy the printer', 'implement')];
    const opens = ids.map((id) => { if (!id.ok) throw id.error; return opened({ ...POOL, traced: (task) => own.traced(task) && own.ownContext(task) }, { ...START, taskId: id.value }); });
    expect(await Promise.all(opens)).toEqual([true, false, false]);
    store.close();
  });

  it('stays the sandbox for work that could not open as it was filed, whatever is set since', async () => {
    const store = seedStore([]), own = ownWorkIn(() => store, () => undefined), here = forRepo(store, REPO, REPO, () => couldOpen({ jail: ok('seatbelt'), repo: REPO, adapters: () => [ADAPTER] }));
    const filed = (): string => { const id = here.addTaskFrom(own.asPerson({ kind: 'typed', ref: 't1' }), 'tidy the parser', 'implement'); if (!id.ok) throw id.error; return id.value; };
    const seen = (taskId: string): Promise<readonly boolean[]> => opened({ ...POOL, traced: (id) => own.traced(id) && own.ownContext(id) }, { ...START, taskId }).then((opens) => [own.ownContext(taskId), opens]);
    holdSettings({ [REPO]: { ownWork: 'sandbox' } });
    const before = filed();
    holdSettings({ [REPO]: { ownWork: 'open' } });
    const since = filed();
    expect([await seen(before), await seen(since)]).toEqual([[false, false], [true, true]]);
    // Set back, nothing opens, and what the work's workers are told stays as it was settled.
    holdSettings({ [REPO]: { ownWork: 'sandbox' } });
    expect([await seen(before), await seen(since)]).toEqual([[false, false], [true, false]]);
    store.close();
  });

  /** A task of the user's on a store, and the starts of a daemon over it; `again` is one more daemon's. */
  const kept = () => {
    const store = seedStore([]), filed = store.addTaskFrom(filedWhere(ownWorkIn(() => store, () => undefined).asPerson({ kind: 'typed', ref: 't1' }), () => true), 'tidy the parser', 'implement');
    if (!filed.ok) throw filed.error;
    const taskId = filed.value, start: Start = { ...START, taskId };
    const own = (): Pick<Pool, 'traced' | 'started' | 'ranSandboxed'> => { const { traced, started, ranSandboxed } = ownWorkIn(() => store, () => undefined); return { traced, started, ranSandboxed }; };
    const again = (open: Partial<typeof LAUNCH> = {}): ReturnType<typeof noted> => noted(open, own());
    const next = async ({ starts }: Pick<ReturnType<typeof noted>, 'starts'>, more: Partial<Start> = {}): Promise<boolean> => { await starts.readGit({ ...start, ...more }, reads()); return starts.runsOf({ ...start, ...more }).run.open === true; };
    return { store, taskId, own, again, next };
  };
  const STAYS = `${SANDBOXED}work on this task, or work it builds on, ran in the sandbox, so it stays there; a new task starts with no sandbox`;

  it.each<{ readonly first: string; readonly more?: Partial<Start>; readonly open?: Partial<typeof LAUNCH> }>([
    { first: 'its adapter does not say it may', more: { adapter: { capability: CLI } } },
    { first: 'git could not ask', open: { way: vi.fn<typeof LAUNCH.way>(() => Promise.resolve(CONFIG)).mockResolvedValueOnce(NO) } },
    { first: 'it was a session', more: { room: SHUT_ROOM } },
  ])('stays the sandbox after a sandboxed start that could change the work, and says so once: $first', async ({ more, open }) => {
    const { store, taskId, again, next } = kept(), daemon = again(open);
    expect([await next(daemon, more), await next(daemon), await next(daemon)]).toEqual([false, false, false]);
    expect(daemon.notes.filter(([, said]) => said === STAYS)).toEqual([[taskId, STAYS]]);
    // The row says it to a daemon that started since.
    const later = again();
    expect([await next(later), later.notes]).toEqual([false, [[taskId, STAYS]]]);
    store.close();
  });

  it('stays the sandbox for a fix of work a sandboxed start could change, and for work that takes such a fix', async () => {
    const { store, taskId, again, next } = kept(), daemon = again();
    const fixOf = (ref: string): string => { const id = store.addTaskFrom({ kind: 'review', ref }, 'fix the parser', 'implement'); if (!id.ok) throw id.error; return id.value; };
    const fix = fixOf(taskId);
    expect([await next(daemon), await next(daemon, { taskId: fix }), await next(daemon)]).toEqual([true, true, true]);
    await next(daemon, { taskId: fix, adapter: { capability: CLI } });
    expect([await next(daemon), await next(daemon, { taskId: fixOf(taskId) })]).toEqual([false, false]);
    expect(daemon.notes.filter(([, said]) => said === STAYS).map(([id]) => id)).toContain(taskId);
    store.close();
  });

  it('waits, before it starts, for a session of related work whose holder has not said yet how it runs, and goes by what it says', async () => {
    for (const [as, opens] of [['open', true], ['sandboxed', false]] as const) {
      const { store, taskId, own, again, next } = kept(), daemon = again(), holder = Promise.withResolvers<undefined>();
      const filed = store.addTaskFrom({ kind: 'review', ref: taskId }, 'fix the parser', 'implement');
      if (!filed.ok) throw filed.error;
      // The session is asked for: its row has a branch and does not say yet how it runs.
      const cut = store.updateTask(taskId, { branch: 'feat/tidy-parser' });
      if (!cut.ok) throw cut.error;
      daemon.starts.answering(taskId, holder.promise.then(() => { own().started?.(taskId, as); }));
      const worker = next(daemon, { taskId: filed.value }), first = await Promise.race([worker, new Promise((done) => { setImmediate(done, 'waits'); })]);
      expect([first, daemon.notes]).toEqual(['waits', []]);
      holder.resolve(undefined);
      expect([await worker, own().ranSandboxed?.(filed.value)]).toEqual([opens, !opens]);
      store.close();
    }
  });

  it('asks once more where a git or a shell gave no answer, and says why it stays the sandbox where neither time gave one', async () => {
    const lost = (times: number): Partial<typeof LAUNCH> => { let left = times; return { way: () => ((left -= 1) >= 0 ? Promise.reject(new Error('it did not answer in time')) : Promise.resolve(CONFIG)) }; };
    const [once, twice] = [noted(lost(1)), noted(lost(2))];
    for (const { starts } of [once, twice]) await starts.readGit(START, reads());
    expect([once, twice].map(({ starts }) => starts.opens(START))).toEqual([true, false]);
    expect([once.notes.filter(([, said]) => said.startsWith(SANDBOXED)), twice.notes]).toEqual([[], [['1', `${SANDBOXED}it did not answer in time`]]]);
  });

  it('is not kept from opening by a start that only reads', async () => {
    const { store, again, next } = kept(), daemon = again();
    expect([await next(daemon), await next(daemon, { mode: 'review' }), await next(daemon, { answer: true }), await next(daemon)]).toEqual([true, false, false, true]);
    expect([await next(again()), daemon.notes.filter(([, said]) => said.startsWith(SANDBOXED))]).toEqual([true, []]);
    store.close();
  });

  it('is possible in a repo where the machine confines, the setting opens and an adapter there may, one signed in to since included', () => {
    const there: Pick<WorkerAdapter, 'capability'>[] = [ADAPTER], here = (jail: Parameters<typeof couldOpen>[0]['jail']): readonly boolean[] => [REPO, '/other'].map((repo) => couldOpen({ jail, repo, adapters: () => there }));
    expect(here(ok('bwrap'))).toEqual([true, true]);
    holdSettings({ '': { ownWork: 'sandbox' }, [REPO]: { ownWork: 'open' } });
    expect([here(ok('bwrap')), here(ok('off')), here(err('no jail here'))]).toEqual([[true, false], [false, false], [false, false]]);
    there.splice(0, 1, { capability: CLI });
    expect(here(ok('bwrap'))).toEqual([false, false]);
    there.push(ADAPTER);
    expect(here(ok('bwrap'))).toEqual([true, false]);
  });

  it('is not a client’s to set', () => {
    expect(settingPatchSchema.parse({ ownWork: 'open', coauthor: 'on' })).toEqual({ coauthor: 'on' });
  });
});
