import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { err, ok } from '../core/result.js';
import { installedIn, sharedRule, siblingOr, type Git } from './deps.js';
import { diskClones } from './fixture.js';

// The goal's later tasks on a new project (task row 35): the main checkout has no packages, the first task's checkout
// installed them, and a checkout cut later from the same lockfile is handed a clone of that install.

const git: Git = (cwd, args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  return Promise.resolve(r.status === 0 ? ok(r.stdout.trim()) : err(r.stderr));
};
const sh = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
};
const NONE = { linked: [], cloned: [] };
const LOCK = '{"lockfileVersion":3,"packages":{"node_modules/left-pad":{"version":"1.3.0"}}}';
const OTHER_LOCK = '{"lockfileVersion":3,"packages":{"node_modules/left-pad":{"version":"1.3.0"},"node_modules/recharts":{"version":"3.0.0"}}}';
const PACKAGE = join('node_modules', 'left-pad', 'index.js');

/** A new project: its main checkout holds the lockfile and no packages, as a goal leaves it. */
const project = (): string => {
  const repo = mkdtempSync(join(tmpdir(), 'briefy-sib-'));
  sh(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'package-lock.json'), LOCK);
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-qm', 'base');
  return repo;
};

type Install = 'finished' | 'under way' | 'none';
/** A checkout of the repo with one package installed — `finished` once npm wrote its own last mark. */
const checkout = (repo: string, name: string, install: Install): string => {
  const dir = join(mkdtempSync(join(tmpdir(), 'briefy-sib-wt-')), name);
  sh(repo, 'worktree', 'add', '-q', '--detach', dir);
  if (install === 'none') return dir;
  mkdirSync(join(dir, 'node_modules', 'left-pad'), { recursive: true });
  writeFileSync(join(dir, PACKAGE), 'module.exports = 1;');
  if (install === 'finished') writeFileSync(join(dir, 'node_modules', '.package-lock.json'), '{}');
  return dir;
};

/** The first task's checkout as `first` installed it, and a later one with `later`'s lockfile (absent: none). */
const goal = (first: Install, later: string | null = LOCK): { readonly repo: string; readonly first: string; readonly later: string } => {
  const repo = project();
  const at = { repo, first: checkout(repo, 'first', first), later: checkout(repo, 'later', 'none') };
  if (later === null) rmSync(join(at.later, 'package-lock.json'));
  else writeFileSync(join(at.later, 'package-lock.json'), later);
  return at;
};

describe('a checkout of a new project, given its sibling’s install', () => {
  it.skipIf(!diskClones())('is a clone of the install made from the same lockfile, said so in its rules', async () => {
    const { repo, first, later } = goal('finished');
    expect(await siblingOr(git, repo, later, NONE)).toEqual({ linked: [], cloned: ['node_modules'] });
    expect(readFileSync(join(later, PACKAGE), 'utf8')).toBe('module.exports = 1;');
    // The clone is the checkout's own: a write into it never reaches the install it was taken from.
    writeFileSync(join(later, PACKAGE), 'module.exports = 2;');
    expect(readFileSync(join(first, PACKAGE), 'utf8')).toBe('module.exports = 1;');
    expect(sharedRule(await installedIn(later))).toContain('already installed from its lockfile');
  });

  it.each([
    // Proof run 9: a borrowed install of another lockfile lacked `recharts`, and two good PRs were called red.
    { why: 'an install of another lockfile', first: 'finished' as const, later: OTHER_LOCK },
    { why: 'an install still under way — no mark, no copy', first: 'under way' as const, later: LOCK },
    { why: 'a project with no lockfile yet', first: 'finished' as const, later: null },
  ])('is given nothing from $why', async ({ first, later: lock }) => {
    const { repo, later } = goal(first, lock);
    expect(await siblingOr(git, repo, later, NONE)).toBe(NONE);
    expect(existsSync(join(later, 'node_modules'))).toBe(false);
  });

  it('keeps what the main checkout already gave it', async () => {
    const repo = project();
    checkout(repo, 'first', 'finished');
    const later = checkout(repo, 'later', 'finished');
    writeFileSync(join(later, PACKAGE), 'own');
    const given = { linked: [], cloned: ['node_modules'] };
    expect(await siblingOr(git, repo, later, given)).toBe(given);
    expect(readFileSync(join(later, PACKAGE), 'utf8')).toBe('own');
  });
});
