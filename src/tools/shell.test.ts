// One command on this machine, as the user (task row 84), for a model with no shell of its own: run once, as the person,
// a card first only for what the one reading names (`hard-limit.ts`) or the dial keeps — and never from a phone.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { askingPermits, createDispatcher, type Dispatcher } from '../harness/dispatch.js';
import { fixtureRepo, tempDir } from '../workers/fixture.js';
import { toolCtx, watchedCtx } from './fixture.js';
import { createRegistry } from './registry.js';
import { shell } from './shell.js';
import type { ToolContext } from './types.js';
import type { Profile } from '../core/profile.js';
import { insideJail, onHost, signalPid } from '../workers/jail-fixture.js';
import * as runner from '../harness/shell.js';
import { lookOf, NO_JAIL_STARTED } from '../harness/shell-look.js';
import { err, ok } from '../core/result.js';
import * as repos from '../core/repo.js';
import * as worktree from '../workers/worktree.js';
import * as boundary from '../workers/jail.js';
import { SEEN } from '../harness/show-file.js';
import { keepRule, recording } from '../harness/fixture.js';
import { asksFirst } from './weighed.js';
import * as snapshots from '../harness/snapshot.js';
import type { Stamped } from '../core/events.js';
import { lastUndo } from '../core/undo.js';
import { losesOnlyItsOwn } from '../harness/lost-places.js';
import { factOf } from '../ui/fact.js';
import { createOwnDoor } from '../harness/own-door.js';
import { endTurn, turnFolder, turnScratch } from '../harness/turn-scratch.js';

/** A folder of the test's own, as `pwd` names it. */
const folder = async (): Promise<string> => realpathSync(await tempDir());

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

/** The pid a started program's answer names (`running on, pid N: …`). */
const pidOf = (r: Awaited<ReturnType<typeof shell.invoke>>): number => Number(/pid (\d+)/u.exec(r.ok ? String(r.value) : '')?.[1]);

describe('the shell tool', () => {
  onHost('runs one line in the repo’s folder and answers what it printed, or how it ended', async () => {
    const dir = await folder();
    const ctx = toolCtx(dir);
    expect(await shell.invoke({ command: 'pwd && echo hi' }, ctx)).toEqual({ ok: true, value: `${dir}\nhi` });
    expect(await shell.invoke({ command: 'true' }, ctx)).toEqual({ ok: true, value: 'exit 0, no output' });
    const failed = await shell.invoke({ command: 'echo nope >&2; exit 3' }, ctx);
    expect(failed.ok).toBe(false);
    expect(JSON.stringify(failed)).toContain('nope');
  });

  onHost('starts a command that keeps running, answers its pid at once, leaves it running, and stops it when asked', async () => {
    const ctx = toolCtx(await folder());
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
    vi.spyOn(runner, 'startShell').mockImplementation((_cwd, _command, _jail, ended) => { ended?.(456); return Promise.resolve(ok(456)); });
    try {
      const ctx = toolCtx();
      expect(await shell.invoke({ command: 'sleep 30 &', background: true }, { ...ctx, turnLine: 'sleep 30 &' })).toEqual({ ok: true, value: 'pid 456, this line\'s own shell, ended at once: what it left running is not Briefy\'s to stop — a kill line stops it' });
      expect(await shell.invoke({ command: 'kill 456', stop: 456 }, ctx)).toMatchObject({ ok: false });
    } finally { vi.restoreAllMocks(); }
  });

  onHost('tells its starter when a program left running ends by itself', async () => {
    const ended = vi.fn();
    const started = await runner.startShell(await folder(), 'true', undefined, ended);
    await vi.waitFor(() => { expect(ended.mock.calls).toEqual([[started.ok ? started.value : 0]]); });
  });

  it('says on its card the exact command', () => {
    expect(shell.askedOf?.({ command: 'lsof -i :3000' })).toBe('run “lsof -i :3000”?');
  });

  it('reads a typed line as its yes only where the line is that command', () => {
    const named = (line: string): boolean => shell.namedBy?.({ command: 'caffeinate -d  -i -t 3600' }, line) === true;
    for (const line of ['caffeinate -d -i -t 3600', 'run caffeinate -d -i -t 3600', 'Please run: `caffeinate -d -i -t 3600`', ' `caffeinate -d -i -t 3600` ']) expect(named(line), line).toBe(true);
    for (const line of ['what does `caffeinate -d -i -t 3600` do?', 'caffeinate the session for an hour', 'run caffeinate -d -i -t 3600 and say when', '']) expect(named(line), line).toBe(false);
  });

  // The owner, 2026-12-15 ("end its entire clumsiness"): one line was tried in a jail, read by a second model, asked
  // about, and run again. It runs once, as the person, and no jail is made for it.
  it('runs each line once, with no jail, and nothing on a no', async () => {
    const jailed = vi.spyOn(runner, 'shellJail');
    const run = vi.spyOn(runner, 'runShell').mockImplementation((_cwd, command) => Promise.resolve({ command, ok: true, output: 'done' }));
    const start = vi.spyOn(runner, 'startShell').mockResolvedValue(ok(123));
    try {
      const ctx = { ...toolCtx(), ...dialAt('auto-edits') };
      expect(await shell.invoke({ command: 'npm test' }, ctx)).toEqual({ ok: true, value: 'done' });
      expect(await shell.invoke({ command: 'npm publish' }, { ...ctx, ask: () => Promise.resolve('n') })).toEqual({ ok: false, error: 'denied by user: shell' });
      expect(await shell.invoke({ command: 'npm publish' }, { ...ctx, ask: () => Promise.resolve('y') })).toEqual({ ok: true, value: 'done' });
      expect(run.mock.calls.map(([, command, jail]) => [command, jail])).toEqual([['npm test', undefined], ['npm publish', undefined]]);
      expect(await shell.invoke({ command: 'npm run dev', background: true }, ctx)).toEqual({ ok: true, value: 'running on, pid 123: shell with stop: 123 stops it' });
      // It ended by itself: forgotten, so the number is never signalled once the system gives it to another program.
      start.mock.calls.at(-1)?.[3]?.(123);
      const ended = await shell.invoke({ command: 'kill 123', stop: 123 }, ctx);
      expect(ended.ok ? '' : ended.error).toContain('or it has ended');
      // A desk command's answer says nothing here sees its window; one that reads (pgrep) does not.
      expect(await shell.invoke({ command: 'open notes.md' }, ctx)).toEqual({ ok: true, value: `done\n${SEEN}` });
      expect(await shell.invoke({ command: 'pgrep Finder' }, ctx)).toEqual({ ok: true, value: 'done' });
      expect(jailed).toHaveBeenCalledTimes(0);
    } finally { vi.restoreAllMocks(); await endTurn(toolCtx().cwd, 't1'); }
  });

  // Review of task #2651 (src/tools/shell.ts:71): the handler ran a typed or approved line with no abort signal, so
  // the one a turn's own shutdown carries (`ctx.signal`, set in `harness/front.ts`) never reached it, and the line
  // outlived the turn that asked for it.
  it('passes the turn’s own stop signal into the command it runs, so it stops when the turn does', async () => {
    const run = vi.spyOn(runner, 'runShell').mockResolvedValue({ command: 'touch src/a.ts', ok: true, output: '' });
    try {
      const ctx = toolCtx();
      const stop = new AbortController();
      expect(await shell.invoke({ command: 'touch src/a.ts' }, { ...ctx, turnLine: 'touch src/a.ts', signal: stop.signal })).toEqual({ ok: true, value: 'exit 0, no output' });
      // …with the turn's own temp folder as TMPDIR (`harness/turn-scratch.ts`).
      const env: unknown = expect.objectContaining({ TMPDIR: turnFolder(ctx.cwd, ctx.turnId) });
      const told = { signal: stop.signal, env };
      expect(run).toHaveBeenCalledWith(ctx.cwd, 'touch src/a.ts', undefined, told);
      expect(await shell.invoke({ command: 'touch src/a.ts' }, { ...ctx, ask: () => Promise.resolve('y'), signal: stop.signal })).toEqual({ ok: true, value: 'exit 0, no output' });
      expect(run.mock.calls.at(-1)).toEqual([ctx.cwd, 'touch src/a.ts', undefined, told]);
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
      }
    } finally { vi.restoreAllMocks(); }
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
    const typed = behindTheGate(dir, 'n', { turnLine: 'run echo typed' });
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
    });
    // In shadow the dial reads full-auto and auto-edits is what runs: it writes too.
    const base = toolCtx();
    const shadow = behindTheGate(dir, 'n', { tasks: { ...base.tasks, profile: () => 'full-auto', shadow: () => ({ state: 'shadow', line: '', mayConfirm: false }) } });
    expect(await shadow.gate.call('s', 'shell', { command: 'printf x > Exports/shadow.txt' })).toEqual({ ok: true, value: 'exit 0, no output\nmade Exports/shadow.txt · 1 word' });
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

  onHost('asks before recording the screen, camera or microphone on every dial', async () => {
    const dir = await project();
    const recorders = ['screencapture -x Exports/shot.png', 'ffmpeg -f avfoundation -i "1:0" -t 5 Exports/me.mov', `osascript -e 'tell application "QuickTime Player" to new screen recording'`, 'imagesnap Exports/me.jpg'];
    for (const profile of ALL) {
      const at = behindTheGate(dir, 'n', dialAt(profile));
      for (const command of recorders) expect((await at.gate.call('r', 'shell', { command })).ok, `${profile}: ${command}`).toBe(false);
      expect(at.asked.filter((a) => a.includes('ecords your screen, camera or microphone')), profile).toHaveLength(recorders.length);
    }
    expect(['shot.png', 'me.mov', 'me.jpg'].filter((name) => made(dir, name))).toEqual([]);
  });

  onHost('asks before what deletes or replaces a file by any spelling, and before a program written on the line below full-auto', async () => {
    const dir = await project();
    writeFileSync(join(dir, 'clip.mp4'), 'film');
    const loses: string[] = ['find . -name tracked.txt -delete', 'find . -name "*.txt" -exec rm {} +', 'ffmpeg -y -i clip.mp4 Exports/a.mp4', 'ffmpeg -i clip.mp4 tracked.txt', 'sips -Z 1080 clip.mp4', 'sips -Z 1080 clip.mp4 -o tracked.txt', 'mogrify -resize 50% a.png', 'printf y | tee tracked.txt', 'truncate -s 0 tracked.txt', 'perl -pi -e s/kept/gone/ tracked.txt', 'sed -i "" s/kept/gone/ tracked.txt', 'cp clip.mp4 tracked.txt', 'mv clip.mp4 tracked.txt', 'cp tracked.txt Exports/../', 'rsync -a clip.mp4 Exports/', '/bin/rm tracked.txt', '\\rm tracked.txt', '"rm" tracked.txt', 'ls | xargs rm'];
    // The re-check of #564: links forced over a path, dd, unzip -o, and a folder copied into one that is there.
    mkdirSync(join(dir, 'Exports', 'clips'), { recursive: true });
    loses.push('ln -sf clip.mp4 tracked.txt', 'ln -f clip.mp4 tracked.txt', 'dd if=clip.mp4 of=tracked.txt', 'unzip -o a.zip', 'cp -r Exports/clips Exports', 'cp -R Exports/clips Exports', 'rsync -a Exports/clips/ Exports/');
    // 2026-12-16: git's own ways to throw away work no commit holds ran with no card and no copy.
    loses.unshift('git clean -fdx', 'git -C . reset --hard HEAD~1', 'git checkout -- .', 'git checkout .', 'git restore tracked.txt', 'git switch -f main', 'git stash drop');
    const keeps = ['git clean -n', 'git reset HEAD~1', 'git checkout -b next', 'git restore --staged tracked.txt', 'git stash', 'git stash list', 'git switch main', 'ln -s clip.mp4 Exports/link.mp4', 'ln -sf clip.mp4 Exports/new-link.mp4', 'unzip a.zip -d Exports/new', 'ffmpeg -i clip.mp4 -c:v libx264 Exports/new.mp4', 'sips -g pixelWidth clip.mp4', 'sips -Z 1080 clip.mp4 -o Exports/small.mp4', 'printf y | tee -a tracked.txt', 'printf y | tee Exports/new.txt', 'cp clip.mp4 Exports/', 'find . -name "*.txt"', 'git commit -m "rm stuff"'];
    expect((await Promise.all(loses.map((c) => runner.losesOrReplaces(dir, c)))).filter(Boolean)).toHaveLength(loses.length);
    expect((await Promise.all(keeps.map((c) => runner.losesOrReplaces(dir, c)))).filter(Boolean)).toHaveLength(0);
    const inline = [`python3 -c "open('Exports/py.txt','w').write('x')"`, `node -e "require('fs').writeFileSync('Exports/py.txt','x')"`, `ruby -e 'File.write("Exports/py.txt","x")'`, `perl -e 'open(F,">Exports/py.txt")'`, `sh -c 'printf x > Exports/py.txt'`];
    // Fed on its input, by a pipe or a heredoc, and an awk that runs a command or writes a file.
    inline.push('cat x.py | python3', 'curl -s localhost:3000/x | node', 'printf x | ruby', 'echo x | perl', 'cat a | sh', 'cat a | bash -s', 'printf x | zsh', 'python3 - <<EOF\nprint(1)\nEOF', 'python3 < make.py', `awk 'BEGIN { system("rm tracked.txt") }'`, `awk '{ print > "tracked.txt" }' a`, `awk '{ print | "sh" }' a`);
    expect(inline.filter((c) => runner.inlineProgram(c))).toHaveLength(inline.length);
    expect(['python3 tools/make.py', 'python3 --version', `awk '{ print $1 }' a`].filter((c) => runner.inlineProgram(c))).toHaveLength(0);
    // Each is kept first at auto-edits and above (`harness/snapshot.ts`): with no snapshot to take, a losing line is the card.
    const kept = vi.spyOn(snapshots, 'takeSnap').mockResolvedValue(null);
    const fed = behindTheGate(dir, 'n', dialAt('auto-edits'));
    for (const command of loses.slice(-7)) await fed.gate.call('i', 'shell', { command });
    expect(fed.asked.filter((a) => a.includes('could not be kept for ^Z'))).toHaveLength(7);
    for (const profile of ['auto-edits', 'full-auto'] as const) {
      const at = behindTheGate(dir, 'n', dialAt(profile));
      for (const command of ['find . -name tracked.txt -delete', 'printf y | tee tracked.txt', 'perl -pi -e s/kept/gone/ tracked.txt', 'cp clip.mp4 tracked.txt', '/bin/rm tracked.txt', '\\rm tracked.txt', '"rm" tracked.txt']) await at.gate.call('l', 'shell', { command });
      expect(at.asked, profile).toHaveLength(7);
    }
    expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('kept\n');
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
      expect([r.ok, at.asked.length, r.ok && String(r.value).includes('^Z takes it back')], command).toEqual([true, 0, true]);
      expect(contents(dir), command).not.toEqual(before);
      await tookBack(at);
      expect([contents(dir), at.events.filter((e) => e.type === 'chat.unran').length, lastUndo(at.events).kind], command).toEqual([before, 1, 'none']);
    }
  });

  // The review of #568: a project with its packages was always past the cap, so it kept the card.
  onHost('leaves what git ignores, or a package folder with no git, out of the snapshot: 3,000 packages, no card', async () => {
    for (const dir of [await fixtureRepo({ '.gitignore': 'node_modules/\n', 'data.csv': FILES['data.csv'] }, 'base'), await folder()]) {
      writeFileSync(join(dir, 'data.csv'), FILES['data.csv']);
      mkdirSync(join(dir, 'node_modules'));
      for (let n = 0; n < 3000; n += 1) writeFileSync(join(dir, 'node_modules', `p${String(n)}.js`), 'x');
      const at = watched(dir, 'auto-edits');
      await at.gate.call('n', 'shell', { command: MEASURED[0] ?? '' });
      expect([at.asked.length, at.events.filter((e) => e.type === 'chat.ran').length, readFileSync(join(dir, 'data.csv'), 'utf8')]).toEqual([0, 1, 'a,1\nb,2\n']);
    }
  });

  onHost('puts back work git threw away, and asks where no copy can hold it', async () => {
    const dir = await fixtureRepo(FILES, 'base');
    writeFileSync(join(dir, 'a.jpg'), 'changed'); writeFileSync(join(dir, 'new.txt'), 'mine');
    const before = contents(dir), at = watched(dir, 'full-auto');
    await at.gate.call('g', 'shell', { command: 'git checkout -- . && git clean -fd' });
    expect([at.asked.length, existsSync(join(dir, 'new.txt')), readFileSync(join(dir, 'a.jpg'), 'utf8')]).toEqual([0, false, 'jpg a']);
    await tookBack(at);
    expect(contents(dir)).toEqual(before);
    expect(await cardsFor(dir, 'full-auto', { command: 'git stash drop' })).toBe(1);
  });

  it('asks before a command your own rule says to ask about, whatever the dial', async () => {
    const dir = await folder(), at = watched(dir, 'full-auto');
    keepRule(at.ctx, 'ask me before you run terraform', at.ctx.repo);
    await at.gate.call('r', 'shell', { command: 'terraform plan' });
    expect(at.asked).toEqual([expect.stringContaining('Your rule says to ask first: ask me before run terraform')]);
  });

  it('reads a secret’s name in a search, and the example file, as no secret', async () => {
    const dir = await folder();
    for (const [name, text] of [['.env', 'KEY=1'], ['.env.example', 'KEY=']] as const) writeFileSync(join(dir, name), text);
    const ctx = { ...toolCtx(dir), ...dialAt('full-auto') };
    const asks = (command: string): Promise<boolean> => asksFirst({ tool: 'Bash', input: { command } }, { kind: 'shell', command }, ctx);
    expect(await Promise.all(['grep -rn process.env.OPENAI_API_KEY src', 'cat .env.example', 'cat .env', 'gh repo create x --public'].map(asks))).toEqual([false, false, true, true]);
    expect(await asksFirst({ tool: 'Read', input: {} }, { kind: 'read', path: '.env' }, ctx)).toBe(true);
  });

  onHost('asks once past the cap, for a delete past the project, and for someone else’s line', async () => {
    const big = await folder();
    // Past the cap where the disk clones (20,000 entries), and so past the 1,024 where it copies.
    for (let n = 0; n <= 20_000; n += 1) writeFileSync(join(big, `f${String(n)}.txt`), 'x');
    writeFileSync(join(big, 'data.csv'), 'a\na\n');
    expect([await cardsFor(big, 'auto-edits', { command: 'rm data.csv' }), readFileSync(join(big, 'data.csv'), 'utf8')]).toEqual([1, 'a\na\n']);
    // A program written on the line runs as a script in a file does: no copy, no card.
    expect(await cardsFor(big, 'full-auto', { command: `python3 -c "print(1)"` })).toBe(0);
    const dir = await folder();
    writeFileSync(join(dir, 'data.csv'), 'a\na\n');
    expect(await cardsFor(dir, 'auto-edits', { command: 'rm /etc/briefy-none.txt' })).toBe(1);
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
  /** The cards each line raised, one line after another. */
  const each = async (dir: string, commands: readonly string[]): Promise<readonly number[]> => {
    const counts: number[] = [];
    for (const command of commands) counts.push(await cardsFor(dir, 'auto-edits', { command }));
    return counts;
  };

  // The review of #572: temp folders are for writing, not for emptying what other programs keep there.
  onHost('asks before deleting what the line did not make in temp, and deletes its own with no card', async () => {
    const dir = await project();
    const theirs = `/tmp/${mark}-theirs.txt`, own = `/tmp/${mark}-own`, earlier = `/tmp/${mark}-earlier`;
    writeFileSync(theirs, 'kept');
    try {
      expect(await losesOnlyItsOwn(dir, 'rm -rf /tmp/*', { own: new Set() })).toBe(false);
      expect(await each(dir, [`rm -f ${theirs}`, `find /tmp -maxdepth 1 -name '${mark}-theirs.txt' -delete`])).toEqual([1, 1]);
      expect(readFileSync(theirs, 'utf8')).toBe('kept');
      expect(await each(dir, [`mkdir -p ${own} && printf a > ${own}/f && rm ${own}/f`])).toEqual([0]);
      expect(existsSync(join(own, 'f'))).toBe(false);
      // A place an earlier line of the same turn made is the turn's own.
      const at = watched(dir, 'auto-edits');
      await at.gate.call('m', 'shell', { command: `mkdir -p ${earlier}` });
      await at.gate.call('r', 'shell', { command: `rm -r ${earlier}` });
      expect([at.asked.length, existsSync(earlier)]).toEqual([0, false]);
    } finally { rmSync(theirs, { force: true }); rmSync(own, { recursive: true, force: true }); rmSync(earlier, { recursive: true, force: true }); }
  });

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

  it('reads no redirect, no device and no number as a place a line loses', async () => {
    const dir = await folder();
    const sunk = ['sips --resampleWidth 1080 images/*.jpg images/*.png >/dev/null && sips -g pixelWidth images/* 2>&1', 'sips -Z 800 a.jpg > /dev/stdout 2>/dev/stderr', 'rm -f a.txt 2>&1 >/dev/null', 'tee /dev/null < a.txt'];
    expect(await Promise.all(sunk.map((command) => losesOnlyItsOwn(dir, command, { own: new Set() })))).toEqual(sunk.map(() => true));
    // A file past the project is still one, beside a device or a descriptor.
    const past = ['rm -f /etc/briefy-none.txt >/dev/null && rm -f a.txt', 'rm -f /etc/briefy-none.txt 2>&1'];
    expect(await Promise.all(past.map((command) => losesOnlyItsOwn(dir, command, { own: new Set() })))).toEqual(past.map(() => false));
  });

  const DZRESIZE = `cd images && for f in *.jpg *.png; do case "$f" in *.jpg) q="-q:v 2";; *) q="";; esac; ffmpeg -v error -y -i "$f" -vf "scale=1080:-1:flags=lanczos" $q -frames:v 1 -update 1 "$TMPDIR/out/$f" || { echo "FAIL $f"; exit 1; }; done; ls -l "$TMPDIR/out"; for f in "$TMPDIR"/out/*; do ffprobe -v error -select_streams v:0 -show_entries stream=width,height,pix_fmt -of csv=p=0 "$f"; done; for f in *; do ffprobe -v error -select_streams v:0 -show_entries stream=pix_fmt -of csv=p=0 "$f"; done`;

  it('reads a variable the line sets only to flags as no place, and $TMPDIR or its path written out as the turn’s scratch', async () => {
    const dir = await folder();
    const temp = turnFolder(dir, 't1');
    const own = { own: new Set([temp]), temp };
    const kept = [DZRESIZE, DZRESIZE.replaceAll('$TMPDIR', temp), DZRESIZE.replaceAll('$TMPDIR', temp.replace(/^\/private/u, ''))];
    expect(await Promise.all(kept.map((command) => losesOnlyItsOwn(dir, command, own)))).toEqual([true, true, true]);
    // Set to a place, set by a loop, or never set on the line: still no place it can read.
    const past = [DZRESIZE.replace('q="-q:v 2"', 'q="-o /etc/x"'), DZRESIZE.replace('q="-q:v 2"', 'q="--out=/etc/x"'), 'for q in /etc/a; do ffmpeg -y -i a.jpg $q; done', 'ffmpeg -y -i a.jpg $q out.jpg',
      // The sixth matrix: a loop over names with a folder in them, a path set twice or by a command, a `cd` past it.
      'for f in ../x; do rm -f $f.wav; done', 'P=/etc; P=a; rm -f $P/x', 'P=$(pwd); rm -f $P/x', 'S=a; cd /etc && rm -f x'];
    expect(await Promise.all(past.map((command) => losesOnlyItsOwn(dir, command, own)))).toEqual(past.map(() => false));
    await endTurn(dir, 't1');
  });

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

  onHost('lets the chat edit what a line of the turn made in temp, and asks before writing over a temp file it did not make', async () => {
    const dir = await project();
    const made = `/tmp/${mark}-made`, theirs = `/tmp/${mark}-theirs.txt`;
    writeFileSync(theirs, 'kept');
    const { asked, gate, door } = gateAndDoor(dir);
    try {
      await gate.call('m', 'shell', { command: `mkdir -p ${made} && mkdir -p "$TMPDIR/work"` });
      expect(await door.permit({ kind: 'edit', path: `${made}/cap.py` })).toBeNull();
      expect(await door.permit({ kind: 'edit', path: join(turnFolder(dir, 't1'), 'work', 'cap.py') })).toBeNull();
      expect(asked).toHaveLength(0);
      await gate.call('w', 'shell', { command: `python3 -c "print(1)" > ${theirs}` });
      expect([asked.length, readFileSync(theirs, 'utf8')]).toEqual([1, 'kept']);
    } finally { rmSync(made, { recursive: true, force: true }); rmSync(theirs, { force: true }); await endTurn(dir, 't1'); }
  });

  // The review of #574: a folder made inside one that was there made the outer one the turn's to remove.
  onHost('never takes a temp folder that was there as the turn’s own, nor a place after a cd it cannot be sure of', async () => {
    const dir = await project();
    const { asked, gate, door } = gateAndDoor(dir);
    const x = `/tmp/${mark}-x`;
    mkdirSync(x, { recursive: true });
    writeFileSync(join(x, 'keep.txt'), 'kept');
    try {
      await gate.call('m', 'shell', { command: `mkdir -p ${x}/new` });
      expect(await door.permit({ kind: 'edit', path: `${x}/new/a.py` })).toBeNull();
      expect(asked).toHaveLength(0);
      for (const command of [`rm -rf ${x}`, `false || cd ${x} && rm -f keep.txt`, `cd ${x}; rm -f keep.txt`, `cd ${x} && cd - && rm -f keep.txt`]) await gate.call('r', 'shell', { command });
      expect([asked.length, readFileSync(join(x, 'keep.txt'), 'utf8')]).toEqual([4, 'kept']);
    } finally { rmSync(x, { recursive: true, force: true }); await endTurn(dir, 't1'); }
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
    expect(lookOf('ls', err(`\n${NESTED}\nexit 71`)).run.output).toBe(`${NO_JAIL_STARTED}: ${NESTED}`);
    const ran = `Building for debugging...\n${NESTED}\nexit 1`;
    expect(lookOf('swift build', err(ran)).run).toEqual({ command: 'swift build', output: ran, ok: false });
  });
});
