// A check's throwaway checkout whose daemon has gone is removed at the next start, and only where nothing can still use it
// and it holds nothing that is in no commit.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { commitAll, gitIn, tempDir, tempRepo } from './fixture.js';
import { copyName, dropEndedCopies } from './left-copies.js';
import type { Fence, Held } from './owned.js';
import { markOf, type Owner } from './owner-mark.js';
import { noteRepo } from './shared-checks.js';

const START = 1_792_000_000;
const SELF: Owner = { pid: 500, start: START }, GONE: Owner = { pid: 600, start: START - 5000 };
const row = (pid: number, o: Partial<Held> = {}): Held => ({ pid, ppid: 1, kb: 1024, start: START, mark: null, name: 'p', ...o });
/** A machine with this daemon and, in each reading in turn, `others`, each running where `cwds` says. */
const machine = (others: readonly (readonly Held[])[] = [[]], cwds: Readonly<Record<number, string>> = {}): Fence => {
  let read = 0;
  const at = new Map([[SELF.pid, '/'], ...Object.entries(cwds).map(([pid, cwd]) => [Number(pid), cwd] as const)]);
  return { self: SELF, reads: 2, everyMs: 0, cwdsOf: (pids) => Promise.resolve(new Map([...at].filter(([pid]) => pids.includes(pid)))), table: () => Promise.resolve(ok([row(SELF.pid), ...(others[Math.min(read++, others.length - 1)] ?? [])])) };
};

/** A copy of a repo with one ignored folder, made by the process `maker`. */
const copyBy = async (maker: number = GONE.pid) => {
  const root = realpathSync(await tempDir()), repo = await tempRepo();
  writeFileSync(join(repo, '.gitignore'), 'made/\n');
  writeFileSync(join(repo, 'a.txt'), 'committed\n');
  commitAll(repo, 'a file');
  const at = mkdtempSync(join(root, copyName().replace(String(process.pid), String(maker)))), app = join(at, 'app');
  await noteRepo(at, repo);
  gitIn(repo, ['worktree', 'add', '-q', '--detach', app, 'HEAD']);
  mkdirSync(join(app, 'made'));
  writeFileSync(join(app, 'made', 'out'), 'a check made this');
  return { root, repo, at, app, name: at.slice(root.length + 1) };
};
const entries = (repo: string): number => gitIn(repo, ['worktree', 'list']).split('\n').length;

describe('a check’s checkout an earlier daemon left', () => {
  it('goes at once with its entry in the repo, and what a link in it leads to stays', async () => {
    const c = await copyBy(), outside = await tempDir();
    writeFileSync(join(outside, 'kept'), 'kept');
    symlinkSync(outside, join(c.app, 'made', 'out-link'));
    expect(entries(c.repo)).toBe(2);
    expect(await dropEndedCopies(c.root, machine())).toEqual([c.name]);
    expect([existsSync(c.at), entries(c.repo), readFileSync(join(outside, 'kept'), 'utf8')]).toEqual([false, 1, 'kept']);
  });

  it('goes once what that daemon left running has been stopped', async () => {
    const c = await copyBy(), check = row(700, { mark: `${markOf(GONE)}.3` });
    expect(await dropEndedCopies(c.root, machine([[check], []]))).toEqual([c.name]);
  });

  it('stays while its maker lives, a process of its maker does, or anyone stands in it', async () => {
    const c = await copyBy(), shell = row(700, { ppid: 650 });
    const inUse: readonly Fence[] = [
      machine([[row(GONE.pid)]]),
      machine([[row(700, { mark: markOf(GONE) })]]),
      machine([[shell]], { 700: c.at }),
      machine([[shell]], { 700: join(c.app, 'made') }),
    ];
    for (const m of inUse) expect(await dropEndedCopies(c.root, m)).toEqual([]);
    expect(existsSync(join(c.app, 'a.txt'))).toBe(true);
    // A shell in a folder whose name only starts the same is in no copy.
    expect(await dropEndedCopies(c.root, machine([[shell]], { 700: `${c.at}-other` }))).toEqual([c.name]);
  });

  it('stays where the machine cannot say what runs', async () => {
    const c = await copyBy(), unread: Fence = { ...machine(), table: () => Promise.resolve(err('ps: refused')) }, unplaced: Fence = { ...machine(), cwdsOf: () => Promise.resolve(new Map()) };
    expect([await dropEndedCopies(c.root, unread), await dropEndedCopies(c.root, unplaced), existsSync(c.app)]).toEqual([[], [], true]);
  });

  it.each([
    ['a change to a file', 'a.txt'],
    ['a file git does not have', 'new.txt'],
  ])('stays with %s in it', async (_, file) => {
    const c = await copyBy();
    writeFileSync(join(c.app, file), 'in no commit\n');
    expect(await dropEndedCopies(c.root, machine())).toEqual([]);
    expect(readFileSync(join(c.app, file), 'utf8')).toBe('in no commit\n');
  });

  it('is never one of this process’s own, one with no maker or no repo named, or one behind a link', async () => {
    const own = await copyBy(SELF.pid), c = await copyBy(), root = realpathSync(await tempDir()), linked = join(await tempDir(), 'checks');
    for (const name of ['briefy-checkout-AbC123', 'briefy-checkout-caches-AbC123', `briefy-checkout-${String(GONE.pid)}.AbC123`]) mkdirSync(join(root, name, 'app'), { recursive: true });
    symlinkSync(c.at, join(root, `briefy-checkout-${String(GONE.pid)}.Linked`));
    symlinkSync(c.root, linked);
    expect([await dropEndedCopies(own.root, machine()), await dropEndedCopies(root, machine()), await dropEndedCopies(linked, machine())]).toEqual([[], [], []]);
    expect([existsSync(own.app), existsSync(c.app)]).toEqual([true, true]);
  });
});
