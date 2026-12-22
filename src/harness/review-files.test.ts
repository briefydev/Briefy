// The one-call review reads the touched files whole (2026-09-24 drive, fault 2): which paths, at which commit, and
// what a budget does to a file too long for it.
import { describe, expect, it } from 'vitest';
import { touchedFiles } from './review-files.js';
import { tempRepo } from '../workers/fixture.js';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const git = (repo: string, ...args: string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
/** The paths a range changed, as git lists them (`branch-diff.ts DiffRead.files` reads the same `-z` list). */
const changed = (repo: string, range: string): readonly string[] => git(repo, 'diff', '--name-only', '-z', range).split('\0').filter((path) => path !== '');

describe('the files a one-call review reads', () => {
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
    const files = await touchedFiles(repo, 'feat/x', changed(repo, 'main..feat/x'), 150);
    expect(files).toContain('--- entries.js\nexport function add() { return 1; }\nexport function remove() {}');
    expect(files).not.toContain('yyy');
    expect(files).toContain('(too long to include: big.js)');
  });

  it('are every file the change leaves, whatever its name holds — a deletion leaves none, and one git cannot read is named', async () => {
    const repo = await tempRepo();
    writeFileSync(join(repo, 'gone.js'), 'old\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    // Each of these git quotes or pads in a diff's `+++` line; the last is a commit this repo does not hold.
    const names = ['naïve.js', 'a b.js', 'q"uote.js', '*.js'];
    for (const name of names) writeFileSync(join(repo, name), `// ${name}\n`);
    rmSync(join(repo, 'gone.js'));
    git(repo, 'add', '-A');
    git(repo, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},linked`);
    git(repo, 'commit', '-qm', 'change');
    const paths = changed(repo, 'HEAD~1..HEAD');
    expect([...paths].sort()).toEqual(['*.js', 'a b.js', 'gone.js', 'linked', 'naïve.js', 'q"uote.js']);
    const files = await touchedFiles(repo, 'HEAD', paths);
    expect(names.filter((name) => files.includes(`--- ${name}\n// ${name}`))).toEqual(names);
    expect(files.split('--- ').length - 1).toBe(names.length);
    expect(files).toContain('(could not be read: linked)');
    expect(files).not.toContain('gone.js');
  });
});
