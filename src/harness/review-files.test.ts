// The one-call review reads the touched files whole (2026-09-24 drive, fault 2): which paths, at which commit, and
// what a budget does to a file too long for it.
import { describe, expect, it } from 'vitest';
import { touchedFiles, touchedPaths } from './review-files.js';
import { tempRepo } from '../workers/fixture.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const git = (repo: string, ...args: string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });

describe('the files a one-call review reads', () => {
  it('are the paths the diff leaves on disk — a deletion leaves none', () => {
    const diff = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@\ndiff --git a/gone.js b/gone.js\n--- a/gone.js\n+++ /dev/null\n';
    expect(touchedPaths(diff)).toEqual(['a.js']);
  });

  it('are read whole at the branch tip, not the checkout, and one past the budget is named, not cut', async () => {
    const repo = await tempRepo();
    writeFileSync(join(repo, 'entries.js'), 'export function add() {}\nexport function remove() {}\n');
    writeFileSync(join(repo, 'big.js'), 'x'.repeat(200));
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'checkout', '-qb', 'feat/x');
    writeFileSync(join(repo, 'entries.js'), 'export function add() { return 1; }\nexport function remove() {}\n');
    writeFileSync(join(repo, 'big.js'), 'y'.repeat(200));
    git(repo, 'commit', '-qam', 'change');
    git(repo, 'checkout', '-q', 'main');
    const diff = git(repo, 'diff', 'main..feat/x');
    const files = await touchedFiles(repo, 'feat/x', diff, 150);
    expect(files).toContain('--- entries.js\nexport function add() { return 1; }\nexport function remove() {}');
    expect(files).not.toContain('yyy');
    expect(files).toContain('(too long to include: big.js)');
  });
});
