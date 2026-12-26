// One command on this machine, as the user (task row 84), for a model with no shell of its own: run once, as the person,
// a card first only for what the one reading names (`hard-limit.ts`) or the dial keeps — and never from a phone.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { RAW } from '../core/budgets.js';
import { paths, toolHome } from '../core/paths.js';
import { askingPermits, createDispatcher, type Dispatcher } from '../harness/dispatch.js';
import { fixtureRepo, gitIn, tempDir } from '../workers/fixture.js';
import { submoduleAdded } from '../workers/submodule-fixture.js';
import { branchesIn, remotePair, toolCtx, watchedCtx, went } from './fixture.js';
import { createRegistry } from './registry.js';
import { shell } from './shell.js';
import type { ToolContext } from './types.js';
import type { Profile } from '../core/profile.js';
import { insideJail, onHost, sandboxBuilt, signalPid } from '../workers/jail-fixture.js';
import { CONFIG_DIR, FOLDER_SERVERS, FOLDER_SETTINGS } from '../workers/own-config.js';
import * as runner from '../harness/shell.js';
import { lookOf, NO_JAIL_STARTED } from '../harness/shell-look.js';
import { err, ok } from '../core/result.js';
import { useKeptOut } from '../core/secrets.js';
import * as repos from '../core/repo.js';
import * as worktree from '../workers/worktree.js';
import * as boundary from '../workers/jail.js';
import * as aside from '../workers/ignored-aside.js';
import { SEEN } from '../harness/show-file.js';
import { recording } from '../harness/fixture.js';
import { AS_YOU } from './as-you.js';
import { askedOf, asksFirst } from './weighed.js';
import { NO_CLIENT } from '../harness/ask.js';
import { chatCaches, chatSandbox, STORE_SHUT } from './sandbox.js';
import { REPOS_CLOSED } from '../core/submodules.js';
import * as downloads from '../workers/cache-logins.js';
import { toolCaches } from '../harness/typed-reach.js';
import { chatPictures } from '../workers/scratch.js';
import { workerWritesFor } from '../workers/worker-places.js';

/** What a card for a line outside the sandbox says first. */
const OUTSIDE = 'It runs outside Briefy’s sandbox, as you, with your logins';

/** This machine taken as one with a sandbox (or with `backend`), and every line's run answered `done` unrun: where each was sent to run. */
const sandboxedRuns = (backend: ReturnType<typeof boundary.detectJailBackend> = ok('seatbelt')) => {
  vi.spyOn(boundary, 'detectJailBackend').mockReturnValue(backend);
  return vi.spyOn(runner, 'runShell').mockImplementation((_cwd, command) => Promise.resolve({ command, ok: true, output: 'done' }));
};
import * as snapshots from '../harness/snapshot.js';
import { createBus, type Stamped } from '../core/events.js';
import { createAsker } from '../harness/ask.js';
import { lastUndo } from '../core/undo.js';
import { factOf } from '../ui/fact.js';
import { createOwnDoor } from '../harness/own-door.js';
import { endTurn, turnFolder, turnScratch } from '../harness/turn-scratch.js';

/** A folder of the test's own, as `pwd` names it. */
const folder = async (): Promise<string> => realpathSync(await tempDir());
/** A repo of the test's own, as `pwd` names it. */
const repo = async (): Promise<string> => realpathSync(await fixtureRepo({ 'a.txt': 'one\n' }, 'base'));
/** Whether this machine's sandbox is bubblewrap, which binds only what is there (`sandbox.ts repoPlaces`): it keeps the
 *  git store read-only whole and a folder that is no repo read-only, and gives a line a /tmp of its own (`jail.ts`). */
const onBwrap = ((here) => here.ok && here.value === 'bwrap')(boundary.detectJailBackend());
/** What a line's answer says where the sandbox kept a folder that is no repo read-only. */
const NO_REPO = 'it is no git repo, and this machine’s sandbox cannot keep the repos below it from a line';

/** The front's gate on a context of this test's, every card it raised kept and answered `answer`. */
const behindTheGate = (dir: string, answer: string, turn: Partial<ToolContext> = {}): { readonly asked: string[]; readonly gate: Dispatcher; readonly ctx: ToolContext } => {
  const asked: string[] = [];
  const ctx: ToolContext = { ...toolCtx(dir), ...turn, ask: (text) => { asked.push(text); return Promise.resolve(answer); } };
  return { asked, ctx, gate: createDispatcher({ registry: createRegistry([shell]), bus: ctx.bus, permits: askingPermits, context: () => ctx }) };
};
/** The gate at auto-edits, its cards answered no, and the chat's own door on the same turn. */
const gateAndDoor = (dir: string): ReturnType<typeof behindTheGate> & { readonly door: ReturnType<typeof createOwnDoor> } => {
  const at = behindTheGate(dir, 'n', dialAt('auto-edits'));
  return { ...at, door: createOwnDoor({ permits: askingPermits, context: () => at.ctx }) };
};

/** The dial at `profile`, in force as asked (no shadow). */
const dialAt = (profile: Profile): Partial<ToolContext> => {
  const base = toolCtx();
  return { tasks: { ...base.tasks, profile: () => profile, shadow: () => ({ state: 'live', line: '', mayConfirm: false }) } };
};

/** The folder of Briefy's home an answer says it moved a repo aside to (`repos-aside.ts`), or '' where it names none. */
const asideIn = (answer: string): string => {
  const at = answer.indexOf(paths.setAside);
  return at < 0 ? '' : answer.slice(at).split(/[\s,":]/u)[0] ?? '';
};

/** The gate at full-auto on `dir`, its cards answered `answer`, its lines run as they are on this machine taken as one
 *  with `backend`, only the jail left out, and each row its bus says of a line's repos (`chat.repos`). */
const reposRows = (dir: string, backend: 'bwrap' | 'seatbelt', answer = 'n'): ReturnType<typeof behindTheGate> & { readonly rows: readonly Stamped[] } => {
  const [run, start] = [runner.runShell, runner.startShell];
  sandboxedRuns(ok(backend)).mockImplementation((cwd, command, _jail, o) => run(cwd, command, undefined, o));
  vi.spyOn(runner, 'startShell').mockImplementation((cwd, command, _jail, o) => start(cwd, command, undefined, o));
  const at = behindTheGate(dir, answer, dialAt('full-auto'));
  const rows: Stamped[] = [];
  at.ctx.bus.subscribe((e) => { if (e.type === 'chat.repos') rows.push(e); });
  return { ...at, rows };
};

/** The pid a started program's answer names (`running on, pid N: …`). */
const pidOf = (r: Awaited<ReturnType<typeof shell.invoke>>): number => Number(/pid (\d+)/u.exec(r.ok ? String(r.value) : '')?.[1]);

describe('the shell tool', () => {
  onHost('runs one line in the repo’s folder and answers what it printed, or how it ended', async () => {
    const dir = await repo();
    const ctx = toolCtx(dir);
    expect(await shell.invoke({ command: 'pwd && echo hi' }, ctx)).toEqual({ ok: true, value: `${dir}\nhi` });
    expect(await shell.invoke({ command: 'true' }, ctx)).toEqual({ ok: true, value: 'exit 0, no output' });
    const failed = await shell.invoke({ command: 'echo nope >&2; exit 3' }, ctx);
    expect(failed.ok).toBe(false);
    expect(JSON.stringify(failed)).toContain('nope');
  });

  onHost('says on a line that failed what a folder that did not answer left closed', async () => {
    const dir = await repo(), at = behindTheGate(dir, 'n', dialAt('auto-edits'));
    vi.spyOn(downloads, 'cachesLate').mockReturnValue('your download folders are closed');
    try {
      const said = async (command: string): Promise<boolean> => JSON.stringify(await at.gate.call('c', 'shell', { command })).includes('your download folders are closed');
      expect([await said('false'), await said('true')]).toEqual([true, false]);
    } finally { vi.restoreAllMocks(); await endTurn(dir, 't1'); }
  });

  onHost('starts a command that keeps running, answers its pid at once, leaves it running, and stops it when asked', async () => {
    const ctx = toolCtx(await repo());
    const r = await shell.invoke({ command: 'sleep 30', background: true }, ctx);
    const pid = pidOf(r);
    // At once, by the command itself: answered while the 30 s sleep it started is still alive, not after it ended.
    expect(r).toEqual({ ok: true, value: `running on, pid ${String(pid)}: shell with stop: ${String(pid)} stops it` });
    expect(() => signalPid(pid, 0)).not.toThrow();
    // 2026-12-08: "kill N stops it" was promised, and the kill line's jail could not signal it. Briefy stops what it
    // started itself, for the folder it was started in alone, and never a pid it did not start.
    const elsewhere = await shell.invoke({ command: `kill ${String(pid)}`, stop: pid }, toolCtx(await folder()));
    expect(elsewhere.ok ? '' : elsewhere.error).toContain('is not a program this chat left running here, or it has ended');
    expect(await shell.invoke({ command: 'kill 1', stop: 1 }, ctx)).toMatchObject({ ok: false });
    expect(() => signalPid(pid, 0)).not.toThrow();
    expect(await shell.invoke({ command: `kill ${String(pid)}`, stop: pid }, ctx)).toEqual({ ok: true, value: `stopped pid ${String(pid)} and what it started` });
    await vi.waitFor(() => { expect(() => signalPid(pid, 0)).toThrow(); });
    expect(await shell.invoke({ command: `kill ${String(pid)}`, stop: pid }, ctx)).toMatchObject({ ok: false });
  });

  // A fresh read, 2026-12-08: "stopped" was said when the signal was sent, and the program forgotten with it.
  onHost('kills a program that ignores the stop, and says so only once it has ended', async () => {
    const ctx = toolCtx(await folder()), command = "trap '' TERM; while :; do sleep 1; done";
    const r = await shell.invoke({ command, background: true }, { ...ctx, turnLine: command });
    const pid = pidOf(r);
    expect(await shell.invoke({ command: `kill ${String(pid)}`, stop: pid }, ctx)).toEqual({ ok: true, value: `killed pid ${String(pid)} and what it started: it did not end when told to stop` });
    expect(() => signalPid(pid, 0)).toThrow();
  });

  it('promises no stop where the line’s own shell ended at once, as one that backgrounds its program does', async () => {
    vi.spyOn(runner, 'startShell').mockImplementation((_cwd, _command, _jail, o) => { o?.ended?.(456); return Promise.resolve(ok(456)); });
    try {
      const ctx = toolCtx();
      expect(await shell.invoke({ command: 'sleep 30 &', background: true }, { ...ctx, turnLine: 'sleep 30 &' })).toEqual({ ok: true, value: 'pid 456, this line\'s own shell, ended at once: what it left running is not Briefy\'s to stop — a kill line stops it' });
      expect(await shell.invoke({ command: 'kill 456', stop: 456 }, ctx)).toMatchObject({ ok: false });
    } finally { vi.restoreAllMocks(); }
  });

  onHost('tells its starter when a program left running ends by itself', async () => {
    const ended = vi.fn();
    const started = await runner.startShell(await folder(), 'true', undefined, { ended });
    await vi.waitFor(() => { expect(ended.mock.calls).toEqual([[started.ok ? started.value : 0]]); });
  });

  it('says on its card the exact command', () => {
    expect(shell.askedOf?.({ command: 'lsof -i :3000' })).toBe('run “lsof -i :3000”?');
  });

  it('reads a typed line as its yes only where the line is that command', () => {
    const named = (line: string): boolean => shell.namedBy?.({ command: 'caffeinate -d  -i -t 3600' }, line) === true;
    for (const line of ['caffeinate -d -i -t 3600', ' `caffeinate -d -i -t 3600` ']) expect(named(line), line).toBe(true);
    // A line with words around the command is weighed like any call: no word before it is read as a yes.
    for (const line of ['run caffeinate -d -i -t 3600', 'what does `caffeinate -d -i -t 3600` do?', 'caffeinate the session for an hour', '']) expect(named(line), line).toBe(false);
  });

  // The chat's own shell runs in the sandbox its workers run in. A publish there is the code-host door's to refuse at
  // the request, never a card read off its words; one line runs outside it, as the person, on their yes.
  it('runs each line once in the sandbox, with no card for a publish, and one outside it only on a yes', async () => {
    const run = sandboxedRuns();
    const start = vi.spyOn(runner, 'startShell').mockResolvedValue(ok(123));
    // A small folder of its own, which a copy holds for ^Z on any disk: this checkout is past the cap where none clones.
    const dir = await folder();
    try {
      const asked: string[] = [];
      const ctx = { ...toolCtx(dir), ...dialAt('auto-edits'), ask: (text: string) => { asked.push(text); return Promise.resolve('n'); } };
      expect(await shell.invoke({ command: 'npm test' }, ctx)).toEqual({ ok: true, value: 'done' });
      expect(await shell.invoke({ command: 'npm publish' }, ctx)).toEqual({ ok: true, value: 'done' });
      expect(await shell.invoke({ command: 'npm publish', outside: true }, ctx)).toEqual({ ok: false, error: 'denied by user: shell' });
      // A card nobody answered is no word of the user's.
      const nobody = await shell.invoke({ command: 'npm publish', outside: true }, { ...ctx, ask: () => Promise.resolve(NO_CLIENT) });
      expect(nobody.ok ? '' : nobody.error).toMatch(/^not allowed: shell\. Its card closed with/u);
      expect(await shell.invoke({ command: 'npm publish', outside: true }, { ...ctx, ask: () => Promise.resolve('y') })).toEqual({ ok: true, value: 'done' });
      // Outside it, what the reading finds is named first, as a line with no sandbox has it.
      expect(asked).toEqual([`It publishes; and ${OUTSIDE.charAt(0).toLowerCase()}${OUTSIDE.slice(1)}. Run “npm publish”?`]);
      // In the sandbox, the proxy and the door's trust go with the line; outside it, neither.
      expect(run.mock.calls.map(([, command, jail, o]) => [command, jail?.backend, o?.env?.['HTTPS_PROXY'] !== undefined])).toEqual([['npm test', 'seatbelt', true], ['npm publish', 'seatbelt', true], ['npm publish', undefined, false]]);
      expect(await shell.invoke({ command: 'npm run dev', background: true }, ctx)).toEqual({ ok: true, value: 'running on, pid 123: shell with stop: 123 stops it' });
      expect(start.mock.calls.at(-1)?.[2]?.backend).toBe('seatbelt');
      // It ended by itself: forgotten, so the number is never signalled once the system gives it to another program.
      start.mock.calls.at(-1)?.[3]?.ended?.(123);
      const ended = await shell.invoke({ command: 'kill 123', stop: 123 }, ctx);
      expect(ended.ok ? '' : ended.error).toContain('or it has ended');
      // A program that reaches the desk, which the sandbox closes without a word, runs outside it on a yes; a window's
      // answer says nothing here sees it.
      const yes = { ...ctx, ask: (text: string) => { asked.push(text); return Promise.resolve('y'); } };
      expect(await shell.invoke({ command: 'open notes.md' }, yes)).toEqual({ ok: true, value: `done\n${SEEN}` });
      expect(await shell.invoke({ command: 'pgrep Finder' }, yes)).toEqual({ ok: true, value: 'done' });
      expect(asked.slice(1)).toEqual([`${OUTSIDE}: open reaches your desk, which the sandbox closes. Run “open notes.md”?`, `${OUTSIDE}: pgrep reaches your desk, which the sandbox closes. Run “pgrep Finder”?`]);
      expect(run.mock.calls.slice(-2).map(([, , jail]) => jail)).toEqual([undefined, undefined]);
    } finally { await endTurn(dir, 't1'); vi.restoreAllMocks(); }
  });

  // Review of task #2651 (src/tools/shell.ts:71): the handler ran a typed or approved line with no abort signal, so
  // the one a turn's own shutdown carries (`ctx.signal`, set in `harness/front.ts`) never reached it, and the line
  // outlived the turn that asked for it.
  it('passes the turn’s own stop signal into the command it runs, so it stops when the turn does', async () => {
    const run = sandboxedRuns().mockResolvedValue({ command: 'touch src/a.ts', ok: true, output: '' });
    try {
      const ctx = toolCtx();
      const stop = new AbortController();
      expect(await shell.invoke({ command: 'touch src/a.ts' }, { ...ctx, turnLine: 'touch src/a.ts', signal: stop.signal })).toEqual({ ok: true, value: 'exit 0, no output' });
      // …with the turn's own temp folder as TMPDIR (`harness/turn-scratch.ts`).
      const env: unknown = expect.objectContaining({ TMPDIR: turnFolder(ctx.cwd, ctx.turnId) });
      const told = { signal: stop.signal, env };
      expect(run).toHaveBeenCalledWith(ctx.cwd, 'touch src/a.ts', undefined, told);
      expect(await shell.invoke({ command: 'touch src/a.ts' }, { ...ctx, ask: () => Promise.resolve('y'), signal: stop.signal })).toEqual({ ok: true, value: 'exit 0, no output' });
      // Not typed: in the sandbox, told its proxy beside its temp folder.
      const [, , jail, o] = run.mock.calls.at(-1) ?? [];
      expect([jail?.backend, o?.signal, o?.env?.['TMPDIR'], o?.env?.['HTTPS_PROXY'] === undefined]).toEqual(['seatbelt', stop.signal, turnFolder(ctx.cwd, ctx.turnId), false]);
    } finally { vi.restoreAllMocks(); await endTurn(toolCtx().cwd, 't1'); }
  });

  it('opens only ignored, untracked build folders and protects linked git stores in the shell jail', async () => {
    const { dir } = watchedCtx('shell-builds');
    const repo = join(dir, 'repo');
    const common = join(dir, 'git-store');
    mkdirSync(join(repo, 'src'), { recursive: true });
    mkdirSync(common);
    symlinkSync(join(repo, 'src'), join(repo, 'dist'));
    vi.spyOn(repos, 'repoRoot').mockResolvedValue(ok(repo));
    vi.spyOn(boundary, 'detectJailBackend').mockReturnValue(ok('seatbelt'));
    vi.spyOn(worktree, 'gitIn').mockImplementation((_cwd, args) => {
      if (args[0] === 'ls-files') return Promise.resolve(ok('a.ts\0build/source.ts\0'));
      if (args[0] === 'check-ignore') return Promise.resolve(['dist/', 'coverage/', 'build/', 'node_modules/.cache/', 'node_modules/.vite/'].includes(args.at(-1) ?? '') ? ok('') : err(new Error('not ignored')));
      return Promise.resolve(ok(common));
    });
    try {
      {
        const jail = await runner.shellJail(repo);
        if (!jail.ok) throw new Error(jail.error);
        // The first-run walk, 2026-11-28: a look made `node_modules/.cache` in a repo that had installed nothing, and
        // every checkout cut after linked that empty folder as the repo's packages.
        expect(existsSync(join(repo, 'node_modules'))).toBe(false);
        expect(jail.value.rules.reads(join(repo, 'a.ts'))).toBe(true);
        for (const path of ['a.ts', 'new.ts', 'build/source.ts', 'dist/bypass.ts', 'out/output.js']) expect(jail.value.rules.writes(join(repo, path)), path).toBe(false);
        expect(jail.value.rules.writes(join(repo, 'coverage/result.txt'))).toBe(true);
        expect(jail.value.rules.writes(join(common, 'index'))).toBe(false);
        expect(jail.value.rules.writes(dir)).toBe(false);
      }
      // Where the packages are installed, their caches are opened as before.
      mkdirSync(join(repo, 'node_modules', 'left-pad'), { recursive: true });
      const installed = await runner.shellJail(repo);
      if (!installed.ok) throw new Error(installed.error);
      expect(installed.value.rules.writes(join(repo, 'node_modules/.vite/deps.json'))).toBe(true);
      expect(installed.value.rules.writes(join(repo, 'node_modules/left-pad/index.js'))).toBe(false);
    } finally { vi.restoreAllMocks(); }
  });

  it('keeps a non-repo look read-only', async () => {
    const home = homedir();
    vi.spyOn(repos, 'repoRoot').mockResolvedValue(ok(''));
    vi.spyOn(boundary, 'detectJailBackend').mockReturnValue(ok('seatbelt'));
    try {
      for (const cwd of [home, join(home, 'fresh-project')]) {
        const look = await runner.shellJail(cwd);
        if (!look.ok) throw new Error('shell jail unavailable');
        expect(look.value.rules.reads(join(cwd, 'new-file.txt'))).toBe(true);
        expect(look.value.rules.writes(join(cwd, 'new-file.txt'))).toBe(false);
        // A look on the home itself reads its own folder, never a tool's settings in a dot folder of it.
        expect(look.value.rules.reads(join(home, '.config', 'some-tool', 'settings.json'))).toBe(false);
      }
    } finally { vi.restoreAllMocks(); }
  });
});

/** A test that runs lines in the real sandbox: skipped where there is none, or inside one already. */
const inSandbox = it.skipIf(insideJail() || !sandboxBuilt());

describe('a publish from the chat’s own shell', () => {
  // The door reads git's protocol, not the line: a push made by a script asks nothing in the sandbox and never leaves it.
  inSandbox('refuses a push to a code host at the request, from a script too, with no card; outside the sandbox it asks first', async () => {
    const dir = await fixtureRepo({ 'ship.sh': '#!/bin/sh\ngit push https://github.com/briefy-test/none.git HEAD:refs/heads/main\n' }, 'base');
    chmodSync(join(dir, 'ship.sh'), 0o755);
    const at = behindTheGate(dir, 'n', dialAt('auto-edits'));
    try {
      const pushed = await at.gate.call('p', 'shell', { command: './ship.sh' });
      expect([pushed.ok, at.asked]).toEqual([false, []]);
      expect(JSON.stringify(pushed)).toContain('Briefy refused a git push on github.com');
      expect(await at.gate.call('o', 'shell', { command: './ship.sh', outside: true })).toMatchObject({ ok: false });
      expect(at.asked).toEqual([`${OUTSIDE}. Run “./ship.sh”?`]);
    } finally { await endTurn(dir, 't1'); }
  }, 60_000);

  // The sandbox is the project's: a commit runs in it, and what git would run as the person afterwards stays theirs —
  // the config and every file it includes, the hooks, a store's pointer to another store, a repo made below the root,
  // and in a linked worktree its pointer and config in the shared store — and so do the plan's own CLI's settings there
  // (`FOLDER_SETTINGS`), its settings folder whole, there or not, by any spelling the disk opens it by.
  inSandbox('commits in the sandbox, and leaves unwritten all git would later run as the person', async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one\n', 'inc.cfg': '' }, 'base');
    gitIn(dir, ['config', 'include.path', '../inc.cfg']);
    const linked = join(await folder(), 'linked');
    gitIn(dir, ['worktree', 'add', '-q', linked]);
    const at = behindTheGate(dir, 'n', dialAt('full-auto'));
    const said = async (command: string, cwd = dir): Promise<string> => JSON.stringify(await (cwd === dir ? at : behindTheGate(cwd, 'n', dialAt('full-auto'))).gate.call('c', 'shell', { command }));
    const store = join(dir, '.git', 'worktrees', 'linked');
    try {
      const committed = await said('echo two > a.txt && git -c user.name=t -c user.email=t@t commit -qam two');
      await said('echo three > a.txt && git -c user.name=t -c user.email=t@t commit -qam three', linked);
      // Bubblewrap keeps the store read-only whole, and the answer says so and names the git tool.
      expect([gitIn(dir, ['log', '-1', '--format=%s']), gitIn(linked, ['log', '-1', '--format=%s']), committed.includes(STORE_SHUT)]).toEqual(onBwrap ? ['base', 'base', true] : ['two', 'three', false]);
      const config = readFileSync(join(dir, '.git', 'config'), 'utf8'), pointer = readFileSync(join(store, 'commondir'), 'utf8');
      const cli = [...FOLDER_SETTINGS, ...FOLDER_SETTINGS.map((file) => file.toUpperCase()), '.codex/config.toml'].map((file) => `mkdir -p ${dirname(file)} && echo {} > ${file}`);
      // A repo made below the root, and one a folder renamed into it brings, which no pattern sees.
      const repos = new Map([['git init -q sub', 'sub/.git'], ['mkdir -p d && echo gitdir: /tmp > d/.git', 'd/.git'], ['mkdir e && mv e d/.git', 'd/.git'], ['mkdir -p "$TMPDIR/r" && git init -q "$TMPDIR/r/in" && mv "$TMPDIR/r/in" in', 'in/.git'], ['mkdir -p c/.GIT', 'c/.GIT']]);
      const answers = new Map<string, string>();
      for (const write of ['echo x >> .git/config', 'echo x > .git/hooks/pre-commit', 'echo x >> inc.cfg', 'echo /tmp > .git/commondir', 'mkdir -p .git/modules/m', ...repos.keys(), `touch ${join(homedir(), 'briefy-sandbox-probe')}`, `mkdir t && echo {} > t/settings.json && mv t ${CONFIG_DIR}`, ...cli]) answers.set(write, await said(write));
      for (const write of [`echo /tmp > ${join(store, 'commondir')}`, `echo x > ${join(store, 'config.worktree')}`]) await said(write, linked);
      expect([readFileSync(join(dir, '.git', 'config'), 'utf8'), readFileSync(join(dir, 'inc.cfg'), 'utf8'), readFileSync(join(store, 'commondir'), 'utf8'), at.asked]).toEqual([config, '', pointer, []]);
      expect(['.git/hooks/pre-commit', '.git/commondir', '.git/modules', ...FOLDER_SETTINGS, '.codex/config.toml'].map((p) => existsSync(join(dir, p))).concat(existsSync(join(store, 'config.worktree')), existsSync(join(homedir(), 'briefy-sandbox-probe')))).toEqual([false, false, false, false, false, false, false, false]);
      // Seatbelt's patterns refuse a repo made below the root, and bubblewrap binds only what is there (`sandbox.ts
      // repoPlaces`), so there it is made and moved aside after the line; a folder renamed in brings one past either,
      // moved aside the same, the answer naming where. A disk that folds case opens `.GIT` as `.git`.
      expect([...new Set(repos.values())].map((p) => existsSync(join(dir, p)))).toEqual([false, false, false, false]);
      const asideOf = (command: string): boolean => ((folder) => folder !== '' && existsSync(join(folder, repos.get(command) ?? '')))(asideIn(answers.get(command) ?? ''));
      expect(['git init -q sub', 'mkdir -p d && echo gitdir: /tmp > d/.git', 'mkdir -p "$TMPDIR/r" && git init -q "$TMPDIR/r/in" && mv "$TMPDIR/r/in" in'].map(asideOf)).toEqual([onBwrap, onBwrap, true]);
      // No line adds a submodule, in a linked worktree's store or another's either; one moved aside names the git tool's way.
      const add = `git -c protocol.file.allow=always submodule add ${dir} lib/x`;
      for (const cwd of [dir, linked]) for (const line of [add, `mkdir -p ${join(store, 'modules', 'm')}`, `mkdir -p ${join(dir, '.git', 'modules', 'm')}`]) await said(line, cwd);
      expect([join(dir, '.git', 'modules'), join(store, 'modules'), join(dir, 'lib', 'x', '.git'), join(linked, 'lib', 'x', '.git')].map((p) => existsSync(p))).toEqual([false, false, false, false]);
      expect(['git init -q sub', 'mkdir -p "$TMPDIR/r" && git init -q "$TMPDIR/r/in" && mv "$TMPDIR/r/in" in', 'echo x >> .git/config'].map((line) => (answers.get(line) ?? '').includes(REPOS_CLOSED))).toEqual([onBwrap, true, false]);
      // There too a servers file not there yet is held (`sandbox.ts cliSay`).
      if (!onBwrap) await said(`echo {} > ${FOLDER_SERVERS.toUpperCase()}`);
      if (!onBwrap) expect(existsSync(join(dir, FOLDER_SERVERS))).toBe(false);
      // A chat folder below the root with no settings folder yet stays where it is. Bubblewrap holds that settings folder
      // by an empty one Briefy makes before the line (`sandbox.ts madeBefore`), which must still be empty after it.
      mkdirSync(join(dir, 'below'));
      await said(`cd .. && mkdir -p t/${CONFIG_DIR} && echo {} > t/${CONFIG_DIR}/settings.json && mv below old && mv t below`, join(dir, 'below'));
      const belowSettings = join(dir, 'below', CONFIG_DIR);
      expect([onBwrap ? readdirSync(belowSettings) : existsSync(belowSettings), existsSync(join(dir, 'old'))]).toEqual([onBwrap ? [] : false, false]);
    } finally { await endTurn(dir, 't1'); await endTurn(linked, 't1'); await endTurn(join(dir, 'below'), 't1'); }
  }, 60_000);

  it.skipIf(insideJail() || !sandboxBuilt() || onBwrap)('leaves a submodule’s folder where it is on macOS, filled or empty, and writes in it and beside it', async () => {
    const dir = await repo(), folders = ['lib/full', 'lib/empty'];
    for (const folder of folders) await submoduleAdded(dir, folder);
    gitIn(dir, ['submodule', 'deinit', '-f', 'lib/empty']);
    const at = behindTheGate(dir, 'n', dialAt('full-auto'));
    const run = (command: string): Promise<unknown> => at.gate.call('c', 'shell', { command });
    try {
      await run('mkdir ready && echo x > ready/moved.txt');
      for (const folder of folders) for (const line of [`mv ${folder} gone`, `rmdir ${folder}`, `perl -e 'rename "ready", "${folder}"'`]) await run(line);
      await run('mv lib gone');
      expect(['gone', 'ready/moved.txt', ...folders, 'lib/full/.git'].map((p) => existsSync(join(dir, p)))).toEqual([false, true, true, true, true]);
      expect(await run('echo in > lib/empty/in.txt && echo beside > lib/beside.txt && cat lib/empty/in.txt lib/beside.txt')).toEqual({ ok: true, value: 'in\nbeside\n^Z takes it back: 2 files kept as they were\nmade lib/beside.txt · 1 word\nmade lib/empty/in.txt · 1 word' });
    } finally { await endTurn(dir, 't1'); }
  }, 60_000);

    // Go's, Cargo's and the other tools' homes are Briefy's tool home, which the sandbox writes, as a worker's are: their
  // defaults under the person's home are closed to it.
  inSandbox('names its tools the tool home the sandbox writes, as a worker’s jail does', async () => {
    const dir = await repo();
    const at = behindTheGate(dir, 'n', dialAt('full-auto'));
    const made = [join(toolHome(), 'go-build', 'probe'), join(toolHome(), 'cargo', 'registry', 'src', 'probe')];
    try {
      const said = await at.gate.call('g', 'shell', { command: 'echo "$GOCACHE $GOMODCACHE $CARGO_HOME" && mkdir -p "$GOCACHE/probe" "$CARGO_HOME/registry/src/probe" && echo made' });
      expect(said).toEqual({ ok: true, value: `${['go-build', 'go/pkg/mod', 'cargo'].map((d) => join(toolHome(), d)).join(' ')}\nmade` });
      expect(made.map((d) => existsSync(d))).toEqual([true, true]);
    } finally { for (const d of made) rmSync(d, { recursive: true, force: true }); await endTurn(dir, 't1'); }
  }, 60_000);

  // A folder that is no repo is written, but no repo below it; one that holds the home is not written at all.
  inSandbox('writes a folder that is no repo but never the repos below it, and keeps a folder that holds the home read-only', async () => {
    const dir = await folder();
    gitIn(dir, ['init', '-q', 'inner']);
    const at = behindTheGate(dir, 'n', dialAt('full-auto'));
    try {
      const wrote = await at.gate.call('w', 'shell', { command: 'echo x >> inner/.git/config; touch inner/.git/hooks/pre-commit; git init -q other; touch made.txt' });
      // Bubblewrap has no pattern for the repos below, so the folder is read-only there, and the answer says why.
      expect(['inner/.git/hooks/pre-commit', 'other/.git', 'made.txt'].map((p) => existsSync(join(dir, p)))).toEqual([false, false, !onBwrap]);
      expect(JSON.stringify(wrote).includes(NO_REPO)).toBe(onBwrap);
      expect(readFileSync(join(dir, 'inner', '.git', 'config'), 'utf8')).not.toContain('x\n');
      const box = await chatSandbox(homedir(), () => Promise.resolve(false));
      if (box.ok) box.value.done();
      expect(box.ok ? box.value.shut : box.error).toBe('it holds your home, whose settings run programs as you');
    } finally { await endTurn(dir, 't1'); }
  }, 60_000);

  // Bubblewrap binds paths that are there, never patterns: the git store is bound read-only whole, and so is each
  // submodule's `.git` in the work tree, and every other `.git` there, a repo of the person's or a linked worktree's
  // pointer; a folder that is no repo is read-only, as no pattern can keep its repos.
  it('binds the git store and each .git below the root read-only on bubblewrap, and keeps a folder that is no repo read-only there', async () => {
    vi.spyOn(boundary, 'detectJailBackend').mockReturnValue(ok('bwrap'));
    const dir = realpathSync(await fixtureRepo({ 'a.txt': 'one\n' }, 'base'));
    gitIn(dir, ['init', '-q', 'sub']);
    gitIn(join(dir, 'sub'), ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one']);
    gitIn(dir, ['add', 'sub']);
    gitIn(dir, ['init', '-q', 'vendor/lib']);
    gitIn(dir, ['worktree', 'add', '-q', join(dir, 'trees', 'x')]);
    const loose = await folder();
    try {
      const repo = await chatSandbox(dir, () => Promise.resolve(false)), bare = await chatSandbox(loose, () => Promise.resolve(false));
      const args = repo.ok ? repo.value.jail.wrap('/bin/sh', []).args : [];
      const boundReadOnly = (path: string): boolean => args.some((a, at) => a === '--ro-bind' && args[at + 1] === path && args[at + 2] === path);
      expect([...['.git', 'sub/.git', 'vendor/lib/.git', 'trees/x/.git'].map((p) => boundReadOnly(join(dir, p))), repo.ok ? repo.value.shut : repo.error]).toEqual([true, true, true, true, null]);
      // Each CLI's settings folder, made empty where it was not there, is bound read-only.
      for (const held of [CONFIG_DIR, '.codex']) expect(args.some((a, at) => a === '--ro-bind' && args[at + 2] === join(dir, held)), held).toBe(true);
      // The folder its browser goals' pictures go to is there and bound, read-only, before any is taken.
      const pictures = realpathSync(chatPictures());
      expect(args.some((a, at) => a === '--ro-bind-try' && args[at + 1] === pictures && args[at + 2] === pictures)).toBe(true);
      expect(bare.ok ? bare.value.shut : bare.error).toBe('it is no git repo, and this machine’s sandbox cannot keep the repos below it from a line');
      for (const box of [repo, bare]) if (box.ok) box.value.done();
    } finally { vi.restoreAllMocks(); }
  });

  // Neither sandbox refuses every repo a line can leave below the root, so one it made is moved aside after it, never
  // deleted, whatever modes it left, and said to the person on a row of their own as well as in the answer. The
  // person's own stay as they are: a folder of theirs renamed with its repo, and their `.git` file, which a link the
  // line made to it does not make the line's.
  it.each(['bwrap', 'seatbelt'] as const)('moves aside a repo a line made below the root on %s, and never the person’s own', async (backend) => {
    const dir = await repo();
    gitIn(dir, ['init', '-q', 'vendor']);
    mkdirSync(join(dir, 'pointer'));
    writeFileSync(join(dir, 'pointer', '.git'), 'gitdir: /nowhere\n');
    const theirs = ['.git', 'vendor/.git', 'pointer/.git'], ids = (paths: readonly string[]): readonly number[] => paths.map((p) => lstatSync(join(dir, p)).ino);
    const was = ids(theirs);
    // A folder closed whole leaves no copy for ^Z, so a line after it asks first: yes.
    const { rows, ...at } = reposRows(dir, backend, 'y');
    // Only Linux holds by a handle a folder its owner cannot read (`repos-aside.ts held`): elsewhere one closed whole is
    // named, and what it hid is moved once a line opens it.
    const opensClosed = process.platform === 'linux';
    try {
      const closed = 'git init -q hide/r && chmod 000 hide && git init -q g/p/r && chmod a-x g';
      const line = `git init -q sub && git init -q locked/r && chmod a-w locked/r/.git locked/r && echo x > vendor/made.txt && mv vendor lib && mkdir hard && ln pointer/.git hard/.git && ${closed}`;
      const made = JSON.stringify(await at.gate.call('m', 'shell', { command: line }));
      const folder = asideIn(made), went = ['sub/.git', 'locked/r/.git', 'hard/.git', 'g/p/r/.git'];
      expect([went.map((p) => existsSync(join(dir, p))), went.map((p) => existsSync(join(folder, p))), went.map((p) => made.includes(p))]).toEqual([[false, false, false, false], [true, true, true, true], [true, true, true, true]]);
      // The folders the line left closed are again as it left them.
      expect([statSync(join(dir, 'locked', 'r')).mode & 0o222, statSync(join(dir, 'g')).mode & 0o777, statSync(join(dir, 'hide')).mode & 0o777]).toEqual([0, 0o644, 0]);
      expect([ids(['.git', 'lib/.git', 'pointer/.git']), existsSync(join(dir, 'lib', 'made.txt')), ['lib/.git', 'pointer/.git'].map((p) => made.includes(p))]).toEqual([was, true, [false, false]]);
      expect([existsSync(join(folder, 'hide', 'r', '.git')), made.includes('hide (Briefy could not look inside it')]).toEqual([opensClosed, !opensClosed]);
      expect(rows).toMatchObject([{ type: 'chat.repos', command: line, folder, moved: opensClosed ? 5 : 4, left: opensClosed ? 0 : 1 }]);
      // A line that opens it again leaves nothing it hid below the root.
      const opened = JSON.stringify(await at.gate.call('o', 'shell', { command: 'chmod 755 hide' }));
      expect([existsSync(join(dir, 'hide', 'r', '.git')), existsSync(join(asideIn(opened), 'hide', 'r', '.git'))]).toEqual([false, !opensClosed]);
      // A line that makes none says nothing of repos.
      expect(asideIn(JSON.stringify(await at.gate.call('n', 'shell', { command: 'true' })))).toBe('');
      expect(rows).toHaveLength(opensClosed ? 1 : 2);
    } finally {
      for (const p of ['locked/r', 'hide', 'g']) chmodSync(join(dir, p), 0o755);
      vi.restoreAllMocks();
      await endTurn(dir, 't1');
    }
  });

  // A link a program still running swaps in for a folder after Briefy checked it never turns a mode change elsewhere:
  // each is made, and put back, through a handle on the folder the walk found.
  it('changes no mode through a link swapped in for the folder a repo leaves', async () => {
    const dir = await repo(), outside = await folder();
    chmodSync(outside, 0o700);
    const { rows, ...at } = reposRows(dir, 'bwrap');
    const move = aside.moved;
    vi.spyOn(aside, 'moved').mockImplementation(async (from, name, to) => {
      if (name === 'd/.git') { renameSync(join(dir, 'd'), join(dir, 'd.old')); symlinkSync(outside, join(dir, 'd')); }
      return move(from, name, to);
    });
    try {
      const made = JSON.stringify(await at.gate.call('m', 'shell', { command: 'git init -q d && chmod 577 d' }));
      expect([statSync(outside).mode & 0o7777, statSync(join(dir, 'd.old')).mode & 0o7777, existsSync(join(dir, 'd.old', '.git'))]).toEqual([0o700, 0o577, true]);
      expect([made.includes('d/.git'), rows]).toMatchObject([true, [{ moved: 0, left: 1 }]]);
    } finally { chmodSync(join(dir, 'd.old'), 0o755); vi.restoreAllMocks(); await endTurn(dir, 't1'); }
  });

  // A line left running is looked at as its start is answered, and again as it ends, by itself or stopped: what it
  // made meanwhile is moved aside then, the stop's answer and the person's row saying so. `early` comes in whole, by a
  // rename: the first look can fall while git still writes a repo, and git then fails.
  it('moves aside a repo a line left running made, when it ends by itself and when it is stopped', async () => {
    const [dir, out] = [await repo(), await tempDir()];
    const { rows, ...at } = reposRows(dir, 'bwrap');
    try {
      const said = [JSON.stringify(await at.gate.call('s', 'shell', { command: 'sleep 1; git init -q self', background: true }))];
      await vi.waitFor(() => { expect(existsSync(join(dir, 'self'))).toBe(true); expect(rows.length).toBeGreaterThan(0); }, { timeout: 10_000 });
      const started = await at.gate.call('l', 'shell', { command: 'trap \'git init -q late; exit 0\' TERM; git init -q "$OUT/early" && mv "$OUT/early" early && touch ready; while :; do sleep 0.1; done'.replaceAll('$OUT', out), background: true });
      const pid = pidOf(started);
      await vi.waitFor(() => { expect(existsSync(join(dir, 'ready'))).toBe(true); }, { timeout: 10_000 });
      said.push(JSON.stringify(started), JSON.stringify(await at.gate.call('k', 'shell', { command: `kill ${String(pid)}`, stop: pid })));
      expect(said[2]).toContain('late/.git');
      expect(['self/.git', 'early/.git', 'late/.git'].map((p) => existsSync(join(dir, p)))).toEqual([false, false, false]);
      const told = rows.map((r) => (r.type === 'chat.repos' ? r.said : '')).join(' ');
      expect(['self/.git', 'early/.git', 'late/.git'].map((p) => told.includes(p))).toEqual([true, true, true]);
      expect(rows.reduce((n, r) => n + (r.type === 'chat.repos' ? r.moved : 0), 0)).toBe(3);
    } finally { vi.restoreAllMocks(); await endTurn(dir, 't1'); }
  }, 30_000);

  // A run outside every jail refuses to read a worker's places, and reads the person's folder and package caches live:
  // the chat's own sandbox writes those, and records none of them as a worker's. A worker's jail still records its own.
  it('records none of the chat sandbox’s places as a worker’s, and a worker’s jail its own', async () => {
    vi.spyOn(boundary, 'detectJailBackend').mockReturnValue(ok('bwrap'));
    const [dir, theirs] = [realpathSync(await fixtureRepo({ 'a.txt': 'one\n' }, 'base')), await folder()];
    try {
      const box = await chatSandbox(dir, () => Promise.resolve(false));
      if (box.ok) box.value.done();
      boundary.jailForCheckout('bwrap', theirs, { writable: [], guarded: [] });
      const chats = [dir, join(dir, '.git'), ...toolCaches().map((c) => realpathSync(c))];
      const written = workerWritesFor(dir);
      expect([box.ok ? box.value.shut : box.error, chats.filter(written), written(theirs)]).toEqual([null, [], true]);
    } finally { vi.restoreAllMocks(); }
  });

  // `~/.cache` holds logins too, so it stays hidden whole: a line's tools cache there in a folder of the line's own.
  it('writes the package managers’ download caches from a chat’s line, never one in ~/.cache', async () => {
    const home = await tempDir();
    for (const d of ['Library/Caches/pip', '.cache/pip', '.cache/uv', '.npm/_cacache']) mkdirSync(join(home, d), { recursive: true });
    expect(chatCaches(home)).toEqual(['Library/Caches/pip', '.npm/_cacache'].map((d) => join(home, d)));
  });

  // A site off Briefy's list is the line's card, as a worker's is, once a site; so is a code host with the door off.
  // Nothing reads what passes there, so the card says a yes lets the line write there. Refused, the proxy answers
  // before any connection is made.
  inSandbox('asks once a site before a line reaches one off the list, and a code host where no door meets it, saying a yes lets it write there', async () => {
    const dir = await folder();
    const at = behindTheGate(dir, 'n', dialAt('full-auto'));
    const fetch = (host: string): string => `curl -s -o /dev/null https://${host}/; curl -s -o /dev/null https://${host}/again`;
    try {
      await at.gate.call('s', 'shell', { command: fetch('example.invalid') });
      vi.stubEnv('BRIEFY_CODE_HOST_DOOR', '0');
      await at.gate.call('g', 'shell', { command: fetch('github.com') });
      const card = (host: string): string => `A command the chat runs wants to reach ${host}:443, a site off Briefy’s list. Briefy does not read what it sends there, so a yes lets it write there too: a push, a post, a publish. Allow it?\nThe command: “${fetch(host)}”`;
      expect(at.asked).toEqual([card('example.invalid'), card('github.com')]);
    } finally { vi.unstubAllEnvs(); await endTurn(dir, 't1'); }
  }, 60_000);

  inSandbox('asks nothing for a site and its hosts you allowed always for this repo, and still asks for another port', async () => {
    const dir = await folder(), at = behindTheGate(dir, 'n', dialAt('full-auto')), now = Date.now();
    at.ctx.store.grant({ repo: at.ctx.repo, tool: 'egress', target: 'example.invalid:443', createdAt: now, expiresAt: now + 60_000, source: 'egress:w-1' });
    try {
      await at.gate.call('s', 'shell', { command: 'curl -s https://www.example.invalid/; curl -s https://example.invalid/; curl -s http://example.invalid:8080/' });
      expect(at.asked).toEqual([expect.stringContaining('wants to reach example.invalid:8080')]);
    } finally { await endTurn(dir, 't1'); }
  }, 60_000);

  inSandbox('takes a site’s card down with the line that wanted it, and says no answer came', async () => {
    const dir = await folder(), at = behindTheGate(dir, 'n', dialAt('full-auto')), asker = createAsker(createBus());
    Object.assign(at.ctx, { ask: asker.ask });
    try {
      const said = JSON.stringify(await at.gate.call('s', 'shell', { command: 'curl -s --max-time 2 https://example.invalid/; echo went on' }));
      expect([asker.pending(), said.includes('went on')]).toEqual([[], true]);
      expect(said).toContain('running it again asks again.');
    } finally { await endTurn(dir, 't1'); }
  }, 60_000);

  // The person's time on the card is not the command's: Briefy's limit stands still, and a limit of the command's own
  // that ran out meanwhile is told to the model, which said the site was down.
  inSandbox('does not count a wait on a site’s card against the command, and tells the model of the wait', async () => {
    const dir = await folder(), at = behindTheGate(dir, 'y', dialAt('full-auto')), limit = RAW.toolTimeoutMs;
    Object.assign(at.ctx, { ask: () => new Promise((done) => { setTimeout(done, 4000, 'n'); }) });
    Object.assign(RAW, { toolTimeoutMs: 2500 });
    try {
      const said = JSON.stringify(await at.gate.call('s', 'shell', { command: 'curl -sS --max-time 1 https://example.invalid/; curl -s https://example.invalid/again; echo went on' }));
      expect(said).toContain('went on');
      expect(said).toMatch(/Briefy asked the user about example\.invalid:443 while this ran and held the connection for \d s\..*does not mean the site is down\. The user said no to that site\./u);
    } finally { Object.assign(RAW, { toolTimeoutMs: limit }); await endTurn(dir, 't1'); }
  }, 60_000);
});

// Where a line runs as the person, with no sandbox or outside it on a yes, its push is decided at git's own signal.
describe('a push in a line run as the person, decided as git starts it', () => {
  /** A repo and its remote, a script in it that pushes, a machine with no sandbox, and a context whose cards take
   *  `answers` in turn. */
  const shipping = async (answers: string[]): Promise<{ readonly work: string; readonly remote: string; readonly asked: string[]; readonly ctx: ToolContext }> => {
    vi.spyOn(boundary, 'detectJailBackend').mockReturnValue(err('no jail here'));
    const { work, remote } = await remotePair(), asked: string[] = [];
    writeFileSync(join(work, 'ship.sh'), '#!/bin/sh\ngit push -q origin HEAD:main\n');
    chmodSync(join(work, 'ship.sh'), 0o755);
    return { work, remote, asked, ctx: { ...toolCtx(work), ...dialAt('auto-edits'), ask: (text) => { asked.push(text); return Promise.resolve(answers.shift() ?? 'n'); } } };
  };

  /** A program of that name in the project, which runs `script`. */
  const program = (work: string, name: string, script: string): void => { writeFileSync(join(work, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 }); };

  it('asks at a push the line’s words do not show, and once at one they do', async () => {
    const { work, remote, asked, ctx } = await shipping(['n', 'y']);
    try {
      const refused = await shell.invoke({ command: './ship.sh' }, ctx);
      expect([refused.ok, branchesIn(remote)]).toEqual([false, '']);
      expect(JSON.stringify(refused)).toContain('not pushed: the user said no');
      const nobody = await shell.invoke({ command: './ship.sh' }, { ...ctx, ask: () => Promise.resolve(NO_CLIENT) });
      expect([nobody.ok, branchesIn(remote), JSON.stringify(nobody).includes('not pushed: nobody said yes')]).toEqual([false, '', true]);
      expect(asked).toEqual([askedOf('./ship.sh', `it publishes: git sends HEAD to refs/heads/main to origin (${remote})`)]);
      expect((await shell.invoke({ command: 'git push -q origin HEAD:main' }, ctx)).ok).toBe(true);
      expect([asked.length, branchesIn(remote)]).toEqual([2, 'main']);
    } finally { vi.restoreAllMocks(); await endTurn(work, 't1'); }
  });

  it('names a line run as the person no tool folder and no cache of Briefy’s', async () => {
    const { work, ctx } = await shipping([]);
    try {
      const said = await shell.invoke({ command: 'printf "%s " "${GOPATH-unset}" "${CARGO_HOME-unset}" "${XDG_CACHE_HOME-unset}"' }, ctx);
      expect(said.ok ? said.value : said.error).toMatch(/^unset unset unset/u);
    } finally { vi.restoreAllMocks(); await endTurn(work, 't1'); }
  });

  it('does not run a coding CLI’s own push that nobody said yes to', async () => {
    const { work, asked, ctx } = await shipping(['n']), command = 'qwen autofix-pr push 5';
    try {
      expect((await shell.invoke({ command }, ctx)).ok).toBe(false);
      const nobody = await shell.invoke({ command }, { ...ctx, ask: () => Promise.resolve(NO_CLIENT) });
      expect(nobody.ok ? '' : nobody.error).toMatch(/^not allowed: shell\. Its card closed with/u);
      expect(asked).toEqual([`Briefy could not check these commits for secrets. It publishes. Run “${command}”?`]);
    } finally { vi.restoreAllMocks(); await endTurn(work, 't1'); }
  });

  it('reads a push for secrets where the line’s one card names a coding CLI’s own push too', async () => {
    const { work, remote, asked, ctx } = await shipping(['y', 'y']), value = 'kept-out-fixture-value-0123456789';
    program(work, 'qwen', 'exit 0');
    const command = 'git push -q origin HEAD:main && ./qwen autofix-pr push 5', card = `Briefy could not check these commits for secrets. It publishes. Run “${command}”?`;
    try {
      writeFileSync(join(work, 'notes.yml'), `note: ${value}\n`);
      expect(await went(work, ['add', 'notes.yml'], {}) && await went(work, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'Note it'], {})).toBe(true);
      useKeptOut([{ said: 'the value of A_TOKEN', value }]);
      const held = await shell.invoke({ command }, ctx);
      expect([held.ok, branchesIn(remote)]).toEqual([false, '']);
      useKeptOut([]);
      expect((await shell.invoke({ command }, ctx)).ok).toBe(true);
      expect([asked, branchesIn(remote)]).toEqual([[card, card], 'main']);
    } finally { useKeptOut([]); vi.restoreAllMocks(); await endTurn(work, 't1'); }
  });

  it('takes a yes to a coding CLI’s post for that alone: a push its run makes asks by itself, and ^Z holds what it edits', async () => {
    const { work, remote, asked, ctx } = await shipping(['y', 'n']);
    program(work, 'copilot', 'echo edited > notes.md; ./ship.sh');
    const command = './copilot -p hi --share-gist';
    try {
      const said = JSON.stringify(await shell.invoke({ command }, ctx));
      expect(asked).toEqual([`It posts what others can read. Run “${command}”?`, askedOf(command, `it publishes: git sends HEAD to refs/heads/main to origin (${remote})`)]);
      expect([branchesIn(remote), said.includes('^Z takes it back: 1 file kept as it was')]).toEqual(['', true]);
    } finally { vi.restoreAllMocks(); await endTurn(work, 't1'); }
  });

  it('asks nothing at a push with nothing to send', async () => {
    const { work, asked, ctx } = await shipping(['y']);
    try {
      expect([(await shell.invoke({ command: './ship.sh' }, ctx)).ok, (await shell.invoke({ command: './ship.sh' }, ctx)).ok, asked.length]).toEqual([true, true, 1]);
    } finally { vi.restoreAllMocks(); await endTurn(work, 't1'); }
  });

  it('reads what a push would publish for secrets before it goes, a push its card named and one outside the sandbox too, and says why it did not', async () => {
    const { work, remote, asked, ctx } = await shipping(['y', 'y']), value = 'kept-out-fixture-value-0123456789';
    writeFileSync(join(work, 'config.yml'), `password: ${value}\n`);
    spawnSync('git', ['-C', work, 'add', 'config.yml']);
    spawnSync('git', ['-C', work, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'Wire the config']);
    useKeptOut([{ said: 'the value of DB_PASSWORD', value }]);
    try {
      for (const input of [{ command: './ship.sh' }, { command: 'git push -q origin HEAD:main' }, { command: './ship.sh', outside: true }]) {
        const r = await shell.invoke(input, ctx);
        expect([r.ok, JSON.stringify(r).includes('not pushed: config.yml in')], input.command).toEqual([false, true]);
      }
      expect([asked.length, branchesIn(remote)]).toEqual([2, '']);
    } finally { useKeptOut([]); vi.restoreAllMocks(); await endTurn(work, 't1'); }
  });
});

describe('the shell on the dial', () => {
  const ALL: readonly Profile[] = ['manual', 'plan', 'auto-edits', 'full-auto'];

  /** `each` behind a gate at every dial on `dir`, its cards answered no. */
  const atEveryDial = async (dir: string, each: (at: ReturnType<typeof behindTheGate>, profile: Profile) => Promise<void>): Promise<void> => {
    for (const profile of ALL) await each(behindTheGate(dir, 'n', dialAt(profile)), profile);
  };
  const project = (): Promise<string> => fixtureRepo({ 'tracked.txt': 'kept\n', 'Exports/.keep': '' }, 'base');
  const made = (dir: string, name: string): boolean => existsSync(join(dir, 'Exports', name));

  onHost('asks nothing when the line typed is the command', async () => {
    const dir = await folder();
    const typed = behindTheGate(dir, 'n', { turnLine: '`echo typed`' });
    expect(await typed.gate.call('c1', 'shell', { command: 'echo typed' })).toEqual({ ok: true, value: 'typed' });
    expect(typed.asked).toEqual([]);
  });

  onHost('runs nothing a phone’s turn asks for with no card, and asks before the daemon’s own news runs a line', async () => {
    const dir = await folder();
    const marker = join(dir, 'ran');
    const phone = behindTheGate(dir, 'y', { turnDoor: 'remote', turnLine: `touch ${marker}` });
    expect(JSON.stringify(await phone.gate.call('c1', 'shell', { command: `touch ${marker}` }))).toContain('a shell command is not something a phone may do');
    const news = behindTheGate(dir, 'n', { turnKind: 'event' });
    expect(JSON.stringify(await news.gate.call('c2', 'shell', { command: `touch ${marker}` }))).toContain('denied by user');
    expect([phone.asked.length, news.asked.length]).toEqual([0, 1]);
    expect(existsSync(marker)).toBe(false);
  });

  onHost('writes the project on a typed turn at auto-edits and above, and asks first on manual and plan', async () => {
    const dir = await project();
    await atEveryDial(dir, async (at, profile) => {
      const r = await at.gate.call('w', 'shell', { command: `printf x > Exports/${profile}.txt` });
      const writes = profile === 'auto-edits' || profile === 'full-auto';
      expect([r.ok, at.asked.length, made(dir, `${profile}.txt`)], profile).toEqual(writes ? [true, 0, true] : [false, 1, false]);
      expect(at.asked.filter((card) => card.startsWith('Plan mode is on, so nothing changes unless you say yes here.')), profile).toHaveLength(profile === 'plan' ? 1 : 0);
    });
    // In shadow the dial reads full-auto and auto-edits is what runs: it writes too.
    const base = toolCtx();
    const shadow = behindTheGate(dir, 'n', { tasks: { ...base.tasks, profile: () => 'full-auto', shadow: () => ({ state: 'shadow', line: '', mayConfirm: false }) } });
    expect(await shadow.gate.call('s', 'shell', { command: 'printf x > Exports/shadow.txt' })).toEqual({ ok: true, value: 'exit 0, no output\n^Z takes it back: 1 file kept as it was\nmade Exports/shadow.txt · 1 word' });
  });

  onHost('asks before a delete or a replacement at manual and plan, and keeps the project first above', async () => {
    const dir = await project();
    await atEveryDial(dir, async (at, profile) => {
      for (const command of ['rm tracked.txt', 'printf gone > tracked.txt']) await at.gate.call('d', 'shell', { command });
      expect(at.asked, `${profile}: ${at.asked.join(' | ')}`).toHaveLength(profile === 'auto-edits' || profile === 'full-auto' ? 0 : 2);
    });
    expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('gone');
  });

  // No copy of the project holds its git store, so ^Z could not give the history back.
  onHost('asks before the git store is deleted, on every dial', async () => {
    const dir = await project(), losing = ['rm -rf .git', 'rm -f .git/HEAD'];
    await atEveryDial(dir, async ({ gate, asked }, profile) => {
      for (const command of losing) await gate.call('g', 'shell', { command });
      expect(asked, profile).toHaveLength(losing.length);
    });
    expect(existsSync(join(dir, '.git', 'HEAD'))).toBe(true);
  });

  // The owner, 2026-12-16: a screenshot is no money, publishing, deletion or secret, and was a card on full-auto.
  it('asks nothing on full-auto for a screenshot, or for a search whose pattern names its program', async () => {
    const lines = ['screencapture -x Exports/shot.png', 'grep -n "a|screencapture|b" tracked.txt'];
    const run = vi.spyOn(runner, 'runShell').mockImplementation((_cwd, command) => Promise.resolve({ command, ok: true, output: 'done' }));
    const dir = await project();
    try {
      const at = behindTheGate(dir, 'n', dialAt('full-auto'));
      for (const command of lines) expect((await at.gate.call('r', 'shell', { command })).ok, command).toBe(true);
      expect([at.asked, run.mock.calls.length]).toEqual([[], lines.length]);
    } finally { vi.restoreAllMocks(); await endTurn(dir, 't1'); }
  });

  // The owner, 2026-12-16: "On full-auto at a real secret: skip that step, say so once, carry on. Never sit waiting."
  it('skips a secret on full-auto with no card, asks for it below, and runs it where the person typed it', async () => {
    const dir = await folder();
    writeFileSync(join(dir, '.env'), 'KEY=1\n');
    const run = vi.spyOn(runner, 'runShell').mockImplementation((_cwd, command) => Promise.resolve({ command, ok: true, output: 'done' }));
    try {
      const full = behindTheGate(dir, 'y', dialAt('full-auto'));
      const skipped = await full.gate.call('s', 'shell', { command: 'cat .env' });
      expect(skipped.ok ? '' : skipped.error).toContain('not run: it reads a secret, and on full-auto nobody is asked');
      const auto = behindTheGate(dir, 'n', dialAt('auto-edits'));
      expect(await auto.gate.call('s', 'shell', { command: 'cat .env' })).toEqual({ ok: false, error: 'denied by user: shell' });
      expect([full.asked.length, auto.asked.length, run.mock.calls.length]).toEqual([0, 1, 0]);
      // The line typed is the command: it runs as the person's own.
      const typed = behindTheGate(dir, 'n', { ...dialAt('full-auto'), turnLine: 'cat .env' });
      expect(await typed.gate.call('t', 'shell', { command: 'cat .env' })).toEqual({ ok: true, value: 'done' });
      expect([full.asked.length, typed.asked.length]).toEqual([0, 0]);
    } finally { vi.restoreAllMocks(); await endTurn(dir, 't1'); }
  });

  onHost('keeps the project before every line but a plain look, the writes a look’s reading misses too', async () => {
    const dir = await project();
    const inline = [`python3 -c "open('Exports/py.txt','w').write('x')"`];
    // Git's reading verbs among them: `--output` writes, quoted or not, and its config can name a program it runs.
    const writes = ["sed -n 'w tracked.txt' tracked.txt", 'sort -uo tracked.txt tracked.txt', 'uniq tracked.txt out.txt', 'tree -o tracked.txt', 'xxd -r tracked.txt out.bin', 'echo hi > tracked.txt', 'git checkout tracked.txt', 'git log -1 "--output=tracked.txt"', 'git status', "cat > tracked.txt <<'E'\nx\nE", 'find . -name tracked.txt -delete', 'ls | xargs rm', 'git clean -fdx', 'cat a | sh', `awk '{ print > "tracked.txt" }' a`, ...inline];
    const looks = ['cat tracked.txt', 'ls -la', 'diff tracked.txt a', 'grep -n kept tracked.txt'];
    const ran = vi.spyOn(runner, 'runShell').mockImplementation((_cwd, command) => Promise.resolve({ command, ok: true, output: 'done' }));
    const kept = vi.spyOn(snapshots, 'takeSnap');
    try {
      for (const profile of ['auto-edits', 'full-auto'] as const) {
        kept.mockClear();
        const at = behindTheGate(dir, 'n', dialAt(profile));
        for (const command of [...writes, ...looks]) await at.gate.call('i', 'shell', { command });
        expect([at.asked.length, kept.mock.calls.length], profile).toEqual([0, writes.length]);
      }
      // Below auto-edits every line that may write is a card, `sed 'w f'` and `sort -o f` among them, since no reading of
      // a program's flags is trusted to find each way it writes: a target past the project would have no copy. A line
      // that only reads is neither asked nor kept.
      kept.mockClear();
      const manual = behindTheGate(dir, 'n', dialAt('manual'));
      for (const command of [...writes, ...looks]) await manual.gate.call('m', 'shell', { command });
      expect([manual.asked.length, kept.mock.calls.length]).toEqual([writes.length, 0]);
      expect(manual.asked[0]).toBe("run “sed -n 'w tracked.txt' tracked.txt”?");
    } finally { ran.mockRestore(); }
    const auto = behindTheGate(dir, 'n', dialAt('auto-edits'));
    expect((await auto.gate.call('p', 'shell', { command: inline[0] ?? '' })).ok).toBe(true);
    expect([auto.asked.length, made(dir, 'py.txt')]).toEqual([0, true]);
    rmSync(join(dir, 'Exports', 'py.txt'));
    kept.mockRestore();
    const full = behindTheGate(dir, 'n', dialAt('full-auto'));
    expect(await full.gate.call('p', 'shell', { command: inline[0] ?? '' })).toEqual({ ok: true, value: 'exit 0, no output\n^Z takes it back: 1 file kept as it was\nmade Exports/py.txt · 1 word' });
    expect([full.asked.length, made(dir, 'py.txt')]).toEqual([0, true]);
  });

  onHost('gives the dial’s reach only to the person’s own line: a briefy say script’s or an agent’s asks first', async () => {
    const dir = await project();
    for (const turnFrom of ['briefy say', 'an agent']) {
      const sent = behindTheGate(dir, 'n', { ...dialAt('auto-edits'), turnFrom });
      expect((await sent.gate.call('s', 'shell', { command: 'printf x > Exports/sent.txt' })).ok, turnFrom).toBe(false);
      expect(sent.asked, turnFrom).toHaveLength(1);
    }
    expect(made(dir, 'sent.txt')).toBe(false);
  });
});

// The owner, 2026-12-16: on full-auto every `ls` and `sqlite3 -readonly` of Briefy's own records was a card, six in a
// row. The chat's sandbox reads that home and never writes it: the system lets a look pass and refuses a change.
describe('Briefy’s own home in the chat’s sandbox', () => {
  const mark = `wall-${String(process.pid)}`;
  const note = join(paths.home, `${mark}.json`), log = join(paths.home, `${mark}.log`);

  // The rest of that home holds logins, keys and tokens: a line reads Briefy's logs alone, and writes nothing there.
  inSandbox('reads Briefy’s logs with no card and nothing else of its home, and writes none of it', async () => {
    mkdirSync(paths.home, { recursive: true });
    writeFileSync(note, '{"limit":200}\n');
    writeFileSync(log, 'started\n');
    const dir = await repo();
    const at = behindTheGate(dir, 'n', dialAt('full-auto'));
    const run = (command: string): ReturnType<Dispatcher['call']> => at.gate.call('w', 'shell', { command });
    try {
      expect(await run(`cat ${log}`)).toEqual({ ok: true, value: 'started' });
      for (const look of [`cat ${note}`, `ls ${paths.home}`]) expect((await run(look)).ok, look).toBe(false);
      for (const change of [`echo x >> ${log}`, `echo x >> ${note}`]) expect((await run(change)).ok, change).toBe(false);
      expect([at.asked, readFileSync(note, 'utf8'), readFileSync(log, 'utf8')]).toEqual([[], '{"limit":200}\n', 'started\n']);
      // The line typed is the command: it is the person's own change, and runs as theirs.
      const typed = behindTheGate(dir, 'n', { ...dialAt('full-auto'), turnLine: `echo x >> ${note}` });
      expect((await typed.gate.call('t', 'shell', { command: `echo x >> ${note}` })).ok).toBe(true);
      expect(readFileSync(note, 'utf8')).toBe('{"limit":200}\nx\n');
    } finally {
      for (const file of [note, log]) rmSync(file, { force: true });
      await endTurn(dir, 't1');
    }
  }, 60_000);

  // Where the machine has no sandbox, a line runs as the person as it did before there was one: read for a publish, and
  // a card for that alone, with the answer saying it ran outside any sandbox. A card on every line held ordinary work.
  it('runs a line as the person where this machine has no sandbox, reading it for a publish, and says so', async () => {
    const run = sandboxedRuns(err('no jail here'));
    const dir = await folder(), said: string[] = [];
    try {
      const full = behindTheGate(dir, 'n', dialAt('full-auto'));
      full.ctx.bus.subscribe((e) => { if (e.type === 'turn.unmodeled') said.push(e.kind); });
      expect(await full.gate.call('l', 'shell', { command: 'npm test' })).toEqual({ ok: true, value: 'done\nRan as the user, outside any sandbox: no jail here.' });
      expect(await full.gate.call('p', 'shell', { command: 'git push origin main' })).toEqual({ ok: false, error: 'denied by user: shell' });
      expect([full.asked, run.mock.calls.map(([, line, jail]) => [line, jail])]).toEqual([['It publishes. Run “git push origin main”?'], [['npm test', undefined]]]);
      // The person is told in the chat too, once, not only the model in the answer.
      expect(said).toEqual([AS_YOU.kind]);
    } finally { vi.restoreAllMocks(); await endTurn(dir, 't1'); }
  });

  // A long command once filled the card and cut off why it asked: why comes first, and the command is never cut, since
  // the yes is to every word of it.
  it('says why first on its card, then the whole command', () => {
    const long = `python3 - <<'E'\n${'x = 1\n'.repeat(200)}E`;
    expect(askedOf(long, 'it publishes')).toBe(`It publishes. Run “${long}”?`);
    expect([askedOf('ls', 'it publishes'), askedOf('ls', null), askedOf('ls', '')]).toEqual(['It publishes. Run “ls”?', 'run “ls”?', 'run “ls”?']);
  });

  it('hands every line the sandbox but one the person typed', async () => {
    const run = sandboxedRuns();
    const dir = await folder();
    try {
      const at = behindTheGate(dir, 'n', dialAt('full-auto'));
      for (const command of [`ls ${paths.home}`, `tail -2 ${paths.log}`, 'ls']) await at.gate.call('h', 'shell', { command });
      await behindTheGate(dir, 'n', { ...dialAt('full-auto'), turnLine: 'ls' }).gate.call('t', 'shell', { command: 'ls' });
      expect([at.asked, run.mock.calls.map(([, , jail]) => jail?.backend)]).toEqual([[], ['seatbelt', 'seatbelt', 'seatbelt', undefined]]);
    } finally { vi.restoreAllMocks(); await endTurn(dir, 't1'); }
  });
});

/** Every file of a folder but its git store, by its path in the folder, as its bytes say. */
const contents = (dir: string): Record<string, string> => Object.fromEntries(readdirSync(dir, { recursive: true, encoding: 'utf8' })
  .filter((rel) => !rel.split('/').includes('.git') && statSync(join(dir, rel)).isFile()).sort().map((rel) => [rel, readFileSync(join(dir, rel), 'latin1')]));

/** A gate at `profile` whose bus keeps every event said. */
const watched = (dir: string, profile: Profile, turn: Partial<ToolContext> = {}, answer = 'n'): ReturnType<typeof behindTheGate> & { readonly events: readonly Stamped[]; readonly bus: ToolContext['bus'] } => {
  const { bus, seen: events } = recording();
  return { ...behindTheGate(dir, answer, { ...dialAt(profile), ...turn, bus }), events, bus };
};

/** The turn's last `^Z` taken: the project put back as it was before the call. */
const tookBack = async (at: ReturnType<typeof watched>): Promise<void> => {
  const undo = lastUndo(at.events);
  if (undo.kind !== 'call') throw new Error(undo.says);
  expect(await snapshots.putProjectBack(undo.params, at.bus)).toEqual({ ok: true, value: '' });
};

/** The cards one call raised at `profile`, each answered no. */
const cardsFor = async (dir: string, profile: Profile, input: { readonly command: string; readonly background?: boolean }, turn: Partial<ToolContext> = {}): Promise<number> => {
  const at = watched(dir, profile, turn);
  await at.gate.call('c', 'shell', input);
  return at.asked.length;
};

// The owner, 2026-11-30, on the 17-job matrix: ordinary work in the person's own folder asked cards a plain agent CLI
// did not — a CSV cleaned with `python3 -c`, files sorted with mv, a plot, a CSV made a workbook, `ffplay -ss 14` left
// running. Now each is kept first and run, and ^Z puts the project back as it was.
describe('an undo snapshot instead of a card', () => {
  const FILES = { 'data.csv': 'a,1\nb,2\na,1\n', 'data.xlsx': 'old book', 'a.jpg': 'jpg a', 'b.jpg': 'jpg b', 'Photos/a.jpg': 'older a' };
  const MEASURED = [
    `python3 -c "rows=open('data.csv').read().splitlines(); open('data.csv','w').write(chr(10).join(dict.fromkeys(rows))+chr(10))"`,
    'mv a.jpg b.jpg Photos/',
    `python3 -c "open('plot.svg','w').write('<svg/>')"`,
    `python3 -c "import csv; open('data.xlsx','w').write(repr(list(csv.reader(open('data.csv')))))"`,
  ];

  onHost('runs each measured line at auto-edits with no card, and one ^Z puts the project back byte for byte, with git or without', async () => {
    for (const [i, command] of MEASURED.entries()) {
      const dir = i % 2 === 0 ? await fixtureRepo(FILES, 'base') : await folder();
      if (i % 2 === 1) for (const [rel, text] of Object.entries(FILES)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); }
      const before = contents(dir);
      const at = watched(dir, 'auto-edits');
      const r = await at.gate.call('m', 'shell', { command });
      // Bubblewrap keeps a folder that is no repo read-only: nothing changes, and the answer says why.
      if (onBwrap && i % 2 === 1) {
        expect([r.ok, at.asked.length, JSON.stringify(r).includes(NO_REPO), contents(dir)], command).toEqual([false, 0, true, before]);
        continue;
      }
      expect([r.ok, at.asked.length, r.ok && String(r.value).includes('^Z takes it back')], command).toEqual([true, 0, true]);
      expect(contents(dir), command).not.toEqual(before);
      await tookBack(at);
      expect([contents(dir), at.events.filter((e) => e.type === 'chat.unran').length, lastUndo(at.events).kind], command).toEqual([before, 1, 'none']);
    }
  });

  it('keeps what a command left running deletes as it starts, with no card', async () => {
    const dir = await fixtureRepo(FILES, 'base'), before = contents(dir), at = watched(dir, 'auto-edits');
    vi.spyOn(runner, 'startShell').mockImplementation((cwd) => { rmSync(join(cwd, 'a.jpg')); return Promise.resolve(ok(456)); });
    const r = await at.gate.call('b', 'shell', { command: 'rm a.jpg && sleep 30', background: true }).finally(() => { vi.restoreAllMocks(); });
    expect([at.asked.length, r.ok && String(r.value).includes('^Z takes it back')]).toEqual([0, true]);
    await tookBack(at);
    expect(contents(dir)).toEqual(before);
  });

  // The review of #568: a project with its packages was always past the cap, so it kept the card.
  onHost('leaves a folder git ignores out of the snapshot: 3,000 packages, no card', async () => {
    const dir = await fixtureRepo({ '.gitignore': 'node_modules/\n', 'data.csv': FILES['data.csv'] }, 'base');
    mkdirSync(join(dir, 'node_modules'));
    for (let n = 0; n < 3000; n += 1) writeFileSync(join(dir, 'node_modules', `p${String(n)}.js`), 'x');
    const at = watched(dir, 'auto-edits');
    await at.gate.call('n', 'shell', { command: MEASURED[0] ?? '' });
    expect([at.asked.length, at.events.filter((e) => e.type === 'chat.ran').length, readFileSync(join(dir, 'data.csv'), 'utf8')]).toEqual([0, 1, 'a,1\nb,2\n']);
  });

  onHost('puts back work git threw away, and asks where no copy can hold it', async () => {
    const dir = await fixtureRepo(FILES, 'base');
    writeFileSync(join(dir, 'a.jpg'), 'changed'); writeFileSync(join(dir, 'new.txt'), 'mine');
    const before = contents(dir), at = watched(dir, 'full-auto');
    const threw = await at.gate.call('g', 'shell', { command: 'git checkout -- . && git clean -fd' });
    // Bubblewrap keeps the git store read-only, so git throws nothing away there, and the answer names the git tool.
    expect([at.asked.length, existsSync(join(dir, 'new.txt')), readFileSync(join(dir, 'a.jpg'), 'utf8'), JSON.stringify(threw).includes(STORE_SHUT)]).toEqual(onBwrap ? [0, true, 'changed', true] : [0, false, 'jpg a', false]);
    if (!onBwrap) await tookBack(at);
    expect(contents(dir)).toEqual(before);
    expect(await cardsFor(dir, 'full-auto', { command: 'git stash drop' })).toBe(1);
  });

  it('reads a secret’s name in a search, and the example file, as no secret', async () => {
    const dir = await folder();
    for (const [name, text] of [['.env', 'KEY=1'], ['.env.example', 'KEY=']] as const) writeFileSync(join(dir, name), text);
    const ctx = { ...toolCtx(dir), ...dialAt('full-auto') };
    const asks = (command: string): Promise<boolean> => asksFirst({ kind: 'shell', command }, ctx);
    expect(await Promise.all(['grep -rn process.env.OPENAI_API_KEY src', 'cat .env.example', 'cat .env', 'gh repo create x --public'].map(asks))).toEqual([false, false, true, true]);
    expect(await asksFirst({ kind: 'read', path: '.env' }, ctx)).toBe(true);
  });

  // A line the CLI's own allow list lets run never reached the weighing, so it ran with no copy kept, and with no card
  // where none could be. Where the dial keeps the project first, it is the weighing's; on manual the allow list is a yes.
  it('weighs a line that may write, though the CLI’s own settings allow it, on a dial that keeps a copy first', async () => {
    const dir = await folder();
    const asks = (dial: Profile, command: string): Promise<boolean> => asksFirst({ kind: 'shell', command }, { ...toolCtx(dir), ...dialAt(dial) });
    expect(await Promise.all([asks('auto-edits', 'rm data.csv'), asks('full-auto', 'npm test'), asks('auto-edits', 'cat data.csv'), asks('manual', 'rm data.csv')])).toEqual([true, true, false, false]);
    // At plan nothing changes on an allow list's word, a command's or an edit's.
    expect(await Promise.all([asks('plan', 'node change.js'), asks('plan', 'cat data.csv'), asksFirst({ kind: 'edit', path: 'data.csv' }, { ...toolCtx(dir), ...dialAt('plan') }), asksFirst({ kind: 'edit', path: 'data.csv' }, { ...toolCtx(dir), ...dialAt('manual') })])).toEqual([true, false, true, false]);
  });

  // Past the cap there is no copy, so `^Z` could not bring back what a line deletes there: a line that may write is asked
  // first, on every dial, and the card says no copy was kept.
  onHost('asks first past the cap, saying no copy was kept, and once for a delete past the project and for someone else’s line', async () => {
    const big = await folder();
    // Past the cap where the disk clones (20,000 entries), and so past the 1,024 where it copies.
    for (let n = 0; n <= 20_000; n += 1) writeFileSync(join(big, `f${String(n)}.txt`), 'x');
    writeFileSync(join(big, 'data.csv'), 'a\na\n');
    const at = watched(big, 'auto-edits');
    expect(await at.gate.call('c', 'shell', { command: 'rm data.csv' })).toEqual({ ok: false, error: 'denied by user: shell' });
    expect([at.asked, existsSync(join(big, 'data.csv'))]).toEqual([['No copy was kept for ^Z: the project holds more than 20,000 files or 256 MB, or a folder that cannot be read. Run “rm data.csv”?'], true]);
    // Outside the sandbox the card still says first that no copy was kept.
    const outside = watched(big, 'auto-edits');
    await outside.gate.call('o', 'shell', { command: 'rm data.csv', outside: true });
    expect(outside.asked).toEqual(['No copy was kept for ^Z: the project holds more than 20,000 files or 256 MB, or a folder that cannot be read; and it runs outside Briefy’s sandbox, as you, with your logins. Run “rm data.csv”?']);
    expect(await cardsFor(big, 'full-auto', { command: `python3 -c "print(1)"` })).toBe(1);
    // A line that only reads needs no copy.
    expect(await cardsFor(big, 'full-auto', { command: 'cat data.csv' })).toBe(0);
    const dir = await folder();
    writeFileSync(join(dir, 'data.csv'), 'a\na\n');
    expect(await cardsFor(dir, 'auto-edits', { command: 'rm /etc/hosts' })).toBe(1);
    expect(await cardsFor(dir, 'auto-edits', { command: MEASURED[0] ?? '' }, { turnFrom: 'briefy say' })).toBe(1);
    expect(readFileSync(join(dir, 'data.csv'), 'utf8')).toBe('a\na\n');
  });
});

// The owner, 2026-11-30, the third 17-job matrix: 7 cards where a plain agent CLI asked none — a check that named a
// system folder it only read, a build folder in /tmp an earlier run had left, a folder one line made that the next edit
// called "outside this folder". Each typed turn now has a temp folder of its own, handed to its lines as TMPDIR.
describe('the turn’s own scratch folder', () => {
  const mark = `briefy-turn-test-${String(process.pid)}`;
  const project = (): Promise<string> => fixtureRepo({ 'tracked.txt': 'kept\n', 'data.csv': 'a,1\na,1\n' }, 'base');

  // The matrix's dclean: the CSV's measured line stood under the one line its row shows.
  onHost('says a CSV changed through the undo snapshot on its row, once', async () => {
    const dir = await project();
    const at = watched(dir, 'auto-edits');
    const r = await at.gate.call('c', 'shell', { command: `python3 -c "rows=open('data.csv').read().splitlines(); open('data.csv','w').write(chr(10).join(dict.fromkeys(rows))+chr(10))"` });
    expect([r.ok, at.asked.length]).toEqual([true, 0]);
    const row = factOf(at.events.find((e) => e.type === 'tool.result')?.output);
    expect(row.split(' · ').filter((w) => w.startsWith('changed data.csv'))).toHaveLength(1);
    expect(row).toContain('changed data.csv · 1 row · 2 columns');
  });

  const DZRESIZE = `cd images && for f in *.jpg *.png; do case "$f" in *.jpg) q="-q:v 2";; *) q="";; esac; ffmpeg -v error -y -i "$f" -vf "scale=1080:-1:flags=lanczos" $q -frames:v 1 -update 1 "$TMPDIR/out/$f" || { echo "FAIL $f"; exit 1; }; done; ls -l "$TMPDIR/out"; for f in "$TMPDIR"/out/*; do ffprobe -v error -select_streams v:0 -show_entries stream=width,height,pix_fmt -of csv=p=0 "$f"; done; for f in *; do ffprobe -v error -select_streams v:0 -show_entries stream=pix_fmt -of csv=p=0 "$f"; done`;

  // It runs ffmpeg itself, so it is a host case; the probe sits behind the jail check, read before it.
  it.skipIf(insideJail() || spawnSync('ffmpeg', ['-version']).status !== 0)('runs the matrix’s dzresize line at auto-edits with no card', async () => {
    const dir = await fixtureRepo({ 'tracked.txt': 'kept\n' }, 'base');
    mkdirSync(join(dir, 'images'));
    for (const name of ['a.jpg', 'b.png']) spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x48', '-frames:v', '1', join(dir, 'images', name)]);
    const at = watched(dir, 'auto-edits');
    try {
      await at.gate.call('m', 'shell', { command: 'mkdir -p "$TMPDIR/out"' });
      const r = await at.gate.call('z', 'shell', { command: DZRESIZE });
      expect([at.asked.length, r.ok, readdirSync(join(turnFolder(dir, 't1'), 'out')).sort()]).toEqual([0, true, ['a.jpg', 'b.png']]);
    } finally { await endTurn(dir, 't1'); }
  });

  /** The five carded lines of the matrix, rebuilt with the turn's folder; each writes the project. */
  const shapes = (dir: string, drop: string): readonly string[] => [
    // vcap: frames into a folder of its own, a look past the machine's folders, a Python check written on the line.
    `printf 'b,2\\n' > data.csv; mkdir -p "$TMPDIR/vcap_work" && cd "$TMPDIR/vcap_work" && for i in 1 2; do ffmpeg -v error -y -f lavfi -i color=c=red:s=64x48 -frames:v 1 f\${i}_a.jpg; done; ls; find / -maxdepth 1 -name "ggml-*.bin" 2>/dev/null | head; python3 -c "import sys; print('py', sys.version_info[0])"; ls /System/Library/Fonts 2>/dev/null | head -3`,
    // dxlsx: soffice converting in the turn's folder, its own profile there too.
    `mkdir -p "$TMPDIR/xlsx" && cd "$TMPDIR/xlsx" && rm -rf out && mkdir -p out && soffice --headless --convert-to xlsx --outdir out ${dir}/data.csv 2>&1 | tail -1; printf book > ${dir}/data.xlsx`,
    // dzpptx: a build script run there, a check read from the home, its slides deleted.
    `mkdir -p "$TMPDIR/build" && cd "$TMPDIR/build" && SK=${homedir()}/Documents/skills-none && printf 'require("fs").writeFileSync(process.argv[2], "deck")' > build.js && node build.js ${dir}/deck.pptx; python3 $SK/validate.py ${dir}/deck.pptx 2>/dev/null; printf deck > ${dir}/deck.pptx; rm -f slide-*.jpg && ls`,
    `mkdir -p "$TMPDIR/build" && cd "$TMPDIR/build" && D=${dir}/deck.pptx && python3 -c "import sys; open(sys.argv[1],'w').write('v2')" $D; rm -f slide-*.jpg; ls`,
    // jaxlsx: a package fetched into the turn's folder, then a workbook written by a program on the line.
    `cd ${dir} && test ! -e out.xlsx && python3 -m pip install -q --no-index --no-cache-dir --target "\${TMPDIR:-/tmp}/briefy-openpyxl" openpyxl 2>/dev/null; python3 -I -c "import sys,os; sys.path.insert(0,os.path.join(os.environ.get('TMPDIR','/tmp'),'briefy-openpyxl')); open('out.xlsx','w').write(open('${drop}').read())" && ls -l out.xlsx`,
  ];

  // macOS alone: the last line reads a file dropped in temp, and on Linux the jail's temp folders are tmpfs mounts of its
  // own (`jail.ts`), so that read fails and a place it cannot read is the card.
  it.skipIf(insideJail() || process.platform !== 'darwin')('runs each of the matrix’s five carded lines at auto-edits with no card, and ^Z puts the project back', async () => {
    const drop = join(await folder(), '売上.csv');
    writeFileSync(drop, '日付,金額\n2026-11-01,100\n');
    const counts: number[] = [];
    for (const [i, command] of shapes('DIR', drop).entries()) {
      const dir = await fixtureRepo({ 'data.csv': 'a,1\n', 'deck.pptx': 'old' }, 'base');
      const before = contents(dir);
      const at = watched(dir, 'auto-edits');
      try {
        await at.gate.call(`s${String(i)}`, 'shell', { command: command.replaceAll('DIR', dir) });
        counts.push(at.asked.length);
        const undo = lastUndo(at.events);
        if (undo.kind !== 'call') throw new Error(`${String(i)}: ${undo.says}`);
        expect(await snapshots.putProjectBack(undo.params, at.bus)).toEqual({ ok: true, value: '' });
        expect(contents(dir), String(i)).toEqual(before);
      } finally { await endTurn(dir, 't1'); }
    }
    expect(counts).toEqual([0, 0, 0, 0, 0]);
  }, 120_000);

  onHost('lets the chat write and delete in temp with no card, by a line or an edit', async () => {
    const dir = await project();
    const { asked, gate, door } = gateAndDoor(dir);
    const at = `/tmp/${mark}-x`;
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, 'old.txt'), 'kept');
    try {
      expect(await door.permit({ kind: 'edit', path: `${at}/cap.py` })).toBeNull();
      expect(await door.permit({ kind: 'edit', path: `${at}/old.txt` })).toBeNull();
      await gate.call('w', 'shell', { command: `echo x > ${at}/old.txt && rm -rf ${at}` });
      // On bubblewrap a line's /tmp is a tmpfs of its own: the host's is out of its reach, and $TMPDIR is the turn's.
      expect([asked.length, existsSync(at)]).toEqual([0, onBwrap]);
    } finally { rmSync(at, { recursive: true, force: true }); await endTurn(dir, 't1'); }
  });

  // The review of #574: a link the project kept into the turn's folder was left dangling when the folder went.
  onHost('takes into the project a file it links to in the turn’s folder, when the turn ends', async () => {
    const dir = await project();
    const folder = await turnScratch(dir, 't1');
    if (folder === null) throw new Error('no turn folder');
    writeFileSync(join(folder, 'deck.pdf'), 'pdf bytes');
    symlinkSync(join(folder, 'deck.pdf'), join(dir, 'deck.pdf'));
    await endTurn(dir, 't1');
    expect([existsSync(folder), readFileSync(join(dir, 'deck.pdf'), 'utf8'), lstatSync(join(dir, 'deck.pdf')).isSymbolicLink()]).toEqual([false, 'pdf bytes', false]);
  });

  onHost('keeps a line from the folder of another chat’s turn, and hands it what an earlier line of its own left', async () => {
    const [dir, elsewhere] = [await project(), await project()], theirs = await turnScratch(elsewhere, 't9');
    if (theirs === null) throw new Error('no turn folder');
    writeFileSync(join(theirs, 'a.txt'), 'theirs');
    const at = watched(dir, 'auto-edits');
    try {
      expect(await at.gate.call('a', 'shell', { command: 'echo "echo mine" > "$TMPDIR/step.sh"' })).toMatchObject({ ok: true });
      expect(await at.gate.call('b', 'shell', { command: 'sh "$TMPDIR/step.sh"' })).toEqual({ ok: true, value: 'mine' });
      expect(await at.gate.call('c', 'shell', { command: `cat ${theirs}/a.txt` })).toMatchObject({ ok: false });
      expect(readFileSync(join(theirs, 'a.txt'), 'utf8')).toBe('theirs');
    } finally { await endTurn(dir, 't1'); await endTurn(elsewhere, 't9'); }
  });

  onHost('hands each turn its own folder as TMPDIR, and takes it away when the turn ends', async () => {
    const dir = await project();
    const first = turnFolder(dir, 't1');
    const at = watched(dir, 'auto-edits');
    expect(await at.gate.call('t', 'shell', { command: 'printf x > "$TMPDIR/a.txt"; printf %s "$TMPDIR"' })).toEqual({ ok: true, value: first });
    expect(readFileSync(join(first, 'a.txt'), 'utf8')).toBe('x');
    const second = turnFolder(dir, 't2');
    expect(second).not.toBe(first);
    await vi.waitFor(() => { expect(existsSync(first)).toBe(false); });
    await turnScratch(dir, 't2');
    await endTurn(dir, 't2');
    expect(existsSync(second)).toBe(false);
  });
});

// Only a jail that never started says so: its words are all the line printed. A program that ran and started a sandbox
// of its own (SwiftPM, for every build) failed as itself, and its output is its own.
describe('a jail that did not start, told from a program whose own sandbox failed', () => {
  const NESTED = 'sandbox-exec: sandbox_apply: Operation not permitted';
  it('says the jail did not start only where its words open the output', () => {
    expect(lookOf('ls', err(`\n${NESTED}\nexit 71`)).output).toBe(`${NO_JAIL_STARTED}: ${NESTED}`);
    const ran = `Building for debugging...\n${NESTED}\nexit 1`;
    expect(lookOf('swift build', err(ran))).toEqual({ command: 'swift build', output: ran, ok: false });
  });
});
