// Starting a project from a phone (2026-11-24). The phone names no path: these hold the Mac to that — a name that
// climbs out, a place the Mac never listed and a folder already there are each refused, and nothing is made.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok, type Result } from '../core/result.js';
import { repoKey } from '../core/same-path.js';
import { createProject, projectRoots, projectRoutes, refusedName, type ProjectDeps } from './project-create.js';

/** A home with one known repo in `~/code`, and a daemon that remembers what it was asked to add. */
const mac = (): { readonly home: string; readonly code: string; readonly adopted: string[]; readonly deps: ProjectDeps } => {
  const home = repoKey(realpathSync(mkdtempSync(join(tmpdir(), 'project-create-'))));
  const code = join(home, 'code');
  mkdirSync(join(code, 'app'), { recursive: true });
  const adopted: string[] = [];
  const adopt = (folder: string): Promise<Result<{ readonly repo: string }, string>> => {
    adopted.push(folder);
    return Promise.resolve(ok({ repo: repoKey(folder) }));
  };
  return { home, code, adopted, deps: { home, known: () => [join(code, 'app')], adopt } };
};

const rootId = async (m: ReturnType<typeof mac>): Promise<string> => (await projectRoots({ known: m.deps.known(), home: m.home }))[0]?.id ?? '';
const errorOf = (r: Result<unknown, string>): string => (r.ok ? '' : r.error);
const git = (folder: string, ...args: readonly string[]): string => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' }).trim();
/** `folder` all in its first commit, and the one project the room took on. */
const keptAndAdopted = (m: ReturnType<typeof mac>, folder: string): void => {
  expect(git(folder, 'status', '--porcelain')).toBe('');
  expect(m.adopted).toEqual([folder]);
};

describe('a project name', () => {
  it.each(['app', 'My App 2', 'a.b_c-d', 'x'.repeat(64)])('takes %s', (name) => {
    expect(refusedName(name)).toBeNull();
  });
  it.each(['', '.', '..', '../x', '/etc/x', 'a/b', 'a\\b', '.hidden', '-flag', 'ends.', 'ends ', ' starts', 'x'.repeat(65), 'café', 'a\nb'])('refuses %j', (name) => {
    expect(refusedName(name)).not.toBeNull();
  });
});

describe('where a project may be made', () => {
  it('lists the folder a known repo sits in once, by a stable id and a home-shortened name', async () => {
    const m = mac();
    const known = [join(m.code, 'app'), join(m.code, 'other'), `${m.code}/app/`, ''];
    const roots = await projectRoots({ known, home: m.home });
    expect(roots.map((r) => [r.label, r.path])).toEqual([['~/code', m.code]]);
    expect(roots[0]?.id).toMatch(/^[0-9a-f]{16}$/u);
    expect(await projectRoots({ known, home: m.home })).toEqual(roots);
  });

  it('leaves out a folder that is inside a git project', async () => {
    const m = mac();
    const outer = join(m.home, 'outer');
    mkdirSync(join(outer, 'inner'), { recursive: true });
    git(outer, 'init', '-q');
    const roots = await projectRoots({ known: [join(outer, 'inner'), join(m.code, 'app')], home: m.home });
    expect(roots.map((r) => r.label)).toEqual(['~/code']);
  });

  it('offers ~/Projects when the daemon knows no repo, without making it', async () => {
    const m = mac();
    const roots = await projectRoots({ known: [], home: m.home });
    expect(roots.map((r) => r.label)).toEqual(['~/Projects']);
    expect(existsSync(join(m.home, 'Projects'))).toBe(false);
    const made = await createProject({ ...m.deps, known: () => [] }, { name: 'first', root: roots[0]?.id ?? '' });
    expect(made).toEqual(ok({ repo: join(m.home, 'Projects', 'first'), name: 'first' }));
  });

  it('sends a phone the id, the label and that files go with it, never the path', async () => {
    const m = mac();
    expect(await new Map(projectRoutes(m.deps)).get('project.roots')?.(undefined)).toEqual(ok([{ id: await rootId(m), label: '~/code', files: true }]));
  });
});

describe('project.create', () => {
  it('makes the folder a git project on main with one empty commit, and adds it', async () => {
    const m = mac();
    const made = await createProject(m.deps, { name: 'New App', root: await rootId(m) });
    const folder = join(m.code, 'New App');
    expect(made).toEqual(ok({ repo: folder, name: 'New App' }));
    expect(git(folder, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(git(folder, 'log', '-1', '--format=%s')).toBe('first commit (briefy initialised this repo)');
    expect(git(folder, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    keptAndAdopted(m, folder);
  });

  it.each(['../x', '/tmp/escape', 'a/b', '..', ''])('refuses the name %j and makes nothing', async (name) => {
    const m = mac();
    const before = readdirSync(m.home);
    expect(errorOf(await createProject(m.deps, { name, root: await rootId(m) }))).toContain('a project n');
    expect([readdirSync(m.home), readdirSync(m.code), m.adopted]).toEqual([before, ['app'], []]);
  });

  it('refuses a place this Mac did not list, a path included', async () => {
    const m = mac();
    for (const root of ['nope', m.code, m.home, '/tmp']) expect(errorOf(await createProject(m.deps, { name: 'app2', root }))).toBe('that place is not in the list this Mac shows');
    expect(readdirSync(m.code)).toEqual(['app']);
  });

  it('refuses a folder that is already there, so a call sent twice makes one project', async () => {
    const m = mac();
    const root = await rootId(m);
    expect(errorOf(await createProject(m.deps, { name: 'app', root }))).toBe('there is already a folder named app in ~/code — pick another name');
    expect(existsSync(join(m.code, 'app', '.git'))).toBe(false);
    expect((await createProject(m.deps, { name: 'twice', root })).ok).toBe(true);
    expect(errorOf(await createProject(m.deps, { name: 'twice', root }))).toContain('already a folder named twice');
    expect(git(join(m.code, 'twice'), 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(m.adopted).toEqual([join(m.code, 'twice')]);
  });

  it('lists a linked place by its real folder, and takes no id from a list that is not the one it has now', async () => {
    const m = mac();
    const elsewhere = join(m.home, 'elsewhere');
    mkdirSync(elsewhere);
    const linked = join(m.home, 'linked');
    symlinkSync(elsewhere, linked);
    // The list names the real folder, so the link's own spelling is not an id it resolves.
    const roots = await projectRoots({ known: [join(linked, 'app')], home: m.home });
    expect(roots.map((r) => r.path)).toEqual([elsewhere]);
    expect(errorOf(await createProject(m.deps, { name: 'x', root: roots[0]?.id ?? '' }))).toBe('that place is not in the list this Mac shows');
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it('answers what it needs when the call has no name or place', async () => {
    const create = new Map(projectRoutes(mac().deps)).get('project.create');
    expect(errorOf(await create?.({ name: 'app' }) ?? ok(''))).toBe('project.create needs {name, root, files?: [{path, text}]}');
  });
});

/** Every `git init` from here takes a hook that refuses the first commit, after doing this in the new folder. */
const failingGit = (home: string, doing: string): void => {
  const hooks = join(home, 'template', 'hooks');
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, 'pre-commit'), `#!/bin/sh\n${doing}\nexit 1\n`, { mode: 0o755 });
  vi.stubEnv('GIT_TEMPLATE_DIR', join(home, 'template'));
};

describe('project.create, when git could not finish', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('takes the folder away again when it holds only git\'s own', async () => {
    const m = mac();
    failingGit(m.home, ':');
    expect(errorOf(await createProject(m.deps, { name: 'fresh', root: await rootId(m) }))).toBe('fresh could not be made a git project on this Mac');
    expect(readdirSync(m.code)).toEqual(['app']);
    expect(m.adopted).toEqual([]);
  });

  it('leaves a folder that holds a file, and says so', async () => {
    const m = mac();
    failingGit(m.home, 'echo mine > stray.txt');
    expect(errorOf(await createProject(m.deps, { name: 'stray', root: await rootId(m) }))).toContain('The folder stray was left in ~/code');
    expect(readdirSync(join(m.code, 'stray')).sort()).toEqual(['.git', 'stray.txt']);
  });

  it('leaves a folder that took the name of the one it made', async () => {
    const m = mac();
    failingGit(m.home, 'cd .. && mv swapped was && mkdir -p swapped/.git');
    expect(errorOf(await createProject(m.deps, { name: 'swapped', root: await rootId(m) }))).toContain('The folder swapped was left in ~/code');
    expect(readdirSync(join(m.code, 'swapped'))).toEqual(['.git']);
    expect(existsSync(join(m.code, 'was', '.git'))).toBe(true);
  });

  it('says why in plain words, with no path and nothing of the system\'s own', async () => {
    const m = mac();
    const root = await rootId(m);
    chmodSync(m.code, 0o500);
    const refused = errorOf(await createProject(m.deps, { name: 'denied', root }));
    chmodSync(m.code, 0o700);
    expect(refused).toBe('the folder could not be made in ~/code: this Mac does not let Briefy write there');
    const unopened = errorOf(await createProject({ ...m.deps, adopt: (folder) => Promise.resolve({ ok: false, error: `EACCES: ${folder}` }) }, { name: 'unopened', root }));
    expect(unopened).toBe('unopened was made in ~/code, but this Mac could not open it — open it at the Mac');
  });
});

describe('project.create, with files', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const one = { path: 'README.md', text: '# New\n' };

  it('commits exactly the files sent, past an ignore rule, and runs no hook', async () => {
    const m = mac();
    failingGit(m.home, 'echo ran > hook-ran');
    const files = [one, { path: 'src/main.ts', text: 'é\n' }, { path: '.gitignore', text: 'kept\n' }, { path: 'kept', text: '' }];
    expect(await createProject(m.deps, { name: 'full', root: await rootId(m), files })).toEqual(ok({ repo: join(m.code, 'full'), name: 'full' }));
    const folder = join(m.code, 'full');
    expect(git(folder, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').sort()).toEqual(['.gitignore', 'README.md', 'kept', 'src/main.ts']);
    expect(git(folder, 'show', 'HEAD:src/main.ts')).toBe('é');
    expect(git(folder, 'rev-list', '--count', 'HEAD')).toBe('1');
    keptAndAdopted(m, folder);
  });

  it('reads every file before it makes anything', async () => {
    const m = mac();
    const files = [one, { path: '../app/README.md', text: 'out' }];
    expect(errorOf(await createProject(m.deps, { name: 'bad', root: await rootId(m), files }))).toBe('file 2 has a path a project cannot start with');
    expect([readdirSync(m.code), readdirSync(join(m.code, 'app'))]).toEqual([['app'], []]);
  });

  it('takes back what it wrote when a later file cannot be written', async () => {
    const m = mac();
    const files = [one, { path: `src/${'x'.repeat(300)}`, text: '' }];
    expect(errorOf(await createProject(m.deps, { name: 'half', root: await rootId(m), files }))).toBe('the files of half could not be written: the name is too long for that disk');
    expect([readdirSync(m.code), m.adopted]).toEqual([['app'], []]);
  });

  it('takes them back when the first commit fails', async () => {
    const m = mac();
    vi.stubEnv('GIT_COMMITTER_DATE', 'no date');
    expect(errorOf(await createProject(m.deps, { name: 'late', root: await rootId(m), files: [one] }))).toBe('late could not be made a git project on this Mac');
    expect(readdirSync(m.code)).toEqual(['app']);
  });

  it('answers what it needs when a file is not a path and a text', async () => {
    const m = mac();
    const create = new Map(projectRoutes(m.deps)).get('project.create');
    for (const files of ['x', [{ path: 'a' }], [{ path: 1, text: '' }]]) expect(errorOf(await create?.({ name: 'shape', root: await rootId(m), files }) ?? ok(''))).toContain('project.create needs');
    expect(readdirSync(m.code)).toEqual(['app']);
  });
});
