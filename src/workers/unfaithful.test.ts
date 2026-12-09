import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitSync as git, NO_RULES, tempDir, tempRepo } from './fixture.js';
import { createWorktree, removeWorktree, uncommittedWork, type Worktree } from './worktree.js';
import { slotFrom } from './slots.js';
import { clean } from '../harness/verify.js';
import { hasUnfaithful, UNFAITHFUL, unfaithfulNotice } from './unfaithful.js';

/** Whether this disk keeps one file for two names that differ only by letter case, as a Mac's does by default. */
const foldsCase = ((): boolean => {
  const dir = mkdtempSync(join(tmpdir(), 'case-'));
  writeFileSync(join(dir, 'a'), '');
  const folds = existsSync(join(dir, 'A'));
  rmSync(dir, { recursive: true, force: true });
  return folds;
})();

/** A blob put straight into the index under `name`: how a repo made on another disk holds what this one cannot write. */
const indexed = (dir: string, name: string, text: string): void => {
  const blob = execFileSync('git', ['-C', dir, 'hash-object', '-w', '--stdin'], { input: text, encoding: 'utf8' }).trim();
  git(dir, ['update-index', '--add', '--cacheinfo', `100644,${blob},${name}`]);
};

/** A repo whose checkout is never clean as git writes it: a file committed with Windows line endings under a `text`
 *  setting, on any disk, and two names that differ only by letter case, one file on a disk that ignores case. */
const unfaithfulRepo = async (): Promise<string> => {
  const dir = await tempRepo();
  await writeFile(join(dir, '.gitattributes'), '*.txt text\n');
  await writeFile(join(dir, 'plain.md'), 'plain\n');
  git(dir, ['add', '.gitattributes', 'plain.md']);
  indexed(dir, 'crlf.txt', 'one\r\ntwo\r\n');
  indexed(dir, 'Foo.c', 'upper\n');
  indexed(dir, 'foo.c', 'lower\n');
  git(dir, ['commit', '-qm', 'files this disk may not hold']);
  return dir;
};

/** A task's checkout of a new such repo, and the repo. */
const cutOf = async (name: string): Promise<{ readonly dir: string; readonly w: Worktree }> => {
  const dir = await unfaithfulRepo();
  const cut = await createWorktree(dir, `unfaithful/${name}`, NO_RULES, { fresh: true });
  if (!cut.ok) throw cut.error;
  return { dir, w: cut.value };
};

const committed = (w: Worktree, message: string): string => {
  git(w.path, ['add', '-A']);
  git(w.path, ['commit', '-qm', message]);
  return git(w.path, ['show', '--name-only', '--format=', 'HEAD']);
};

/** What the verifier says refusing a checkout that git itself reads as clean. */
const refusal = async (w: Worktree, dir: string): Promise<string> => {
  expect(git(w.path, ['status', '--porcelain'])).toBe('');
  const verdict = await clean(w.path, dir);
  expect(verdict.ok).toBe(false);
  return verdict.evidence;
};

describe('a checkout git cannot write as its commit holds it', () => {
  it('starts, reads clean to git, tells the worker and you which files, and verifies an ordinary change', async () => {
    const { dir, w } = await cutOf('ordinary');
    expect(git(w.path, ['status', '--porcelain'])).toBe('');
    expect(git(w.path, ['ls-files', '-v', '--', 'crlf.txt'])).toBe('S crlf.txt');
    expect(unfaithfulNotice(w.path)).toContain(`${foldsCase ? 'Foo.c, foo.c, ' : ''}crlf.txt ${UNFAITHFUL} (git cannot write them`);
    expect(await readFile(join(w.path, 'AGENTS.md'), 'utf8')).toContain(`These files ${UNFAITHFUL}:`);
    await appendFile(join(w.path, 'plain.md'), 'more\n');
    expect(committed(w, 'ordinary change')).toBe('plain.md');
    expect(await clean(w.path, dir)).toMatchObject({ ok: true, evidence: 'working tree clean' });
    // Never a warm slot: the slot's index is written again without the marks, and it would read dirty to its next task.
    expect((await slotFrom(w, join(await tempDir(), 'slot'), NO_RULES)).ok).toBe(false);
    expect((await removeWorktree(w)).ok).toBe(true);
    expect(await hasUnfaithful(w.path)).toBe(false);
  });

  it('refuses a change to one of those files in plain words, though git status shows none', async () => {
    const { dir, w } = await cutOf('changed');
    await appendFile(join(w.path, 'crlf.txt'), 'three\r\n');
    expect(await uncommittedWork(w.path)).toEqual({ ok: true, value: ' M crlf.txt\n' });
    const said = await refusal(w, dir);
    expect(said).toContain(`crlf.txt ${UNFAITHFUL}: git cannot write them on this disk`);
    expect(said).toMatch(/uncommitted:\n ?M crlf\.txt$/u);
  });

  it.runIf(foldsCase)('sets aside both names that differ only by letter case, and refuses a change to their one file', async () => {
    const { dir, w } = await cutOf('pair');
    expect(git(w.path, ['ls-files', '-v', '--', 'Foo.c', 'foo.c'])).toBe('S Foo.c\nS foo.c');
    await writeFile(join(w.path, 'foo.c'), 'edited\n');
    expect(await refusal(w, dir)).toContain(`Foo.c, foo.c ${UNFAITHFUL}`);
  });

  it.runIf(foldsCase)('takes the file git wrote when HEAD moved across a change to the name on disk for nobody’s edit', async () => {
    const { dir, w } = await cutOf('moved');
    indexed(dir, 'foo.c', 'lower, changed on main\n');
    git(dir, ['commit', '-qm', 'main changes the name the disk kept']);
    git(w.path, ['merge', '--ff-only', '-q', 'main']);
    expect(await readFile(join(w.path, 'foo.c'), 'utf8')).toBe('lower, changed on main\n');
    expect(await clean(w.path, dir)).toMatchObject({ ok: true, evidence: 'working tree clean' });
  });
});
