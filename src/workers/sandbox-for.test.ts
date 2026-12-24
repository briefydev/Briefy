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
import { err, ok, tryCatch } from '../core/result.js';
import type { WorkerAdapter } from './adapter.js';
import type { WorkerGitResult } from './worker-git.js';
import { tempDir } from './fixture.js';
import { terminalWith } from './terminal-env-fixture.js';
import { couldOpen, opensOn } from './sandbox-for.js';
import type { TerminalEnvironment } from './terminal-env.js';

type Pool = Parameters<typeof opensOn>[0];
type Start = Parameters<ReturnType<typeof opensOn>['opens']>[0];
const REPO = '/repo';
const GIT = { ok: true, value: { file: '/usr/bin/git', version: 'git version 2.55.0' } } as const;
const LAUNCH: NonNullable<Pool['open']> = { unasked: () => Promise.resolve(null), others: () => Promise.resolve([]), launch: (_cwd, onPermission) => ({ onPermission }) };
const POOL: Pool = { jail: 'seatbelt', repo: REPO, bus: createBus(), traced: (id) => id === '1', open: LAUNCH };
const CLI = capabilityNamed('claude-code', 'plan');
const ADAPTER = { capability: { ...CLI, mayOpen: '/bin/sh' } } as const;
const START: Start = { adapter: ADAPTER, taskId: '1', mode: 'implement' };

/** A reading of the workers' git, which puts what it is given to that git. */
const reads = (git: WorkerGitResult = GIT): Parameters<ReturnType<typeof opensOn>['readGit']>[1] => async (asks) => {
  if (!git.ok || asks === undefined) return git;
  const unasked = await tryCatch(() => asks(git.value.file, { env: {}, each: [] }));
  return { ok: true, value: { ...git.value, unasked: unasked.ok ? unasked.value : unasked.error.message } };
};
/** Whether a start opens once its task's git was read, as a claim reads it. */
const opened = async (pool: Pool, start: Start): Promise<boolean> => {
  const starts = opensOn(pool);
  await starts.readGit(start, reads());
  return starts.opens(start);
};

afterEach(() => { holdSettings({}); });

describe('whether a worker starts open', () => {
  it('is so for the user’s own work, on an adapter that may open, where their setting opens it', async () => {
    holdSettings({ [REPO]: { ownWork: 'open' } });
    expect(await opened(POOL, START)).toBe(true);
  });

  it.each<{ readonly but: string; readonly pool?: Partial<typeof POOL>; readonly start?: Partial<typeof START>; readonly setting?: 'sandbox' | null }>([
    { but: 'the machine confines nothing', pool: { jail: 'off' } },
    { but: 'the setting is another project’s', pool: { repo: '/other' } },
    { but: 'the task is not known to be theirs', pool: { traced: () => false } },
    { but: 'its adapter does not say it may', start: { adapter: { capability: CLI } } },
    { but: 'it is a room', start: { room: {} } },
    { but: 'it is a review', start: { mode: 'review' } },
    { but: 'it answers from the checkout', start: { answer: true } },
    { but: 'it is a spare, with no task', pool: { traced: () => true }, start: { taskId: null } },
    { but: 'the setting is the sandbox', setting: 'sandbox' },
    { but: 'nothing is set', setting: null },
  ])('is not where $but', async ({ pool, start, setting }) => {
    holdSettings(setting === null ? {} : { [REPO]: { ownWork: setting ?? 'open' } });
    expect(await opened({ ...POOL, ...pool }, { ...START, ...start })).toBe(false);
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
    return { starts: opensOn({ ...POOL, bus, traced: () => true, open: { ...LAUNCH, ...open }, ...pool }), notes };
  };
  const NO = 'this git asks at no push', SANDBOXED = 'This task runs in Briefy’s sandbox: ';

  it.each<{ readonly where: string; readonly git?: WorkerGitResult; readonly unasked?: () => Promise<string | null>; readonly why: string }>([
    { where: 'that git does not ask at a push', unasked: () => Promise.resolve(NO), why: NO },
    { where: 'git’s own words hold a secret, hidden there,', unasked: () => Promise.resolve('fatal: bad config AKIAIOSFODNN7EXAMPLE'), why: 'fatal: bad config [secret hidden]' },
    { where: 'the reading fails', unasked: () => Promise.reject(new Error('no temp folder')), why: 'no temp folder' },
    { where: 'there is no git', git: { ...err('no git on the PATH'), missing: 'git' }, why: 'no git on the PATH' },
  ])('is not where $where, which the row says once', async ({ git, unasked, why }) => {
    const { starts, notes } = noted(unasked === undefined ? {} : { unasked });
    await starts.readGit(START, reads(git));
    expect([starts.opens(START), starts.runsOf(START).run, starts.runsOf(START).run]).toEqual([false, {}, {}]);
    expect(notes).toEqual([['1', `${SANDBOXED}${why}`]]);
  });

  it('is so where another git does not ask, which each task’s row names once', async () => {
    const ANOTHER = 'another git asks at no push', { starts, notes } = noted({ others: () => Promise.resolve([ANOTHER]) });
    for (const taskId of ['1', '1', '2']) {
      await starts.readGit({ ...START, taskId }, reads());
      expect(starts.opens({ ...START, taskId })).toBe(true);
    }
    await vi.waitFor(() => { expect(notes).toEqual([['1', ANOTHER], ['2', ANOTHER]]); });
  });

  it('is not where its adapter cannot open yet, which the row says once', () => {
    const { starts, notes } = noted(), shut: Start = { ...START, adapter: { capability: CLI } };
    expect([starts.opens(shut), starts.runsOf(shut).run, starts.runsOf(shut).run]).toEqual([false, {}, {}]);
    expect(notes).toEqual([['1', `${SANDBOXED}Briefy cannot run claude-code outside it yet`]]);
  });

  it.each<{ readonly what: string; readonly start: Partial<Start> }>([
    { what: 'a review', start: { mode: 'review' } },
    { what: 'an answer', start: { answer: true } },
    { what: 'a room', start: { room: {} } },
  ])('says nothing of $what, which its kind keeps in the sandbox', ({ start }) => {
    const { starts, notes } = noted();
    for (const adapter of [START.adapter, { capability: CLI }]) starts.runsOf({ ...START, ...start, adapter });
    expect(notes).toEqual([]);
  });

  it('is not where no claim read its git, and the row says so', () => {
    const { starts, notes } = noted();
    expect(starts.runsOf(START).run).toEqual({});
    expect(notes).toEqual([['1', expect.stringContaining('is read as a task starts')]]);
  });

  it('reads it in the shell the claim’s CLI runs commands in, for that shell alone', async () => {
    const run = (): never => { throw new Error('not run'); }, each = [{ shell: '/bin/sh', run }, { shell: '$SHELL', run }] as const, read: string[] = [];
    const { starts, notes } = noted({ unasked: (_git, shells) => { read.push(...shells.each.map(({ shell }) => shell)); return Promise.resolve(null); } });
    await starts.readGit(START, async (asks) => ({ ok: true, value: { file: 'git', version: '', unasked: await asks?.('git', { env: {}, each }) ?? null } }));
    const other = { ...START, adapter: { capability: { ...CLI, mayOpen: '$SHELL' as const } } };
    expect([read, starts.opens(START), starts.opens(other)]).toEqual([['/bin/sh'], true, false]);
    expect(notes).toHaveLength(1);
  });

  it.each([['both ask', [], true], ['only its commands’ shell asks', ['/bin/sh'], false], ['only its checks’ shell asks', ['$SHELL'], false]] as const)('is read in the shell its CLI names and in the one its checks run in: %s', async (_what, silent, opens) => {
    const run = (): never => { throw new Error('not run'); }, each = [{ shell: '/bin/sh', run }, { shell: '$SHELL', run }] as const;
    const { starts, notes } = noted({ unasked: (_git, shells) => Promise.resolve(shells.each.some(({ shell }) => silent.some((one) => one === shell)) ? NO : null) });
    const start: Start = { ...START, adapter: { capability: { ...CLI, mayOpen: '$SHELL' } } };
    await starts.readGit(start, async (asks) => ({ ok: true, value: { file: 'git', version: '', unasked: await asks?.('git', { env: {}, each }) ?? null } }));
    expect([starts.opens(start), notes]).toEqual([opens, opens ? [] : [['1', `${SANDBOXED}${NO}`]]]);
  });

  it('goes by no answer of one shell before the other has given its own', async () => {
    const late = Promise.withResolvers<string | null>(), { starts } = noted({ unasked: (_git, { each }) => (each[0]?.shell === '/bin/sh' ? late.promise : Promise.resolve(null)) });
    const run = (): never => { throw new Error('not run'); }, start: Start = { ...START, adapter: { capability: { ...CLI, mayOpen: '$SHELL' } } };
    const read = starts.readGit(start, async (asks) => ({ ok: true, value: { file: 'git', version: '', unasked: await asks?.('git', { env: {}, each: [{ shell: '/bin/sh', run }, { shell: '$SHELL', run }] }) ?? null } }));
    await new Promise((passed) => { setImmediate(passed); });
    expect(starts.opens(start)).toBe(false);
    late.resolve(null);
    await read;
    expect(starts.opens(start)).toBe(true);
  });

  it('is not where the shell its CLI runs commands in is not there, though git answers in another', async () => {
    const run = (): never => { throw new Error('not run'); }, { starts, notes } = noted(), start = { ...START, adapter: { capability: { ...CLI, mayOpen: '$SHELL' as const } } };
    await starts.readGit(start, async (asks) => ({ ok: true, value: { file: 'git', version: '', unasked: await asks?.('git', { env: {}, each: [{ shell: '/bin/sh', run }] }) ?? null } }));
    expect(starts.opens(start)).toBe(false);
    expect(notes).toEqual([['1', expect.stringContaining('no bash or zsh')]]);
  });

  it('says it on each task a reading keeps in the sandbox, whichever task’s claim made that reading', async () => {
    const { starts, notes } = noted({ unasked: () => Promise.resolve(NO) });
    await starts.readGit(START, reads());
    starts.runsOf(START);
    starts.runsOf({ ...START, taskId: '2' });
    expect(notes).toEqual([['1', `${SANDBOXED}${NO}`], ['2', `${SANDBOXED}${NO}`]]);
  });

  it('reads git for the checks of work as a whole in the shell checks run in, at each checkout of theirs', async () => {
    holdSettings({ [REPO]: { ownWork: 'open' } });
    const terminal = terminalWith({ SHELL: '/bin/bash' }), asked: (readonly string[])[] = [], said: string[] = [];
    const open: typeof LAUNCH = { ...LAUNCH, launch: (_cwd, onPermission) => ({ onPermission, asYou: { start: () => Promise.reject(new Error('not started')), ended: () => undefined } }), unasked: (_git: string, { each }: { readonly each: readonly { readonly shell: string }[] }) => { asked.push(each.map((one) => one.shell)); return Promise.resolve(said.shift() ?? null); } };
    const starts = opensOn({ ...POOL, open, terminalOf: () => terminal, sharedRun: () => ({ terminal }), onPermission: () => Promise.resolve('deny') });
    await starts.readGit({ ...START, adapter: { capability: { ...CLI, mayOpen: '$SHELL' } } }, reads());
    const held: unknown = expect.objectContaining({ terminal }), opens: unknown = expect.objectContaining({ opened: held });
    asked.length = 0; said.push('it asks at no push');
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
    for (const only of [{ mode: 'review' }, { answer: true }, { room: {} }, { taskId: null }] as const) starts.runsOf({ ...START, ...only });
    starts.opens({ ...START, taskId: '2' });
    expect(told).toEqual([['1', 'sandboxed'], ['1', 'open'], ['2', 'sandboxed']]);
  });

  it('reads the git on the PATH of the terminal a task was typed in, and goes by that reading for that terminal alone', async () => {
    holdSettings({ [REPO]: { ownWork: 'open' } });
    const bin = await tempDir(), git = join(bin, 'git'), read: (readonly [string, string | undefined])[] = [];
    writeFileSync(git, '#!/bin/sh\n', { mode: 0o755 });
    const terminals: Readonly<Record<string, TerminalEnvironment>> = { 1: terminalWith({ PATH: bin }), 2: terminalWith() };
    const starts = opensOn({ ...POOL, traced: () => true, terminalOf: ([id = '']) => terminals[id], open: { ...LAUNCH, unasked: (file, { env }) => { read.push([file, env['PATH']]); return Promise.resolve(file === git ? NO : null); } } });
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
    const starts = opensOn({ ...POOL, repo, traced: () => true, terminalOf: () => terminalWith({ PATH: `node_modules/.bin:${process.env['PATH'] ?? ''}` }), open: { ...LAUNCH, unasked: (file) => { read.push(file); return Promise.resolve(null); } } });
    await starts.readGit(START, reads());
    expect(read).toEqual([join(bin, 'git')]);
  });

  it('is not where the terminal’s PATH has no git, though the workers’ own has', async () => {
    const { starts, notes } = noted({}, { terminalOf: () => terminalWith({ PATH: '/nowhere' }) });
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
    const starts = opensOn({ ...POOL, open: { ...LAUNCH, unasked: () => { read += 1; return Promise.resolve(null); } } });
    await starts.readGit({ ...START, ...start }, reads());
    expect(read).toBe(0);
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

  it('is possible in a repo where the machine confines, the setting opens and an adapter there may, one signed in to since included', () => {
    const there: Pick<WorkerAdapter, 'capability'>[] = [ADAPTER], here = (jail: Parameters<typeof couldOpen>[0]['jail']): readonly boolean[] => [REPO, '/other'].map((repo) => couldOpen({ jail, repo, adapters: () => there }));
    expect(here(ok('bwrap'))).toEqual([false, false]);
    holdSettings({ [REPO]: { ownWork: 'open' } });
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
