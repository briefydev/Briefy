// What a line of the person's own session deletes that no copy of the project holds: the project's other worktrees.
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { commitFiles, gitIn, tempRepo } from '../workers/fixture.js';
import { CONFIG_DIR } from '../workers/own-config.js';
import { takesYours } from './yours.js';

const TREES = join(CONFIG_DIR, 'worktrees');

describe('a deletion that reaches another checkout of the project', () => {
  /** A project past the temp folder, where a deletion is never the turn's own, with two worktrees in it, and what a line run
   *  in `cwd` takes, for the project kept there. */
  const project = async () => {
    const dir = mkdtempSync(join(process.cwd(), '.scratch-trees-'));
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }); });
    const work = await tempRepo(dir), [one, two] = [join(work, TREES, 'one'), join(work, TREES, 'two')];
    await commitFiles(work, { 'a.txt': 'one\n', 'src/b.log': 'two\n' }, 'base');
    mkdirSync(join(work, TREES), { recursive: true });
    for (const tree of [one, two]) gitIn(work, ['worktree', 'add', '-q', '--detach', tree]);
    const taken = (cwd: string, line: string, since = Date.now() + 60_000) => takesYours(cwd, line, { temp: null, since });
    /** Each line with how many places it asks about. */
    const each = async (cwd: string, lines: readonly string[]): Promise<Readonly<Record<string, number>>> => Object.fromEntries(await Promise.all(lines.map(async (line) => [line, (await taken(cwd, line))?.names.length ?? 0] as const)));
    return { work, one, taken, each };
  };

  it('asks where it takes a worktree whole or in part, or the folder that holds them', async () => {
    const { work, each } = await project();
    expect(await each(work, [`rm -rf ${TREES}/one`, `rm ${TREES}/one/a.txt`, `rm -rf ${TREES}`, `rm -rf ${TREES}/*`, `rm ${TREES}/one/*.txt`, `find ${TREES} -name a.txt -delete`, `for d in ${TREES}/*; do rm -rf "$d"; done`])).toEqual({
      [`rm -rf ${TREES}/one`]: 1, [`rm ${TREES}/one/a.txt`]: 1, [`rm -rf ${TREES}`]: 2, [`rm -rf ${TREES}/*`]: 2, [`rm ${TREES}/one/*.txt`]: 1, [`find ${TREES} -name a.txt -delete`]: 2, [`for d in ${TREES}/*; do rm -rf "$d"; done`]: 2,
    });
  });

  it('names the file it takes in a worktree, and does not ask for one that is not there or that this turn made', async () => {
    const { work, one, taken } = await project(), file = join(TREES, 'one', 'a.txt');
    expect((await taken(work, `rm ${file}`))?.names).toEqual([expect.stringMatching(/\/worktrees\/one\/a\.txt$/u)]);
    expect((await taken(work, `rm -rf ${TREES}/one`))?.names).toEqual([expect.stringMatching(/\/worktrees\/one\/\.git$/u)]);
    expect(await taken(work, `rm ${TREES}/one/none.txt`)).toBeNull();
    const began = statSync(join(one, '.git')).birthtimeMs + 1;
    await vi.waitFor(() => { rmSync(join(one, 'new.txt'), { force: true }); writeFileSync(join(one, 'new.txt'), 'x'); expect(statSync(join(one, 'new.txt')).birthtimeMs).toBeGreaterThan(began); });
    expect(await taken(work, `rm ${TREES}/one/new.txt`, began)).toBeNull();
  });

  it('asks before git removes a worktree with changes in it, by its path or its name, and not for a clean one or one that is gone', async () => {
    const { work, one, each } = await project();
    writeFileSync(join(one, 'a.txt'), 'changed\n');
    const [list, removes] = ["git worktree list --porcelain | sed -n 's/^worktree //p'", 'git worktree remove --force'];
    expect(await each(work, [`${removes} ${TREES}/one`, `git worktree remove ${TREES}/one -f`, `${removes} one`, `git -C ${TREES} worktree remove -f one`, `${removes} "$x"`, 'git -C "$x" worktree remove --force other', `cd "$x" && ${removes} other`, `${list} | xargs -I{} ${removes} {}`, `${list} | xargs -n1 ${removes}`])).toEqual({
      [`${removes} ${TREES}/one`]: 1, [`git worktree remove ${TREES}/one -f`]: 1, [`${removes} one`]: 1, [`git -C ${TREES} worktree remove -f one`]: 1, [`${removes} "$x"`]: 1, 'git -C "$x" worktree remove --force other': 1, [`cd "$x" && ${removes} other`]: 1, [`${list} | xargs -I{} ${removes} {}`]: 1, [`${list} | xargs -n1 ${removes}`]: 1,
    });
    expect(await each(work, [`git worktree remove ${TREES}/one`, `${removes} ${TREES}/two`, `${removes} old || true`])).toEqual({ [`git worktree remove ${TREES}/one`]: 0, [`${removes} ${TREES}/two`]: 0, [`${removes} old || true`]: 0 });
  });

  it('asks before git throws away the changes of another worktree, and not those of the project', async () => {
    const { work, each } = await project();
    expect(await each(work, [`git -C ${TREES}/one clean -fd`, `cd ${TREES}/one && git reset --hard`, `git -C ${TREES}/one checkout -- .`, 'git clean -fd', 'git reset --hard'])).toEqual({
      [`git -C ${TREES}/one clean -fd`]: 1, [`cd ${TREES}/one && git reset --hard`]: 1, [`git -C ${TREES}/one checkout -- .`]: 1, 'git clean -fd': 0, 'git reset --hard': 0,
    });
  });

  it('asks before a line run in a worktree deletes in the main checkout or in another worktree, and not for its own files', async () => {
    const { work, one, each } = await project();
    expect(await each(one, [`rm ${join(work, 'a.txt')}`, 'rm ../two/a.txt', 'rm a.txt', 'rm -rf src'])).toEqual({ [`rm ${join(work, 'a.txt')}`]: 1, 'rm ../two/a.txt': 1, 'rm a.txt': 0, 'rm -rf src': 0 });
  });

  it('does not ask before a line deletes the project’s own files, worktrees or none', async () => {
    const { work, each } = await project(), lines = ['rm a.txt', 'rm -rf src', 'rm *.txt', "find . -name '*.log' -delete", 'for f in $(find . -name "*.log"); do rm "$f"; done'];
    expect(await each(work, lines)).toEqual(Object.fromEntries(lines.map((line) => [line, 0])));
  });
});
