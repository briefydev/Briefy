import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readlink, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { diskClones } from './fixture.js';
import { cloned, freshenInstalled, installedDirs, installedIn, installInto, linkedOf, linkInstalled, sharedRule, vacateInstalled, withShared } from './deps.js';
import { readOnlyInside } from './unremovable-fixture.js';

/** `node_modules` is given a package: a folder holding none is not an install (`deps.ts holdsPackages`). */
const repoWith = async (dirs: readonly string[]): Promise<string> => {
  const repo = await mkdtemp(join(tmpdir(), 'briefy-deps-'));
  await Promise.all(dirs.map((d) => mkdir(d === 'node_modules' ? join(repo, d, 'is-odd') : join(repo, d), { recursive: true })));
  await writeFile(join(repo, 'package.json'), '{}');
  return repo;
};

const ignoresAll = (): Promise<boolean> => Promise.resolve(true);

/** A repo with `node_modules` and an empty checkout of it. */
const pair = async (): Promise<{ readonly repo: string; readonly worktree: string }> => ({ repo: await repoWith(['node_modules']), worktree: await mkdtemp(join(tmpdir(), 'briefy-wt-')) });
const ignoresNone = (): Promise<boolean> => Promise.resolve(false);
/** A repo whose install is a link to another checkout's, as a second checkout's often is, and an empty checkout of it. */
const linkedPair = async (owner: string): Promise<{ readonly repo: string; readonly worktree: string }> => {
  const repo = await repoWith([]);
  await symlink(join(owner, 'node_modules'), join(repo, 'node_modules'));
  return { repo, worktree: await mkdtemp(join(tmpdir(), 'briefy-wt-')) };
};

describe('what a fresh checkout is missing', () => {
  it('finds what the repo has installed', async () => {
    const repo = await repoWith(['node_modules', 'src', '.venv']);
    expect([...(await installedDirs(repo, ignoresAll))].sort()).toEqual(['.venv', 'node_modules']);
  });

  // The first-run walk, 2026-11-28: Briefy's own look had made `node_modules/.cache` in a repo that had installed
  // nothing; each checkout cut after linked it, told its worker the packages were installed, and its checks said
  // `tsc: command not found`.
  it('does not take a node_modules holding only caches for an install', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'briefy-deps-'));
    await mkdir(join(repo, 'node_modules', '.cache'), { recursive: true });
    await mkdir(join(repo, 'node_modules', '.vite'));
    const worktree = await mkdtemp(join(tmpdir(), 'briefy-wt-'));
    expect(await installedDirs(repo, ignoresAll)).toEqual([]);
    expect(await installInto(repo, worktree, ignoresAll, {})).toEqual({ linked: [], cloned: [] });
    expect(existsSync(join(worktree, 'node_modules'))).toBe(false);
    await mkdir(join(repo, 'node_modules', '.bin'));
    expect(await installedDirs(repo, ignoresAll)).toEqual(['node_modules']);
  });

  // A fresh install's drive, 2026-12-10: the repo held cargo's `target` (a chat line had built there), the goal's
  // checkout got it as a link, and the goal's own `cargo test` could not open its build lock in the jail: finished
  // work read as `cargo test ✗` and did not land. A build's folder is written by every build; it is no install.
  it('does not take cargo’s build folder for an install, to link or to clone', async () => {
    const repo = await repoWith(['target', 'vendor']);
    for (const how of [{}, { clone: true }] as const) {
      const worktree = await mkdtemp(join(tmpdir(), 'briefy-wt-'));
      const placed = await installInto(repo, worktree, ignoresAll, how);
      expect([[...placed.linked, ...placed.cloned], existsSync(join(worktree, 'target'))]).toEqual([['vendor'], false]);
    }
  });

  it('leaves alone anything git tracks — a link git can see is a link a worker could commit', async () => {
    const repo = await repoWith(['vendor']);
    expect(await installedDirs(repo, ignoresNone)).toEqual([]);
  });

  // 2026-10-13: linked whole, a task's own check could write nothing in it — vitest's config bundle and tsc's cache were
  // refused in the jail, and #179 read `test ✗` and `typecheck ✗` whatever it did.
  it('links them into the checkout a package at a time, in a folder of its own whose caches stay its own', async () => {
    const { repo, worktree } = await pair();
    await mkdir(join(repo, 'node_modules', 'left-pad'));
    await mkdir(join(repo, 'node_modules', '.vite'));
    expect(await linkInstalled(repo, worktree, ignoresAll)).toEqual(['node_modules']);
    expect((await lstat(join(worktree, 'node_modules'))).isDirectory()).toBe(true);
    expect(await readlink(join(worktree, 'node_modules', 'left-pad'))).toBe(join(repo, 'node_modules', 'left-pad'));
    // The owner's cache is not linked, and the checkout's own is written where it stands.
    expect(existsSync(join(worktree, 'node_modules', '.vite'))).toBe(false);
    await mkdir(join(worktree, 'node_modules', '.vite-temp'));
    expect(existsSync(join(repo, 'node_modules', '.vite-temp'))).toBe(false);
    expect(await installedIn(worktree)).toEqual({ linked: ['node_modules'], cloned: [] });
  });

  // 2026-10-14: a second checkout's install is often a link to the first's (the bench's own was). Read as nothing,
  // the sibling clone copied the link, and the worker's checks wrote into the owner's install: refused in the jail.
  it('spreads an install the repo itself links from elsewhere, so its caches are still the checkout’s own', async () => {
    const { repo: owner } = await pair();
    await mkdir(join(owner, 'node_modules', 'left-pad'));
    const { repo, worktree } = await linkedPair(owner);
    expect(await installInto(repo, worktree, ignoresAll, {})).toEqual({ linked: ['node_modules'], cloned: [] });
    // Written through a link, this folder would land in the owner's install.
    await mkdir(join(worktree, 'node_modules', '.vite-temp'));
    expect(existsSync(join(owner, 'node_modules', '.vite-temp'))).toBe(false);
  });

  // The jail closes the repo's own checkout: an install linking back into its tree (a workspace package) is pointed at
  // the checkout's own tree, as an install in the checkout would link it — the task's code, not the repo's.
  it('points a workspace package’s link, and the `.bin` that runs it, at the checkout’s own tree', async () => {
    const { repo, worktree } = await pair();
    for (const root of [repo, worktree]) {
      await mkdir(join(root, 'packages', 'ui'), { recursive: true });
      await writeFile(join(root, 'packages', 'ui', 'cli.js'), root === repo ? 'repo' : 'checkout');
    }
    await mkdir(join(repo, 'node_modules', '@app'), { recursive: true });
    await symlink(join('..', '..', 'packages', 'ui'), join(repo, 'node_modules', '@app', 'ui'));
    await mkdir(join(repo, 'node_modules', '.bin'));
    await symlink(join('..', '@app', 'ui', 'cli.js'), join(repo, 'node_modules', '.bin', 'ui'));
    expect(await linkInstalled(repo, worktree, ignoresAll)).toEqual(['node_modules']);
    const read = (...rel: string[]): string => readFileSync(join(worktree, 'node_modules', ...rel), 'utf8');
    expect([read('@app', 'ui', 'cli.js'), read('.bin', 'ui')]).toEqual(['checkout', 'checkout']);
    expect(realpathSync(join(worktree, 'node_modules', 'is-odd'))).toBe(realpathSync(join(repo, 'node_modules', 'is-odd')));
  });

  const SITE = '.venv/lib/python3.12/site-packages';
  /** What a checkout's jail is given of `repo` once its environment holds a path file of these lines. */
  const linkedWith = async (repo: string, lines: string): Promise<readonly string[]> => {
    await writeFile(join(repo, SITE, '_app.pth'), lines);
    await installInto(repo, await mkdtemp(join(tmpdir(), 'briefy-wt-')), ignoresAll, {});
    return linkedOf({ from: repo });
  };

  // An editable install (uv, poetry, `pip install -e`) names the repo's source in a path file: the jail opens what it
  // names, read from the file, and nothing else of the repo's checkout.
  it('records the folders of the repo a path file of its environment names, for its checkouts’ jails', async () => {
    const repo = await repoWith([SITE, 'src/app']);
    // Spelled as the disk has them below the repo's folder (`/var` is `/private/var` on macOS).
    const linked = await linkedWith(repo, `${join(repo, 'src')}\nimport _virtualenv\n# a note\n/elsewhere/lib\n../../../outside\n../../../../../beside\n`), root = realpathSync(repo);
    expect(linked).toContain(join(root, 'src'));
    // Past the installed folders themselves: the source alone — no code line, comment, place outside the repo, or one in
    // the environment.
    expect(linked.filter((p) => dirname(p) !== root || basename(p) === 'src')).toEqual([join(root, 'src')]);
  });

  // A flat layout's path file names the project's own folder, where settings and keys lie beside the packages.
  it('records of a project’s own folder only what an import finds there', async () => {
    const repo = await repoWith([SITE, 'app', 'app.egg-info', 'my-keys', 'libs/core/core', 'libs/core/my-keys']);
    for (const file of ['pyproject.toml', 'single.py', '.env', 'service-account.json', 'libs/core/pyproject.toml', 'libs/core/.env']) await writeFile(join(repo, file), '');
    const linked = await linkedWith(repo, `${repo}\n${join(repo, 'libs/core')}\n`), root = realpathSync(repo);
    expect(linked).toEqual(expect.arrayContaining(['app', 'app.egg-info', 'pyproject.toml', 'single.py', 'libs/core/core', 'libs/core/pyproject.toml'].map((p) => join(root, p))));
    for (const closed of ['', '.env', 'service-account.json', 'my-keys', 'libs/core', 'libs/core/.env', 'libs/core/my-keys']) expect(linked, closed).not.toContain(join(root, closed));
  });

  it('never fails a worktree over a link it could not make', async () => {
    const { repo, worktree } = await pair();
    await mkdir(join(worktree, 'node_modules'));
    expect(await linkInstalled(repo, worktree, ignoresAll)).toEqual([]);
  });

  it('tells the worker they are shared, so it does not install into them', () => {
    expect(sharedRule({ linked: [], cloned: [] })).toBe('');
    expect(sharedRule({ linked: ['node_modules'], cloned: [] })).toContain('is linked from the main checkout');
    expect(sharedRule({ linked: ['node_modules', '.venv'], cloned: [] })).toContain('node_modules and .venv are linked');
  });

  it('puts the fact in this worktree’s own rules, and leaves them alone when nothing was linked', () => {
    const base = { rules: '- never use --no-verify', card: '', feedback: '', profile: '', settings: '', dropped: {} };
    expect(withShared(base, { linked: [], cloned: [] })).toBe(base);
    expect(withShared(base, { linked: ['node_modules'], cloned: [] }).rules).toBe('- never use --no-verify\n- node_modules is linked from the main checkout and already installed: use them, and do not install or modify them.');
  });
});

// Task row 7: a spare's installed folders are its own clone — writable, which a link never is inside the jail
// (Vite's cache, `npm install`), and free on a copy-on-write disk — and a clone the developer has
// installed past by the time the spare is claimed is traded for a link, which is current.
const CLONES = diskClones();

describe('a spare’s own copy of what the repo installed', () => {
  const MARK = '.package-lock.json';

  /** A repo whose install finished (its manager's own mark), holding one package, and a spare cloned from it. */
  const spare = async (): Promise<{ readonly repo: string; readonly worktree: string; readonly installed: Awaited<ReturnType<typeof installInto>> }> => {
    const { repo, worktree } = await pair();
    await writeFile(join(repo, 'node_modules', MARK), '{}');
    await mkdir(join(repo, 'node_modules', 'left-pad'));
    await writeFile(join(repo, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;');
    return { repo, worktree, installed: await installInto(repo, worktree, ignoresAll, { clone: true }) };
  };

  it.skipIf(!CLONES)('is a clone: the same packages, in a folder of the checkout’s own, said so in its rules', async () => {
    const { repo, worktree, installed } = await spare();
    expect(installed).toEqual({ linked: [], cloned: ['node_modules'] });
    expect((await lstat(join(worktree, 'node_modules'))).isDirectory()).toBe(true);
    expect(await readFile(join(worktree, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('module.exports = 1;');
    // A write into the clone is the clone's alone: the developer's own packages are not touched.
    await writeFile(join(worktree, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 2;');
    expect(await readFile(join(repo, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('module.exports = 1;');
    expect(sharedRule(await installedIn(worktree))).toContain("node_modules is this checkout's own copy");
  });

  it.skipIf(!CLONES)('is a clone of what a linked install points at, never a copy of the link', async () => {
    const { repo, worktree } = await linkedPair((await spare()).repo);
    expect(await installInto(repo, worktree, ignoresAll, { clone: true })).toEqual({ linked: [], cloned: ['node_modules'] });
    expect((await lstat(join(worktree, 'node_modules'))).isSymbolicLink()).toBe(false);
  });

  it.skipIf(!CLONES)('is kept at the claim while the developer has installed nothing since', async () => {
    const { repo, worktree } = await spare();
    await freshenInstalled(repo, worktree);
    expect(await installedIn(worktree)).toEqual({ linked: [], cloned: ['node_modules'] });
  });

  it.skipIf(CLONES)('is a link where the disk cannot clone: the same packages, installed already, said so in its rules', async () => {
    const { repo, worktree, installed } = await spare();
    const linkedPackage = join(worktree, 'node_modules', 'left-pad');
    expect(installed).toEqual({ linked: ['node_modules'], cloned: [] });
    expect(await readlink(linkedPackage)).toBe(join(repo, 'node_modules', 'left-pad'));
    expect(sharedRule(await installedIn(worktree))).toContain('node_modules is linked from the main checkout');
  });

  it('is moved out though a folder in it cannot be removed: the daemon stays up, and its log names what is left', async () => {
    const worktree = await repoWith(['node_modules']);
    expect(await readOnlyInside(join(worktree, 'node_modules'), () => vacateInstalled(worktree))).toEqual({ said: 1, unhandled: 0 });
    expect(existsSync(join(worktree, 'node_modules'))).toBe(false);
  });

  it('is traded for a link at the claim once the developer’s own install finished after it was taken', async () => {
    const { repo, worktree } = await spare();
    const later = new Date(Date.now() + 60_000);
    await utimes(join(repo, 'node_modules', MARK), later, later);
    await freshenInstalled(repo, worktree);
    expect(await installedIn(worktree)).toEqual({ linked: ['node_modules'], cloned: [] });
    expect(await readlink(join(worktree, 'node_modules', 'left-pad'))).toBe(join(repo, 'node_modules', 'left-pad'));
  });
});

it('copies a folder for a check, and never what a link in its place leads to', async () => {
  const root = await mkdtemp(join(tmpdir(), 'briefy-clone-')), from = join(root, 'from'), link = join(root, 'link'), to = join(root, 'to');
  await mkdir(from);
  await writeFile(join(from, 'kept'), 'kept');
  await symlink(from, link);
  expect([await cloned(link, to, { full: true }), existsSync(to)]).toEqual([false, false]);
  expect([await cloned(from, to, { full: true }), await readFile(join(to, 'kept'), 'utf8')]).toEqual([true, 'kept']);
});
