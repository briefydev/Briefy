import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bentCheckout, commitFiles, decoyGit, diskClones, gitSync as git, NO_RULES, refStoreOf, tempDir, tempRepo } from './fixture.js';
import { heldNames } from './branch-names.js';
import { seedStore } from '../memory/fixture.js';
import { cutClosed, daemonGit, pinCheckout, pinFromRepo, pinnedGitdir, uncut } from './daemon-git.js';
import { createWorktree, ensureCommitIdentity, freshenInstalls, gitDirsOf, gitIn, inGitTurn, pruneWorktreeRoots, rebaseWorktree, removeWorktree, renameBranch, uncommittedWork, type Worktree } from './worktree.js';
import { bornWithConsent, ensureBorn } from './born.js';
import { gitWritableOf } from './checkout-common.js';
import { jailForCheckout } from './jail.js';
import { pins } from './git-pins.js';
import { installsWith } from './kept-install.js';
import { pruneSlots } from './slots.js';
import * as logging from '../core/log.js';
import { createCancellation } from '../core/abort.js';
import * as spawnOff from './spawn-off.js';
import { execOff } from './spawn-off.js';
import { onHost, ended } from './jail-fixture.js';
import { DIRTY_AT_CUT } from './cut.js';

onHost('cancels only its process-thread request and drains it through process closure', async () => {
  const marker = join(await tempDir(), 'fake-process.pid');
  const scope = createCancellation();
  const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`;
  const run = scope.run(() => execOff(process.execPath, ['-e', script]));
  const refused = expect(run).rejects.toThrow('planned work stopped for shutdown');
  try {
    await vi.waitFor(() => { expect(existsSync(marker)).toBe(true); });
    const other = execOff('git', ['hash-object', '--stdin'], { input: 'hello\n' });
    scope.stop();
    await refused;
    await scope.drain();
    expect(ended(Number(readFileSync(marker, 'utf8')))).toBe(true);
    expect((await other).stdout).toBe('ce013625030ba8dba906f756967f9e9ca394464a\n');
  } finally { scope.stop(); await scope.drain(); }
});

/** A task checkout cut in `dir`, or the cut's own refusal thrown. */
const cutIn = async (dir: string, name: string): Promise<Worktree> => {
  const w = await createWorktree(dir, `feat/${name}-${String(process.pid)}`, NO_RULES);
  if (!w.ok) throw w.error;
  return w.value;
};

describe('worktree', () => {
  it('writes every file of a tree large enough for git to check out on several cores', async () => {
    const dir = await tempRepo();
    const names = Array.from({ length: 150 }, (_, i) => `many/f${String(i)}.txt`);
    await mkdir(join(dir, 'many'));
    await Promise.all(names.map((n) => writeFile(join(dir, n), `${n}\n`)));
    git(dir, ['add', 'many']);
    git(dir, ['commit', '-qm', 'many files']);
    const w = await cutIn(dir, 'many');
    expect(names.filter((n) => existsSync(join(w.path, n))).length).toBe(150);
    expect(await readFile(join(w.path, 'many/f149.txt'), 'utf8')).toBe('many/f149.txt\n');
    expect(await uncommittedWork(w.path)).toEqual({ ok: true, value: '' });
    await removeWorktree(w);
  });

  it('removes a checkout while the repo’s line at git is held by another command', async () => {
    const dir = await tempRepo();
    const w = await cutIn(dir, 'leaving');
    let release = (): void => undefined;
    const held = inGitTurn(dir, () => new Promise<void>((done) => { release = done; }));
    try {
      expect((await removeWorktree(w)).ok).toBe(true);
      expect(existsSync(w.path)).toBe(false);
    } finally { release(); await held; }
  });

  it('removes the checkouts of one repository one after another, beside another repository’s', async () => {
    const [dir, other] = [await tempRepo(), await tempRepo()], check = join(await tempDir(), 'app');
    const mine = [await cutIn(dir, 'first'), await cutIn(dir, 'second'), await cutIn(dir, 'third')], theirs = await cutIn(other, 'beside');
    expect((await cutClosed(gitIn, dir, check, 'HEAD')).ok).toBe(true);
    const run = spawnOff.execOff, begun = Promise.withResolvers<undefined>(), gone = Promise.withResolvers<undefined>(), most = new Map<string, number>(), going = new Map<string, number>();
    const spy = vi.spyOn(spawnOff, 'execOff').mockImplementation(async (file, args, o) => {
      const repo = args[1] ?? '';
      if (args[args.indexOf('worktree') + 1] !== 'remove') return run(file, args, o);
      const now = (going.get(repo) ?? 0) + 1;
      going.set(repo, now);
      most.set(repo, Math.max(now, most.get(repo) ?? 0));
      // The first in the one repository lasts until the other's, begun after it, is gone: what could overlap does.
      if (repo === dir) { begun.resolve(undefined); await gone.promise; }
      try { return await run(file, args, o); } finally {
        going.set(repo, (going.get(repo) ?? 0) - 1);
        if (repo === other) gone.resolve(undefined);
      }
    });
    try {
      const ended = await Promise.all([...mine.map((w) => removeWorktree(w)), uncut(daemonGit, dir, check), begun.promise.then(() => removeWorktree(theirs))]);
      expect(ended.map((r) => r.ok)).toEqual([true, true, true, true, true]);
    } finally { begun.resolve(undefined); gone.resolve(undefined); spy.mockRestore(); }
    expect([most.get(dir), most.get(other)]).toEqual([1, 1]);
    expect([...mine.map((w) => w.path), check, theirs.path].filter((path) => existsSync(path))).toEqual([]);
  });

  it('refuses a checkout that is not clean before any work, naming what differs, and takes it back', async () => {
    const dir = await tempRepo();
    await writeFile(join(dir, '.git/hooks/post-checkout'), '#!/bin/sh\necho stray > stray.txt\n', { mode: 0o755 });
    const branch = `feat/dirty-${String(process.pid)}`;
    const fresh = await createWorktree(dir, `${branch}-fresh`, NO_RULES, { fresh: true });
    expect(fresh.ok ? '' : fresh.error.message).toContain(DIRTY_AT_CUT);
    const w = await createWorktree(dir, branch, NO_RULES);
    expect(w.ok ? '' : w.error.message).toContain(`${DIRTY_AT_CUT}: 1 path(s), first stray.txt.`);
    expect(git(dir, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).length).toBe(1);
    expect(git(dir, ['branch', '--list', `${branch}*`]).trim()).toBe('');
  });

  it('never cuts a new branch under a name a row holds, though git has no such branch any more — until that row is over', async () => {
    const repo = await tempRepo();
    const store = seedStore([]);
    const row = (line: string, patch: { readonly branch: string; readonly state: string }): void => {
      const id = store.addTask(line, 'implement');
      expect(id.ok && store.updateTask(id.value, patch).ok).toBe(true);
    };
    row('held', { branch: 'feat/held', state: 'failed' });
    row('merged', { branch: 'feat/merged', state: 'merged' });
    row('pushed', { branch: 'feat/pushed', state: 'dropped' });
    git(repo, ['update-ref', 'refs/remotes/origin/feat/pushed', 'HEAD']);
    const goal = store.addGoal('ship it');
    expect(goal.ok && store.updateGoal(goal.value, { branch: 'feat/ship-it' }).ok).toBe(true);
    await heldNames(repo, store);
    const cut = async (want: string): Promise<string> => {
      const w = await createWorktree(repo, want, NO_RULES, { fresh: true });
      return w.ok ? w.value.branch : w.error.message;
    };
    // A failed task may resume onto its name, a goal is at work, and a dropped one's name is still a branch on origin.
    expect([await cut('feat/held'), await cut('feat/ship-it'), await cut('feat/pushed')]).toEqual(['feat/held-2', 'feat/ship-it-2', 'feat/pushed-2']);
    // Merged, its branch gone here and there: filed again it gets the plain name, and a second filed beside it does not.
    expect([await cut('feat/merged'), await cut('feat/merged')]).toEqual(['feat/merged', 'feat/merged-2']);
    // The task whose name it is takes it up again.
    const own = await createWorktree(repo, 'feat/held', NO_RULES);
    expect(own.ok ? own.value.branch : own.error.message).toBe('feat/held');
    store.close();
  });

  it('takes back a checkout whose files could not be written, with the branch cut for it', async () => {
    const dir = await tempRepo();
    const hook = join(dir, '.git/hooks/post-checkout');
    await writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const branch = `feat/refused-${String(process.pid)}`;
    const w = await createWorktree(dir, branch, NO_RULES, { fresh: true });
    expect(w.ok).toBe(false);
    expect(git(dir, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).length).toBe(1);
    expect(git(dir, ['branch', '--list', branch]).trim()).toBe('');
  });

  it('cancels a goal queued for git without later running its abandoned branch command', async () => {
    const repo = await tempRepo();
    const release = Promise.withResolvers<undefined>();
    const first = inGitTurn(repo, () => release.promise);
    const scope = createCancellation();
    const queued = scope.run(() => gitIn(repo, ['branch', 'must-not-start']));
    const refused = expect(queued).rejects.toThrow('planned work stopped for shutdown');
    try {
      scope.stop();
      await refused;
      await scope.drain();
    } finally { release.resolve(undefined); await first; }
    expect(await gitIn(repo, ['branch', '--list', 'must-not-start'])).toEqual({ ok: true, value: '' });
  });

  it('preserves the first unstaged path in uncommitted work', async () => {
    const repo = await tempRepo();
    await writeFile(join(repo, 'notes.txt'), 'one\n');
    git(repo, ['add', 'notes.txt']);
    git(repo, ['commit', '-qm', 'add notes']);
    await writeFile(join(repo, 'notes.txt'), 'two\n');

    const status = await uncommittedWork(repo);
    if (!status.ok) throw status.error;
    expect(status.value.split('\n')[0]?.slice(3)).toBe('notes.txt');
  });

  // **Every read here is bounded as the rest of Briefy's git reads are** (`core/git-output.ts`, `harness/results.ts`).
  // `promisify(execFile)` gives a child 1 MiB of stdout and nothing said it otherwise, so a repo with a larger answer
  // came back as the constant `maxBuffer length exceeded` — git's words lost, and the same refusal whatever the
  // checkout held. That is what review #2879 hit through the stalled-session bound, which hashed a `diff HEAD` and so
  // read a busy checkout as standing still; the bound stopped reading diffs, and this is the read that was at fault.
  it('reads an answer past node’s default 1 MiB buffer instead of refusing it', async () => {
    const repo = await tempRepo();
    const ONE_MIB = 1_048_576;
    await writeFile(join(repo, 'big.txt'), `${'x'.repeat(99)}\n`.repeat(14_000));
    git(repo, ['add', 'big.txt']);

    const read = await gitIn(repo, ['diff', 'HEAD']);
    if (!read.ok) throw read.error;
    expect(read.value.length).toBeGreaterThan(ONE_MIB);
    expect(read.value).toContain('big.txt');
  });

  it('creates a branch + checkout with rules files, renames the branch, and removes the checkout', async () => {
    const dir = await tempRepo();
    const rules = { ...NO_RULES, rules: '- Subject ≤ 60 chars' };
    const w = await createWorktree(dir, `briefy/slot-${String(process.pid)}`, rules);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(existsSync(join(w.value.path, 'AGENTS.md'))).toBe(true);
    const dirs = gitDirsOf(w.value.path);
    expect(dirs.some((d) => d.endsWith(`/.git`) || d.includes('/.git/worktrees/'))).toBe(true);
    // A rule filed after the slot was made must reach the task that claims it: the brief no longer carries the
    // rules, so the claim is the only moment left to refresh them (E2c).
    const later = { ...rules, rules: '- Subject ≤ 60 chars\n- Rebase, never merge' };
    const renamed = await renameBranch(w.value, `feat/task-${String(process.pid)}`, later);
    expect(renamed.ok && renamed.value.branch).toBe(`feat/task-${String(process.pid)}`);
    expect(await readFile(join(w.value.path, 'AGENTS.md'), 'utf8')).toContain('- Rebase, never merge');
    // The claim leaves nothing of Briefy's own behind: the slot's name is gone and the branch reads as the
    // developer's would (§5).
    expect(execFileSync('git', ['-C', dir, 'branch', '--list', 'briefy/*'], { encoding: 'utf8' }).trim()).toBe('');
    expect(execFileSync('git', ['-C', dir, 'branch', '--list', 'feat/*'], { encoding: 'utf8' })).toContain(`feat/task-${String(process.pid)}`);
    if (renamed.ok) expect((await removeWorktree(renamed.value)).ok).toBe(true);
    await expect(access(w.value.path)).rejects.toThrow();
  });

  it('births a repo with no commits before the branch forks (R27: "invalid reference: briefy/task-5")', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unborn-'));
    execFileSync('git', ['-C', dir, 'init', '-q']);
    await writeFile(join(dir, 'notes.txt'), 'hello');
    // The folder holds a file, so the birth is the developer's to allow (`born.ts`): the pool asks before it
    // claims a checkout, and by the time a worktree is made the repo is born. Nothing here may take it silently.
    expect((await createWorktree(dir, `feat/refused-${String(process.pid)}`, NO_RULES)).ok).toBe(false);
    expect(execFileSync('git', ['-C', dir, 'rev-list', '--count', '--all'], { encoding: 'utf8' }).trim()).toBe('0');
    expect((await bornWithConsent(dir, () => Promise.resolve('allow'))).ok).toBe(true);
    // Two checkouts racing on the born repo must still produce one birth, not two stacked first commits.
    const [w, sibling] = await Promise.all([createWorktree(dir, `feat/unborn-${String(process.pid)}`, NO_RULES), createWorktree(dir, `feat/twin-${String(process.pid)}`, NO_RULES)]);
    if (!w.ok) throw new Error(w.error.message);
    expect(sibling.ok).toBe(true);
    // Allowed, the first commit carries what was in the folder, so the worker sees the developer's files.
    const log = execFileSync('git', ['-C', dir, 'log', '--oneline'], { encoding: 'utf8' });
    expect(log.split('\n').filter((l) => l.includes('first commit')).length).toBe(1);
    expect(existsSync(join(w.value.path, 'notes.txt'))).toBe(true);
    await removeWorktree(w.value);
    await rm(dir, { recursive: true, force: true });
  });

  it('a warm slot takes up a task branch that already exists, never over it (R27, 2026-09-04)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'stomp-'));
    execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']);
    await writeFile(join(dir, 'a.txt'), 'a');
    execFileSync('git', ['-C', dir, 'add', '-A']);
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);
    // What an earlier run of this task left on its branch, never merged.
    execFileSync('git', ['-C', dir, 'checkout', '-q', '-b', 'feat/task-9']);
    await writeFile(join(dir, 'WORK.md'), 'the unmerged work of task #9');
    execFileSync('git', ['-C', dir, 'add', '-A']);
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'unmerged work']);
    execFileSync('git', ['-C', dir, 'checkout', '-q', 'main']);
    const tip = execFileSync('git', ['-C', dir, 'rev-parse', 'feat/task-9'], { encoding: 'utf8' }).trim();
    // A warm spare claims the task. `-M` used to rename straight over the branch, and the commit above was then
    // reachable from nothing at all — with no message, and only when a spare happened to be warm.
    const slot = await createWorktree(dir, `briefy/slot-${String(process.pid)}-9`, NO_RULES);
    if (!slot.ok) throw new Error(slot.error.message);
    const claimed = await renameBranch(slot.value, 'feat/task-9', NO_RULES);
    if (!claimed.ok) throw new Error(claimed.error.message);
    expect(claimed.value.branch).toBe('feat/task-9');
    expect(execFileSync('git', ['-C', dir, 'branch', '--contains', tip], { encoding: 'utf8' }).trim()).not.toBe('');
    expect(existsSync(join(claimed.value.path, 'WORK.md'))).toBe(true);
    await removeWorktree(claimed.value);
    await rm(dir, { recursive: true, force: true });
  });
});

describe('the directory a repo’s checkouts live in', () => {
  it('goes when its last checkout does, and stays while one is left', async () => {
    const root = await mkdtemp(join(tmpdir(), 'briefy-roots-'));
    const empty = join(root, 'gone');
    const busy = join(root, 'stays');
    await mkdir(join(empty, 'slot-1'), { recursive: true });
    await mkdir(join(busy, 'slot-1'), { recursive: true });
    await rm(join(empty, 'slot-1'), { recursive: true });

    expect(await pruneWorktreeRoots(root)).toBe(1);
    expect(existsSync(empty)).toBe(false);
    expect(existsSync(busy)).toBe(true);
  });
});
describe('the rules a worker actually reads', () => {
  it('still says the dependencies are shared after a warm slot is claimed', async () => {
    const repo = await tempRepo();
    // With a package in it: a `node_modules` holding none is not an install (`deps.ts holdsPackages`).
    await mkdir(join(repo, 'node_modules', 'is-odd'), { recursive: true });
    await writeFile(join(repo, '.gitignore'), 'node_modules\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['commit', '-qm', 'ignore deps'], { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 'e', GIT_AUTHOR_EMAIL: 'e@e', GIT_COMMITTER_NAME: 'e', GIT_COMMITTER_EMAIL: 'e@e' } });

    const rules = { ...NO_RULES, rules: '- never use --no-verify' };
    const slot = await createWorktree(repo, 'slot-1', rules);
    if (!slot.ok) throw slot.error;
    expect(existsSync(join(slot.value.path, 'node_modules'))).toBe(true);
    expect(await readFile(join(slot.value.path, 'AGENTS.md'), 'utf8')).toContain('linked from the main checkout');

    // Claiming the slot rewrites the rules files. The fact must survive that, or the worker installs into the
    // developer's own node_modules through the link (R20 review).
    const claimed = await renameBranch(slot.value, 'task-1', rules);
    if (!claimed.ok) throw claimed.error;
    expect(await readFile(join(claimed.value.path, 'AGENTS.md'), 'utf8')).toContain('linked from the main checkout');
  });
});

describe('a goal’s later task on a new project (task row 35)', () => {
  const CLONES = diskClones();
  const commit = (cwd: string, message: string): void => {
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['commit', '-qm', message], { cwd });
  };

  it.skipIf(!CLONES)('is claimed with the install the first task made from the same lockfile, and its rules say so', async () => {
    const repo = await tempRepo();
    await writeFile(join(repo, 'package-lock.json'), '{"lockfileVersion":3}');
    await writeFile(join(repo, '.gitignore'), 'node_modules/\n');
    commit(repo, 'scaffold');
    // The spare is cut before anything is installed anywhere: the main checkout of a new project never installs.
    const slot = await createWorktree(repo, 'briefy/slot-sib', NO_RULES, { detach: true, clone: true });
    if (!slot.ok) throw slot.error;
    expect(existsSync(join(slot.value.path, 'node_modules'))).toBe(false);
    // The first task's worker installs in its own checkout, and npm writes its mark last.
    const first = await createWorktree(repo, 'feat/shell', NO_RULES, { detach: true });
    if (!first.ok) throw first.error;
    await mkdir(join(first.value.path, 'node_modules', 'vite'), { recursive: true });
    await writeFile(join(first.value.path, 'node_modules', '.package-lock.json'), '{}');

    const claimed = await rebaseWorktree(slot.value, 'feat/orders', NO_RULES, { from: 'main' });
    if (!claimed.ok) throw claimed.error;
    expect(existsSync(join(claimed.value.path, 'node_modules', 'vite'))).toBe(true);
    expect(await readFile(join(claimed.value.path, 'AGENTS.md'), 'utf8')).toContain('already installed from its lockfile');
  });
});

describe('the clean install of a project whose main checkout never installed', () => {
  afterEach(() => { installsWith(null); });
  /** A repo with a lockfile and this ignore line, and a stand-in for the clean install that says where it ran. */
  const project = async (ignore: string): Promise<{ readonly repo: string; readonly ran: string[]; readonly install: (at: string) => Promise<boolean> }> => {
    const repo = await tempRepo(), ran: string[] = [];
    await writeFile(join(repo, 'package-lock.json'), '{"lockfileVersion":3}');
    await writeFile(join(repo, '.gitignore'), ignore);
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['commit', '-qm', 'scaffold'], { cwd: repo });
    return { repo, ran, install: async (at) => {
      ran.push(at);
      await mkdir(join(at, 'node_modules', 'vite'), { recursive: true });
      await writeFile(join(at, 'node_modules', '.package-lock.json'), '{}');
      return true;
    } };
  };

  it.each(['node_modules/\n', '/node_modules/\n', 'node_modules\n'])('is made in a new checkout where git ignores it as %j', async (ignore) => {
    const p = await project(ignore);
    installsWith(p.install);
    const w = await cutIn(p.repo, 'installed');
    expect(p.ran).toEqual([w.path]);
    expect(await readFile(join(w.path, 'AGENTS.md'), 'utf8')).toContain('already installed from its lockfile');
    expect(git(w.path, ['status', '--porcelain'])).toBe('');
  });

  it.each(['cut new', 'moved from a spare'])('leaves the base of a checkout %s at the commit its branch stands on, where main moves on meanwhile', async (how) => {
    const repo = await tempRepo();
    const spare = await createWorktree(repo, 'briefy/slot-base', NO_RULES, { detach: true });
    if (!spare.ok) throw spare.error;
    await commitFiles(repo, { 'package-lock.json': '{"lockfileVersion":3}', '.gitignore': 'node_modules/\n' }, 'scaffold');
    const cutAt = git(repo, ['rev-parse', 'main']).trim();
    installsWith(async (at) => {
      await commitFiles(repo, { 'landed.txt': 'another task\n' }, 'another task lands');
      await mkdir(join(at, 'node_modules'), { recursive: true });
      return true;
    });
    const o = { from: 'main', fresh: true, detach: true };
    const made = how === 'cut new' ? await createWorktree(repo, 'feat/base', NO_RULES, o) : await rebaseWorktree(spare.value, 'feat/base', NO_RULES, o);
    if (!made.ok) throw made.error;
    expect(git(repo, ['rev-parse', 'main']).trim()).not.toBe(cutAt);
    expect([made.value.base.trim(), git(repo, ['rev-parse', made.value.branch]).trim()]).toEqual([cutAt, cutAt]);
  });

  it('is made before a checkout’s own checks, and never where git does not ignore the folder', async () => {
    const [p, open] = [await project('node_modules/\n'), await project('dist/\n')];
    const [w, bare] = [await cutIn(p.repo, 'checked'), await cutIn(open.repo, 'unignored')];
    installsWith(p.install);
    expect(await freshenInstalls(w, { before: () => undefined })).toContain('it was installed afresh');
    expect(await freshenInstalls(bare, { before: () => undefined })).toBe('');
    expect(p.ran).toEqual([w.path]);
  });

  it('still links an install that is itself a link, which git ignores by its name alone', async () => {
    const repo = await tempRepo(), shared = join(await tempDir(), 'node_modules');
    await writeFile(join(repo, '.gitignore'), 'node_modules\n');
    await mkdir(join(shared, 'is-odd'), { recursive: true });
    symlinkSync(shared, join(repo, 'node_modules'));
    const w = await cutIn(repo, 'linked');
    expect(existsSync(join(w.path, 'node_modules', 'is-odd'))).toBe(true);
  });
});

// The two ways a warm slot is claimed for a task that has run before, and the two things that went wrong on
// each. Both are the *re-run*: `fresh: false` means "this branch holds an earlier run of this task", which is
// exactly when there is work to lose and a HEAD that matters.
describe('a warm slot claimed by a task that has run before', () => {
  const BRANCH = 'feat/add-dark-mode';
  const GOAL = 'goal/dark-mode';

  /** Both cases from the same start, and the claim made: a repo whose goal has a branch, an **earlier run** of
   *  this task with a commit on its branch that exists nowhere else, and a warm slot cut the way the pool cuts
   *  one. The claim itself is the caller's — the two paths differ only in whether the task's base has to move.
   *
   *  **The one promise both must keep is asserted here**: the earlier run is still reachable from a branch. That
   *  is the whole constraint (no commit ends up in no branch), it is the same question on both paths, and asking
   *  it in one place is what keeps a case below saying only what is its own. */
  const claimed = async (claim: (slot: Worktree) => ReturnType<typeof renameBranch>): Promise<{ readonly repo: string; readonly tip: string; readonly w: Worktree }> => {
    const repo = await tempRepo();
    git(repo, ['branch', GOAL]);
    const wt = await createWorktree(repo, BRANCH, NO_RULES, { fresh: true });
    if (!wt.ok) throw wt.error;
    await writeFile(join(wt.value.path, 'work.txt'), 'the earlier run\n');
    git(wt.value.path, ['add', '-A']);
    git(wt.value.path, ['commit', '-qm', 'the earlier run of this task']);
    const tip = git(wt.value.path, ['rev-parse', 'HEAD']);
    // Removed as the product removes a checkout: the objects its own store holds are taken in first.
    expect((await removeWorktree(wt.value)).ok).toBe(true);
    const slot = await createWorktree(repo, `briefy/slot-${String(process.pid)}`, NO_RULES, { detach: true });
    if (!slot.ok) throw slot.error;

    const got = await claim(slot.value);
    if (!got.ok) throw got.error;
    expect(got.value.branch).toBe(BRANCH);
    expect(git(repo, ['branch', '--contains', tip, '--format=%(refname:short)'])).toContain(BRANCH);
    return { repo, tip, w: got.value };
  };

  // §25.73 row 1. `rebaseWorktree`'s non-fresh path was `git branch -f want from`, four lines under a comment
  // forbidding that flag. The reset threw the earlier run away: no branch contained its tip afterwards, which is
  // the 2026-09-04 loss `renameBranch`'s own note says both paths keep it now. The assertion is the loss case
  // itself — `--contains` naming a branch — and not "the ref moved somewhere reasonable".
  it('keeps the earlier run: its commit is still on a branch after the claim (§25.73 row 1)', async () => {
    const { repo, tip, w } = await claimed((slot) => rebaseWorktree(slot, BRANCH, NO_RULES, { from: GOAL, fresh: false, commit: null }));
    // Taken up where it is, not moved: the branch is still the earlier run's tip, and the checkout is standing on
    // it rather than on the goal — a tree without that work would be the same loss one layer up.
    expect(git(repo, ['rev-parse', BRANCH])).toBe(tip);
    expect(git(w.path, ['rev-parse', 'HEAD'])).toBe(tip);
    // And the base is the fork point, not `from`: "what did this task change" must not show the goal's history.
    expect(w.base).toBe(git(repo, ['merge-base', BRANCH, GOAL]));
  });

  // §25.73 row 2. `adoptBranch` runs `git checkout <branch>`, the one move in this file that *attaches* a HEAD, and did
  // not let go again. A worker on a branch writes `refs/heads/<branch>` in the shared store, which the grant does
  // not open — so every commit came back as git's own "cannot lock ref … Permission denied".
  it('leaves the HEAD detached, so its commits are inside the grant (§25.73 row 2)', async () => {
    // No `from`: the pool's other claim path, which renames the slot's branch and falls back to the adopt when
    // the name is already this task's own. `detach` travels with the claim exactly as it does with the cut.
    const { repo, tip, w } = await claimed((slot) => renameBranch(slot, BRANCH, NO_RULES, { fresh: false, detach: true, commit: null }));
    expect(git(w.path, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('HEAD');
    expect(git(w.path, ['rev-parse', 'HEAD'])).toBe(tip);

    // What "inside the grant" means, read the way 1.40 reads it everywhere else: the commit lands, and the shared
    // ref store is byte-identical across it — so nothing was written outside the gitdir the grant opens. Both
    // halves, because a checkout that refused the commit would satisfy the second on its own.
    const before = refStoreOf(repo);
    await writeFile(join(w.path, 'more.txt'), 'the re-run\n');
    git(w.path, ['add', '-A']);
    git(w.path, ['commit', '-qm', 'the re-run of this task']);
    expect(git(w.path, ['rev-parse', 'HEAD'])).not.toBe(tip);
    expect(refStoreOf(repo)).toBe(before);
    // And the grant really does not open this branch, which is why the detach is the fix and not a tidy-up.
    expect(gitWritableOf(w.path).writable.some((p) => p.endsWith(`refs/heads/${BRANCH}`))).toBe(false);
  });
});

/** A repo and a checkout of it git cut, which Briefy has not pinned. */
const plainCheckout = async (): Promise<{ readonly repo: string; readonly wt: string }> => {
  const repo = await tempRepo();
  const wt = join(await tempDir(), 'wt');
  git(repo, ['worktree', 'add', '-q', '--detach', wt]);
  return { repo, wt };
};

/** A checkout cut as a worker's, with its git dir. */
const cutWithGitdir = async (repo: string, branch: string, o: { readonly detach?: boolean; readonly dir?: string } = {}): Promise<{ readonly w: Worktree; readonly gitdir: string }> => {
  const cut = await createWorktree(repo, branch, NO_RULES, { fresh: true, ...o });
  if (!cut.ok) throw cut.error;
  const [gitdir = ''] = gitDirsOf(cut.value.path);
  return { w: cut.value, gitdir };
};

/** A checkout whose worker committed on its detached HEAD, left by a process whose pins died with it. */
const leftWith = async (repo: string, branch: string, dir: string): Promise<{ readonly w: Worktree; readonly gitdir: string; readonly made: string }> => {
  const { w, gitdir } = await cutWithGitdir(repo, branch, { detach: true, dir });
  await writeFile(join(w.path, `${dir}.txt`), dir);
  git(w.path, ['add', '-A']);
  git(w.path, ['commit', '-qm', 'on no branch yet']);
  const made = git(w.path, ['rev-parse', 'HEAD']);
  expect(spawnSync('git', ['-C', repo, 'cat-file', '-e', made]).status).not.toBe(0);
  pins.delete(w.path);
  return { w, gitdir, made };
};

describe('the shared git store a jailed worker is handed', () => {
  it("is its own gitdir alone, never a ref or a lock of yours, not its own branch's nor the remotes' (bugs ledger 1)", async () => {
    const repo = await tempRepo();
    const cut = await createWorktree(repo, 'feat/own', NO_RULES, { fresh: true, detach: true });
    if (!cut.ok) throw cut.error;
    const wt = cut.value.path;
    const [gitdir = ''] = gitDirsOf(wt);
    const common = realpathSync(join(repo, '.git'));
    const { writable, guarded } = gitWritableOf(wt);
    expect(writable).toEqual([gitdir]);
    for (const p of ['commondir', 'config.worktree', 'own-common']) expect(guarded).toContain(join(gitdir, p));
    // Your `.git` whole, and the file that names the checkout's git dir: no name in either is left to a list.
    expect(guarded).toEqual(expect.arrayContaining([common, join(wt, '.git')]));
    const { rules } = jailForCheckout('seatbelt', wt, { writable, guarded });
    for (const p of ['refs', 'logs', 'packed-refs', 'packed-refs.lock', 'hooks', 'config', 'objects', 'a-name-git-has-not-made', join('worktrees', 'other', 'HEAD')]) expect(rules.writes(join(common, p)), p).toBe(false);
    expect([join(wt, '.git'), gitdir, join(gitdir, 'commondir')].map((p) => rules.writes(p))).toEqual([false, false, false]);
    expect([join(wt, 'b.txt'), join(gitdir, 'HEAD'), join(gitdir, 'objects', 'aa', 'b')].map((p) => rules.writes(p))).toEqual([true, true, true]);

    // The checkout's git reads your store through its own common folder and writes objects to its own store alone.
    expect(git(wt, ['rev-parse', '--git-common-dir'])).toBe(join(gitdir, 'own-common'));
    expect(readFileSync(join(gitdir, 'objects', 'info', 'alternates'), 'utf8')).toBe(`${join(common, 'objects')}\n`);
    expect(readFileSync(join(gitdir, 'config.worktree'), 'utf8')).toBe('');
    const before = refStoreOf(repo);
    await writeFile(join(wt, 'b.txt'), 'b');
    git(wt, ['add', 'b.txt']);
    git(wt, ['commit', '-qm', 'own']);
    const head = git(wt, ['rev-parse', 'HEAD']);
    expect(spawnSync('git', ['-C', repo, 'cat-file', '-e', head]).status).not.toBe(0);
    expect(refStoreOf(repo)).toBe(before);
    // A branch your git makes later, or packs away, is read through the links at once.
    git(repo, ['branch', 'later']);
    git(repo, ['pack-refs', '--all']);
    expect(git(wt, ['rev-parse', '--verify', 'refs/heads/later'])).toBe(git(repo, ['rev-parse', 'later']));
    await removeWorktree({ ...cut.value });
    expect(git(repo, ['rev-parse', '--verify', 'refs/heads/later'])).toBe(git(repo, ['rev-parse', 'main']));
  });

  it('gives a checkout cut on a branch your store, so a commit there never moves a branch of yours past what it holds', async () => {
    const repo = await tempRepo();
    const { w, gitdir } = await cutWithGitdir(repo, 'goal/on-branch');
    expect([git(w.path, ['rev-parse', '--git-common-dir']), existsSync(join(gitdir, 'own-common'))]).toEqual([realpathSync(join(repo, '.git')), false]);
    await writeFile(join(w.path, 'by-hand.txt'), 'by hand');
    git(w.path, ['add', 'by-hand.txt']);
    git(w.path, ['commit', '-qm', 'by hand on the branch']);
    expect(git(repo, ['cat-file', '-t', 'goal/on-branch'])).toBe('commit');
    expect((await daemonGit(w.path, ['rev-parse', 'HEAD'])).ok).toBe(true);
  });

  it("takes a previous process's checkout's own objects into your store before a sweep or a cut over its folder removes it", async () => {
    const repo = await tempRepo();
    const over = await leftWith(repo, 'feat/left', 'left');
    // The same task cut again, at the folder the dead process left its checkout in.
    const again = await createWorktree(repo, over.w.branch, NO_RULES, { detach: true, dir: 'left' });
    if (!again.ok) throw again.error;
    expect(again.value.path).toBe(over.w.path);
    expect(git(repo, ['cat-file', '-t', over.made])).toBe('commit');
    const slot = await leftWith(repo, 'feat/slot', 'slot');
    expect((await removeWorktree({ ...slot.w, branch: '' }, { uncommitted: 'keep' })).ok).toBe(true);
    expect([existsSync(slot.w.path), git(repo, ['cat-file', '-t', slot.made])]).toEqual([false, 'commit']);
  });

  it('removes a checkout whose own store cannot be taken in, and says what it drops', async () => {
    const repo = await tempRepo();
    const { w, gitdir } = await cutWithGitdir(repo, 'feat/unreadable', { detach: true });
    // A file named as an object that is none: every import of this store fails, whoever wrote it.
    const name = `ab${'c'.repeat(38)}`;
    await mkdir(join(gitdir, 'objects', 'ab'));
    await writeFile(join(gitdir, 'objects', 'ab', 'c'.repeat(38)), 'garbage');
    expect((await daemonGit(w.path, ['rev-parse', 'HEAD'])).ok).toBe(false);
    const logged = vi.spyOn(logging, 'log').mockImplementation(() => undefined);
    try {
      expect((await removeWorktree(w, { uncommitted: 'discard' })).ok).toBe(true);
      expect(existsSync(w.path)).toBe(false);
      expect(logged.mock.calls.flat().filter((line) => line.includes('goes with the 1 objects') && line.includes(name))).toHaveLength(1);
    } finally {
      logged.mockRestore();
    }
    // The same folder is cut again.
    expect((await createWorktree(repo, w.branch, NO_RULES, { detach: true })).ok).toBe(true);
  });

  it('takes in the store of a checkout whose folder is gone before the sweep prunes its git dir', async () => {
    const repo = await tempRepo();
    const { w, gitdir, made } = await leftWith(repo, 'feat/gone', 'gone');
    const stays = await leftWith(repo, 'feat/stays', 'stays');
    await rm(w.path, { recursive: true, force: true });
    await pruneSlots(repo, { named: () => [] });
    expect([existsSync(gitdir), git(repo, ['cat-file', '-t', made])]).toEqual([false, 'commit']);
    // A checkout the prune keeps costs the sweep no import: the daemon's first read of it takes its store in.
    expect([existsSync(stays.gitdir), spawnSync('git', ['-C', repo, 'cat-file', '-e', stays.made]).status !== 0]).toEqual([true, true]);
  });

  it('grants a checkout still being laid out no git, its guards kept', async () => {
    const { repo, wt } = await plainCheckout();
    const common = realpathSync(join(repo, '.git'));
    const laid = pinFromRepo(wt, repo);
    expect(gitWritableOf(wt)).toMatchObject({ writable: [] });
    expect(gitWritableOf(wt).guarded).toEqual(expect.arrayContaining([common, join(wt, '.git')]));
    expect((await laid).ok).toBe(true);
    expect(gitWritableOf(wt).writable).toContain(join(common, 'worktrees', 'wt'));
  });

  it('keeps a checkout that is its own repo from writing its config, hooks or commondir', async () => {
    const repo = await tempRepo();
    const gitdir = realpathSync(join(repo, '.git'));
    pinCheckout(repo, gitdir, gitdir, { from: repo });
    const { writable, guarded } = gitWritableOf(repo);
    expect({ writable, guarded }).toEqual({ writable: [gitdir], guarded: ['config.worktree', 'commondir', 'config', 'hooks'].map((p) => join(gitdir, p)) });
  });

  it('converts a checkout cut in the old layout when it is pinned again, its own objects kept and no link followed', async () => {
    const { repo, wt } = await plainCheckout();
    const [gitdir = '', common = ''] = gitDirsOf(wt);
    // What the old layout left: objects a worker wrote to the checkout's own store, and links a worker could plant.
    await mkdir(join(gitdir, 'objects', 'pack'), { recursive: true });
    const old = { ...process.env, GIT_OBJECT_DIRECTORY: join(gitdir, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: join(common, 'objects') };
    const blob = execFileSync('git', ['-C', wt, 'hash-object', '-w', '--stdin'], { input: 'kept\n', encoding: 'utf8', env: old }).trim();
    const decoy = await tempDir();
    await writeFile(join(decoy, 'untouched'), 'x');
    await mkdir(join(gitdir, 'objects', 'info'));
    symlinkSync(join(decoy, 'untouched'), join(gitdir, 'objects', 'info', 'alternates'));
    symlinkSync(decoy, join(gitdir, 'own-common'));
    symlinkSync(join(decoy, 'untouched'), join(gitdir, 'config.worktree'));
    expect((await pinFromRepo(wt, repo)).ok).toBe(true);
    expect(readFileSync(join(gitdir, 'commondir'), 'utf8')).toBe('own-common\n');
    expect([readFileSync(join(decoy, 'untouched'), 'utf8'), readdirSync(decoy)]).toEqual(['x', ['untouched']]);
    expect(gitWritableOf(wt).writable).toContain(gitdir);
    // The old store's object comes in on the daemon's first read, and the checkout reads your branches as it did.
    expect(await daemonGit(wt, ['cat-file', '-p', blob])).toEqual({ ok: true, value: 'kept' });
    expect(git(repo, ['cat-file', '-p', blob])).toBe('kept');
    expect(git(wt, ['rev-parse', 'main'])).toBe(git(repo, ['rev-parse', 'main']));
  });

  it("makes a converted checkout's config.worktree again from yours, so a driver its worker planted runs nowhere", async () => {
    const { repo, wt } = await plainCheckout();
    const [gitdir = ''] = gitDirsOf(wt);
    git(repo, ['config', 'extensions.worktreeConfig', 'true']);
    git(repo, ['config', '--worktree', 'briefy.probe', 'kept']);
    git(repo, ['config', '--worktree', 'core.worktree', realpathSync(repo)]);
    // What a worker on the old layout could leave: a diff driver in the gitdir's config.worktree and the checkout naming it.
    const marker = join(await tempDir(), 'ran');
    const script = join(await tempDir(), 'driver.sh');
    await writeFile(script, `#!/bin/sh\ntouch '${marker}'\ncat "$1"\n`, { mode: 0o755 });
    await writeFile(join(gitdir, 'config.worktree'), `[diff "x"]\n\ttextconv = ${script}\n`);
    await writeFile(join(wt, '.gitattributes'), '* diff=x\n');
    git(wt, ['add', '.gitattributes']);
    expect((await pinFromRepo(wt, repo)).ok).toBe(true);
    // Yours, as `git worktree add` copies it: without `core.worktree`.
    expect(git(repo, ['config', '--file', join(gitdir, 'config.worktree'), '--list'])).toBe('briefy.probe=kept');
    expect(await daemonGit(wt, ['diff', '--cached', '--', '.gitattributes'])).toMatchObject({ ok: true });
    expect(existsSync(marker)).toBe(false);
    expect(git(wt, ['config', '--get', 'briefy.probe'])).toBe('kept');
  });
});

/** A repo with no commit yet, on main. */
const unbornRepo = async (): Promise<string> => {
  const dir = await tempDir();
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  return dir;
};

describe('the identity briefy commits under', () => {
  it('says in plain words that a folder is not a git project yet, instead of echoing the command', async () => {
    const dir = await tempDir();
    const r = await ensureCommitIdentity(dir);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.message).toBe('this folder is not a git project yet — /init sets one up');
    expect(r.error.message).not.toContain('Command failed');
  });

  it('is set on a repo with no commits yet: config needs no HEAD', async () => {
    const dir = await unbornRepo();
    const r = await ensureCommitIdentity(dir);
    expect(r.ok).toBe(true);
    expect(execFileSync('git', ['-C', dir, 'config', '--local', '--get', 'user.name'], { encoding: 'utf8' }).trim()).not.toBe('');
  });
});

describe('the births memo', () => {
  // A repo is deleted and a new folder made at its path while the daemon runs: a memo that still said "born" would
  // speak of a HEAD that no longer exists, and `git init` there would never get its first commit.
  it('births a repo again once its .git is not the one it was born in', async () => {
    const dir = await tempDir();
    const init = (): void => {
      execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']);
      // Git's upkeep after a commit runs on in the background, and a lock it drops ends Bun's delete of `.git` half way.
      git(dir, ['config', 'maintenance.auto', 'false']);
    };
    init();
    const births = [await ensureBorn(dir), await ensureBorn(dir)];
    await rm(join(dir, '.git'), { recursive: true, force: true });
    expect(existsSync(join(dir, '.git'))).toBe(false);
    init();
    births.push(await ensureBorn(dir));
    expect(births.map((b) => (b.ok ? b.value : b.error.message))).toEqual(['made', 'made', 'made']);
    expect(execFileSync('git', ['-C', dir, 'rev-list', '--count', '--all'], { encoding: 'utf8' }).trim()).toBe('1');
  });

  // A birth whose git a stopped call refused threw, and stayed in the memo: its folder could not become a repo until the
  // daemon restarted (the read of the drop build's third round).
  it('births a repo again after a birth a stopped call cut off', async () => {
    const dir = await unbornRepo();
    const turn = createCancellation();
    const cut = turn.enter(() => ensureBorn(dir));
    turn.stop();
    await expect(cut).rejects.toThrow('planned work stopped for shutdown');
    const again = await ensureBorn(dir);
    expect(again.ok ? again.value : again.error.message).toBe('made');
  });
});

// §1.51: a respawn on one checkout — the tester handing to the builder, a rotation, a resume — rebuilt its jail from
// the checkout's own `.git`, which the worker before it could rewrite: the path it named came back writable, and with
// no common dir behind it, unguarded.
describe('the git a respawn opens', () => {
  it.each(['packed', 'shared'])('builds a decoy with missing promisor blobs when committed objects are %s', async (storage) => {
    const template = await tempDir();
    await mkdir(join(template, 'hooks'));
    const share = storage === 'shared'
      ? "mkdir -p .git/shared-objects/pack\nmv .git/objects/pack/* .git/shared-objects/pack/\nprintf '%s\\n' '../shared-objects' > .git/objects/info/alternates\n"
      : '';
    await writeFile(join(template, 'hooks', 'post-commit'), `#!/bin/sh\nset -e\ngit repack -ad\n${share}`, { mode: 0o755 });
    vi.stubEnv('GIT_TEMPLATE_DIR', template);
    let d: Awaited<ReturnType<typeof decoyGit>>;
    try {
      d = await decoyGit();
    } finally {
      vi.unstubAllEnvs();
    }
    const objects = execFileSync('git', ['-C', d.decoy, 'count-objects', '-v'], { encoding: 'utf8' });
    if (storage === 'shared') expect(objects).toMatch(/^alternate: .*shared-objects$/mu);
    else expect(objects).toMatch(/^packs: [1-9]/mu);
    expect(d.fired()).toBe(false);
    for (const file of ['decoy.txt', '.briefy.json']) {
      const read = spawnSync('git', ['-C', d.decoy, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'show', `HEAD:${file}`], { encoding: 'utf8' });
      expect(read.status).toBe(128);
      expect(read.stdout).toBe('');
      expect(d.fired()).toBe(true);
      await rm(join(d.decoy, 'FIRED'));
    }
  });

  it('is the pin recorded at the cut, whatever the checkout’s .git names now', async () => {
    const { w, decoy } = await bentCheckout();
    const { writable, guarded } = gitWritableOf(w.path);
    expect(writable.filter((p) => p.startsWith(decoy) || p.startsWith(realpathSync(decoy)))).toEqual([]);
    expect(writable).toContain(pinnedGitdir(w.path));
    expect(guarded).not.toEqual([]);
  });

  it('is nothing at all for a checkout nobody pinned: its worker cannot commit, and cannot open anything', async () => {
    const { wt } = await plainCheckout();
    expect(gitWritableOf(wt)).toEqual({ writable: [], guarded: [] });
  });
});
