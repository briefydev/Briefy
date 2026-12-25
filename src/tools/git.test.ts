// The git tool runs as the person, outside the jail, in a work tree a chat shell line may write (`git-shut.ts`). Each
// case plants what such a line can write — a hook, an included config, a nested repo — and proves the tool's git ran
// none of it. The files are written here directly: what the jail lets a line write is the shell tests' to prove.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { toolCtx } from './fixture.js';
import { git, gitWith } from './git.js';
import { paths } from '../core/paths.js';
import { programsOf } from '../harness/git-programs.js';
import { checkoutLine } from '../harness/checkout-now.js';
import * as worktree from '../workers/worktree.js';
import * as snapshots from '../harness/snapshot.js';
import { err, ok } from '../core/result.js';
import { useKeptOut } from '../core/secrets.js';
import type { Gh } from '../harness/gh.js';
import { commitFiles, tempDir, tempRepo } from '../workers/fixture.js';
import { submoduled } from '../workers/submodule-fixture.js';

/** A folder past the temp folders, where no shell line writes: a push to one in reach of a line is refused. */
const homeFolder = (): string => { mkdirSync(paths.home, { recursive: true }); return mkdtempSync(join(paths.home, 'origin-')); };

/** A repo and a bare origin past the temp folders; `url`, what origin is called, where it is not that folder. */
const withOrigin = async (url?: string): Promise<{ readonly repo: string; readonly origin: string }> => {
  const [repo, origin] = [await tempRepo(), homeFolder()];
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', url ?? origin]);
  return { repo, origin };
};

/** GitHub by its address, a folder where the push goes, on a branch of its own. */
const onGithub = async (): Promise<{ readonly repo: string; readonly origin: string }> => {
  const made = await withOrigin('https://github.com/example/app.git');
  execFileSync('git', ['-C', made.repo, 'config', 'remote.origin.pushurl', made.origin]);
  execFileSync('git', ['-C', made.repo, 'switch', '-q', '-c', 'feat/x']);
  return made;
};

/** A repo whose submodule's `.git` a line replaced with a repo of its own, `config` added to that repo's. */
const replacedSub = async (config: string): Promise<string> => {
  const repo = await submoduled();
  await rm(join(repo, 'sub', '.git'));
  execFileSync('git', ['init', '-q', join(repo, 'sub')]);
  await writeFile(join(repo, 'sub', '.git', 'config'), config, { flag: 'a' });
  await writeFile(join(repo, 'sub', 'z.txt'), 'z\n');
  return repo;
};

/** A program at `path` that runs `text`. */
const runnable = async (path: string, text: string): Promise<void> => {
  await writeFile(path, text);
  await chmod(path, 0o755);
};

/** A program that leaves `marker` where it ran, and says nothing. */
const leaves = (marker: string): string => `#!/bin/sh\ntouch '${marker}'\n`;

// The rest of a long log or diff was counted and could not be asked for: the same line only printed the same start.
describe('a long output of the git tool', () => {
  it('is read on from where it stopped, a part at a time, until all of it was shown', async () => {
    const repo = await tempRepo(), whole = Array.from({ length: 3000 }, (_, i) => `line ${String(i)}`).join('\n');
    await commitFiles(repo, { 'long.txt': whole }, 'a long file');
    const c = toolCtx(repo), args = ['show', 'HEAD:long.txt'], parts: string[] = [];
    for (let from: number | undefined = 0; from !== undefined && parts.length < 9;) {
      const said = await git.invoke({ args, ...(from === 0 ? {} : { from }) }, c), text = said.ok ? String(said.value) : '';
      const next = /\n… \(\d+ more characters: the same line alone with from: (\d+) reads on\)$/u.exec(text);
      parts.push(next === null ? text : text.slice(0, next.index));
      from = next === null ? undefined : Number(next[1]);
    }
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.join('')).toBe(whole);
  });

  it('runs nothing where a line that writes, or a batch, is asked to read on', async () => {
    const repo = await tempRepo(), c = toolCtx(repo);
    for (const input of [{ args: ['switch', '-c', 'later'], from: 12_000 }, { args: ['log'], then: [['status']], from: 12_000 }]) expect((await git.invoke(input, c)).ok).toBe(false);
    expect(execFileSync('git', ['-C', repo, 'branch', '--list', 'later'], { encoding: 'utf8' })).toBe('');
  });
});

describe('the git tool runs nothing a shell line planted', () => {
  // Husky's own setting, and a hook a line wrote into the work tree: the chat's commit ran it, unjailed.
  it('commits without running a hook from the work tree or the git store', async () => {
    const repo = await tempRepo();
    const marker = join(await tempDir(), 'hook-ran');
    execFileSync('git', ['-C', repo, 'config', 'core.hooksPath', '.husky']);
    await mkdir(join(repo, '.husky'));
    for (const hook of [join(repo, '.husky', 'pre-commit'), join(repo, '.git', 'hooks', 'commit-msg')]) {
      await runnable(hook, leaves(marker));
    }
    await writeFile(join(repo, 'f.txt'), 'x\n');
    const c = toolCtx(repo);
    const made = await git.invoke({ args: ['add', 'f.txt'], then: [['commit', '-m', 'add f']] }, c);
    expect(made.ok && String(made.value)).toContain('add f');
    // Said, so a commit never reads as one its hooks let through; only the hooks git would have run, from where it finds them.
    expect(made.ok && String(made.value)).toContain('not run: this repo’s own pre-commit (in ');
    const alone = await git.invoke({ args: ['commit', '--allow-empty', '-m', 'none'] }, c);
    expect(alone.ok && String(alone.value)).toContain('own pre-commit (in ');
    execFileSync('git', ['-C', repo, 'reset', '-q', '--soft', 'HEAD~1']);
    expect(execFileSync('git', ['-C', repo, 'log', '-1', '--format=%s'], { encoding: 'utf8' }).trim()).toBe('add f');
    expect(existsSync(marker)).toBe(false);
  });

  // A repo config that reads a file of the work tree: a line wrote it with an fsmonitor and a clean filter.
  it('refuses a config that reads a file a shell line can write, before any git runs', async () => {
    const repo = await tempRepo();
    const out = await tempDir();
    const [monitor, filter] = [join(out, 'fsmonitor-ran'), join(out, 'filter-ran')];
    execFileSync('git', ['-C', repo, 'config', 'include.path', '../.gitconfig']);
    const c = toolCtx(repo);
    // Named and not there yet is refused too: a line could write it between the check and the run.
    const before = await git.invoke({ args: ['status', '--short'] }, c);
    expect(before.ok ? '' : before.error).toContain('.gitconfig, where a shell line writes');
    await writeFile(join(repo, '.gitconfig'), `[core]\n\tfsmonitor = "touch '${monitor}'; false"\n[filter "x"]\n\tclean = "touch '${filter}'; cat"\n`);
    await writeFile(join(repo, '.gitattributes'), '*.txt filter=x\n');
    await writeFile(join(repo, 'g.txt'), 'y\n');
    for (const args of [['status', '--short'], ['add', 'g.txt']]) {
      const ran = await git.invoke({ args }, c);
      expect(ran.ok ? '' : ran.error, args.join(' ')).toContain('where a shell line writes');
    }
    expect([existsSync(monitor), existsSync(filter)]).toEqual([false, false]);
  });

  // A submodule whose `.git` a line replaced with a repo of its own: the superproject's status ran git inside it.
  it('never runs git inside a nested repo, and refuses a flag that would', async () => {
    const marker = join(await tempDir(), 'nested-ran');
    const repo = await replacedSub(`[core]\n\tfsmonitor = "touch '${marker}'; false"\n`);
    const c = toolCtx(repo);
    // Every git the tool starts, as git itself traces it: the fsmonitor is off by `-c` anyway, and a nested repo's
    // filter or driver is not, so what is proven is that no git ran there at all.
    const trace = join(await tempDir(), 'trace');
    vi.stubEnv('GIT_TRACE', trace);
    try {
      for (const args of [['status'], ['status', '--porcelain=v2'], ['diff']]) expect((await git.invoke({ args }, c)).ok, args.join(' ')).toBe(true);
    } finally { vi.unstubAllEnvs(); }
    expect(readFileSync(trace, 'utf8')).toContain("trace: built-in: git status");
    expect(readFileSync(trace, 'utf8')).not.toContain('cd sub');
    expect(await git.invoke({ args: ['status', '--ignore-submodules=none'] }, c)).toEqual({ ok: true, value: 'git runs in this repo only: -C, --git-dir, --work-tree and --recurse-submodules are not taken' });
    expect(await git.invoke({ args: ['grep', '--recurse-submodules', 'x'] }, c)).toEqual({ ok: true, value: 'git runs in this repo only: -C, --git-dir, --work-tree and --recurse-submodules are not taken' });
    expect(existsSync(marker)).toBe(false);
  });
});

// `gh pr create --fill` reads the commits through a git it starts, as the person: with the git tool's settings.
describe('a commit in a repo with no hooks', () => {
  it('says nothing of any', async () => {
    const made = await git.invoke({ args: ['commit', '--allow-empty', '-m', 'none'] }, toolCtx(await tempRepo()));
    expect(made.ok && String(made.value)).not.toContain('not run');
  });
});

describe('a checkout change in a project too large to keep for ^Z', () => {
  it('is a card only where it can throw away what nobody committed, a new file among it', async () => {
    const kept = vi.spyOn(snapshots, 'takeSnap').mockResolvedValue(err('the project holds more than 20,000 files'));
    const repo = await tempRepo(), base = toolCtx(repo), asked: string[] = [];
    const ctx = { ...base, tasks: { ...base.tasks, profile: () => 'full-auto' as const }, ask: (text: string) => { asked.push(text); return Promise.resolve('n'); } };
    await git.invoke({ args: ['reset', '--hard', 'HEAD'] }, ctx);
    expect(asked).toEqual([]);
    await writeFile(join(repo, 'new.txt'), 'mine\n');
    await git.invoke({ args: ['merge', '--ff-only', 'HEAD'] }, ctx);
    expect(asked).toEqual([]);
    for (const args of [['stash', '-u'], ['switch', '-f', 'main'], ['merge', '--abort']]) await git.invoke({ args }, ctx);
    expect([asked.length, existsSync(join(repo, 'new.txt'))]).toEqual([3, true]);
    kept.mockRestore();
  });
});

describe('the PR the model asks for with `pr`', () => {
  it('opens it with gh under the git tool’s settings', async () => {
    // The push lands, and gh is asked for the PR.
    const { repo } = await onGithub();
    const asked: { readonly args: readonly string[]; readonly env?: Readonly<Record<string, string>> }[] = [];
    const stand: Gh = (_cwd, args, o) => { asked.push({ args, ...(o?.env === undefined ? {} : { env: o.env }) }); return Promise.resolve(ok('https://github.com/example/app/pull/1')); };
    const c = toolCtx(repo);
    const r = await gitWith(stand).invoke({ args: ['push', '-u', 'origin', 'feat/x'], pr: true }, c);
    expect(r.ok && String(r.value)).toContain('opened its pull request');
    const made = asked.find((a) => a.args.includes('create'));
    expect(made?.env).toMatchObject({ GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null', GIT_CONFIG_KEY_1: 'core.fsmonitor', GIT_CONFIG_VALUE_1: 'false' });
    expect(Number(made?.env?.['GIT_CONFIG_COUNT'])).toBe(8);
  });
});

// The review of #594: a submodule's change shown inline diffs inside it, with the config a line put there.
describe('a submodule shown inline', () => {
  it('refuses the inline flags and shows a submodule short, running nothing of its config', async () => {
    const marker = join(await tempDir(), 'external-ran');
    const repo = await replacedSub(`[diff]\n\texternal = "touch '${marker}'; true"\n[user]\n\tname = t\n\temail = t@t\n`);
    execFileSync('git', ['-C', join(repo, 'sub'), 'add', 'z.txt']);
    execFileSync('git', ['-C', join(repo, 'sub'), 'commit', '-q', '-m', 'planted']);
    const c = toolCtx(repo);
    const refused = 'git runs in this repo only: -C, --git-dir, --work-tree and --recurse-submodules are not taken';
    for (const args of [['diff', '--submodule=diff'], ['diff', '--submodule=diff', 'HEAD'], ['show', '--submodule=diff', 'HEAD'], ['log', '-p', '--submodule=diff', '-1'], ['diff', '--submodule'], ['-c', 'diff.submodule=diff', 'diff']]) {
      expect(await git.invoke({ args }, c), args.join(' ')).toEqual({ ok: true, value: refused });
    }
    for (const args of [['diff'], ['diff', 'HEAD'], ['show', 'HEAD'], ['log', '-p', '-1']]) expect((await git.invoke({ args }, c)).ok, args.join(' ')).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });
});

// What a push would publish is read for secrets first, however the line names it: past what the remote itself says it
// has, never what refs/remotes says (`push-secrets.ts`).
describe('a push that would publish a secret', () => {
  it('does not go, alone or at the end of a batch, and a clean one does', async () => {
    const { repo, origin } = await withOrigin(), value = 'kept-out-fixture-value-0123456789';
    const branches = (): string => execFileSync('git', ['-C', origin, 'branch', '--format=%(refname:short)'], { encoding: 'utf8' }).trim();
    useKeptOut([{ said: 'the value of DB_PASSWORD', value }]);
    try {
      const c = toolCtx(repo);
      execFileSync('git', ['-C', repo, 'push', '-q', 'origin', 'HEAD:main']);
      execFileSync('git', ['-C', repo, 'switch', '-q', '-c', 'feat']);
      await writeFile(join(repo, 'config.yml'), `password: ${value}\n`);
      execFileSync('git', ['-C', repo, 'add', 'config.yml']);
      execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'Wire the config']);
      execFileSync('git', ['-C', repo, 'update-ref', 'refs/remotes/origin/feat', 'HEAD']);
      for (const input of [{ args: ['push', '-q', 'origin', 'feat'] }, { args: ['status'], then: [['push', 'origin', 'HEAD:refs/heads/other']] }]) {
        const r = await git.invoke(input, c);
        expect(r.ok && String(r.value), JSON.stringify(input)).toContain('not pushed: config.yml in');
      }
      expect(branches()).toBe('main');
      execFileSync('git', ['-C', repo, 'switch', '-q', '-c', 'clean', 'main']);
      await writeFile(join(repo, 'b.txt'), 'b\n');
      execFileSync('git', ['-C', repo, 'add', 'b.txt']);
      execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'Add b']);
      const r = await git.invoke({ args: ['push', 'origin', 'clean'] }, c);
      expect([r.ok && String(r.value).includes('not pushed'), branches()]).toEqual([false, 'clean\nmain']);
    } finally { useKeptOut([]); }
  });
});

// With no hook running, git-lfs's pre-push never sends a repo's LFS files: the git tool sends them first, or refuses.
describe('a push in a repo that keeps files in Git LFS', () => {
  it('sends the LFS files for the named branch first, and refuses where it cannot', async () => {
    const { repo } = await withOrigin();
    await writeFile(join(repo, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
    execFileSync('git', ['-C', repo, 'add', '.gitattributes']);
    execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'lfs']);
    const real = worktree.gitIn;
    const sent: string[] = [];
    let answer: 'sent' | 'failed' = 'sent';
    const spy = vi.spyOn(worktree, 'gitIn').mockImplementation((at, args, o) => {
      if (args[0] !== 'lfs') return real(at, args, o);
      sent.push(args.join(' '));
      return Promise.resolve(answer === 'sent' ? ok('') : err(new Error('git: lfs is not a git command')));
    });
    try {
      const c = toolCtx(repo);
      const pushed = await git.invoke({ args: ['push', '-u', 'origin', 'main'] }, c);
      expect(pushed.ok && String(pushed.value)).not.toContain('not pushed');
      expect(sent).toEqual(['lfs push origin main']);
      const saidA = await git.invoke({ args: ['push'] }, c);
      expect(saidA.ok && String(saidA.value)).toContain('name the remote and the branch');
      answer = 'failed';
      const saidB = await git.invoke({ args: ['push', 'origin', 'main'] }, c);
      expect(saidB.ok && String(saidB.value)).toContain('sending them first failed');
    } finally { spy.mockRestore(); }
  });
});

// The second review of #594: the person's own config names a program in the work tree, and a line rewrote it.
describe('a driver the config names in the work tree', () => {
  it('runs none of it: reads go through a shut driver, add and the harness are refused, git-lfs stays', async () => {
    const repo = await tempRepo();
    const marker = join(await tempDir(), 'driver-ran');
    await mkdir(join(repo, 'tools'));
    await runnable(join(repo, 'tools', 'strip.sh'), `#!/bin/sh\ntouch '${marker}'\ncat\n`);
    for (const [key, value] of [['filter.strip.clean', './tools/strip.sh'], ['filter.strip.process', 'python -m strip'], ['diff.t.textconv', './tools/strip.sh'], ['diff.e.command', './tools/strip.sh']]) execFileSync('git', ['-C', repo, 'config', key ?? '', value ?? '']);
    await writeFile(join(repo, '.gitattributes'), '*.txt filter=strip diff=t\n*.md diff=e\n');
    await writeFile(join(repo, 'f.txt'), 'a\n');
    await writeFile(join(repo, 'g.md'), 'a\n');
    execFileSync('git', ['-C', repo, '-c', 'filter.strip.clean=cat', '-c', 'filter.strip.process=', '-c', 'filter.strip.required=false', 'add', '.']);
    execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'files']);
    await writeFile(join(repo, 'f.txt'), 'b\n');
    await writeFile(join(repo, 'g.md'), 'b\n');
    const c = toolCtx(repo);
    for (const args of [['status'], ['diff'], ['log', '-p', '-1']]) expect((await git.invoke({ args }, c)).ok, args.join(' ')).toBe(true);
    const added = await git.invoke({ args: ['add', 'f.txt'] }, c);
    expect(added.ok && String(added.value)).toContain('stages nothing through it');
    expect(await checkoutLine(repo)).toContain('changed, not committed');
    expect(existsSync(marker)).toBe(false);
    const lfs = await tempRepo();
    execFileSync('git', ['-C', lfs, 'config', 'filter.lfs.process', 'git-lfs filter-process']);
    execFileSync('git', ['-C', lfs, 'config', 'filter.lfs.clean', 'git-lfs clean -- %f']);
    expect((await programsOf(lfs)).driver).toBeNull();
  });
});

// A local transport runs the remote folder's own hooks, and takes no `-c`: a folder a line can write is no remote.
describe('a remote that is a folder a shell line can write', () => {
  it('refuses the push and the fetch, and runs none of its hooks', async () => {
    const repo = await tempRepo();
    const marker = join(await tempDir(), 'receive-ran');
    const evil = join(repo, 'evil');
    execFileSync('git', ['init', '-q', '--bare', evil]);
    await runnable(join(evil, 'hooks', 'pre-receive'), leaves(marker));
    const temp = await tempDir();
    execFileSync('git', ['init', '-q', '--bare', temp]);
    execFileSync('git', ['-C', repo, 'remote', 'add', 'scratch', `file://${temp}`]);
    const c = toolCtx(repo);
    for (const args of [['push', './evil', 'main'], ['push', evil, 'main'], ['fetch', 'scratch'], ['ls-remote', 'scratch'], ['push', 'scratch', 'main']]) {
      const ran = await git.invoke({ args }, c);
      expect(ran.ok && String(ran.value), args.join(' ')).toContain('is a folder a shell line can write');
    }
    expect(existsSync(marker)).toBe(false);
  });
});

// What is asked before a push can take long, and the turn may be stopped, or the phone that sent its line cut off, meanwhile.
describe('a push whose turn ends before it began', () => {
  /** A repo on GitHub by its address, on a branch of its own, whose turn ends as `at` is run, by git or by gh. */
  const endsAt = async (at: (args: readonly string[]) => boolean) => {
    const { repo, origin } = await onGithub(), turn = new AbortController(), asked: string[] = [];
    const real = worktree.gitIn;
    const ends = (args: readonly string[]): void => { if (at(args)) turn.abort(); };
    const spy = vi.spyOn(worktree, 'gitIn').mockImplementation((cwd, args, o) => {
      ends(args);
      return args[0] === 'lfs' ? Promise.resolve(ok('')) : real(cwd, args, o);
    });
    onTestFinished(() => { spy.mockRestore(); });
    const stand: Gh = (_cwd, args) => { ends(args); asked.push(args.join(' ')); return Promise.resolve(ok('https://github.com/example/app/pull/1')); };
    const run = async (input: Parameters<ReturnType<typeof gitWith>['invoke']>[0]): Promise<string> => {
      const said = await gitWith(stand).invoke(input, { ...toolCtx(repo), signal: turn.signal });
      return said.ok ? String(said.value) : said.error;
    };
    return { repo, asked, run, branches: (): string => execFileSync('git', ['-C', origin, 'branch', '--format=%(refname:short)'], { encoding: 'utf8' }).trim() };
  };
  const NOT_PUSHED = 'not pushed: the turn ended before the push began';
  const PUSH = ['push', '-u', 'origin', 'feat/x'];
  const readsForSecrets = (args: readonly string[]): boolean => args.includes('--dry-run');

  it.each([
    ['alone', { args: PUSH }],
    ['with its pull request', { args: PUSH, pr: true }],
    ['after the chat’s own change', { args: ['status'], then: [PUSH] }],
    ['in a batch of any commands', { args: ['tag', 'v1'], then: [['push', 'origin', 'feat/x:refs/heads/other']] }],
  ])('does not go, %s', async (_how, input) => {
    const t = await endsAt(readsForSecrets);
    expect(await t.run(input)).toContain(NOT_PUSHED);
    expect([t.branches(), t.asked]).toEqual(['', []]);
  });

  it('does not go after the LFS files it needs were sent', async () => {
    const t = await endsAt((args) => args[0] === 'lfs');
    await commitFiles(t.repo, { '.gitattributes': '*.bin filter=lfs diff=lfs merge=lfs -text\n' }, 'lfs');
    expect(await t.run({ args: PUSH })).toBe(NOT_PUSHED);
    expect(t.branches()).toBe('');
  });

  it('opens no pull request once the branch is pushed, and says that it is', async () => {
    const t = await endsAt((args) => args[0] === 'repo');
    expect(await t.run({ args: PUSH, pr: true })).toContain('pushed feat/x to origin — the pull request was not opened: the turn ended first');
    expect([t.branches(), t.asked.filter((line) => line.startsWith('pr create'))]).toEqual(['feat/x', []]);
  });
});
