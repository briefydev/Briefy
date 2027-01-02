// A goal's finished work landing on its branch (`landing.ts`), on a repo of its own: a conflict becomes one fix, and two
// fixes never run at once on the same files (g166, 2026-10-28: three fixes of soak.ts from one tip, and the first to land
// left the others conflicting for good).
import { describe, expect, it, vi } from 'vitest';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { afterRow, KILLED_BY_YOU } from '../core/words.js';
import { join } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import { goalIn, taskIn, taskRows, type GoalRow } from '../memory/store.js';
import { letGoIn } from '../memory/removed.js';
import { NO_RULES, commitAll, gitSync, tempDir, tempRepo } from '../workers/fixture.js';
import { createWorktree, type Worktree } from '../workers/worktree.js';
import { bootHarness, filedTask, freshStore, goalRunnerOn, keepingIn, markRemoved, recordedHarness, recording, type GoalSession } from './fixture.js';
import { isLanded, openGoal } from './integrate.js';
import { isFrom, readsResolution, type Origin } from '../memory/work-origin.js';
import { createLanding } from './landing.js';
import { pausedOutcome } from './legs.js';
import { worded } from './merge-way.js';
import { reviewable } from './review-session.js';
import { git } from './results.js';
import { landingTitleOf } from '../ui/work-title.js';
import { ownerPaused } from './park.js';
import { fakeDone, fakeGoalDone } from './completion-fixture.js';
import { recordExistingGoalParts } from './accepted-goal-fixture.js';

/** A branch cut from main whose `soak.ts` says `n`: it conflicts with every other such branch. */
const soakBranch = async (repo: string, branch: string, n: string): Promise<string> => {
  const made = await createWorktree(repo, branch, NO_RULES, { fresh: true });
  if (!made.ok) throw made.error;
  writeFileSync(join(made.value.path, 'soak.ts'), `export const soak = ${n};\n`);
  commitAll(made.value.path, `soak ${n}`);
  return made.value.branch;
};

/** A goal's branch cut from main, and three finished tasks whose branches each wrote `soak.ts` its own way. */
const threeOnOneFile = async (store = freshStore()): Promise<{ readonly repo: string; readonly store: ReturnType<typeof freshStore>; readonly goal: Awaited<ReturnType<typeof openGoal>> }> => {
  const repo = await tempRepo();
  writeFileSync(join(repo, 'soak.ts'), 'export const soak = 0;\n');
  commitAll(repo, 'soak');
  for (const n of ['1', '2', '3']) filedTask({ store }, `make soak ${n}`, { state: 'done', branch: await soakBranch(repo, `feat/soak-${n}`, n), goalId: 'g1' });
  return { repo, store, goal: await openGoal(repo, 'soak three ways', NO_RULES) };
};

/** Goal g1's landing on `store`'s rows: each fix it files is filed queued, and its id kept in `fixes`. */
/** `landsOn`: where the goal lands, as `goals.ts` says it (`lands-on.ts landingNow`); `alone`: nobody is asked there. */
const landingOf = (repo: string, store: ReturnType<typeof freshStore>, fixes: string[] = [], { landsOn, alone }: { readonly landsOn?: () => Promise<string>; readonly alone?: () => boolean } = {}): { readonly landing: ReturnType<typeof createLanding>; readonly seen: ReturnType<typeof recording>['seen'] } => {
  const { bus, seen } = recording();
  const fileTask = (goalId: string, brief: string, _mode: string, { of, files }: { readonly of: string; readonly files: readonly string[] }): Result<string, string> => {
    const id = filedTask({ store }, brief, { goalId, state: 'queued', dependsOn: JSON.stringify([of]) }, { kind: 'merge-fix', ref: of, facts: { files } });
    fixes.push(id);
    return ok(id);
  };
  return { seen, landing: createLanding({ ...(alone === undefined ? {} : { alone }), bus, rowsOf: () => taskRows(store).filter((r) => r.goalId === 'g1'), stateOf: (r) => r.state, letGo: (id) => letGoIn(store, id), fileTask, titleOf: (row) => landingTitleOf(row.id, store), credit: (message) => Promise.resolve({ message, omitted: '' }), worded: (message, at) => worded(git, repo, { message, ...at }), ...(landsOn === undefined ? {} : { landsOn }) }) };
};
/** Completed fixture work reopens before it can be parked or blocked, as the persisted lifecycle requires. */
const interrupt = (store: ReturnType<typeof freshStore>, id: string, state: string): void => {
  if (state === 'paused' || state === 'blocked') expect(store.updateTask(id, { state: 'queued' }).ok).toBe(true);
  expect(store.updateTask(id, { state }).ok).toBe(true);
};
/** The three tasks on one file, their goal opened, and its landing. */
const threeToLand = async (inStore?: ReturnType<typeof freshStore>): Promise<{ readonly repo: string; readonly store: ReturnType<typeof freshStore>; readonly goal: Worktree; readonly fixes: string[] } & ReturnType<typeof landingOf>> => {
  const { repo, store, goal } = await threeOnOneFile(inStore);
  if (!goal.ok) throw goal.error;
  const fixes: string[] = [];
  return { repo, store, goal: goal.value, fixes, ...landingOf(repo, store, fixes) };
};

const interruptedRows = (store: ReturnType<typeof freshStore>, state: string): void => {
  interrupt(store, '1', state);
  expect(store.updateTask('2', { state: 'queued' }).ok).toBe(true);
  expect(store.updateTask('2', { state: 'running' }).ok).toBe(true);
  expect(store.updateTask('3', { state: 'queued' }).ok).toBe(true);
  expect(fakeDone(store, '3', { mode: 'review' }).ok).toBe(true);
};

/** Goal g1 open in a repo, and a task of it in `state` whose branch holds two commits past the goal's tip. */
const twoCommits = async (state: 'done' | 'failed', origin?: Origin) => {
  const repo = await tempRepo(), store = freshStore();
  const goal = await openGoal(repo, 'migrate the server', NO_RULES);
  if (!goal.ok) throw goal.error;
  const at = join(await tempDir(), 'w');
  gitSync(repo, ['worktree', 'add', '-q', '-b', 'feat/migrate', at, goal.value.branch]);
  for (const [file, subject] of [['api.test.ts', 'pin the HTTP API'], ['api.ts', 'replace the router']] as const) {
    writeFileSync(join(at, file), `export const said = '${subject}';\n`);
    commitAll(at, subject);
  }
  const id = filedTask({ store }, 'Migrate the HTTP layer to Fastify. Keep the API.', { state, branch: 'feat/migrate', goalId: 'g1' }, origin);
  /** What the goal's branch was last landed with, once every finished task is on it. */
  const landed = async (): Promise<readonly string[]> => {
    await landingOf(repo, store).landing.land('g1', goal.value);
    return gitSync(repo, ['log', '-1', '--format=%B', goal.value.branch]).trim().split('\n\n');
  };
  return { repo, store, goal: goal.value, id, landed };
};

describe('a task of several commits landing on its goal’s branch', () => {
  it('is titled by the task, its commits listed under it', async () => {
    const t = await twoCommits('done');
    expect(await t.landed()).toEqual(['Merge: Migrate the HTTP layer to Fastify', '- pin the HTTP API\n- replace the router', `Briefy-Task: ${t.id}`]);
    t.store.close();
  });

  it('that Briefy filed for its own reason is titled by its first commit, never by that reason', async () => {
    const t = await twoCommits('done', { kind: 'goal-gap', ref: 'g1' });
    expect(await t.landed()).toEqual(['Merge: pin the HTTP API', `Briefy-Task: ${t.id}`]);
    t.store.close();
  });

  it('brought in by the fix of its conflict, which has no commit of its own: titled by the task it brings', async () => {
    const t = await twoCommits('failed'), at = join(await tempDir(), 'fix');
    gitSync(t.repo, ['worktree', 'add', '-q', '-b', 'fix/migrate', at, t.goal.branch]);
    gitSync(at, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', '-q', '--no-ff', '-m', 'Bring the work in', 'feat/migrate']);
    filedTask({ store: t.store }, 'Resolve the conflict', { state: 'done', branch: 'fix/migrate', goalId: 'g1' }, { kind: 'merge-fix', ref: t.id, facts: { files: ['api.ts'] } });
    expect((await t.landed()).slice(0, 2)).toEqual(['Merge: Migrate the HTTP layer to Fastify', '- pin the HTTP API\n- replace the router']);
    t.store.close();
  });
});

describe('interrupted work landing', () => {
  it.each(['failed', 'blocked', 'paused'])('leaves %s work unlanded, and running and review branches too', async (state) => {
    const { store, goal, landing, seen } = await threeToLand();
    interruptedRows(store, state);
    await landing.land('g1', goal);
    expect(await isLanded(goal, 'feat/soak-1')).toBe(false);
    expect(await isLanded(goal, 'feat/soak-2')).toBe(false);
    expect(await isLanded(goal, 'feat/soak-3')).toBe(false);
    expect(store.task('1')).toMatchObject({ ok: true, value: { state } });
    expect(seen.filter((e) => e.type === 'goal.landed')).toEqual([]);
    store.close();
  });
});

/** A held goal with interrupted commits and queued work that recovery must leave alone. */
const interruptedGoal = async (state: Exclude<GoalRow['state'], 'done'>) => {
  const h = bootHarness();
  const { repo, store, goal } = await threeToLand(h.store);
  const added = store.addGoal('preserve interrupted work');
  if (!added.ok) throw added.error;
  interruptedRows(store, 'paused');
  const queued = filedTask(h, 'wait for interrupted work', { goalId: added.value, dependsOn: '["1"]' });
  expect(store.updateGoal(added.value, { state, summary: ownerPaused(added.value), heldBy: 'user', branch: goal.branch, worktree: goal.path, base: goal.base, repo }).ok).toBe(true);
  return { ...goalRunnerOn({ ...h, repo }, { repo, plan: null, answer: null }), goal, queued };
};

const interruptedSnapshot = async (state: Parameters<typeof interruptedGoal>[0]) => {
  const work = await interruptedGoal(state);
  return { ...work, before: goalIn(work.h.store, 'g1') };
};

/** Nothing was started, and the part that waits on the interrupted work still waits. */
const leftWaiting = ({ h, started, queued }: Pick<Awaited<ReturnType<typeof interruptedGoal>>, 'h' | 'started' | 'queued'>): void => {
  expect(started).toEqual([]);
  expect(h.store.task(queued)).toMatchObject({ ok: true, value: { state: 'queued' } });
};

const unchangedInterrupted = (work: Pick<Awaited<ReturnType<typeof interruptedSnapshot>>, 'h' | 'started' | 'queued' | 'before'>): void => {
  expect(goalIn(work.h.store, 'g1')).toEqual(work.before);
  leftWaiting(work);
};

describe('goal publication after interruption', () => {
  // This table held a `done` goal too. No restart can meet one: work with a part paused, running or queued cannot be
  // settled done at all (`goal-parts-completion.ts`), and the fixture that claimed it had was refused. The rule is what
  // is held here now, on the same interrupted work.
  it('cannot be settled done while its interrupted and queued parts are unfinished, so no restart finds it done', async () => {
    const { h, goals, started, queued } = await interruptedGoal('running');
    try {
      await recordExistingGoalParts({ store: h.store, bus: h.bus }, 'g1');
      const settled = fakeGoalDone(h.store, 'g1', ownerPaused('g1'));
      expect(settled.ok).toBe(false);
      expect(settled.ok ? '' : settled.error.message).toContain('has no current completion evidence or explicit owner waiver');
      expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'running' });
      leftWaiting({ h, started, queued });
    } finally { goals.stop(); h.store.close(); }
  });

  it('ignores a review after shutdown before pending landing can publish', async () => {
    const { h, goal, goals, started, queued, before } = await interruptedSnapshot('running');
    try {
      goals.resume();
      goals.stop();
      expect(() => { goals.reviewed('1'); }).not.toThrow();
      await goals.whenIdle?.();
      expect(await isLanded(goal, 'feat/soak-1')).toBe(false);
      unchangedInterrupted({ h, started, queued, before });
      expect(h.seen.filter((event) => event.type === 'goal.landed')).toEqual([]);
    } finally { goals.stop(); h.store.close(); }
  });

});

describe('a task resumed after its conflict’s fix landed', () => {
  // #2859 (g217, 2026-10-29): its next commits sat on its branch all day — the fix "owned" it — counted integrated through
  // that fix and never tried, and the goal checked old code five times.
  it('lands its new commits, and is not integrated until they are in', async () => {
    const { repo, store, goal, fixes, landing } = await threeToLand();
    await landing.land('g1', goal);
    // The fix of task 2's conflict: the goal's tip with feat/soak-2 merged in, resolved, done — then landed.
    const fix = taskRows(store).find((r) => r.id === fixes[0] && isFrom(r, 'merge-fix'));
    if (fix === undefined) throw new Error('no fix was filed');
    const at = join(await tempDir(), 'w');
    gitSync(repo, ['worktree', 'add', '-q', '-b', 'fix/soak-2', at, goal.branch]);
    try { gitSync(at, ['merge', '-q', 'feat/soak-2']); } catch { /* the conflict the fix resolves */ }
    writeFileSync(join(at, 'soak.ts'), 'export const soak = 12;\n');
    commitAll(at, 'resolve soak');
    expect(fakeDone(store, fix.id, { branch: 'fix/soak-2' }).ok).toBe(true);
    await landing.land('g1', goal);
    expect(await landing.notIntegrated('g1', goal)).not.toContain('#2 (feat/soak-2)');
    // Task 2 resumed: a commit past the tip its fix brought in.
    const two = gitSync(repo, ['worktree', 'list', '--porcelain']).split('\n\n').find((w) => w.includes('branch refs/heads/feat/soak-2'))?.split('\n')[0]?.replace('worktree ', '') ?? '';
    writeFileSync(join(two, 'later.ts'), 'export const later = true;\n');
    commitAll(two, 'later work');
    expect(await landing.notIntegrated('g1', goal)).toContain('#2 (feat/soak-2)');
    await landing.land('g1', goal);
    expect([await isLanded(goal, 'feat/soak-2'), await landing.notIntegrated('g1', goal)]).toEqual([true, expect.not.arrayContaining(['#2 (feat/soak-2)'])]);
  });
});

// The sixth walk's goal road: a goal's update fix, cut from its branch, merges in main, where the goal lands. All it brings
// the goal's branch is main's commits — its own work is the merge — so it lands under what it was asked, never main's.
describe('a goal’s update from the branch it lands on', () => {
  it('lands titled by what it was asked, never by a commit of that branch', async () => {
    const repo = await tempRepo(), store = freshStore();
    const goal = await openGoal(repo, 'bring main in', NO_RULES);
    if (!goal.ok) throw goal.error;
    writeFileSync(join(repo, 'list.ts'), 'export const json = true;\n');
    commitAll(repo, 'add --json flag to list');
    const update = join(await tempDir(), 'update');
    gitSync(repo, ['worktree', 'add', '-q', '-b', 'fix/update', update, goal.value.branch]);
    gitSync(update, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', '-q', '--no-ff', '-m', 'Bring main into the goal', 'main']);
    filedTask({ store }, 'Update from main: bring main into this goal. Keep both.', { state: 'done', branch: 'fix/update', goalId: 'g1' });
    await landingOf(repo, store, [], { landsOn: () => Promise.resolve('main') }).landing.land('g1', goal.value);
    expect(gitSync(repo, ['log', '-1', '--format=%s', goal.value.branch]).trim()).toBe('Merge: Update from main: bring main into this goal');
    store.close();
  });
});

describe('a fix that conflicts in turn', () => {
  /** A finished fix whose branch writes `soak.ts` its own way: it conflicts with what the goal holds. */
  const conflicting = async (repo: string, store: ReturnType<typeof freshStore>, id: string, n: string): Promise<void> => {
    expect(fakeDone(store, id, { branch: await soakBranch(repo, `fix/soak-${n}`, n) }).ok).toBe(true);
  };
  const fixesOf = (store: ReturnType<typeof freshStore>, id: string): readonly string[] => taskRows(store).filter((r) => isFrom(r, 'merge-fix') && r.dependsOn === JSON.stringify([id])).map((r) => r.id);

  it.each([[true, 1], [false, 0]] as const)('with nobody to ask (%s) is fixed %i more time, and never a chain', async (alone, again) => {
    const { repo, store, goal } = await threeOnOneFile();
    if (!goal.ok) throw goal.error;
    const fixes: string[] = [];
    const { landing } = landingOf(repo, store, fixes, { alone: () => alone });
    await landing.land('g1', goal.value);
    const first = fixes[0] ?? '';
    await conflicting(repo, store, first, '7');
    await landing.land('g1', goal.value);
    const retry = fixesOf(store, first);
    expect(retry).toHaveLength(again);
    expect(taskRows(store).filter((r) => retry.includes(r.id)).every((r) => r.brief.includes('conflicted in turn'))).toBe(true);
    if (retry[0] !== undefined) {
      await conflicting(repo, store, retry[0], '8');
      await landing.land('g1', goal.value);
      expect(fixesOf(store, retry[0])).toEqual([]);
    }
    store.close();
  });
});

describe('a part the user let go', () => {
  const landedIds = (seen: ReturnType<typeof recording>['seen']): readonly string[] => seen.flatMap((e) => (e.type === 'goal.landed' && e.outcome === 'landed' ? [e.taskId] : []));
  it('is not landed, removed or stopped after it finished, and counts as no work left to land; back on the board, it lands', async () => {
    const { goal, store, landing, seen, fixes } = await threeToLand();
    markRemoved(store, '1');
    expect(store.updateTask('2', { stopReason: 'stop from board', stopRevision: 1 }).ok).toBe(true);
    await landing.land('g1', goal);
    expect([landedIds(seen), fixes, await landing.notIntegrated('g1', goal)]).toEqual([['3'], [], []]);
    store.updateTask('1', { dismissedAt: 0 });
    await landing.land('g1', goal);
    expect(fixes).toHaveLength(1);
    expect(seen.filter((e) => e.type === 'goal.landed' && e.taskId === '1').map((e) => e.type === 'goal.landed' && e.outcome)).toEqual(['conflict']);
  });

  it('while its fix runs: the fix goes on, and what it finishes is not landed either', async () => {
    const { repo, goal, store, landing, seen, fixes } = await threeToLand();
    await landing.land('g1', goal);
    expect(fixes).toHaveLength(1);
    markRemoved(store, '2');
    expect(fakeDone(store, fixes[0] ?? '', { branch: await soakBranch(repo, 'fix/soak-2', '2') }).ok).toBe(true);
    await landing.land('g1', goal);
    // #3 waited its turn behind that fix; tried once it ended, it conflicts as before and gets its own fix. Neither #2 nor
    // its fix is work left to land.
    const left = (await landing.notIntegrated('g1', goal)).map((p) => p.split(' ')[0]);
    expect([landedIds(seen), taskIn(store, fixes[0] ?? '')?.state, left, fixes.length]).toEqual([['1'], 'done', ['#3'], 2]);
  });
});

describe('a goal’s conflicts on the same files', () => {
  it('file one fix at a time', async () => {
    const { store, goal, fixes, landing, seen } = await threeToLand();
    await landing.land('g1', goal);
    await landing.land('g1', goal);
    const said = seen.flatMap((e) => (e.type === 'goal.landed' ? [`${e.taskId} ${e.outcome}: ${e.detail.split(' — ')[1] ?? ''}${e.fixTaskId === '' ? '' : ` fix ${e.fixTaskId}`}`] : []));
    expect(fixes).toHaveLength(1);
    // What the review loop knows a repair by is its origin, never the words: both are read, the repair its resolutions alone.
    for (const e of seen) store.appendEvent(e);
    const repair = { goalId: 'g1', dependsOn: '["2"]', branch: 'fix/soak' };
    const typed = filedTask({ store }, taskRows(store).find((r) => r.id === fixes[0])?.brief ?? '', repair);
    expect(store.updateTask(fixes[0] ?? '', { branch: repair.branch }).ok).toBe(true);
    expect(taskRows(store).filter((r) => r.branch === repair.branch).map((r) => [r.id, reviewable(r), readsResolution(r)])).toEqual([[fixes[0], true, true], [typed, true, false]]);
    expect(said).toEqual(['1 landed: ', `2 conflict:  fix ${fixes[0] ?? ''}`, `3 conflict: waits for fix #${fixes[0] ?? ''} on the same files, then lands on the tip it leaves`]);
  });

  // g228, 2026-10-30: #3396 waited for another task's fix, and #3398 behind it was blocked for good as behind work that
  // "never reached the goal branch". Waiting its turn is no end of its landing; the fix stopped, it gets one of its own.
  it('leave none that waits its turn counted as never landing, before or after that fix stops', async () => {
    const { store, goal, fixes, landing } = await threeToLand();
    const stuck = (): readonly boolean[] => taskRows(store).filter((r) => r.id === '3').map((r) => landing.stuck(taskRows(store), r));
    const waiting = (): readonly string[] => landing.openFixes(taskRows(store), '3').map((r) => r.id);
    await landing.land('g1', goal);
    expect([stuck(), waiting()]).toEqual([[false], fixes]);
    expect(store.updateTask(fixes[0] ?? '', { state: 'failed' }).ok).toBe(true);
    expect([stuck(), waiting()]).toEqual([[false], []]);
    await landing.land('g1', goal);
    expect([fixes.length, stuck(), waiting()]).toEqual([2, [false], fixes.slice(1)]);
    expect(store.updateTask(fixes[1] ?? '', { state: 'failed' }).ok).toBe(true);
    expect(stuck()).toEqual([true]);
  });

  it('keep what builds on the one that waits its turn queued, and the goal waits on that fix where it is paused', async () => {
    const h = recordedHarness(), { repo, store, goal } = await threeToLand(h.store);
    const added = store.addGoal('soak three ways');
    if (!added.ok) throw added.error;
    const last = filedTask(h, 'document soak', { goalId: added.value, dependsOn: '["3"]' });
    expect(store.updateGoal(added.value, { state: 'running', branch: goal.branch, worktree: goal.path, base: goal.base, repo }).ok).toBe(true);
    await recordExistingGoalParts({ store, bus: h.bus }, added.value);
    const s = goalRunnerOn({ ...h, repo }, { repo, plan: null, answer: null });
    s.goals.resume();
    await s.goals.whenIdle?.();
    const fix = s.started[0]?.taskId ?? '';
    expect([s.started.length, store.task(last)]).toMatchObject([1, { ok: true, value: { state: 'queued', lastAction: afterRow(['3']) } }]);
    expect(store.updateTask(fix, { state: 'paused', summary: pausedOutcome('by you') }).ok).toBe(true);
    h.bus.emit({ type: 'task.paused', taskId: fix, why: 'by you', lift: `/resume ${fix}` });
    await s.goals.whenIdle?.();
    expect(goalIn(store, added.value)).toMatchObject({ state: 'awaiting', summary: `waiting on #${fix}: paused by you — /resume ${fix}` });
    expect([s.started.length, store.task(last)]).toMatchObject([1, { ok: true, value: { state: 'queued' } }]);
    s.goals.stop();
  });
});

/** A repo whose goal is cut on earlier work of its own, so its base is not the repo's HEAD, and `feat/notes` one commit
 *  off the goal's branch. */
const notesRepo = async (): Promise<{ readonly repo: string; readonly goal: Worktree; readonly work: Worktree }> => {
  const repo = await tempRepo();
  gitSync(repo, ['checkout', '-q', '-b', 'feat/earlier']);
  writeFileSync(join(repo, 'earlier.ts'), 'export const earlier = true;\n');
  commitAll(repo, 'earlier');
  gitSync(repo, ['checkout', '-q', 'main']);
  const goal = await openGoal(repo, 'keep notes', NO_RULES, 'feat/earlier');
  if (!goal.ok) throw goal.error;
  const work = await createWorktree(repo, 'feat/notes', NO_RULES, { from: goal.value.branch, fresh: true });
  if (!work.ok) throw work.error;
  writeFileSync(join(work.value.path, 'notes.ts'), 'export const notes = 1;\n');
  commitAll(work.value.path, 'notes');
  return { repo, goal: goal.value, work: work.value };
};

/** That goal on the board with its folder on disk: `notes` finished and not landed yet, `index` queued behind it.
 *  `landed`: notes is on the goal's branch already and index is paused by you, so nothing of the goal moves and nothing
 *  of it is left to land. */
const goalOnDisk = async (o: { readonly landed?: true; readonly state?: 'running' | 'awaiting' } = {}) => {
  const h = recordedHarness(), { repo, goal, work } = await notesRepo(), state = o.state ?? 'running';
  const id = h.store.addGoal('keep notes');
  if (!id.ok) throw id.error;
  if (o.landed === true) gitSync(goal.path, ['merge', '-q', '--no-ff', '-m', 'notes', work.branch]);
  const notes = filedTask(h, 'write the notes', { goalId: id.value, branch: work.branch, state: 'done' });
  const index = filedTask(h, 'index the notes', { goalId: id.value, dependsOn: JSON.stringify([notes]), ...(o.landed === true ? { state: 'paused', summary: pausedOutcome('by you') } : {}) });
  expect(h.store.updateGoal(id.value, { repo, state, worktree: goal.path, branch: goal.branch, base: goal.base, ...(state === 'awaiting' ? { summary: ownerPaused(id.value), heldBy: 'user' } : {}) }).ok).toBe(true);
  if (state === 'running') await recordExistingGoalParts(h, id.value);
  return { h, repo, goal, id: id.value, notes, index, s: goalRunnerOn({ ...h, repo }, { repo, plan: null, answer: null }) };
};

type OnDisk = Awaited<ReturnType<typeof goalOnDisk>>;
/** The goal stepped until it is idle — resumed, unless `step` says how: what it said of its landings, where the task
 *  behind the first one stands, and what it started. */
const stepped = async (g: OnDisk, step: () => void = () => { g.s.goals.resume(); }): Promise<readonly unknown[]> => {
  step();
  await g.s.goals.whenIdle?.();
  return [g.h.seen.flatMap((e) => (e.type === 'goal.landed' ? [e.outcome] : [])), taskIn(g.h.store, g.index)?.state, g.s.started.map((t) => t.taskId)];
};
/** The goal's runner stopped and its store shut. */
const ended = (g: OnDisk): void => { g.s.goals.stop(); g.h.store.close(); };
const HEADS = ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads'];

/** How the goal's branch is out of reach of a new folder for it: `other` is a folder outside Briefy's own. */
const TAKEN: readonly (readonly [string, (repo: string, branch: string, other: string) => string])[] = [
  ['its branch is gone too', (repo, branch) => gitSync(repo, ['branch', '-D', branch])],
  ['its branch is checked out in another folder', (repo, branch, other) => gitSync(repo, ['worktree', 'add', '-q', other, branch])],
];
/** A goal that goes nowhere by itself: the state it is filed in, the step it is given, and what its row says after. */
const RESTS: readonly (readonly [string, 'running' | 'awaiting', (s: GoalSession, notes: string) => void, (at: { readonly id: string; readonly index: string }) => string])[] = [
  ['at rest on a task you paused', 'running', (s) => { s.goals.resume(); }, (at) => `waiting on #${at.index}: paused by you — /resume ${at.index}`],
  ['paused by you', 'awaiting', (s, notes) => { s.goals.reviewed(notes); }, (at) => ownerPaused(at.id)],
];
/** A goal stored in a folder that is not where its branch is cut: whether the store refuses the new one. */
const MOVED: readonly (readonly [string, boolean])[] = [['saves only where it is now, and goes on', false], ['is held, with nothing judged, where that cannot be saved', true]];

// A goal's folder taken off the disk (2026-11-24): every git call there failed, "is it landed" read each failure as "no",
// the landing said conflict, and the task behind it was blocked as behind work that "never reached the goal branch".
describe('a goal whose folder is gone', () => {
  it('is cut again on its own branch, lands there, and starts what waited behind it', async () => {
    const g = await goalOnDisk(), { repo, goal } = g;
    const before = { tip: gitSync(repo, ['rev-parse', goal.branch]), heads: gitSync(repo, ['branch', '--format=%(refname:short)']) };
    rmSync(goal.path, { recursive: true });
    expect(await stepped(g)).toEqual([['landed'], 'queued', [g.index]]);
    expect([gitSync(goal.path, ['symbolic-ref', 'HEAD']), await isLanded(goal, 'feat/notes')]).toEqual([`refs/heads/${goal.branch}`, true]);
    // Taken up, never cut anew: no branch made, the goal's branch moved by the landing alone, and its base as stored —
    // which is not where a fresh cut of it would read one from.
    expect([gitSync(repo, ['rev-parse', `${goal.branch}^1`]), gitSync(repo, ['branch', '--format=%(refname:short)'])]).toEqual([before.tip, before.heads]);
    expect(goalIn(g.h.store, g.id)).toMatchObject({ state: 'running', worktree: goal.path, branch: goal.branch, base: goal.base });
    expect(gitSync(repo, ['merge-base', goal.branch, 'HEAD'])).not.toBe(goal.base);
    ended(g);
  });

  it.each(TAKEN)('is held for you where %s: no branch made, nothing landed, nothing blocked', async (_, taken) => {
    const g = await goalOnDisk(), { repo, goal } = g, other = join(await tempDir(), 'other');
    rmSync(goal.path, { recursive: true });
    gitSync(repo, ['worktree', 'prune']);
    taken(repo, goal.branch, other);
    const before = { heads: gitSync(repo, HEADS), other: existsSync(other) };
    expect(await stepped(g)).toEqual([[], 'queued', []]);
    const held = goalIn(g.h.store, g.id);
    expect(held).toMatchObject({ state: 'awaiting', base: goal.base, branch: goal.branch, worktree: goal.path });
    expect([held?.summary.startsWith('planned work could not continue: '), held?.summary.endsWith(` — /resume ${g.id} to carry on`)]).toEqual([true, true]);
    expect([existsSync(goal.path), { heads: gitSync(repo, HEADS), other: existsSync(other) }]).toEqual([false, before]);
    ended(g);
  });

  it.each(MOVED)('stored where its branch is not cut, %s', async (_, refused) => {
    const g = await goalOnDisk(), { goal } = g, { store } = g.h, stored = join(await tempDir(), 'moved-away');
    rmSync(goal.path, { recursive: true });
    expect(store.updateGoal(g.id, { worktree: stored }).ok).toBe(true);
    const update = store.updateGoal.bind(store);
    const save = vi.spyOn(store, 'updateGoal').mockImplementation((goalId, patch) => (refused && patch.worktree !== undefined ? err(new Error('the store took no write')) : update(goalId, patch)));
    expect(await stepped(g)).toEqual(refused ? [[], 'queued', []] : [['landed'], 'queued', [g.index]]);
    expect(goalIn(store, g.id)).toMatchObject({ state: refused ? 'awaiting' : 'running', base: goal.base, worktree: refused ? stored : goal.path, branch: goal.branch });
    expect(save.mock.calls.flatMap(([, patch]) => (patch.worktree === undefined ? [] : [patch]))).toEqual([{ worktree: goal.path }]);
    save.mockRestore();
    ended(g);
  });

  it.each(RESTS)('is left gone while the goal is %s with nothing new to land, and nothing is said of landing', async (_, state, step, summary) => {
    const g = await goalOnDisk({ landed: true, state }), { repo, goal, id, index } = g;
    rmSync(goal.path, { recursive: true });
    const heads = gitSync(repo, HEADS);
    expect(await stepped(g, () => { step(g.s, g.notes); })).toEqual([[], 'paused', []]);
    expect([existsSync(goal.path), gitSync(repo, HEADS)]).toEqual([false, heads]);
    expect(goalIn(g.h.store, id)).toMatchObject({ state: 'awaiting', summary: summary({ id, index }), worktree: goal.path, base: goal.base });
    ended(g);
  });
});

// What waits on a part the user let go: it never lands by itself, so the waiter starts without it, told which and why.
describe('a task waiting on a part the user let go', () => {
  const alerts = (g: OnDisk): readonly string[] => g.h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === g.index && e.kind === 'declared' ? [e.detail] : []));
  it.each([
    ['removed', (g: OnDisk) => { markRemoved(g.h.store, g.notes); }],
    ['stopped', (g: OnDisk) => { expect(g.h.store.updateTask(g.notes, { stopReason: 'stop from board', stopRevision: 1 }).ok).toBe(true); }],
  ] as const)('%s by the user: starts without it, its brief and row naming it, what it was and why', async (why, letGo) => {
    const g = await goalOnDisk();
    letGo(g);
    expect(await stepped(g)).toEqual([[], 'queued', [g.index]]);
    expect(taskIn(g.h.store, g.index)?.brief).toContain(`- task #${g.notes} (${why} by you), planned as: write the notes`);
    expect(alerts(g)).toContain(`starts without #${g.notes} (${why} by you), which did not reach the goal branch — its brief says what is missing`);
    ended(g);
  });

  it('is held where whether it was let go cannot be read, saying so, and nothing of it is landed', async () => {
    const g = await goalOnDisk(), read = g.h.store.events.bind(g.h.store);
    vi.spyOn(g.h.store, 'events').mockImplementation((id, limit, types, before) => (id === g.notes && types?.includes('task.dismissed') === true ? err(new Error('disk gone')) : read(id, limit, types, before)));
    expect(await stepped(g)).toEqual([[], 'queued', []]);
    expect(taskIn(g.h.store, g.index)?.lastAction).toBe(`${afterRow([g.notes])} — whether you let it go could not be read: disk gone`);
    ended(g);
  });

  it('back on the board, is waited for as any part: it lands first', async () => {
    const g = await goalOnDisk();
    markRemoved(g.h.store, g.notes);
    expect(g.h.store.updateTask(g.notes, { dismissedAt: 0 }).ok).toBe(true);
    expect(await stepped(g)).toEqual([['landed'], 'queued', [g.index]]);
    expect(alerts(g).filter((a) => a.startsWith('starts without'))).toEqual([]);
    ended(g);
  });
});

// Every part let go: the goal holds none of its work, so it is never met with an empty branch to merge.
describe('a goal whose every part the user let go', () => {
  const gone = (g: OnDisk): string => `every part was stopped or removed by you; none of its work is on the goal branch — /resume ${g.index} puts it back`;
  /** `index` finished, with no branch of its own, and both parts taken off the board by the user. */
  const bothRemoved = (g: OnDisk): void => {
    expect(fakeDone(g.h.store, g.index).ok).toBe(true);
    for (const id of [g.notes, g.index]) markRemoved(g.h.store, id);
  };
  /** The goal failed, and its summary says every part was let go. */
  const failsSaying = (g: OnDisk): void => {
    expect([goalIn(g.h.store, g.id)?.state, goalIn(g.h.store, g.id)?.summary.includes(gone(g))]).toEqual(['failed', true]);
    ended(g);
  };
  it('finished and removed before landing, one with no branch at all: fails, saying so', async () => {
    const g = await goalOnDisk();
    bothRemoved(g);
    expect(await stepped(g)).toEqual([[], 'done', []]);
    failsSaying(g);
  });

  // Its newest landing is no record of all it brought: work of it that landed earlier is in, whatever came after.
  it.each([
    ['was removed', (g: OnDisk) => { markRemoved(g.h.store, g.notes); }],
    ['ran on after it landed and was stopped by the user', (g: OnDisk) => {
      expect(g.h.store.updateTask(g.notes, { state: 'queued' }).ok).toBe(true);
      expect(g.h.store.updateTask(g.notes, { state: 'failed', summary: KILLED_BY_YOU, stopReason: 'stop from board', stopRevision: 1 }).ok).toBe(true);
    }],
    ['conflicted on its next landing and was removed', (g: OnDisk) => {
      keepingIn(g.h.store).emit({ type: 'goal.landed', goalId: g.id, taskId: g.notes, outcome: 'conflict', detail: 'notes.md', fixTaskId: '' });
      markRemoved(g.h.store, g.notes);
    }],
  ] as const)('a part that landed, then %s: its work counts as in, the goal is done as before, the other said not in it', async (_, after) => {
    const g = await goalOnDisk();
    expect(await stepped(g)).toEqual([['landed'], 'queued', [g.index]]);
    after(g);
    expect(fakeDone(g.h.store, g.index).ok).toBe(true);
    markRemoved(g.h.store, g.index);
    await stepped(g);
    const row = goalIn(g.h.store, g.id);
    // Its own outcome may say the user stopped it (`taskOutcome`); what must not stand is that its work is not in the goal.
    const landedPart = row?.summary.split(' · ').find((p) => p.startsWith(`#${g.notes} `));
    expect([row?.state, row?.summary.includes(gone(g)), landedPart !== undefined, landedPart?.includes(`its work is not in ${g.id}`)]).toEqual(['done', false, true, false]);
    expect(row?.summary).toContain(`#${g.index} removed by you — its work is not in ${g.id}`);
    ended(g);
  });

  it('all stopped by the user before they finished: fails, saying so', async () => {
    const g = await goalOnDisk();
    for (const id of [g.notes, g.index]) {
      expect(g.h.store.updateTask(id, { state: 'queued' }).ok).toBe(true);
      expect(g.h.store.updateTask(id, { state: 'failed', summary: KILLED_BY_YOU, stopReason: 'stop from board', stopRevision: 1 }).ok).toBe(true);
    }
    await stepped(g);
    failsSaying(g);
  });
});
