// The merge guard (`exports-guard.ts`), on a real repo: a branch that writes in an ignored Exports/ does not land, and
// neither does one git cannot answer for — the review of PR #513 merged past `check-ignore` exiting 128.
import { describe, expect, it } from 'vitest';
import { appendFile, mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gitIn, tempDir, tempRepo } from '../workers/fixture.js';
import { exportsWritten } from './exports-guard.js';

/** `path` committed on `branch`, cut from main, and main checked out again. */
const branched = async (repo: string, branch: string, paths: readonly string[]): Promise<void> => {
  gitIn(repo, ['switch', '-q', '-c', branch, 'main']);
  for (const path of paths) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), 'the worker’s\n');
  }
  gitIn(repo, ['add', '-f', '--', ...paths]);
  gitIn(repo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', branch]);
  gitIn(repo, ['switch', '-q', 'main']);
};

describe('a branch that writes in your Exports', () => {
  it('does not land where git ignores the folder, and lands where it writes elsewhere or the repo tracks its own', async () => {
    const repo = await tempRepo();
    await appendFile(join(repo, '.git', 'info', 'exclude'), '/Exports/\n');
    await branched(repo, 'feat/film', ['Exports/cut.mp4']);
    await branched(repo, 'feat/work', ['WORK.md']);
    expect(await exportsWritten(repo, { branch: 'feat/film', onto: 'main' })).toBe('feat/film writes Exports/cut.mp4 in Exports/, where git would replace a file of yours without a word, so nothing landed — move it out of Exports/ on the branch');
    expect(await exportsWritten(repo, { branch: 'feat/work', onto: 'main' })).toBeNull();
    // A repo that tracks its own exports/ merges as it always has.
    await mkdir(join(repo, 'exports'));
    await writeFile(join(repo, 'exports', 'notes.txt'), 'mine\n');
    gitIn(repo, ['add', '-f', '--', 'exports/notes.txt']);
    gitIn(repo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'my exports']);
    await branched(repo, 'feat/more', ['exports/more.txt']);
    expect(await exportsWritten(repo, { branch: 'feat/more', onto: 'main' })).toBeNull();
  });

  // The plan of 2026-11-30 (PR-C item 1): in a folder git tracks, Briefy keeps each file it saved out of git by its own
  // line (`kept-saved.ts`). A branch that writes that very path would replace the saved film without a word.
  it('does not land where the folder is tracked and the branch writes a path Briefy saved, and lands where it writes yours', async () => {
    const repo = await tempRepo(), saved = 'Exports/Drafts/Reel_2026-11-29_v01.mp4';
    await mkdir(join(repo, 'Exports'));
    await writeFile(join(repo, 'Exports', 'notes.txt'), 'mine\n');
    gitIn(repo, ['add', '-f', '--', 'Exports/notes.txt']);
    gitIn(repo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'my exports']);
    await appendFile(join(repo, '.git', 'info', 'exclude'), `/${saved}\n`);
    await branched(repo, 'feat/film', [saved]);
    await branched(repo, 'feat/notes', ['Exports/notes2.txt']);
    await mkdir(join(repo, 'Exports', 'Drafts'));
    await writeFile(join(repo, saved), 'the film Briefy saved\n');
    expect(await exportsWritten(repo, { branch: 'feat/film', onto: 'main' })).toBe(`feat/film writes ${saved} in Exports/, where git would replace a file of yours without a word, so nothing landed — move it out of Exports/ on the branch`);
    expect(await exportsWritten(repo, { branch: 'feat/notes', onto: 'main' })).toBeNull();
  });

  it('does not land where git cannot say: a link inside Exports, or a branch it cannot read', async () => {
    const repo = await tempRepo(), away = await tempDir();
    await appendFile(join(repo, '.git', 'info', 'exclude'), '/Exports/\n');
    await branched(repo, 'feat/film', ['Exports/y.mp4', 'Exports/sub/x.mp4']);
    // Your Exports, with a folder in it that is a link: git's ignore check exits 128, "beyond a symbolic link".
    await mkdir(join(repo, 'Exports'));
    await writeFile(join(repo, 'Exports', 'y.mp4'), 'mine\n');
    await symlink(away, join(repo, 'Exports', 'sub'));
    expect(await exportsWritten(repo, { branch: 'feat/film', onto: 'main' })).toBe('feat/film writes Exports/sub/x.mp4 and 1 more in Exports/, and git could not say whether it ignores that folder, so nothing landed — move it out of Exports/ on the branch');
    expect(await exportsWritten(repo, { branch: 'feat/gone', onto: 'main' })).toBe('feat/gone did not merge: git could not list what it writes, so Briefy could not tell whether it writes in your Exports/ folder; nothing landed');
  });
});
