// What briefy holds for a project under its own home, and what giving it back touches (E7). The whole item
// rests on one promise — the repo folder is not touched — so the measurements here are the promise, not prose.
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, existsSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heldCheckouts, holdingsOf, releaseHoldings, sweepDangling } from './repo-holdings.js';
import { worktreeRoot } from '../workers/worktree.js';
import { paths } from '../core/paths.js';
import { toLog } from '../workers/ignored-aside.js';
import { freshStore } from './fixture.js';
import type { Store, TaskRow } from '../memory/store.js';

const home = (): string => mkdtempSync(join(tmpdir(), 'briefy-holdings-'));
const KB = 1024;

const worktreeIn = (root: string, repo: string, name: string, bytes: number): string => {
  const dir = join(worktreeRoot(repo, root), name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'blob.bin'), Buffer.alloc(bytes));
  return dir;
};

describe('holdingsOf', () => {
  it('names briefy’s own directory for the repo, counts its checkouts and adds up what they cost', async () => {
    const root = home();
    worktreeIn(root, '/Users/dev/code/p-map', 'task-1', KB);
    worktreeIn(root, '/Users/dev/code/p-map', 'task-2', KB);
    const held = await holdingsOf('/Users/dev/code/p-map', root);
    expect(held.dir).toBe(worktreeRoot('/Users/dev/code/p-map', root));
    expect([held.worktrees, held.bytes]).toEqual([2, 2 * KB]);
  });

  // Two repos of the same name are two directories under one home: pricing one must never price the other.
  it('prices one repo’s directory and not its namesake’s', async () => {
    const root = home();
    worktreeIn(root, '/Users/dev/a/f2', 'task-1', KB);
    worktreeIn(root, '/Users/dev/b/f2', 'task-1', KB * 2);
    expect((await holdingsOf('/Users/dev/a/f2', root)).bytes).toBe(KB);
  });

  it('answers nothing rather than failing for a repo briefy has never run a task in', async () => {
    const held = await holdingsOf('/Users/dev/code/never', home());
    expect([held.worktrees, held.bytes]).toEqual([0, 0]);
  });

  // A worktree links the repo's installed dependencies in (`deps.ts`). Following that link would price the
  // developer's whole project on a card that is about briefy's own footprint.
  it('counts a link as a link and never follows it out of the home', async () => {
    const root = home();
    const dir = worktreeIn(root, '/Users/dev/code/linked', 'task-1', KB);
    const elsewhere = home();
    writeFileSync(join(elsewhere, 'huge.bin'), Buffer.alloc(KB * 64));
    symlinkSync(elsewhere, join(dir, 'node_modules'));
    expect((await holdingsOf('/Users/dev/code/linked', root)).bytes).toBe(KB);
  });
});

describe('releaseHoldings', () => {
  it('removes briefy’s directory for that repo and leaves every other one where it is', async () => {
    const root = home();
    worktreeIn(root, '/Users/dev/code/going', 'task-1', KB);
    const staying = worktreeIn(root, '/Users/dev/code/staying', 'task-1', KB);
    const given = await releaseHoldings(await holdingsOf('/Users/dev/code/going', root), toLog);
    expect(given.ok).toBe(true);
    expect(existsSync(worktreeRoot('/Users/dev/code/going', root))).toBe(false);
    expect(readdirSync(staying)).toEqual(['blob.bin']);
  });

  it('is content with a repo that had nothing to give back', async () => {
    expect((await releaseHoldings(await holdingsOf('/Users/dev/code/never', home()), toLog)).ok).toBe(true);
  });
});

/** A checkout under the root the way `git worktree add` leaves one: a `.git` *file* naming its gitdir. */
const checkoutIn = (root: string, repo: string, name: string, gitdir: string): string => {
  const dir = worktreeIn(root, repo, name, KB);
  writeFileSync(join(dir, '.git'), `gitdir: ${gitdir}\n`);
  return dir;
};

describe('sweepDangling', () => {
  const REPO = '/Users/dev/code/f_0';

  // A bare set-aside leaves a folder's checkouts in place (renew.ts); the attach that finds a repo at the path
  // again takes away the ones that repo does not know, nested or not, and nothing that is still somebody's.
  it('removes the checkouts whose gitdir is gone, keeps the ones whose gitdir is there, and the directories left empty go too', async () => {
    const root = home();
    const live = join(home(), 'worktrees', 'kept');
    mkdirSync(live, { recursive: true });
    const kept = checkoutIn(root, REPO, 'feat/kept', live);
    const gone = checkoutIn(root, REPO, 'feat/gone', join(root, 'no', 'such', 'gitdir'));
    const nested = checkoutIn(root, REPO, 'feat/goal/task', join(root, 'no', 'such', 'gitdir'));
    expect(await sweepDangling(REPO, [], root)).toBe(2);
    expect([existsSync(kept), existsSync(gone), existsSync(nested), existsSync(join(worktreeRoot(REPO, root), 'feat', 'goal'))]).toEqual([true, false, false, false]);
  });

  // Its git is gone, so what it ignores is read off its own `.gitignore`: a film a task made there outlives it.
  it('keeps aside what the checkout’s own ignore files ignore before it goes', async () => {
    const root = home();
    const gone = checkoutIn(root, REPO, 'feat/swept-film', join(root, 'no', 'such', 'gitdir'));
    writeFileSync(join(gone, '.gitignore'), 'out/\n');
    mkdirSync(join(gone, 'out'));
    writeFileSync(join(gone, 'out', 'demo.mp4'), Buffer.alloc(KB));
    expect(await sweepDangling(REPO, [], root)).toBe(1);
    const kept = readdirSync(paths.setAside).filter((f) => f.startsWith('swept-film-')).map((f) => join(paths.setAside, f));
    expect([existsSync(gone), kept.flatMap((f) => readdirSync(join(f, 'out')))]).toEqual([false, ['demo.mp4']]);
  });

  it('takes the root itself away once nothing in it is anybody’s, and is content with a repo that has none', async () => {
    const root = home();
    checkoutIn(root, REPO, 'feat/gone', join(root, 'no', 'such', 'gitdir'));
    expect(await sweepDangling(REPO, [], root)).toBe(1);
    expect(existsSync(worktreeRoot(REPO, root))).toBe(false);
    expect(await sweepDangling('/Users/dev/code/never', [], root)).toBe(0);
  });

  // A checkout with a `.git` directory is a clone, not a linked worktree, and is nobody's to judge here.
  it('never looks into a directory whose .git is a directory of its own', async () => {
    const root = home();
    const clone = worktreeIn(root, REPO, 'clone', KB);
    mkdirSync(join(clone, '.git'));
    expect(await sweepDangling(REPO, [], root)).toBe(0);
    expect(existsSync(join(clone, 'blob.bin'))).toBe(true);
  });
});

// 2026-10-23: every project attach read the checkouts rows still hold off the whole board, each row copied whole — and a
// kept row reads a long field back from the store when asked (`task-state.ts`), so the copy read every brief and report
// of 1,533 rows: 313 ms on the daemon's loop. Titles must not bring back that whole-row copy.
describe('heldCheckouts', () => {
  it.each([
    { name: 'Keep local edits', brief: 'a long brief\n'.repeat(50), label: 'Keep local edits' },
    { name: '', brief: 'Recover the draft. More detail.', label: 'Recover the draft' },
    { name: '', brief: '', label: 'planned work' },
  ])('titles held rows as "$label" without loading unrelated briefs or reports', ({ name, brief, label }) => {
    const store = freshStore();
    const ids = [brief, 'another\n'.repeat(50)].map((line) => store.addTask(line, 'implement'));
    const [first = '', second = ''] = ids.map((id) => (id.ok ? id.value : ''));
    expect(store.updateTask(first, { name, worktree: '/w/1', branch: 'briefy/1' }).ok).toBe(true);
    expect(store.updateTask(second, { worktree: '' }).ok).toBe(true);
    for (const line of ['Restore the board. More detail.', '']) {
      const goal = store.addGoal(line);
      if (!goal.ok) throw goal.error;
      expect(store.updateGoal(goal.value, { worktree: `/w/${goal.value}`, branch: null }).ok).toBe(true);
    }
    const noCheckout = store.addGoal('Not checked out');
    if (!noCheckout.ok) throw noCheckout.error;
    const asked = new Set<string>();
    const unrelated = new Set<string>();
    const counted = (row: TaskRow): TaskRow => new Proxy(row, { get: (kept, field): unknown => { asked.add(String(field)); if (kept.id === second) unrelated.add(String(field)); const value: unknown = Reflect.get(kept, field); return value; }, ownKeys: (kept) => { asked.add('every field'); return Reflect.ownKeys(kept); } });
    const tasks = (): ReturnType<Store['tasks']> => { const all = store.tasks(); return all.ok ? { ok: true, value: all.value.map(counted) } : all; };
    expect(heldCheckouts({ tasks, goals: () => store.goals() })).toEqual([
      { label, path: '/w/1', branch: 'briefy/1' },
      { label: 'Restore the board', path: '/w/g1', branch: '' },
      { label: 'planned work', path: '/w/g2', branch: '' },
    ]);
    expect([...unrelated].sort()).toEqual(['goalId', 'id', 'worktree']);
    expect(asked.has('every field')).toBe(false);
    expect(asked.has('report')).toBe(false);
    if (name !== '') expect(asked.has('brief')).toBe(false);
  });
});
