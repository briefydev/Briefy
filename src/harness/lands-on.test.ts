import { fakeDone } from './completion-fixture.js';
// **Where work lands, said one way everywhere** (task row 123): kept when the work opens — this repo's rule, else the branch
// your checkout is on — never moved by your checkout after that, changed only by you, and the merge, the undo and the CLI
// all read the one value.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { daemonGit } from '../workers/daemon-git.js';
import { readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBus, type Stamped } from '../core/events.js';
import { BRANCH_FILE } from '../workers/rules-files.js';
import { tempDir, tempRepo } from '../workers/fixture.js';
import { holdSettings } from '../core/setting.js';
import { intoSaid, landingNow, landingOf, landOn, movedSince, sayLanding, sayPublished, toldOf } from './lands-on.js';
import { taskIn } from '../memory/store.js';
import { mergeTask, revertMerge } from './results.js';
import { whileMerging } from './landed.js';
import { board, git as sh, readyTask, type Ready } from './task-fixture.js';

vi.mock('../workers/daemon-git.js', { spy: true });

/** Every `task.landing` said on the bus, as a client hears it. */
const heard = (): { readonly bus: ReturnType<typeof createBus>; readonly said: Extract<Stamped, { type: 'task.landing' }>[] } => {
  const bus = createBus();
  const said: Extract<Stamped, { type: 'task.landing' }>[] = [];
  bus.subscribe((e) => {
    if (e.type === 'task.landing') said.push(e);
  });
  return { bus, said };
};

type Room = Ready & ReturnType<typeof heard> & { readonly d: Parameters<typeof landOn>[0] };

/** A ready task opened as a room would be: its session on the row, its landing said once from `main`. */
const aRoom = async (): Promise<Room> => {
  const r = await readyTask({ before: (repo) => sh(repo, ['branch', 'dev']) });
  r.store.updateTask(r.id, { room: 'a-session' });
  const h = heard();
  const d = { store: r.store, bus: h.bus, repo: r.repo };
  await sayLanding(d, r.id, { path: r.path, branch: board(r.store, r.id)?.branch ?? '' });
  return { ...r, ...h, d };
};

/** What `/merge` says with your checkout switched to `from` first. */
const mergedFrom = async (r: Ready, from: string): Promise<string> => {
  sh(r.repo, ['checkout', '-q', from]);
  const said = await mergeTask({ bus: createBus(), store: r.store }, r.repo, r.id);
  return said.ok ? said.value : said.error;
};

describe('where new work lands (task row 123)', () => {
  it('is your checkout’s branch, your target branch for this repo — never another project’s — and none on a detached checkout', async () => {
    const [here, there, detached] = await Promise.all([readyTask({ before: (repo) => sh(repo, ['branch', 'dev']) }), tempRepo(), tempRepo()]);
    onTestFinished(() => { holdSettings({}); });
    const setFor = async (where: string): Promise<string> => {
      holdSettings({ [where]: { into: 'dev' } });
      return landingNow(here.repo);
    };
    expect([await landingNow(here.repo), await setFor(there), await setFor(here.repo)]).toEqual(['main', 'main', 'dev']);
    sh(detached, ['commit', '-q', '--allow-empty', '-m', 'first']);
    sh(detached, ['checkout', '-q', '--detach']);
    expect(await landingNow(detached)).toBe('');
  });

  it('is kept the first time it is said: your checkout moving later changes nothing, and every client hears it', async () => {
    const r = await aRoom();
    sh(r.repo, ['checkout', '-q', 'dev']);
    await sayLanding(r.d, r.id, { path: r.path, branch: 'feat/renamed' });
    expect(board(r.store, r.id)?.landsOn).toBe('main');
    expect(r.said.map((e) => [e.branch, e.landsOn])).toEqual([[`feat/task-${r.id}`, 'main'], ['feat/renamed', 'main']]);
  });

  // The 17-job matrix, 2026-11-30: the offer promised a pull request to a project whose origin was a folder.
  it('says what a pull request does from here: none without origin, a push to a folder or another host, a PR on GitHub', async () => {
    const r = await aRoom();
    const said = async (origin: string): Promise<string | undefined> => {
      if (origin !== '') sh(r.repo, ['remote', sh(r.repo, ['remote']).includes('origin') ? 'set-url' : 'add', 'origin', origin]);
      await sayLanding(r.d, r.id, { path: r.path, branch: 'feat/x' });
      return r.said.at(-1)?.publishes;
    };
    expect([await said(''), await said('/tmp/elsewhere.git'), await said('git@gitlab.com:o/r.git'), await said('gitlab.com:o/r.git'), await said('https://github.com/o/r.git')]).toEqual([undefined, 'push', 'push', 'push', 'pr']);
    expect(r.said).toHaveLength(6);
  });

  it('says, as work finishes where origin is no GitHub, which branch on origin holds its head, whatever its words', async () => {
    const r = await aRoom();
    const bare = await tempDir();
    sh(bare, ['init', '-q', '--bare']);
    sh(r.repo, ['remote', 'add', 'origin', bare]);
    const head = sh(r.path, ['rev-parse', 'HEAD']).trim();
    const said = async (): Promise<Pick<Extract<Stamped, { type: 'task.landing' }>, 'pushed' | 'published'> | undefined> => {
      const before = r.said.length;
      await sayPublished(r.d, r.id, { head });
      const e = r.said.length === before ? undefined : r.said.at(-1);
      return e === undefined ? undefined : { pushed: e.pushed, published: e.published };
    };
    expect(await said()).toBeUndefined();
    sh(r.path, ['push', '-q', 'origin', 'HEAD:refs/heads/json-flag']);
    expect(await said()).toEqual({ pushed: 'json-flag', published: undefined });
    sh(r.repo, ['remote', 'set-url', 'origin', 'https://github.com/o/r.git']);
    expect(await said()).toBeUndefined();
  });

  it('is written where a room’s CLI reads it, kept out of git, and never through a link the worker planted', async () => {
    const r = await aRoom();
    expect(readFileSync(join(r.path, BRANCH_FILE), 'utf8')).toMatch(new RegExp(`^branch: feat/task-${r.id}\nlands on: main \\(when the developer merges it\\)\n`, 'u'));
    expect(sh(r.path, ['status', '--porcelain'])).toBe('');
    const target = join(r.repo, 'yours.txt');
    writeFileSync(target, 'yours\n');
    rmSync(join(r.path, BRANCH_FILE));
    symlinkSync(target, join(r.path, BRANCH_FILE));
    expect((await landOn(r.d, r.id, 'dev')).ok).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('yours\n');
  });

  it('is said for no goal’s task and no review: they land with their goal, or nowhere', async () => {
    const r = await readyTask();
    const h = heard();
    r.store.updateTask(r.id, { goalId: 'g1' });
    await sayLanding({ store: r.store, bus: h.bus, repo: r.repo }, r.id, { path: r.path, branch: 'feat/x' });
    expect([board(r.store, r.id)?.landsOn, h.said]).toEqual([null, []]);
  });
});

describe('you land it elsewhere (`/into`)', () => {
  it('takes a branch this repo has, says the old one, and tells the room’s CLI where it reads it', async () => {
    const r = await aRoom();
    const { d } = r;
    r.store.updateTask(r.id, { name: 'Keep the landing stable' });
    expect(await intoSaid(d, [`#${r.id}`])).toEqual({ ok: true, value: `Keep the landing stable lands on main · /into ${r.id} <branch> lands it elsewhere` });
    expect(await intoSaid(d, [r.id, ' dev '])).toEqual({ ok: true, value: 'Keep the landing stable lands on dev now — it was main' });
    expect([board(r.store, r.id)?.landsOn, r.said.at(-1)?.landsOn]).toEqual(['dev', 'dev']);
    expect(readFileSync(join(r.path, BRANCH_FILE), 'utf8')).toContain('lands on: dev');
  });

  it('refuses what cannot be landed on, with the way there', async () => {
    const r = await aRoom();
    const { d } = r;
    expect(await landOn(d, r.id, 'staging')).toEqual({ ok: false, error: `this repo has no branch staging — \`git branch staging\` makes it, then /into ${r.id} staging` });
    expect(await landOn(d, r.id, `feat/task-${r.id}`)).toEqual({ ok: false, error: `feat/task-${r.id} is its own branch — name the branch add a file should land on` });
    expect(await landOn(d, r.id, ' ')).toEqual({ ok: false, error: `name the branch add a file should land on — /into ${r.id} <branch>` });
    expect(await landOn(d, '99', 'dev')).toEqual({ ok: false, error: 'no planned work found for /into 99' });
    expect(await intoSaid(d, ['99'])).toEqual({ ok: false, error: 'no planned work found for /into 99' });
    r.store.updateTask(r.id, { mode: 'review', name: 'Check the landing' });
    expect(await landOn(d, r.id, 'dev')).toEqual({ ok: false, error: 'Check the landing is a review — it lands nothing' });
    r.store.updateTask(r.id, { mode: 'implement', state: 'merged' });
    expect(await landOn(d, r.id, 'dev')).toEqual({ ok: false, error: 'Check the landing landed on main already — undo that merge first to land it elsewhere' });
    r.store.addGoal('Ship stable landings. Keep the command usable.');
    expect(fakeDone(r.store, r.id, { goalId: 'g1', name: 'Keep the landing stable' }).ok).toBe(true);
    expect(await landOn(d, r.id, 'dev')).toEqual({ ok: false, error: 'Keep the landing stable lands with Ship stable landings — /merge g1 lands them together' });
    r.store.updateTask(r.id, { goalId: 'g99' });
    expect(await landOn(d, r.id, 'dev')).toEqual({ ok: false, error: 'Keep the landing stable lands with Keep the landing stable — /merge g99 lands them together' });
    r.store.updateTask(r.id, { brief: '', name: '' });
    expect(await landOn(d, r.id, 'dev')).toEqual({ ok: false, error: 'planned work lands with planned work — /merge g99 lands them together' });
    expect([board(r.store, r.id)?.landsOn, r.said.map((e) => e.landsOn)]).toEqual(['main', ['main']]);
  });

  it('says what else lands with it where the new branch lacks commits the work was cut on', async () => {
    // `bare` stands a commit behind where the work was cut: that commit lands with the work, and the reply says so.
    const r = await readyTask({
      before: (repo) => {
        sh(repo, ['branch', 'bare']);
        sh(repo, ['commit', '-q', '--allow-empty', '-m', 'only on main']);
        sh(repo, ['branch', 'level']);
      },
    });
    const d = { store: r.store, bus: createBus(), repo: r.repo };
    expect(await landOn(d, r.id, 'level')).toEqual({ ok: true, value: 'add a file lands on level now' });
    expect(await landOn(d, r.id, 'bare')).toEqual({ ok: true, value: 'add a file lands on bare now — it was level · it was cut where bare has not been: 1 commit bare lacks will land with it' });
    r.store.updateTask(r.id, { brief: '', name: '', landsOn: '' });
    expect(await intoSaid(d, [r.id])).toEqual({ ok: true, value: `planned work lands on no branch yet · /into ${r.id} <branch> lands it elsewhere` });
    expect(await landOn(d, r.id, 'level')).toEqual({ ok: true, value: 'planned work lands on level now — it was none' });
  });

  it('says at a resume what the branch it lands on has and its own lacks, and nothing where it lacks none', async () => {
    const r = await readyTask(), row = (): ReturnType<typeof taskIn> => taskIn(r.store, r.id), resumed = { from: 'checkpoint' } as const;
    r.store.updateTask(r.id, { landsOn: 'main' });
    expect(await movedSince(r.repo, row(), resumed)).toBe('');
    // Its two commits landed whole by a merge: only the merge commit is missing from the branch, never its own work.
    sh(r.repo, ['merge', '-q', '--no-ff', '-m', 'landed', board(r.store, r.id)?.branch ?? '']);
    expect(await movedSince(r.repo, row(), resumed)).toBe(` · main has 1 commit this branch does not; it goes on without them, and /merge ${r.id} joins the two`);
    const asked = vi.mocked(daemonGit).mock.calls.length;
    expect([await movedSince(r.repo, row(), { from: 'checkpoint', by: 'briefy' }), await movedSince(r.repo, row(), { from: 'elsewhere' })]).toEqual(['', '']);
    expect(vi.mocked(daemonGit).mock.calls.length).toBe(asked);
    r.store.updateTask(r.id, { landsOn: 'gone' });
    expect(await movedSince(r.repo, row(), resumed)).toBe('');
  });
});

describe('the merge, the undo and the CLI read the one landing', () => {
  it('lands on the branch kept with the work, whatever your checkout stands on now — and your checkout is never touched', async () => {
    const r = await aRoom();
    expect(await mergedFrom(r, 'dev')).toMatch(new RegExp(`^merged task #${r.id} \\(feat/task-${r.id}\\) into main`, 'u'));
    expect([sh(r.repo, ['show', 'main:WORK.md']), sh(r.repo, ['symbolic-ref', '--short', 'HEAD']).trim(), sh(r.repo, ['status', '--porcelain'])]).toEqual(['the worker wrote this\n', 'dev', '']);
    // Undone where it landed, never on the branch you stand on.
    expect(await revertMerge({ store: r.store, bus: createBus() }, r.repo, r.id)).toEqual({ ok: false, error: `task #${r.id} landed on main, and your checkout is on dev — \`git switch main\`, then undo it again` });
    sh(r.repo, ['checkout', '-q', 'main']);
    // Not while its merge is still finishing — its final may still be copying (the review of round 2 of PR #513).
    expect(await whileMerging(r.id, () => revertMerge({ store: r.store, bus: createBus() }, r.repo, r.id))).toEqual({ ok: false, error: `task #${r.id}’s merge is still finishing — press ^Z again once its line is in` });
    expect((await revertMerge({ store: r.store, bus: createBus() }, r.repo, r.id)).ok).toBe(true);
  });

  it('says a landing branch this repo no longer has, with the way to name another', async () => {
    const r = await aRoom();
    await landOn(r.d, r.id, 'dev');
    sh(r.repo, ['branch', '-D', 'dev']);
    expect(await mergeTask({ bus: createBus(), store: r.store }, r.repo, r.id)).toEqual({ ok: false, error: `add a file lands on dev, and this repo has no branch dev — make it, or /into ${r.id} <branch> to land it elsewhere` });
    r.store.updateTask(r.id, { landsOn: '' });
    expect(await landingOf(r.d, { id: r.id, kind: 'task', landsOn: '' })).toEqual({ ok: false, error: `add a file lands on no branch — your checkout was on none — /into ${r.id} <branch> names one` });
    r.store.addGoal('Ship stable landings. Keep the command usable.');
    expect(await landingOf(r.d, { id: 'g1', kind: 'goal', landsOn: 'dev' })).toEqual({ ok: false, error: 'Ship stable landings lands on dev, and this repo has no branch dev — make it, or `git switch <branch>` to land it elsewhere' });
    expect(await landingOf(r.d, { id: 'g1', kind: 'goal', landsOn: '' })).toEqual({ ok: false, error: 'Ship stable landings lands on no branch — your checkout was on none — `git switch <branch>` names one' });
    expect(await landingOf(r.d, { id: 'g99', kind: 'goal', landsOn: '' })).toEqual({ ok: false, error: 'planned work lands on no branch — your checkout was on none — `git switch <branch>` names one' });
    expect(await landingOf(r.d, { id: 'g99', kind: 'goal', landsOn: 'dev' })).toEqual({ ok: false, error: 'planned work lands on dev, and this repo has no branch dev — make it, or `git switch <branch>` to land it elsewhere' });
  });

  it('lands a row filed before the landing was kept where work always landed: your checkout’s branch', async () => {
    expect(await mergedFrom(await readyTask({ before: (repo) => sh(repo, ['branch', 'dev']) }), 'dev')).toMatch(/into dev/u);
  });

  it('tells a room’s CLI where its work lands on its first prompt, and again only when that changed', async () => {
    const r = await aRoom();
    const h: { told?: string } = {};
    const first = toldOf(h, board(r.store, r.id));
    expect(first).toBe(`Briefy: your work in this checkout is on the branch \`feat/task-${r.id}\`, and it lands on \`main\` when the developer merges it. HEAD is detached on purpose and Briefy moves that branch to your commits: asked which branch you are on, name this one.`);
    expect(toldOf(h, board(r.store, r.id))).toBeUndefined();
    await landOn(r.d, r.id, 'dev');
    expect(toldOf(h, board(r.store, r.id))).toContain('it lands on `dev`');
  });
});
