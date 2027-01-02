// A room's branch and folder (task row 92), on the harness: a real pool, a real checkout, the stand-in CLI. A room opens in
// the folder of its number on the branch of its number; your first ask names the branch where it stands, its turns and
// its follow with it; one that ends with nothing of its own gives its checkout and branch back — at its close, or at the
// next boot for one ended before.
import { describe, expect } from 'vitest';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { attempt } from '../core/result.js';
import { untitled } from '../core/task-name.js';
import { commitFiles, gitSync, until } from '../workers/fixture.js';
import { BRANCH_FILE } from '../workers/rules-files.js';
import { diffOf } from './branch-diff.js';
import { BACK } from './room-done.js';
import { handingOver, oneRoom, opened, outOfQuota, roomsOn, toldIn, typed, WAIT_MS, wentOn, type Held } from './rooms-fixture.js';
import { needs, onHost } from '../workers/jail-fixture.js';
import { pushWay } from '../tools/push-ask.js';
import { lockedBranch } from '../workers/head-fixture.js';

/** Whether the repo has this branch. */
const has = (h: Held, branch: string): boolean => attempt(() => gitSync(h.repo, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).ok;

/** The room's turn refs, as `<branch>/<n>/<kind>`. */
const turnRefs = (h: Held): readonly string[] =>
  gitSync(h.repo, ['for-each-ref', '--format=%(refname)', 'refs/briefy/room/'])
    .split('\n')
    .filter((r) => r !== '')
    .map((r) => r.slice('refs/briefy/room/'.length));

/** A room asked `prompt`, its turn over. */
const asked = async (h: Held, id: string, prompt: string): Promise<void> => {
  typed(h, id, `${prompt}\r`);
  expect(await until(() => h.rooms.said(id)?.claimed === `did: ${prompt}`, WAIT_MS)).toBe(true);
};

/** A commit made in the room's checkout, as its CLI makes one: on its detached HEAD. */
const committed = (h: Held, id: string, file: string): string => {
  const at = h.row(id).worktree ?? '';
  writeFileSync(join(at, file), 'work\n');
  gitSync(at, ['add', file]);
  gitSync(at, ['commit', '-q', '-m', `add ${file}`]);
  return gitSync(at, ['rev-parse', 'HEAD']);
};

describe('a room’s branch (task row 92)', () => {
  onHost('opens in the folder of its number on the branch of its number; your first ask names the branch where it stands', async () => {
    const h = await roomsOn(BACK);
    const id = await opened(h);
    const folder = h.row(id).worktree ?? '';
    expect([h.row(id).branch, basename(folder)]).toEqual([`feat/${id}`, id]);
    await asked(h, id, 'hello');
    expect(h.row(id).branch).toBe(`feat/${id}`);
    // Where it lands is kept as it opens, written where its CLI reads it, and told to the CLI with its first prompt.
    expect([h.row(id).landsOn, readFileSync(join(folder, BRANCH_FILE), 'utf8').split('\n').slice(0, 2)]).toEqual(['main', [`branch: feat/${id}`, 'lands on: main (when the developer merges it)']]);
    expect(toldIn(h.dir, h.row(id).room)).toContain(`on the branch \`feat/${id}\`, and it lands on \`main\``);
    await asked(h, id, 'check the profile');
    expect(await until(() => h.row(id).branch === 'feat/check-profile', WAIT_MS)).toBe(true);
    // Named by your ask — and its CLI told the new name with that very prompt, before its turn.
    expect(readFileSync(join(folder, BRANCH_FILE), 'utf8')).toContain('branch: feat/check-profile\n');
    expect(toldIn(h.dir, h.row(id).room).trim().split('\n')).toHaveLength(2);
    expect(toldIn(h.dir, h.row(id).room)).toContain('on the branch `feat/check-profile`');
    // The checkout never moved: its CLI, its folder and its session stay where they were.
    expect(h.row(id).worktree).toBe(folder);
    expect([has(h, `feat/${id}`), has(h, 'feat/check-profile')]).toEqual([false, true]);
    // Its turns moved with it — the greeting's and the ask's — and none is left under its number.
    expect(await until(() => turnRefs(h).includes('feat/check-profile/2/after'), WAIT_MS)).toBe(true);
    expect(turnRefs(h).filter((r) => !r.startsWith('feat/check-profile/'))).toEqual([]);
    expect(turnRefs(h)).toEqual(expect.arrayContaining(['feat/check-profile/1/before', 'feat/check-profile/1/after', 'feat/check-profile/2/before']));
    // Its branch follows its commits under the new name, and the old name never comes back.
    const sha = committed(h, id, 'profile.txt');
    expect(await until(() => gitSync(h.repo, ['rev-parse', 'feat/check-profile']) === sha, WAIT_MS)).toBe(true);
    expect(has(h, `feat/${id}`)).toBe(false);
    await h.close();
  });

  onHost('takes the next free name where the work’s is taken, and keeps a name it already has', async () => {
    const h = await roomsOn(BACK);
    gitSync(h.repo, ['branch', 'feat/check-profile']);
    const id = await opened(h);
    await asked(h, id, 'check the profile');
    expect(await until(() => h.row(id).branch === 'feat/check-profile-2', WAIT_MS)).toBe(true);
    await asked(h, id, 'and the settings page');
    expect([h.row(id).brief, h.row(id).branch]).toEqual(['check the profile', 'feat/check-profile-2']);
    await h.close();
  });

  onHost('gives its checkout and branch back when it ends having changed nothing, and keeps them when it did', async () => {
    const h = await roomsOn(BACK);
    const [empty, worked] = [await opened(h), await opened(h)];
    const [emptyAt, emptyBranch] = [h.row(empty).worktree ?? '', h.row(empty).branch ?? ''];
    const sha = committed(h, worked, 'work.txt');
    const closed = await h.rooms.close(empty, 'done with it', 'user');
    expect(closed.ok ? closed.value : closed.error).toBe(`agent #${empty} is closed — it changed nothing, so its checkout and branch are gone`);
    expect([existsSync(emptyAt), has(h, emptyBranch), h.row(empty).branch, h.row(empty).worktree]).toEqual([false, false, '', '']);
    const kept = await h.rooms.close(worked, 'done with it', 'user');
    expect(kept.ok ? kept.value : kept.error).toBe(`agent #${worked} is closed — its checkout and branch stay`);
    expect(gitSync(h.repo, ['rev-parse', h.row(worked).branch ?? ''])).toBe(sha);
    expect(existsSync(h.row(worked).worktree ?? '')).toBe(true);
    await h.close();
  });

  onHost('keeps the checkout and branch of a room whose turn /undo took back, with the snapshot it promised to keep', async () => {
    const { h, id, at } = await oneRoom(BACK);
    const branch = h.row(id).branch ?? '', head = gitSync(at, ['rev-parse', 'HEAD']);
    for (const kind of ['before', 'undone']) gitSync(h.repo, ['update-ref', `refs/briefy/room/${branch}/1/${kind}`, head]);
    const closed = await h.rooms.close(id, 'done with it', 'user');
    expect(closed.ok ? closed.value : closed.error).toBe(`agent #${id} is closed — its checkout and branch stay`);
    expect([existsSync(at), has(h, branch), turnRefs(h)]).toEqual([true, true, expect.arrayContaining([`${branch}/1/undone`])]);
    await h.close();
  });

  onHost('keeps a checkout holding uncommitted work, and gives it back at the next boot once nothing is left in it', async () => {
    const { h, id, at } = await oneRoom(BACK);
    writeFileSync(join(at, 'draft.txt'), 'not yet\n');
    const closed = await h.rooms.close(id, 'done with it', 'user');
    expect(closed.ok ? closed.value : closed.error).toContain('its checkout and branch stay');
    expect(existsSync(join(at, 'draft.txt'))).toBe(true);
    rmSync(join(at, 'draft.txt'));
    await h.again().revive();
    expect([existsSync(at), has(h, `feat/${id}`), h.row(id).branch]).toEqual([false, false, '']);
    await h.close();
  });

  // Task row 113: a switch carries the same agent on, so it keeps its own title and branch — and the hand-over, its next
  // prompt, never names one that had none.
  onHost('stays on its work while the checkout is on another branch: the row says so, /done checks nothing, and the diff is the branch’s', async () => {
    const h = await roomsOn(BACK), id = await opened(h), at = h.row(id).worktree ?? '', branch = h.row(id).branch ?? '';
    gitSync(h.repo, ['branch', 'elsewhere', gitSync(h.repo, ['commit-tree', '-m', 'other work', 'HEAD^{tree}'])]);
    const work = committed(h, id, 'work.txt');
    gitSync(at, ['switch', '-q', 'elsewhere']);
    const other = committed(h, id, 'other.txt');
    expect(await until(() => h.row(id).lastAction.includes(`on elsewhere: this task’s branch ${branch} stays`), WAIT_MS)).toBe(true);
    const done = await h.rooms.done(id), diff = await diffOf(h.store, h.repo, id, 'shown');
    expect([done.ok, done.ok ? '' : done.error.startsWith('nothing checked: the agent is on elsewhere:')]).toEqual([false, true]);
    expect([diff.ok && diff.value.includes('work.txt'), diff.ok && diff.value.includes('other.txt')]).toEqual([true, false]);
    expect([branch, 'elsewhere'].map((name) => gitSync(h.repo, ['rev-parse', name]))).toEqual([work, other]);
    await h.close();
  });

  onHost('checks nothing, and keeps its checkout and branch at close, where the branch cannot take the room’s commit', async () => {
    const h = await roomsOn(BACK), id = await opened(h), at = h.row(id).worktree ?? '', branch = h.row(id).branch ?? '';
    const lock = lockedBranch(at, branch), sha = committed(h, id, 'work.txt');
    const done = await h.rooms.done(id);
    expect(done.ok ? '' : done.error).toContain(`nothing checked: ${branch} did not take the checkout's last commit (`);
    const closed = await h.rooms.close(id, 'done with it', 'user');
    expect(closed.ok ? closed.value : closed.error).toBe(`agent #${id} is closed — its checkout and branch stay`);
    rmSync(lock);
    expect([existsSync(at), has(h, branch), gitSync(at, ['rev-parse', 'HEAD'])]).toEqual([true, true, sha]);
    await h.close();
  });

  onHost('gives an empty room’s branch back at its close though its checkout is gone from disk: the branch is all there is', async () => {
    const h = await roomsOn(BACK), id = await opened(h), at = h.row(id).worktree ?? '', branch = h.row(id).branch ?? '';
    rmSync(at, { recursive: true, force: true });
    const closed = await h.rooms.close(id, 'done with it', 'user');
    expect(closed.ok ? closed.value : closed.error).toBe(`agent #${id} is closed — it changed nothing, so its checkout and branch are gone`);
    expect([has(h, branch), h.row(id).branch, h.row(id).worktree]).toEqual([false, '', '']);
    await h.close();
  });

  onHost('closes an empty room whose branch git would not delete, and says that branch stays', async () => {
    const h = await roomsOn(BACK), id = await opened(h), at = h.row(id).worktree ?? '', branch = h.row(id).branch ?? '';
    // Git deletes a branch, loose or packed, only under the repo's packed-refs lock, while moving or making a ref does not
    // take it. Asked of the repo: a room's checkout names that lock in its own git folder, which goes with it.
    const lock = resolve(h.repo, gitSync(h.repo, ['rev-parse', '--git-path', 'packed-refs.lock']));
    writeFileSync(lock, '');
    const closed = await h.rooms.close(id, 'done with it', 'user');
    rmSync(lock);
    expect(closed.ok ? closed.value : closed.error).toContain(`agent #${id} is closed — it changed nothing, so its checkout is gone; its branch ${branch} stays, as git did not delete it (`);
    expect([existsSync(at), has(h, branch), h.row(id).branch]).toEqual([false, true, branch]);
    await h.close();
  });

  onHost('is not done where a commit hook takes its checkout to other work', async (ctx) => {
    // Briefy’s own commit runs no hook of a hooks folder.
    needs(ctx, { 'a git that runs hooks set in config': (await pushWay('git', process.env, ['config'])).ok });
    const h = await roomsOn(BACK), id = await opened(h), at = h.row(id).worktree ?? '';
    gitSync(h.repo, ['switch', '-qc', 'elsewhere']);
    await commitFiles(h.repo, { 'other.txt': 'other\n' }, 'other work');
    gitSync(h.repo, ['switch', '-q', 'main']);
    committed(h, id, 'mine.txt');
    writeFileSync(join(at, 'left.txt'), 'left\n');
    for (const [key, value] of [['event', 'post-commit'], ['command', 'git switch -q elsewhere']] as const) gitSync(h.repo, ['config', `hook.moves.${key}`, value]);
    const done = await h.rooms.done(id);
    expect(gitSync(at, ['branch', '--show-current'])).toBe('elsewhere');
    expect(done.ok ? '' : done.error).toContain('✗ committed — what is checked is not what lands: the checkout is on elsewhere:');
    await h.close();
  });

  onHost('is never titled by a hand-over: a switch keeps the agent’s own title and branch, or leaves it waiting for yours', async () => {
    const h = await handingOver();
    const switched = async (id: string): Promise<void> => {
      expect(await outOfQuota(h, id)).toBe(true);
      // Its next turn is Briefy's word to go on (task row 122), and over.
      expect(await wentOn(h, id)).toBe(true);
    };
    const [named, unnamed] = [await opened(h), await opened(h)];
    await asked(h, named, 'check the profile');
    expect(await until(() => h.row(named).branch === 'feat/check-profile', WAIT_MS)).toBe(true);
    await switched(named);
    expect([h.row(named).brief, h.row(named).branch]).toEqual(['check the profile', 'feat/check-profile']);
    await switched(unnamed);
    expect([untitled(h.row(unnamed).brief), h.row(unnamed).branch]).toEqual([true, `feat/${unnamed}`]);
    await h.close();
  });
});
