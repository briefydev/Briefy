// What a task changed, told whole and read in pieces (2026-09-24, task #83): a 112 KB lock file cut the diff
// before `src/`, the pane counted "3 files +1752" for 14 files +3810, and the one-call review never saw the code.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Store } from '../memory/store.js';
import { commitFiles, fixtureRepo, gitIn, headSha } from '../workers/fixture.js';
import { doneTask } from '../harness/fixture.js';
import { changesOf, filesNamed, lockSaid, namesOf, numstatOf, quietIn, within } from './changes.js';
import { landedLine } from '../harness/merge-after.js';
import { git as gitRun } from '../harness/results.js';
import { hunksFor } from '../harness/branch-diff.js';
import { diffRead, paneDiff, type DiffRead } from '../harness/branch-diff.js';

/** Task #83's shape: a lock file far past the cut, in front of the code in git's order. */
const LOCK_LINES = 6000;
const LOCK = `${Array.from({ length: LOCK_LINES }, (_, i) => `    "node_modules/pkg-${String(i)}": { "version": "1.0.${String(i)}" },`).join('\n')}\n`;
const APP = { 'index.html': '<div id="root"></div>\n', 'package-lock.json': LOCK, 'package.json': '{ "scripts": { "test": "vitest run" } }\n', 'src/App.jsx': 'export const App = () => null;\n', 'web/package-lock.json': '{}\n' };

const appRepo = async (more: Readonly<Record<string, string>> = {}): Promise<{ readonly repo: string; readonly store: Store; readonly id: string }> => {
  const repo = await fixtureRepo({ '.briefy.json': '{"checks": []}\n' }, 'base');
  const base = headSha(repo);
  await commitFiles(repo, { ...APP, ...more }, 'the app');
  return doneTask({ repo, base });
};

/** The pane's first answer over the app and `more`, or the test stops on git's reason. */
const paneOfApp = async (more: Readonly<Record<string, string>> = {}) => {
  const made = await appRepo(more);
  const pane = await paneDiff(made.store, made.repo, made.id);
  if (!pane.ok) throw new Error(pane.error);
  return { ...made, pane: pane.value };
};

/** The change as text, or the test stops on git's reason. */
const readOf = async (more: Readonly<Record<string, string>> = {}): Promise<DiffRead> => {
  const { repo, store, id } = await appRepo(more);
  const read = await diffRead(store, repo, id);
  if (!read.ok) throw new Error(read.error);
  return read.value;
};

describe('paths read whole', () => {
  // Each sorts in git's byte order, and each is one git would quote in its plain output.
  const NAMES = ['A -> b.md', 'Café.md', 'My Notes.md', 'line\nbreak.md'];

  it('reads every name as it is from a diff and from status, a rename with both its names', async () => {
    const dir = await fixtureRepo({ 'base.txt': 'x\n' }, 'init');
    await commitFiles(dir, Object.fromEntries(NAMES.map((name) => [name, 'x\n'])), 'names');
    const diff = await gitRun(dir, ['diff', '--name-only', '-z', 'HEAD~1', 'HEAD']);
    expect(namesOf(diff.ok ? diff.value : '')).toEqual(NAMES);
    gitIn(dir, ['mv', 'Café.md', 'Renamed é.md']);
    writeFileSync(join(dir, 'My Notes.md'), 'y\n');
    writeFileSync(join(dir, 'new\nline.md'), 'z\n');
    const status = await gitRun(dir, ['status', '--porcelain', '-z']);
    expect(changesOf(status.ok ? status.value : '')).toEqual([
      { mark: ' M', path: 'My Notes.md' },
      { mark: 'R ', path: 'Renamed é.md', from: 'Café.md' },
      { mark: '??', path: 'new\nline.md' },
    ]);
  });

  it('keeps a name holding a newline one entry on its line', () => {
    expect(filesNamed(['a b.md', 'x\ny.md'])).toBe('a b.md, "x\\ny.md"');
    expect(landedLine(['x\ny.md', 'a.ts'])).toBe(' — 2 files landed: "x\\ny.md", a.ts');
  });
});

describe('what a task changed', () => {
  const NUMSTAT = ['3\t1\tsrc/a.ts', '-\t-\tlogo.png', '2\t0\t', 'old.ts', 'new.ts', ''].join('\x00');
  it('is every file git counts, a rename by where it went and a binary as 0', () => {
    expect(numstatOf(NUMSTAT)).toEqual([
      { file: 'src/a.ts', added: 3, removed: 1 },
      { file: 'logo.png', added: 0, removed: 0 },
      { file: 'new.ts', added: 2, removed: 0 },
    ]);
  });

  it('is read in whole files up to a budget, and the first file always comes', () => {
    const diff = `diff --git a/a b/a\n${'+a\n'.repeat(10)}diff --git a/b b/b\n${'+b\n'.repeat(10)}`;
    expect(within(diff, 1000)).toMatchObject({ files: 2, whole: true });
    const cut = within(diff, 40);
    expect(cut).toMatchObject({ files: 1, whole: false });
    expect(cut.text).not.toContain('a/b');
    expect(within(diff, 1).files).toBe(1);
  });

  it('leaves every package-lock.json out, and keeps package.json and the code', async () => {
    const read = await readOf();
    expect(read.files.map((f) => f.file)).toEqual(['index.html', 'package.json', 'src/App.jsx']);
    expect(read.shown).toBe(3);
    expect(read.text).toContain('+export const App = () => null;');
    expect(read.text).not.toContain('node_modules/pkg-');
    expect(read.text).not.toContain('diff cut');
    const { repo, store, id } = await appRepo();
    const hunks = await hunksFor(store, repo, id);
    expect(hunks.ok && hunks.value.map((h) => h.file)).toEqual(['index.html', 'package.json', 'src/App.jsx']);
  });

  // The first-run walk, 2026-11-28: a reviewer held to "a lockfile for the new dev dependency is committed" read a
  // file list of nine with no lock file in it, and filed the committed lock file as missing.
  it('tells a review which lock files the change holds, their bodies still left out — and a person’s view names none', async () => {
    const { repo, store, id } = await appRepo({ 'pnpm-lock.yaml': 'lockfileVersion: 9\n', 'yarn.lock': '# yarn\n' });
    const review = await diffRead(store, repo, id, 'review');
    if (!review.ok) throw new Error(review.error);
    expect(review.value.files.map((f) => f.file)).toEqual(['index.html', 'package.json', 'src/App.jsx']);
    expect(review.value.text).toContain('also changed, body not shown: package-lock.json, pnpm-lock.yaml, web/package-lock.json, yarn.lock');
    expect(review.value.text).toContain(`diff --git a/package-lock.json b/package-lock.json\n(a generated lock file, part of this change: +${String(LOCK_LINES)} −0; its body is left out of every diff here)`);
    expect(review.value.text).not.toContain('node_modules/pkg-');
    expect(review.value.text).not.toContain('lockfileVersion');
    // What a person reads names none of them, as before.
    const shown = await diffRead(store, repo, id, 'branch');
    expect(shown.ok && shown.value.text).not.toContain('package-lock.json');
    expect((await quietIn((cwd, args) => gitRun(cwd, args), repo, 'HEAD~1..HEAD')).map((f) => f.file)).toEqual(['package-lock.json', 'pnpm-lock.yaml', 'web/package-lock.json', 'yarn.lock']);
  });

  // Walk 2, 2026-11-28: the offer said "11 files · +63 −28", the merge "12 files landed", and the review listed 11 with
  // no word of the twelfth. The pane's answer carries the lock files, and every surface says them in one line.
  it('says the lock files a change holds in one line wherever the change is counted or listed', async () => {
    const { pane } = await paneOfApp();
    expect(pane.quiet?.map((f) => f.file)).toEqual(['package-lock.json', 'web/package-lock.json']);
    expect(lockSaid(pane.quiet ?? [])).toBe('and 2 lock files, not shown: package-lock.json, web/package-lock.json');
    expect(lockSaid([{ file: 'package-lock.json' }])).toBe('and package-lock.json — a lock file, not shown');
    expect(lockSaid([])).toBe('');
    expect(landedLine(['src/a.ts', 'web/yarn.lock'])).toBe(' — 1 file landed: src/a.ts, and web/yarn.lock — a lock file, not shown');
    expect(landedLine(['package-lock.json'])).toBe(' — only 1 lock file landed: package-lock.json');
    expect(landedLine(['a', 'b'])).toBe(' — 2 files landed: a, b');
  });

  it('opens the pane on the whole list, and one file on its own when asked', async () => {
    const { repo, store, id, pane } = await paneOfApp();
    expect(pane.files).toEqual([
      { file: 'index.html', added: 1, removed: 0 },
      { file: 'package.json', added: 1, removed: 0 },
      { file: 'src/App.jsx', added: 1, removed: 0 },
    ]);
    const one = await hunksFor(store, repo, id, 'src/App.jsx');
    expect(one.ok && one.value.map((h) => h.file)).toEqual(['src/App.jsx']);
  });

  // 2026-10-23: a first read of #1218's pane (1,015 files) took 982 ms, the whole diff read to keep its first pages. The
  // pane lists every file still, and reads the bodies of the first fifty alone; any other comes when it is opened.
  it('lists every file of a big change, and reads the bodies of the first fifty alone', async () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`src/f${String(i).padStart(2, '0')}.ts`, `export const f = ${String(i)};\n`]));
    const { repo, store, id, pane } = await paneOfApp(many);
    expect(pane.files).toHaveLength(63);
    const bodies = new Set(pane.hunks.map((h) => h.file));
    expect(bodies.size).toBeLessThanOrEqual(50);
    expect(bodies.has('src/f59.ts')).toBe(false);
    const late = await hunksFor(store, repo, id, 'src/f59.ts');
    expect(late.ok && late.value.map((h) => h.file)).toEqual(['src/f59.ts']);
  });

  it('says how many files a cut diff shows, and never counts a cut file as shown', async () => {
    const read = await readOf({ 'data.csv': `${Array.from({ length: 9000 }, (_, i) => `row,${String(i)}`).join('\n')}\n` });
    expect(read.files).toHaveLength(4);
    expect(read.shown).toBeLessThan(4);
  });
});
