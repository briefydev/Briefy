// The git tool runs as the person, outside the jail, in a work tree a chat shell line may write (`git-shut.ts`). Each
// case plants what such a line can write — a hook, an included config, a nested repo — and proves the tool's git ran
// none of it. The files are written here directly: what the jail lets a line write is the shell tests' to prove.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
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
import { commitFiles, gitSync, tempDir, tempRepo } from '../workers/fixture.js';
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
    for (const args of [['fetch', '--recurse-submod'], ['reset', '--rec', 'HEAD'], ['status', '--ignore-subm=none'], ['diff', '--submod=log']]) expect(await git.invoke({ args }, c), args.join(' ')).toEqual({ ok: true, value: 'git runs in this repo only: -C, --git-dir, --work-tree and --recurse-submodules are not taken' });
    expect(await git.invoke({ args: ['grep', '--recurse-submodules', 'x'] }, c)).toEqual({ ok: true, value: 'git runs in this repo only: -C, --git-dir, --work-tree and --recurse-submodules are not taken' });
    expect(existsSync(marker)).toBe(false);
  });
});

// The sandbox closes a submodule's store to every line, so this tool adds one, at the commit asked for.
describe('a submodule', () => {
  /** A repo with two commits: the first's id, tagged, and its files past `v.txt`. */
  const sourced = async (files: Readonly<Record<string, string>> = {}): Promise<{ readonly source: string; readonly first: string }> => {
    const source = await tempRepo();
    await commitFiles(source, { 'v.txt': 'one\n', ...files }, 'one');
    gitSync(source, ['tag', 'v1']);
    await commitFiles(source, { 'v.txt': 'two\n' }, 'two');
    return { source, first: gitSync(source, ['rev-parse', 'v1^{commit}']) };
  };
  const pin = (commit: string, at: string): readonly string[] => ['update-index', '--cacheinfo', `160000,${commit},${at}`];
  const ran = async (repo: string, args: readonly string[], then: readonly (readonly string[])[] = []): Promise<string> => {
    vi.stubEnv('GIT_ALLOW_PROTOCOL', 'file');
    try {
      const said = await git.invoke({ args, ...(then.length === 0 ? {} : { then }) }, toolCtx(repo));
      return said.ok ? String(said.value) : said.error;
    } finally { vi.unstubAllEnvs(); }
  };
  const OTHER = 'holds a git repository whose store is not among this repo’s own submodules';

  it('is added and pinned to a tag’s commit in one call, and committed, in a linked worktree too', async () => {
    const { source, first } = await sourced(), repo = await tempRepo(homeFolder()), linked = join(homeFolder(), 'linked');
    await commitFiles(repo, { 'a.txt': 'a\n' }, 'base');
    gitSync(repo, ['worktree', 'add', '-q', linked]);
    for (const at of [repo, linked]) {
      const said = await ran(at, ['submodule', 'add', source, 'lib/x'], [pin(first, 'lib/x'), ['submodule', 'update', 'lib/x'], ['commit', '-m', 'add x']]);
      expect([gitSync(at, ['ls-tree', 'HEAD', 'lib/x']), readFileSync(join(at, 'lib', 'x', 'v.txt'), 'utf8')], said).toEqual([`160000 commit ${first}\tlib/x`, 'one\n']);
      expect(await ran(at, ['submodule', 'status'])).toContain(`${first} lib/x`);
    }
  });

  it('is never entered where its store is not this repo’s own, nor a repo inside it', async () => {
    const [folder, nested, pointer, link, away] = [await replacedSub(''), await submoduled(), await submoduled(), await submoduled(), await tempRepo()];
    execFileSync('git', ['init', '-q', join(nested, 'sub', 'deep')]);
    for (const repo of [pointer, link]) await rm(join(repo, 'sub', '.git'));
    await writeFile(join(pointer, 'sub', '.git'), `gitdir: ${join(away, '.git')}\n`);
    await symlink(join(away, '.git'), join(link, 'sub', '.git'));
    for (const [repo, held] of [[folder, 'sub'], [nested, 'sub/deep'], [pointer, 'sub'], [link, 'sub']] as const) {
      gitSync(repo, ['config', 'alias.subs', 'submodule update --recursive']);
      for (const args of [['submodule', 'update', '--recursive', 'sub'], ['submodule--helper', 'update', '--recursive', 'sub'], ['-c', 'color.ui=always', 'submodule', 'update', '--recursive', 'sub'], ['subs', 'sub']]) expect(await ran(repo, args), args.join(' ')).toMatch(new RegExp(`^not run: ${held} ${OTHER}`, 'u'));
      // A line that only reads answers from this repo, alone or in a batch, and says why it is no more.
      const recorded = gitSync(repo, ['rev-parse', 'HEAD:sub']);
      for (const said of [await ran(repo, ['submodule', 'status']), await ran(repo, ['submodule', 'status'], [['log', '-1']])]) expect([said.includes(`160000 ${recorded} 0\tsub`), said.includes(`${held} ${OTHER}`)], said).toEqual([true, true]);
    }
  });

  it('is never added onto a folder that holds a repository, named or taken from the address', async () => {
    const repo = await tempRepo();
    for (const name of ['named', 'taken']) execFileSync('git', ['init', '-q', join(repo, name)]);
    expect(await ran(repo, ['submodule', 'add', 'https://example.invalid/x.git', 'named'])).toContain(`not run: named ${OTHER}`);
    expect(await ran(repo, ['submodule', 'add', '--ref-format', 'files', 'https://example.invalid/x.git', 'named'])).toContain(`not run: named ${OTHER}`);
    for (const options of [['--refer', 'X'], ['--ref-f', 'files'], ['-qb', 'main'], ['--dep=1']]) expect(await ran(repo, ['submodule--helper', 'add', ...options, 'https://example.invalid/x.git', 'named']), options.join(' ')).toContain(`not run: named ${OTHER}`);
    for (const address of ['host.invalid:taken.git', 'https://example.invalid/a/taken.git/', 'https://example.invalid/taken/.git']) expect(await ran(repo, ['submodule', 'add', address]), address).toContain(`not run: taken ${OTHER}`);
  });

  it('runs no program its own settings name that a line could change', async () => {
    const { source, first } = await sourced({ '.gitattributes': '* filter=x\n' }), repo = await tempRepo(), marker = join(await tempDir(), 'ran');
    await ran(repo, ['submodule', 'add', source, 'x']);
    const program = join(repo, 'program.sh'), store = join(repo, '.git', 'modules', 'x', 'config');
    await runnable(program, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
    gitSync(repo, ['config', '--file', store, 'filter.x.smudge', program]);
    const said = await ran(repo, pin(first, 'x'), [['submodule', 'update', 'x']]);
    expect([readFileSync(join(repo, 'x', 'v.txt'), 'utf8'), existsSync(marker)], said).toEqual(['one\n', false]);
    // Taken up again from its store alone, as after a deinit, it runs none either.
    const again = await ran(repo, ['submodule', 'deinit', '-f', 'x'], [['submodule', 'update', '--init', 'x']]);
    await rm(join(repo, 'x'), { recursive: true });
    await ran(repo, ['submodule', 'update', 'x']);
    expect([readFileSync(join(repo, 'x', 'v.txt'), 'utf8'), existsSync(marker)], again).toEqual(['one\n', false]);
    // One that would fetch with it does not run; one that only looks does.
    gitSync(repo, ['config', '--file', store, 'credential.helper', program]);
    expect(await ran(repo, ['submodule', 'update', 'x'])).toContain('not run in x: this repo\'s git config runs credential.helper');
    expect(await ran(repo, ['submodule', 'status'])).toContain(first);
    gitSync(repo, ['config', '--file', store, '--unset', 'credential.helper']);
    gitSync(repo, ['config', '--file', store, 'include.path', join(repo, 'more.cfg')]);
    expect(await ran(repo, ['submodule', 'status'])).toContain(`not run: the git settings of x read ${join(repo, 'more.cfg')}`);
    gitSync(repo, ['config', '--file', store, '--unset', 'include.path']);
    gitSync(repo, ['config', 'submodule.x.update', `!${program}`]);
    expect(await ran(repo, ['submodule', 'update', 'x'])).toContain('run a command of their own to update a submodule');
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

// Aliases are the person's own shorthand: the tool asks, holds and runs what each stands for.
describe('an alias', () => {
  it('is asked about and run as the line it stands for', async () => {
    const repo = await tempRepo(), marker = join(await tempDir(), 'alias-ran');
    await commitFiles(repo, { 'a b.txt': 'a\n' }, 'one two');
    const aliases = { st: 'status --short', Up: 'push origin main', get: 'fetch', twice: 'st', words: `log --format="%s  end" -- 'a b.txt'`, run: `!touch '${marker}'`, through: 'run', status: `!touch '${marker}'`, loop: 'loop', open: 'log "' };
    for (const [name, value] of Object.entries(aliases)) gitSync(repo, ['config', `alias.${name}`, value]);
    const asks = async (args: readonly string[]): Promise<unknown> => git.permissionOf({ args }, { cwd: repo });
    const asked = { st: 'read', up: 'outward', get: 'outward', twice: 'read', words: 'read', run: 'outward', through: 'outward', status: 'read', loop: 'write', open: 'write' };
    for (const [name, permission] of Object.entries(asked)) expect(await asks([name]), name).toBe(permission);
    expect([await git.programOf?.({ args: ['through'] }, { cwd: repo }), await git.programOf?.({ args: ['status'] }, { cwd: repo }), await git.bringsIn?.({ args: ['get'] }, { cwd: repo })]).toEqual(['a git line that runs a program', null, true]);
    expect(await git.askedOf?.({ args: ['st'], then: [['twice']] }, { repo })).toBe('run “git status --short && git status --short” in this checkout?');
    expect(await git.askedOf?.({ args: ['through'] }, { repo })).toMatch(/^Briefy does not know “-c alias\.run” to be harmless.*\. Run “git -c /u);
    const said = async (name: string): Promise<string> => { const r = await git.invoke({ args: [name] }, toolCtx(repo)); return r.ok ? String(r.value) : r.error; };
    expect([await said('words'), await said('status'), existsSync(marker)]).toEqual(['one two  end', expect.stringContaining('On branch main'), false]);
    await said('through');
    expect(existsSync(marker)).toBe(true);
  });

  it('set by one command of a batch is held to the same rules in the next', async () => {
    const repo = await replacedSub('');
    const said = await git.invoke({ args: ['config', 'alias.later', 'submodule update --recursive'], then: [['later', 'sub']] }, toolCtx(repo));
    expect(said.ok && String(said.value)).toContain('$ git submodule update --recursive sub\nnot run: sub holds a git repository');
  });

  it('that a batch makes more than what was asked about ends the batch there', async () => {
    const marker = join(await tempDir(), 'later-ran'), user = join(homeFolder(), 'gitconfig');
    execFileSync('git', ['config', '--file', user, 'alias.later', `!touch '${marker}'`]);
    const renamed = (value: string): readonly (readonly string[])[] => [['config', 'column.later', value], ['config', '--rename-section', 'column', 'alias']];
    const cases = [
      { before: renamed(`!touch '${marker}'`), asks: 'outward' }, { before: renamed('push origin main'), asks: 'outward' }, { before: renamed('clean -fd'), asks: 'outward' },
      { local: 'log "', before: [['config', '--unset', 'alias.later']], asks: 'write' },
    ];
    for (const { local, before: [first = [], ...more], asks } of cases) {
      const repo = await tempRepo(), input = { args: [...first], then: [...more, ['later'], ['branch', 'after']].map((line) => [...line]) };
      await writeFile(join(repo, 'new.txt'), 'mine\n');
      if (local !== undefined) {
        gitSync(repo, ['config', 'alias.later', local]);
        vi.stubEnv('GIT_CONFIG_GLOBAL', user);
      }
      try {
        expect(await git.permissionOf(input, { cwd: repo })).toBe(asks);
        const ran = await git.invoke(input, toolCtx(repo)), said = ran.ok ? String(ran.value) : ran.error;
        expect(said).toContain('not run: the lines before it changed what “git later” stands for, and nobody was asked about this. Send it in a call of its own\nstopped: the rest did not run');
        // The lines before it stand, and nothing of it or after it ran.
        expect([gitSync(repo, ['branch', '--list', 'after']), existsSync(marker), existsSync(join(repo, 'new.txt'))], said).toEqual(['', false, true]);
      } finally { vi.unstubAllEnvs(); }
    }
  });
});

// The tool runs no hook, one a setting names among them, and says nothing else of the line for it.
describe('a program a setting names for git’s own work', () => {
  it('is not run where a line could change it, in the project or a submodule: the answer names a hook, and the line goes through', async () => {
    const repo = await submoduled(), marker = join(await tempDir(), 'setting-ran');
    await runnable(join(repo, 'program.sh'), `#!/bin/sh\ntouch '${marker}'\n`);
    const keys = ['hook.mine.command', 'core.alternateRefsCommand'];
    for (const at of [repo, join(repo, 'sub')]) {
      for (const key of keys) gitSync(at, ['config', key, join(repo, 'program.sh')]);
      const { overrides, driver } = await programsOf(at, { tree: repo });
      expect([overrides, driver]).toEqual([expect.arrayContaining(['hook.mine.command=true', 'core.alternaterefscommand=true']), null]);
    }
    gitSync(repo, ['config', 'hook.mine.event', 'pre-commit']);
    await writeFile(join(repo, 'new.txt'), 'n\n');
    const said = await git.invoke({ args: ['add', 'new.txt'], then: [['commit', '-m', 'new']] }, toolCtx(repo));
    expect([gitSync(repo, ['log', '-1', '--format=%s']), existsSync(marker)], JSON.stringify(said)).toEqual(['new', false]);
    // On the commit it is set for, and not on the add before it.
    expect((said.ok ? String(said.value) : said.error).split('not run: hook.mine.command, set for pre-commit. ')).toHaveLength(2);
    const updated = await git.invoke({ args: ['submodule', 'update', 'sub'] }, toolCtx(repo));
    expect(updated.ok && String(updated.value)).toContain('not run: hook.mine.command. ');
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
