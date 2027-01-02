// A fast-forward cut half done in your checkout: finished where every path it wrote is proven the landing's, else said.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitAll, gitSync, headSha, tempRepo } from './fixture.js';
import { err, ok } from '../core/result.js';
import { finishForward, landingSaid, NONE, type Forward } from './forward-cut.js';

const put = (dir: string, name: string, text: string): void => { writeFileSync(join(dir, name), text); };
/** A file as the landing has it, written by hand as git's checkout would have. */
const asLanded = (dir: string, sha: string, name: string): void => { put(dir, name, gitSync(dir, ['show', `${sha}:${name}`]) + '\n'); };

/** main at `from` with f1, f2, f3 and d; the work's branch `w` at `sha` changes f1, f2 and f3, removes d and adds n, a link
 *  l, three names a shell, a pathspec or a trim would read otherwise; the checkout back on main, untouched. */
const landing = async (): Promise<{ readonly repo: string; readonly f: Forward }> => {
  const repo = await tempRepo();
  for (const name of ['f1', 'f2', 'f3', 'd']) put(repo, name, `${name}\n`);
  commitAll(repo, 'A');
  const from = headSha(repo);
  gitSync(repo, ['checkout', '-qb', 'w']);
  for (const name of ['f1', 'f2', 'f3']) put(repo, name, `${name} as landed, long enough to be cut\n`);
  rmSync(join(repo, 'd'));
  put(repo, 'n', 'new\n');
  for (const name of ['my notes.txt', 'a*b', ' a.txt']) put(repo, name, `${name}\n`);
  symlinkSync('f1', join(repo, 'l'));
  commitAll(repo, 'B');
  const sha = headSha(repo);
  gitSync(repo, ['checkout', '-q', 'main']);
  return { repo, f: { on: 'main', sha, from, branch: 'w', work: sha, waiting: true } };
};
/** The landing with f1 already written, as a cut after git wrote it leaves it. */
const halfway = async (): Promise<{ readonly repo: string; readonly f: Forward }> => { const l = await landing(); asLanded(l.repo, l.f.sha, 'f1'); return l; };
const status = (repo: string): string => gitSync(repo, ['status', '--porcelain']);
/** git's way back for `paths`, as the finish says it. */
const stash = (paths: string): string => `\`git --literal-pathspecs stash push --include-untracked -- ${paths}\` puts them back as main holds them and keeps what is in them in your stash`;

describe('a fast-forward cut half done in your checkout', () => {
  it('is finished where every path it wrote is the landing’s: written, removed and added, with the rest left for git', async () => {
    const { repo, f } = await halfway();
    rmSync(join(repo, 'd'));
    put(repo, 'n', 'new\n');
    expect(await finishForward(repo, f)).toEqual({ kind: 'finished', said: '' });
    expect([headSha(repo), status(repo), existsSync(join(repo, 'd'))]).toEqual([f.sha, '', false]);
  });

  it('is none of this where nothing of it is in the checkout, or the checkout stands elsewhere, and changes nothing', async () => {
    const { repo, f } = await landing();
    expect(await finishForward(repo, f)).toEqual({ kind: 'none', said: '' });
    asLanded(repo, f.sha, 'f1');
    expect(await finishForward(repo, { ...f, on: 'w' })).toEqual({ kind: 'none', said: '' });
    expect([headSha(repo), status(repo)]).toEqual([f.from, 'M f1']);
  });

  it('names each path neither the branch’s nor the landing’s apart, beside one proven, with a way back that keeps them, and writes nothing', async () => {
    const { repo, f } = await halfway();
    rmSync(join(repo, 'f2'));
    put(repo, 'f3', 'f3 as landed, long');
    put(repo, 'n', '');
    expect(await finishForward(repo, f)).toEqual({ kind: 'left', said: `your checkout holds part of it, and f2 is missing, n is empty, f3 holds other text: ${stash("'f2' 'n' 'f3'")}` });
    expect([headSha(repo), readFileSync(join(repo, 'f3'), 'utf8')]).toEqual([f.from, 'f3 as landed, long']);
  });

  it('quotes each name for the shell and reads it literally: one with a space, one with a star', async () => {
    const { repo, f } = await halfway();
    for (const name of ['my notes.txt', 'a*b']) put(repo, name, 'half');
    expect((await finishForward(repo, f)).said).toContain(stash("'a*b' 'my notes.txt'"));
  });

  // Listed first, a name that begins with a space is read as itself, not as the file without it.
  it('names a half-written file whose name begins with a space as itself', async () => {
    const { repo, f } = await halfway();
    put(repo, ' a.txt', 'half');
    expect(await finishForward(repo, f)).toEqual({ kind: 'left', said: `your checkout holds part of it, and  a.txt holds other text: ${stash("' a.txt'")}` });
  });

  it('says once, and lets go, a checkout where nothing is proven the landing’s: what differs may be your own change', async () => {
    const { repo, f } = await landing();
    put(repo, 'f2', 'yours');
    expect(await finishForward(repo, f)).toEqual({ kind: 'let', said: 'f2 holds neither what main has nor what the landing brings: it may be what git was writing, or your own change' });
    expect([headSha(repo), readFileSync(join(repo, 'f2'), 'utf8')]).toEqual([f.from, 'yours']);
  });

  it('finishes where git wrote the index and every file before the branch moved, and names a staged path that is not the landing’s', async () => {
    const whole = await landing();
    gitSync(whole.repo, ['read-tree', '-u', '-m', whole.f.from, whole.f.sha]);
    expect(await finishForward(whole.repo, whole.f)).toEqual({ kind: 'finished', said: '' });
    expect([headSha(whole.repo), status(whole.repo)]).toEqual([whole.f.sha, '']);
    const { repo, f } = await halfway();
    put(repo, 'f2', 'mine\n');
    gitSync(repo, ['add', 'f2']);
    expect(await finishForward(repo, f)).toEqual({ kind: 'left', said: `your checkout holds part of it, and f2 is staged: ${stash("'f2'")}` });
  });

  it('proves a link by what git checks out, not by its bytes: a file holding the link’s text is not the link', async () => {
    const { repo, f } = await halfway();
    put(repo, 'l', 'f1');
    const out = await finishForward(repo, f);
    expect([out.kind, out.said.includes('l holds other text'), headSha(repo)]).toEqual(['left', true, f.from]);
  });

  it('is said once, with git’s way back, where the work changed since or no longer waits for this landing', async () => {
    const { repo, f } = await halfway();
    const said = { kind: 'let', said: `your checkout holds part of it, but it is no longer what /merge would land, so it is not finished: ${stash("'f1'")}` };
    expect([await finishForward(repo, { ...f, work: f.from }), await finishForward(repo, { ...f, waiting: false })]).toEqual([said, said]);
    expect(headSha(repo)).toBe(f.from);
  });

  it('is held, and said with git’s way out, under a lock on the index', async () => {
    const { repo, f } = await halfway();
    const lock = join(repo, '.git', 'index.lock');
    writeFileSync(lock, '');
    expect(await finishForward(repo, f)).toEqual({ kind: 'left', said: `in your checkout ${lock} is held: a git may still be running there; once none is, remove ${lock}` });
    expect([headSha(repo), existsSync(lock)]).toEqual([f.from, true]);
  });

  it('says what was saved of the row after it: merged, not merged with the way to read it again, or why not, kept', () => {
    const w = { of: 'task #7', on: 'main', id: '7' }, finished = { kind: 'finished', said: '' } as const, was = 'task #7 was landing in main when the last stop cut it; its fast-forward is finished';
    expect([landingSaid(w, finished, ok(true)), landingSaid(w, finished, ok(false)), landingSaid(w, finished, err(new Error('locked')))]).toEqual([
      { line: `${was}; it is marked merged now` }, { line: `${was}, but it is not marked merged: /merge 7 reads it again` }, { line: `${was}, but its merged state could not be saved: locked`, kept: true },
    ]);
    expect(landingSaid(w, NONE, ok(false))).toEqual({ line: '' });
  });
});
