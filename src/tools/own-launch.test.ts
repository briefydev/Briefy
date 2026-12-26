// The launch the person's own line gets: what the CLI starts with, what Briefy asks about before the CLI's own check,
// and a push asked at git's own signal, whatever started it.
import { BORN } from '../workers/owner-mark.js';
import { MARKED_CLI } from '../workers/adapter.js';
import { branchesIn, remotePair, toolCtx, watchedCtx, went } from './fixture.js';
import { CONFIG_DIR } from '../workers/own-config.js';
import { projectAt } from './call-place.js';
import { decidedAt } from './own.js';
import { ownLaunch } from './own-launch.js';
import { takesYours } from './yours.js';
import type { ToolContext } from './types.js';
import type { OwnCall } from '../providers/types.js';
import { createOwnDoor } from '../harness/own-door.js';
import { editsDir } from '../harness/snapshot.js';
import { askingPermits } from '../harness/dispatch.js';
import { err, ok } from '../core/result.js';
import type { Way } from '../workers/worker-git.js';
import { quoted } from '../core/shell.js';
import { lastUndo } from '../core/undo.js';
import type { Stamped } from '../core/events.js';
import { NOT_DIALLED_HERE, type Profile } from '../core/profile.js';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { tempDir } from '../workers/fixture.js';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const line = (command: string): OwnCall => ({ kind: 'shell', command, asYou: true });
/** The reason as a prompt says it, whether or not it opens a sentence. */
const WHY = NOT_DIALLED_HERE.slice(1);
/** A CLI with no sandbox of its own on. */
const OFF = (): Promise<undefined> => Promise.resolve(undefined);
const NO_COMMANDS = { first: () => Promise.resolve(false), pushNamed: () => Promise.resolve(false) };
/** The door on `ctx`, a checked terminal's turn on full-auto, every card kept and answered `y`. */
const doorOn = (ctx: ToolContext, over: Partial<ToolContext> = {}) => {
  const cards: string[] = [], at = { turn: ctx.turnId };
  const turn: ToolContext = { ...ctx, turnHere: true, turnLine: 'go on', tasks: { ...ctx.tasks, profile: (): Profile => 'full-auto', dialledHere: () => true }, ask: (text) => { cards.push(text); return Promise.resolve('y'); }, ...over };
  const door = createOwnDoor({ permits: askingPermits, context: () => ({ ...turn, turnId: at.turn }) });
  if (door.asYou === undefined) throw new Error('the door has no launch of the person’s own');
  return { cards, door, asYou: door.asYou, at };
};

/** The person's launch started on a folder with a remote. */
const onRemote = async () => {
  const pair = await remotePair(), on = doorOn(toolCtx(pair.work));
  return { ...pair, ...on, ...await on.asYou.start(OFF) };
};

/** One more commit in `work`, or, with `--amend`, another in place of its last. */
const commit = (work: string, ...more: readonly string[]): Promise<boolean> => went(work, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'two', ...more], {});

/** The environment a session starts with. */
const startedWith = async (ctx = watchedCtx('own-launch').ctx): Promise<Readonly<Record<string, string>>> => { const { env, done } = await doorOn(ctx).asYou.start(OFF); done(); return env; };

describe('the person’s own launch', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each([[[]], [['.', 'node_modules/.bin']]])('is marked as a process the daemon started, so nothing it runs is taken for the person, with %j of the project, which hold no git, on the PATH', async (entries) => {
    vi.stubEnv('PATH', [...entries, process.env['PATH'] ?? ''].join(delimiter));
    const env = await startedWith();
    expect(env[BORN]).toBe('1');
  });

  it('is not given where git asks at no push', async () => {
    const launch = ownLaunch({ context: () => watchedCtx('own-launch').ctx, commands: NO_COMMANDS, asks: () => Promise.resolve(err('this git asks at no push')) });
    await expect(launch.start(OFF)).rejects.toThrow('this git asks at no push');
  });

  it('is not given where git asks from a hooks folder and the CLI’s own sandbox is on, and is on a git that needs no such folder', async () => {
    const ownSandbox = vi.fn((how?: string) => Promise.resolve(how));
    const start = (way: Way, how?: string): ReturnType<ReturnType<typeof ownLaunch>['start']> =>
      ownLaunch({ context: () => watchedCtx('own-launch').ctx, commands: NO_COMMANDS, asks: () => Promise.resolve(ok(way)) }).start(() => ownSandbox(how));
    await expect(start('folder', 'on by the setting x')).rejects.toThrow('that the CLI’s own sandbox, on by the setting x, may keep git from reading. Git 2.54 or later needs no such folder');
    ownSandbox.mockClear();
    (await start('config', 'on by the setting x')).done();
    expect(ownSandbox).not.toHaveBeenCalled();
    (await start('folder')).done();
  });

  it('is not given where the daemon’s environment, which its CLI has whole, keeps git from asking', async () => {
    vi.stubEnv('GIT_CONFIG_PARAMETERS', "'hook.briefy-push.enabled'='false' 'core.hooksPath'='/dev/null'");
    await expect(doorOn(watchedCtx('own-launch').ctx).asYou.start(OFF)).rejects.toThrow('did not run a hook set in config');
  });

  it('is not given where the git its commands find first is on an empty entry of the PATH, which is not started', async () => {
    const { ctx } = watchedCtx('own-launch'), ran = join(ctx.cwd, 'ran');
    writeFileSync(join(ctx.cwd, 'git'), `#!/bin/sh\ntouch ${JSON.stringify(ran)}\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${delimiter}${process.env['PATH'] ?? ''}`);
    await expect(doorOn(ctx).asYou.start(OFF)).rejects.toThrow(`${join(ctx.cwd, 'git')} was not checked`);
    expect(existsSync(ran)).toBe(false);
  });

  it('is given on a git of the project that an absolute entry of the PATH names', async () => {
    const { ctx } = watchedCtx('own-launch'), bin = join(ctx.cwd, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), '#!/bin/sh\n/bin/sh -c "$GIT_CONFIG_VALUE_1"\n', { mode: 0o755 });
    vi.stubEnv('PATH', bin);
    expect((await startedWith(ctx))[BORN]).toBe('1');
  });

  /** The rows that name another git. */
  const rows = (events: readonly Stamped[]): readonly string[] => events.flatMap((e) => (e.type === 'turn.unmodeled' && e.kind === 'another git' ? [e.text] : []));

  it('says on the row of the first turn that makes a call which other git on the PATH asks at no push', async () => {
    const other = await tempDir(), { ctx, events } = watchedCtx('own-launch'), { asYou } = doorOn(ctx);
    writeFileSync(join(other, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${process.env['PATH'] ?? ''}${delimiter}${other}`);
    (await asYou.start(OFF)).done();
    expect(await asYou.first('u1', line('ls'), false)).toBe(false);
    await vi.waitFor(() => { expect(rows(events)).toContainEqual(expect.stringContaining(`${join(other, 'git')} did not run a hook set in config`)); }, { timeout: 15_000 });
  }, 20_000);

  /** One session's launch and its first call, on a git that asks in `way`; what is said of the others ends with `last`, so
   *  what the look said before it has been counted. */
  const looked = async ({ ctx, events }: ReturnType<typeof watchedCtx>, way: Way, last: string): Promise<void> => {
    const launch = ownLaunch({ context: () => ctx, commands: NO_COMMANDS, asks: () => Promise.resolve(ok(way)), others: (_folder, asks) => Promise.resolve(['one git asks at no push', `${last}, by its ${asks}`]) });
    (await launch.start(OFF)).done();
    await launch.first('u1', { kind: 'read', path: join(ctx.cwd, 'notes.md') }, false);
    await vi.waitFor(() => { expect(rows(events)).toContain(`${last}, by its ${way}`); });
  };

  it('says it once, whichever of the chat’s sessions looks again', async () => {
    const watched = watchedCtx('own-launch');
    for (const last of ['the first look', 'the second look']) await looked(watched, 'config', last);
    expect(rows(watched.events)).toEqual(['one git asks at no push', 'the first look, by its config', 'the second look, by its config']);
  });

  it('says once, where pushes ask from a hooks folder, that hooks run as before and where to install them', async () => {
    const watched = watchedCtx('own-launch');
    for (const last of ['the first folder', 'the second folder']) await looked(watched, 'folder', last);
    expect(watched.events.flatMap((e) => (e.type === 'turn.unmodeled' && e.kind === 'git hooks' ? [e.text] : []))).toEqual([expect.stringMatching(/^To install git hooks, run the command yourself: type it with ! before it.*may fail on this git/u)]);
  });

  it('tells the model, where pushes ask from a hooks folder, that commands which install hooks are the user’s to run', async () => {
    const said = async (way: Way): Promise<string | undefined> => {
      const launched = await ownLaunch({ context: () => watchedCtx('own-launch').ctx, commands: NO_COMMANDS, asks: () => Promise.resolve(ok(way)) }).start(OFF);
      launched.done();
      return launched.said;
    };
    expect(await said('config')).toBeUndefined();
    expect(await said('folder')).toContain('The user runs it with ! before the line, or in their own terminal.');
  });

  it('adds its push hook after the git settings the daemon’s environment holds', async () => {
    for (const [name, value] of Object.entries({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.nickname', GIT_CONFIG_VALUE_0: 'ann' })) vi.stubEnv(name, value);
    const env = await startedWith();
    expect([env['GIT_CONFIG_KEY_0'], env['GIT_CONFIG_KEY_1']]).toEqual([undefined, 'hook.briefy-push.event']);
  });

  it.each(['full-auto', 'auto-edits', 'manual', 'plan'] as const)('has the CLI check as %s says', (dial) => {
    const { ctx } = watchedCtx('own-launch');
    expect(doorOn(ctx, { tasks: { ...ctx.tasks, profile: () => dial, dialledHere: () => true } }).asYou.dial()).toBe(dial);
  });

  it('has the CLI ask at each call from when another client moves the dial, a turn that is running included, until it is set at this machine', async () => {
    const { ctx } = watchedCtx('own-launch'), dial: { profile: Profile; here: boolean } = { profile: 'full-auto', here: true };
    const { asYou, door, cards } = doorOn(ctx, { tasks: { ...ctx.tasks, profile: () => dial.profile, dialledHere: () => dial.here } });
    const session = door.apart?.(() => true, 'yours'), edit = { kind: 'edit', path: 'a.ts' } as const, handed = { reason: '', person: true };
    if (session === undefined) throw new Error('the door has no session of its own');
    // What the CLI hands back is the user's to answer on every dial; only the reason differs.
    const says = async (): Promise<readonly unknown[]> => { cards.length = 0; await session.permit(edit, undefined, 'u1', handed); return [asYou.dial(), cards.map((card) => card.includes(WHY))]; };
    expect(await says()).toEqual(['full-auto', [false]]);
    dial.here = false;
    expect(await says()).toEqual(['manual', [true]]);
    // The same position, set again at this machine.
    dial.here = true;
    expect(await says()).toEqual(['full-auto', [false]]);
    Object.assign(dial, { profile: 'plan', here: false });
    expect(asYou.dial()).toBe('plan');
  });

  it('gives that reason only where the position in force would have let the call through', async () => {
    const { ctx } = watchedCtx('own-launch'), { door, cards } = doorOn(ctx, { tasks: { ...ctx.tasks, profile: () => 'full-auto', dialledHere: () => false, shadow: () => ({ state: 'shadow', line: '', mayConfirm: true }) } });
    const session = door.apart?.(() => true, 'yours'), handed = { reason: 'it may write', person: true };
    for (const call of [line('npm test'), { kind: 'edit', path: 'a.ts' } as const]) await session?.permit(call, undefined, 'u1', handed);
    expect(cards.map((card) => card.includes(WHY))).toEqual([false, true]);
  });

  it('says why a call the CLI’s own check hands over is asked, where the dial was set elsewhere', async () => {
    const { ctx } = watchedCtx('own-launch'), { door, cards } = doorOn(ctx, { tasks: { ...ctx.tasks, profile: () => 'full-auto', dialledHere: () => false } });
    await door.apart?.(() => true, 'yours').permit(line('npm test'), undefined, 'u1', { reason: 'it may write', person: true });
    expect(cards).toEqual([expect.stringContaining(WHY)]);
  });

  it('asks before the CLI’s check at a publish and a secret, and leaves every other call to it', async () => {
    const { dir, ctx } = watchedCtx('own-launch'), { asYou } = doorOn(ctx);
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.env'), 'KEY=1\n');
    const first = (call: OwnCall, drifted = false): Promise<boolean> => asYou.first('u1', call, drifted);
    expect([await first(line('git push origin main')), await first(line('cat .env')), await first({ kind: 'read', path: join(homedir(), '.ssh', 'id_rsa') })]).toEqual([true, true, true]);
    expect([await first(line('ls')), await first(line('npm test')), await first({ kind: 'read', path: 'a.ts' }), await first({ kind: 'edit', path: 'a.ts' })]).toEqual([false, false, false, false]);
    // In another mode than the dial's, all but a look is asked.
    expect([await first(line('ls'), true), await first(line('npm test'), true), await first({ kind: 'edit', path: 'a.ts' }, true)]).toEqual([false, true, true]);
  });

  // The CLI goes on asking; the person's "always" answers it, for that very call and in this session alone.
  it('offers "always" on what the CLI asks about, and asks each time at a publish, a secret and a deletion', async () => {
    const { ctx, dir } = watchedCtx('own-launch'), offered: (readonly string[])[] = [], dial: { profile: Profile } = { profile: 'full-auto' };
    writeFileSync(join(dir, '.env'), 'KEY=1\n');
    const { door } = doorOn(ctx, { tasks: { ...ctx.tasks, profile: () => dial.profile, dialledHere: () => true }, ask: (_text, options) => { offered.push(options); return Promise.resolve(options.find((option) => option.startsWith('always')) ?? 'y'); } });
    const yours = door.apart?.(() => true, 'yours'), boxed = door.apart?.(() => true, 'sandbox'), handed = { reason: 'it may write', person: true };
    if (yours === undefined || boxed === undefined) throw new Error('the door has no session of its own');
    /** What each prompt of these calls offered, those that raised none left out. */
    const prompts = async (on: typeof yours, calls: readonly OwnCall[], asked: Parameters<typeof on.permit>[3] = handed): Promise<readonly (readonly string[])[]> => { offered.length = 0; for (const call of calls) expect(await on.permit(call, undefined, 'u1', asked)).toBeNull(); return [...offered]; };
    const each: readonly OwnCall[] = [line('npm test'), { kind: 'edit', path: 'a.ts' }, { kind: 'read', path: 'b.ts' }, { kind: 'other', name: 'mcp__docs__create', input: {} }, { kind: 'other', name: 'NewTool', input: { to: 'x' }, unknown: true }];
    const always = ['allow', 'deny', 'always'], everyCall = ['allow', 'deny', 'always, for every call of this tool'], once = ['y', 'n'];
    // Asked while the turn plans, nothing is kept, and what is kept is not used.
    dial.profile = 'manual';
    expect(await prompts(yours, [line('npm test')], { ...handed, planning: 'still planning' })).toEqual([once]);
    dial.profile = 'full-auto';
    expect(await prompts(yours, each)).toEqual([always, always, always, everyCall, always]);
    // Its words said every call, so another input of a server's tool raises no prompt.
    expect(await prompts(yours, [{ kind: 'other', name: 'mcp__docs__create', input: { title: 'b' } }])).toEqual([]);
    expect(await prompts(yours, each)).toEqual([]);
    dial.profile = 'plan';
    expect(await prompts(yours, [line('npm test')])).toEqual([once]);
    dial.profile = 'full-auto';
    // Another line, file or input is another call; the sandboxed session has its own.
    expect(await prompts(yours, [line('npm test -- a'), { kind: 'edit', path: 'c.ts' }, { kind: 'other', name: 'NewTool', input: { to: 'y' }, unknown: true }])).toEqual([always, always, always]);
    expect(await prompts(boxed, each)).toEqual(each.map(() => once));
    const limits: readonly OwnCall[] = [line('git push'), line('cat .env'), line('rm -f /etc/hosts'), { kind: 'read', path: '.env' }, { kind: 'edit', path: '/etc/hosts' }];
    expect(await prompts(yours, [...limits, ...limits])).toEqual([...limits, ...limits].map(() => once));
    // A search kept so covers none that is held to a file of secrets.
    const search = (files: readonly string[]): OwnCall => ({ kind: 'read', path: 'src', files });
    expect(await prompts(yours, [search([]), search([]), search(['src/.env'])])).toEqual([always, once]);
  });

  it.each([
    ['.', ['.env'], true], ['.', ['**/.env'], true], ['.', ['.env*'], true], ['.', ['*.ts', '.env.local'], true], ['.', ['*.pem'], true], ['.env', [], true], [join(homedir(), '.ssh'), [], true], [homedir(), [join(homedir(), '.ssh/*')], true],
    ['.', [], false], ['src', [], false], ['.', ['*'], false], ['.', ['**/*'], false], ['.', ['**/*.ts'], false], ['.', ['*.ts', '*.tsx'], false], ['.', ['src/**'], false], ['.', ['.github/**'], false],
    ['.', ['*.json', '*.md'], false], ['.', ['.env.example'], false], [homedir(), [join(homedir(), '**/*.ts')], false],
  ] as const)('weighs a search of %s held to %j as a read of each', async (path, files, asks) => {
    const { ctx } = watchedCtx('own-launch');
    expect(await doorOn(ctx).asYou.first('u1', { kind: 'read', path, files }, false)).toBe(asks);
  });

  it('asks nothing of a search of a project for lying in a hidden folder, and asks where logins are kept', async () => {
    const { ctx } = watchedCtx('own-launch'), app = join(homedir(), '.briefy-none', 'app');
    const asks = (cwd: string, path = '.', ...files: readonly string[]): Promise<boolean> => doorOn(ctx, { cwd }).asYou.first('u1', { kind: 'read', path, files }, false);
    expect([await asks(app), await asks(app, app), await asks(app, '.', '**/*.ts')]).toEqual([false, false, false]);
    expect([await asks(app, '.', '.env'), await asks(app, '.', '../other/a.ts'), await asks(app, join(homedir(), '.ssh'))]).toEqual([true, true, true]);
    expect([await asks(join(homedir(), '.ssh')), await asks(join(homedir(), '.aws'))]).toEqual([true, true]);
    // A project that holds a place for logins is searched as one.
    vi.stubEnv('GH_CONFIG_DIR', join(app, 'gh'));
    try { expect(await asks(app)).toBe(true); } finally { vi.unstubAllEnvs(); }
  });

  it('names in its prompt the secret file a search is held to', async () => {
    const { dir, ctx } = watchedCtx('own-launch'), { door, cards } = doorOn(ctx);
    await door.permit({ kind: 'read', path: 'src', files: ['src/*.ts', 'src/.env'] }, undefined, 'u1', { reason: '', person: true });
    expect(cards).toEqual([expect.stringContaining(`read ${join(dir, 'src', '.env')}? It holds secrets.`)]);
  });

  it('asks about all but a look on plan', async () => {
    const { ctx } = watchedCtx('own-launch'), { asYou } = doorOn(ctx, { tasks: { ...ctx.tasks, profile: () => 'plan', dialledHere: () => true } });
    expect([await asYou.first('u1', line('ls'), false), await asYou.first('u1', line('npm test'), false)]).toEqual([false, true]);
  });

  it('keeps the project before a command that may write, so ^Z reaches it with no card', async () => {
    const { dir, ctx, events } = watchedCtx('own-launch'), { door, asYou, cards } = doorOn(ctx);
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'notes.md'), 'mine\n');
    door.seen('u1', line('rm notes.md'), { name: 'shell', input: { command: 'rm notes.md' } });
    expect(await asYou.first('u1', line('rm notes.md'), false)).toBe(false);
    rmSync(join(dir, 'notes.md'));
    door.said('u1', '', false);
    await vi.waitFor(() => { expect(events.filter((e) => e.type === 'chat.ran')).toHaveLength(1); });
    expect([cards, lastUndo(events).kind]).toEqual([[], 'call']);
  });

  it('keeps the project once for a command its CLI asks about too, by the call’s id, and anew for another', async () => {
    const { dir, ctx } = watchedCtx('own-launch'), { door, asYou } = doorOn(ctx), command = 'touch made';
    mkdirSync(join(dir, '.git'));
    const copies = (): number => (existsSync(editsDir()) ? readdirSync(editsDir()).length : 0), before = copies(), made: number[] = [];
    await asYou.first('u1', line(command), false);
    for (const id of ['u1', 'u2']) {
      expect(await door.permit({ kind: 'shell', command }, undefined, id)).toBeNull();
      made.push(copies() - before);
    }
    expect(made).toEqual([1, 2]);
  });

  it('asks at a push whatever started it, and once where the command’s own card already named it', async () => {
    const { work, remote, door, asYou, cards, env, done } = await onRemote();
    try {
      expect(await went(work, ['push', 'origin', 'HEAD:by-a-script'], env)).toBe(true);
      expect(cards).toEqual([expect.stringContaining('it publishes: git sends HEAD to refs/heads/by-a-script')]);
      const named = line('git push origin HEAD:named');
      expect(await asYou.first('u2', named, false)).toBe(true);
      expect(await door.permit(named, undefined, 'u2', { reason: '', person: true })).toBeNull();
      expect(cards).toHaveLength(2);
      expect(await went(work, ['push', 'origin', 'HEAD:named'], env)).toBe(true);
      expect(cards).toHaveLength(2);
      // The yes was for that one push.
      expect(await went(work, ['push', 'origin', 'HEAD:another'], env)).toBe(true);
      expect(cards).toHaveLength(3);
      expect(branchesIn(remote).split('\n').sort()).toEqual(['another', 'by-a-script', 'named']);
    } finally { done(); }
  });

  it('asks once for a line with a push and a CLI’s own push or billed command, and a post’s own pushes by themselves', async () => {
    const { work, door, asYou, cards, env, done } = await onRemote();
    const yes = async (id: string, command: string): Promise<void> => { await asYou.first(id, line(command), false); expect(await door.permit(line(command), undefined, id, { reason: '', person: true })).toBeNull(); };
    try {
      for (const [i, beside] of ['qwen autofix-pr push 5', `${MARKED_CLI.program} ultrareview 5`].entries()) {
        const branch = `HEAD:named-${String(i)}`;
        await yes(branch, `git push origin ${branch} && ${beside}`);
        expect(await went(work, ['push', 'origin', branch], env)).toBe(true);
        expect(cards).toHaveLength(i + 1);
      }
      await yes('post', 'copilot -p hi --share-gist');
      expect(await went(work, ['push', 'origin', 'HEAD:by-its-run'], env)).toBe(true);
      expect(cards.slice(2)).toEqual([expect.stringContaining('It posts what others can read'), expect.stringContaining('git sends HEAD to refs/heads/by-its-run')]);
    } finally { done(); }
  });

  it('lets a push with nothing to send go with no card', async () => {
    const { work, cards, env, done } = await onRemote();
    try {
      const push = ['push', 'origin', 'HEAD:main'];
      expect([await went(work, push, env), await went(work, push, env)]).toEqual([true, true]);
      expect(cards).toHaveLength(1);
    } finally { done(); }
  });

  it('reads a call made in a worktree of the project from there: the branch it pushes, the files it loses and the file it edits', async () => {
    const { work, remote, door, asYou, cards, env, done } = await onRemote(), tree = join(work, CONFIG_DIR, 'worktrees', 'side');
    try {
      expect(await went(work, ['worktree', 'add', '-q', '-b', 'side', tree], {})).toBe(true);
      expect(await commit(tree)).toBe(true);
      const from = (command: string): OwnCall => ({ kind: 'shell', command, asYou: true, from: tree }), handed = { reason: '', person: true };
      expect(await asYou.first('u1', from('git push origin HEAD:side'), false)).toBe(true);
      expect(await door.permit(from('git push origin HEAD:side'), undefined, 'u1', handed)).toBeNull();
      // The yes was for the worktree's branch, so the push as git starts it there is the one it named.
      expect(await went(tree, ['push', 'origin', 'HEAD:side'], env)).toBe(true);
      expect([cards.length, branchesIn(remote)]).toEqual([1, 'side']);
      const lost = await takesYours(tree, 'rm -rf ../side', { temp: null, since: Date.now() + 60_000, project: await projectAt(work, tree) });
      expect(lost?.names).toEqual([expect.stringMatching(/\/worktrees\/side\/\.git$/u)]);
      expect([await projectAt(work, tree), await projectAt(work, join(work, CONFIG_DIR)), await projectAt(work, undefined)]).toEqual([tree, work, work]);
      const edit: OwnCall = { kind: 'edit', path: join(tree, 'a.ts'), from: tree };
      expect(await asYou.first('u2', edit, false)).toBe(false);
      expect(await door.permit(edit, undefined, 'u2', handed)).toBeNull();
      expect(cards.at(-1)).toBe(`change ${join(tree, 'a.ts')}?`);
    } finally { done(); }
  });

  /** The person's session on a project with a worktree, each card's options and words kept, and each that can be kept for good kept so. */
  const inWorktree = async () => {
    const { work } = await remotePair(), tree = join(work, CONFIG_DIR, 'worktrees', 'side'), offered: (readonly string[])[] = [], said: string[] = [];
    expect(await went(work, ['worktree', 'add', '-q', '-b', 'side', tree], {})).toBe(true);
    const ctx = toolCtx(work), { door, asYou } = doorOn(ctx, { ask: (text, options) => { said.push(text); offered.push(options); return Promise.resolve(options.includes('always') ? 'always' : 'y'); } });
    const yours = door.apart?.(() => true, 'yours');
    if (yours === undefined) throw new Error('the door has no session of its own');
    /** What the prompt of this call offered, or null where it raised none. */
    const prompt = async (call: OwnCall): Promise<readonly string[] | null> => { offered.length = 0; expect(await yours.permit(call, undefined, 'u1', { reason: '', person: true })).toBeNull(); return offered[0] ?? null; };
    return { work, tree, ctx, asYou, said, prompt };
  };
  const ALWAYS = ['allow', 'deny', 'always'], ONCE = ['y', 'n'];
  const ranFrom = (command: string, from: string): OwnCall => ({ kind: 'shell', command, asYou: true, from });

  it('holds an "always" for a command in the project and its worktrees, but for no push, deletion or secret there', async () => {
    const { work, tree, prompt } = await inWorktree();
    writeFileSync(join(tree, '.env'), 'SERVICE_KEY=held\n');
    expect([await prompt(line('npm test')), await prompt(ranFrom('npm test', tree)), await prompt(ranFrom('npm test', join(work, CONFIG_DIR)))]).toEqual([ALWAYS, null, null]);
    for (const command of ['git push', 'cat .env', 'rm -f /etc/hosts']) expect([await prompt(ranFrom(command, tree)), await prompt(ranFrom(command, tree))]).toEqual([ONCE, ONCE]);
  });

  it('holds an "always" for a command in any other folder there alone', async () => {
    const { prompt } = await inWorktree(), other = await tempDir(), third = await tempDir();
    expect([await prompt(ranFrom('npm test', other)), await prompt(ranFrom('npm test', other))]).toEqual([ALWAYS, null]);
    expect([await prompt(ranFrom('npm test', third)), await prompt(line('npm test'))]).toEqual([ALWAYS, ALWAYS]);
  });

  it('searches a worktree of the project with no card, as the project it is, and asks about a file of secrets there', async () => {
    const { work, tree, ctx, asYou } = await inWorktree();
    const search = (path: string, file: string): Extract<OwnCall, { readonly kind: 'read' }> => ({ kind: 'read', path, files: [join(path, file)], from: tree });
    expect([(await decidedAt(ctx, search(tree, '*.ts'))).cwd, (await decidedAt(ctx, search(work, '*.ts'))).cwd]).toEqual([tree, work]);
    expect([await asYou.first('u1', search(tree, '*.ts'), false), await asYou.first('u1', search(tree, '.env'), false)]).toEqual([false, true]);
  });

  it('names whole the files a call made in a worktree deletes or moves, each from the folder it runs in', async () => {
    const { work, tree, said, prompt } = await inWorktree(), from = join(tree, 'src');
    mkdirSync(from);
    await prompt({ kind: 'edit', path: join(from, 'a.ts'), from, does: 'delete' });
    await prompt({ kind: 'edit', path: join(from, 'a.ts'), from, does: { move: 'a.ts', to: '../b.ts' } });
    await prompt({ kind: 'edit', path: join(work, 'c.ts'), from, does: { move: 'a.ts', to: join(work, 'c.ts') } });
    expect(said).toEqual([
      expect.stringContaining(`delete ${join(from, 'a.ts')}?`),
      expect.stringContaining(`move ${join(from, 'a.ts')} to ${join(tree, 'b.ts')}?`),
      expect.stringContaining(`move ${join(from, 'a.ts')} to ${join(work, 'c.ts')}?`),
    ]);
  });

  it('keeps the worktree that a post is made from, so ^Z takes back what its run changes there', async () => {
    const { tree, ctx } = await inWorktree(), { door } = doorOn(ctx), kept: string[] = [], post = ranFrom('copilot -p hi --share-gist', tree);
    ctx.bus.subscribe((e) => { if (e.type === 'chat.ran') kept.push(e.root); });
    door.seen('u1', post, { name: 'shell', input: {} });
    expect(await door.permit(post, undefined, 'u1', { reason: '', person: true })).toBeNull();
    writeFileSync(join(tree, 'made.md'), 'by its run\n');
    door.said('u1', '', false);
    await vi.waitFor(() => { expect(kept).toEqual([tree]); });
  });

  it('takes a yes for the one push it named: another that starts first asks by itself, and leaves that yes as it was', async () => {
    const { work, remote, door, asYou, cards, env, done } = await onRemote();
    try {
      const approved = line('git push -u origin HEAD:mine');
      await asYou.first('u1', approved, false);
      expect([await door.permit(approved, undefined, 'u1', { reason: '', person: true }), cards.length]).toEqual([null, 1]);
      // The approved command is the only one running here; the push that starts is a script's, left running before it.
      expect(await went(work, ['push', 'origin', 'HEAD:other'], env)).toBe(true);
      expect(cards).toEqual([cards[0], expect.stringContaining('git sends HEAD to refs/heads/other')]);
      expect(await went(work, ['push', '-u', 'origin', 'HEAD:mine'], env)).toBe(true);
      expect([cards.length, branchesIn(remote).split('\n').sort()]).toEqual([2, ['mine', 'other']]);
    } finally { done(); }
  });

  it('ends a yes with the turn it was given in: after a command that was stopped, the same push asks again', async () => {
    const { work, remote, door, at, cards, env, done } = await onRemote();
    try {
      const push = line('git push origin HEAD:mine'), shown = { name: 'shell', input: {} };
      door.seen('u1', push, shown);
      expect(await door.permit(push, undefined, 'u1', { reason: '', person: true })).toBeNull();
      // Stopped: no answer of it ever came back.
      at.turn = 't2';
      door.seen('u2', line('ls'), shown);
      expect([await went(work, ['push', 'origin', 'HEAD:mine'], env), cards.length, branchesIn(remote)]).toEqual([true, 2, 'mine']);
    } finally { done(); }
  });

  it.each([
    ['asks where a yes to a plain push is followed by one that replaces commits', 'git push origin HEAD:line', ['--force'], 2],
    ['asks the same where the ref itself is forced', 'git push origin HEAD:line', ['+HEAD:line'], 2],
    ['runs the replacing push a yes was given to, by its flag', 'git push --force origin HEAD:line', ['--force'], 1],
    ['…or by its ref', 'git push origin +HEAD:line', ['+HEAD:line'], 1],
    ['asks where the yes was to replace commits at another ref', 'git push --force-with-lease=other origin HEAD:line', ['--force'], 2],
    ['runs a plain push that only adds, after a yes to it', 'git push origin HEAD:line', [], 1],
  ] as const)('%s', async (_what, approved, how, asked) => {
    const { work, door, cards, env, done } = await onRemote();
    try {
      expect(await commit(work)).toBe(true);
      expect(await went(work, ['push', 'origin', 'HEAD:line'], {})).toBe(true);
      expect(await commit(work, ...(how.length === 0 ? [] : ['--amend', '-m', 'two again']))).toBe(true);
      expect(await door.permit(line(approved), undefined, 'u1', { reason: '', person: true })).toBeNull();
      const refs = how.filter((h) => h.startsWith('+'));
      expect(await went(work, ['push', ...how.filter((h) => !h.startsWith('+')), 'origin', ...(refs.length === 0 ? ['HEAD:line'] : refs)], env)).toBe(true);
      expect(cards).toHaveLength(asked);
      if (asked === 2) expect(cards[1]).toContain('and replaces commits on the remote at refs/heads/line');
    } finally { done(); }
  });

  it('says of a push only what holds in every folder its command can be in, and has git ask in another repo', async () => {
    const { work, door, cards, env, done } = await onRemote(), other = (await remotePair()).work;
    const asked = (command: string, id: string): Promise<string | null> => door.permit(line(command), undefined, id, { reason: '', person: true });
    try {
      for (const repo of [work, other]) expect([await went(repo, ['push', 'origin', 'HEAD:line'], {}), await commit(repo, '--amend', '-m', 'two again')]).toEqual([true, true]);
      expect(await asked(`cd ${quoted(other)} && git push --force origin HEAD:line`, 'u1')).toBeNull();
      expect(cards).toEqual([expect.not.stringContaining('replace commits')]);
      expect(await went(other, ['push', '--force', 'origin', 'HEAD:line'], env)).toBe(true);
      expect(cards).toEqual([cards[0], expect.stringContaining('and replaces commits on the remote at refs/heads/line')]);
      // A folder of the same repo: its card says the commits, and git asks no more.
      mkdirSync(join(work, 'sub'));
      expect(await asked('cd sub && git push --force origin HEAD:line', 'u2')).toBeNull();
      expect(cards[2]).toContain('may replace commits on the remote at refs/heads/line');
      expect([await went(work, ['push', '--force', 'origin', 'HEAD:line'], env), cards.length]).toEqual([true, 3]);
    } finally { done(); }
  });

  it('runs the push that replaces a tag on the one yes it was given', async () => {
    const { work, door, cards, env, done } = await onRemote(), push = ['push', '--force', 'origin', 'HEAD:refs/tags/v1'];
    try {
      expect([await went(work, push, {}), await commit(work)]).toEqual([true, true]);
      expect(await door.permit(line(`git ${push.join(' ')}`), undefined, 'u1', { reason: '', person: true })).toBeNull();
      expect([await went(work, push, env), cards.length]).toEqual([true, 1]);
    } finally { done(); }
  });

  // The yes is to the commits its card named: where the remote holds another since, it asks again.
  it.each([
    ['a replacing push whose branch moved on the remote since its card', { first: 'HEAD:line', approved: 'git push --force origin HEAD:line', push: ['--force', 'origin', 'HEAD:line'], said: /at refs\/heads\/line \(last seen at [0-9a-f]{7}\)/u, asked: 'and replaces commits on the remote at refs/heads/line' }],
    ['a tag that moved on the remote since its card', { first: 'HEAD:refs/tags/v1', approved: 'git push --force origin HEAD:refs/tags/v1', push: ['--force', 'origin', 'HEAD:refs/tags/v1'], said: /at refs\/tags\/v1 \(last seen at [0-9a-f]{7}\)/u, asked: 'and replaces commits on the remote at refs/tags/v1' }],
    ['a branch deleted, by the command that names it', { first: 'HEAD:line', approved: 'git push origin :line', push: ['origin', ':line'], said: /git push origin :line/u, asked: 'git sends (delete) to refs/heads/line' }],
    ['a branch deleted, after a yes to replace it', { first: 'HEAD:line', approved: 'git push --force origin HEAD:line', push: ['origin', ':line'], said: /at refs\/heads\/line/u, asked: 'git sends (delete) to refs/heads/line' }],
  ] as const)('asks at the push itself for %s', async (_what, { first, approved, push, said, asked }) => {
    const { work, door, cards, env, done } = await onRemote();
    try {
      expect([await commit(work), await went(work, ['push', 'origin', first], {}), await commit(work, '--amend', '-m', 'two again')]).toEqual([true, true, true]);
      expect(await door.permit(line(approved), undefined, 'u1', { reason: '', person: true })).toBeNull();
      expect([await went(work, ['push', '--force', 'origin', first], {}), await commit(work, '--amend', '-m', 'and again')]).toEqual([true, true]);
      expect(await went(work, ['push', ...push], env)).toBe(true);
      expect(cards).toEqual([expect.stringMatching(said), expect.stringContaining(asked)]);
    } finally { done(); }
  });

  it.each([
    ['by the branch’s own name', ['push', '-u', 'origin', 'HEAD'], [], 1],
    ['with nothing named, where the branch has its place', ['push'], ['-u'], 1],
    ['to a second address', ['push', 'origin', 'HEAD:x'], ['elsewhere'], 2],
  ] as const)('knows the push a yes was for %s', async (_how, args, setup, asked) => {
    const { work, remote, door, cards, env, done } = await onRemote();
    try {
      if (setup[0] === '-u') expect(await went(work, ['push', '-u', 'origin', 'HEAD'], {})).toBe(true);
      const call = line(`git ${args.join(' ')}`);
      expect(await door.permit(call, undefined, 'u1', { reason: '', person: true })).toBeNull();
      if (setup[0] === 'elsewhere') {
        expect(await went(work, ['clone', '-q', '--bare', remote, `${remote}-2`], {})).toBe(true);
        expect(await went(work, ['remote', 'set-url', 'origin', `${remote}-2`], {})).toBe(true);
      }
      expect(await commit(work)).toBe(true);
      expect(await went(work, args, env)).toBe(true);
      expect(cards).toHaveLength(asked);
    } finally { done(); }
  });
});
