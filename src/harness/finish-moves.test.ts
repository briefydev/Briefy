// A landing or an undo cut between git and its rows is finished at the next start from git's own record, once; anything
// else is let go unchanged. And a merge asked while its repo stops is refused before the branch moves.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { orError } from '../core/result.js';
import { stepped, stepping, stepsOn } from '../core/short-steps.js';
import { BY_CONTENT } from '../workers/branch-history.js';
import { recording } from './fixture.js';
import { finishMoves } from './finish-moves.js';
import { sweptOnto } from './landed.js';
import { landedFrom } from './merge-into.js';
import { mergeTask, revertMerge } from './results.js';
import { board, branchOf, commitMore, git, landsByRebase, readyTask, type Ready } from './task-fixture.js';

/** What the repo's refs say of `ref`, and of the moves a cut left. */
const at = (repo: string, ref: string): string => git(repo, ['rev-parse', '--verify', ref]).trim();
const left = (r: Ready): string => git(r.repo, ['for-each-ref', '--format=%(refname)', 'refs/briefy/moving/']).trim();
const finish = (r: Ready): Promise<readonly string[]> => finishMoves({ store: r.store, bus: recording(r.store).bus }, r.repo);
const landedOf = (r: Ready): string => { const row = r.store.task(r.id); return row.ok ? row.value?.landed ?? '' : ''; };
/** Briefy's merge of the ready task, said. */
const merge = async (r: Ready): Promise<string> => { const asked = await mergeTask({ store: r.store, bus: recording(r.store).bus }, r.repo, r.id); return orError(asked); };
/** The task landed by hand in `main`, as a landing cut after the branch moved leaves it: its commit. */
const byHand = (r: Ready): string => { git(r.repo, ['merge', '--no-ff', '-q', '-m', 'land it', branchOf(r)]); return at(r.repo, 'HEAD'); };
const landingRef = (r: Ready, sha: string): void => { git(r.repo, ['update-ref', `refs/briefy/moving/task/${r.id}/landing/main`, sha]); };
/** The start saves the undo the reverts on main make, and the move is done. */
const undoSaved = async (r: Ready): Promise<void> => {
  expect(await finish(r)).toEqual(['the last stop cut an undo: undid the merge of task #1 with 2 revert commits']);
  expect([board(r.store, r.id)?.state, left(r)]).toEqual(['done', '']);
};
const ready = async (before?: (repo: string) => void): Promise<Ready> => {
  const r = await readyTask(before === undefined ? {} : { before });
  onTestFinished(() => { r.store.close(); });
  return r;
};

it('lets go a landing whose branch never moved, changing nothing', async () => {
  const r = await ready(), main = at(r.repo, 'main');
  git(r.repo, ['update-ref', `refs/briefy/moving/task/${r.id}/landing/main`, at(r.repo, branchOf(r))]);
  expect(await finish(r)).toEqual([]);
  expect([board(r.store, r.id)?.state, at(r.repo, 'main'), left(r)]).toEqual(['done', main, '']);
});

/** One more commit of the task's, its branch at it, and one of yours on `main` since the task began. */
const movedOn = (r: Ready): void => {
  commitMore(r.path);
  git(r.repo, ['update-ref', `refs/heads/${branchOf(r)}`, at(r.path, 'HEAD')]);
  writeFileSync(join(r.repo, 'BEFORE.md'), 'before it lands');
  git(r.repo, ['add', 'BEFORE.md']);
  git(r.repo, ['commit', '-q', '-m', 'yours']);
};
/** The task's work of two commits landed in `main` as Briefy lands it `way`, on a main that moved on meanwhile, as a landing
 *  cut after the branch moved leaves it: the commit Briefy would have recorded. */
const landedAs = (r: Ready, way: 'merge' | 'squash' | 'rebase'): string => {
  movedOn(r);
  if (way === 'merge') git(r.repo, ['merge', '--no-ff', '-q', '-m', 'land it', branchOf(r)]);
  if (way === 'squash') { git(r.repo, ['merge', '--squash', '-q', branchOf(r)]); git(r.repo, ['commit', '-q', '-m', 'land it']); }
  if (way === 'rebase') git(r.repo, ['cherry-pick', `main..${branchOf(r)}`]);
  return at(r.repo, 'HEAD');
};

/** After a squash landed: the user changes one of its files on `main` and removes its branch, before the next start. */
const changedSince = (r: Ready): void => {
  writeFileSync(join(r.repo, 'WORK.md'), 'yours since\n');
  git(r.repo, ['commit', '-q', '-am', 'yours since']);
  git(r.repo, ['update-ref', '-d', `refs/heads/${branchOf(r)}`]);
};

it.each([
  { way: 'merge', since: 'nothing', then: (): void => undefined },
  { way: 'squash', since: 'nothing', then: (): void => undefined },
  { way: 'rebase', since: 'nothing', then: (): void => undefined },
  { way: 'squash', since: 'a file of it and its branch', then: changedSince },
] as const)('marks merged with its commit a landing by $way cut after the branch moved, $since changed since, once however often the start runs', async ({ way, then }) => {
  const r = await ready(), sha = landedAs(r, way);
  landingRef(r, sha);
  then(r);
  const head = at(r.repo, 'HEAD');
  expect(await finish(r)).toEqual(['task #1 landed in main before the last stop; it is marked merged now']);
  expect([board(r.store, r.id)?.state, landedOf(r), left(r)]).toEqual(['merged', sha, '']);
  expect(await finish(r)).toEqual([]);
  expect([board(r.store, r.id)?.state, landedOf(r), at(r.repo, 'HEAD')]).toEqual(['merged', sha, head]);
});

/** The task's work of two files landed by merge, with the record a landing keeps, and then taken back off `main` as a cut
 *  before its fast-forward moved the branch leaves it, WORK.md already written: the landing's commit. */
const cutForward = (r: Ready, kind: 'task' | 'goal' = 'task', id = r.id): string => {
  writeFileSync(join(r.path, 'OTHER.md'), 'the worker wrote this too\n');
  git(r.path, ['add', 'OTHER.md']);
  git(r.path, ['commit', '-q', '-m', 'more']);
  const from = at(r.repo, 'main'), work = at(r.repo, branchOf(r));
  git(r.repo, ['merge', '--no-ff', '-q', '-m', 'land it', branchOf(r)]);
  const sha = at(r.repo, 'HEAD');
  git(r.repo, ['reset', '-q', '--hard', from]);
  for (const [ns, to] of [['moving', sha], ['moving-from', from], ['moving-work', work]] as const) git(r.repo, ['update-ref', `refs/briefy/${ns}/${kind}/${id}/landing/main`, to]);
  writeFileSync(join(r.repo, 'WORK.md'), 'the worker wrote this\n');
  return sha;
};
const records = (r: Ready): string => git(r.repo, ['for-each-ref', '--format=%(refname)', 'refs/briefy/moving/', 'refs/briefy/moving-from/', 'refs/briefy/moving-work/']).trim();
const FINISHED = 'task #1 was landing in main when the last stop cut it; its fast-forward is finished; it is marked merged now';

it('finishes a fast-forward of your checkout a cut left half done, and marks the landing merged, once', async () => {
  const r = await ready(), sha = cutForward(r);
  expect(await finish(r)).toEqual([FINISHED]);
  expect([board(r.store, r.id)?.state, landedOf(r), at(r.repo, 'HEAD'), readFileSync(join(r.repo, 'OTHER.md'), 'utf8'), records(r)]).toEqual(['merged', sha, sha, 'the worker wrote this too\n', '']);
  expect(await finish(r)).toEqual([]);
});

it('says a half-done fast-forward holding a file neither main’s nor the landing’s, keeps it, and /merge finishes it once that is put back', async () => {
  const r = await ready(), sha = cutForward(r), from = at(r.repo, 'main');
  writeFileSync(join(r.repo, 'OTHER.md'), 'the worker wr');
  expect(await finish(r)).toEqual([`task #1 was landing in main when the last stop cut it, and your checkout holds part of it, and OTHER.md holds other text: \`git --literal-pathspecs stash push --include-untracked -- 'OTHER.md'\` puts them back as main holds them and keeps what is in them in your stash — then /merge ${r.id} finishes it`]);
  expect([board(r.store, r.id)?.state, at(r.repo, 'HEAD'), readFileSync(join(r.repo, 'OTHER.md'), 'utf8'), records(r).split('\n').length]).toEqual(['done', from, 'the worker wr', 3]);
  git(r.repo, ['--literal-pathspecs', 'stash', 'push', '-q', '--include-untracked', '--', 'OTHER.md']);
  expect(await merge(r)).toBe(FINISHED);
  // One stash, holding the half-written text the user put aside.
  const stashes = git(r.repo, ['stash', 'list', '--format=%H']).trim().split('\n');
  expect([board(r.store, r.id)?.state, landedOf(r), at(r.repo, 'HEAD'), records(r), stashes.length, git(r.repo, ['show', 'stash@{0}^3:OTHER.md'])]).toEqual(['merged', sha, sha, '', 1, 'the worker wr']);
});

it('says once, and lets go, a cut landing of which nothing is proven in your checkout, leaving the file for /merge to ask about', async () => {
  const r = await ready(), from = at(r.repo, 'main');
  cutForward(r);
  rmSync(join(r.repo, 'WORK.md'));
  writeFileSync(join(r.repo, 'OTHER.md'), 'yours');
  expect(await finish(r)).toEqual(['task #1 was landing in main when the last stop cut it; OTHER.md holds neither what main has nor what the landing brings: it may be what git was writing, or your own change']);
  expect([board(r.store, r.id)?.state, at(r.repo, 'HEAD'), readFileSync(join(r.repo, 'OTHER.md'), 'utf8'), records(r)]).toEqual(['done', from, 'yours', '']);
});

// A goal awaiting its judgment is at rest, as `landed.ts finishedForMerge` counts it: the user's /merge lands it, and a cut
// landing of it is finished as a task's is.
it('finishes a goal’s landing cut half done in your checkout, and marks the goal merged', async () => {
  const r = await ready(), added = r.store.addGoal('ship it');
  if (!added.ok) throw added.error;
  r.store.updateGoal(added.value, { state: 'awaiting', branch: branchOf(r), base: at(r.repo, 'main') });
  const sha = cutForward(r, 'goal', added.value);
  expect(await finish(r)).toEqual([`goal ${added.value} was landing in main when the last stop cut it; its fast-forward is finished; it is marked merged now`]);
  const goal = r.store.goal(added.value);
  expect([goal.ok ? goal.value?.state : '', at(r.repo, 'HEAD'), records(r)]).toEqual(['merged', sha, '']);
});

/** A task of two commits that change something and one that changes nothing, landed by rebase on a main that moved on. */
const landedInTwo = async (): Promise<Ready & { readonly landed: string; readonly changed: readonly string[] }> => {
  const r = await ready(landsByRebase());
  git(r.path, ['commit', '-q', '--allow-empty', '-m', 'nothing in it']);
  movedOn(r);
  expect(await merge(r)).toContain('merged task #1');
  const landed = landedOf(r);
  git(r.repo, ['update-ref', `refs/briefy/moving/task/${r.id}/undo/main`, landed]);
  // What an undo reverts, newest first, as it reads them: the commits the rebase landed that change something.
  const changed = git(r.repo, ['rev-list', `${at(r.repo, landedFrom(landed))}..${landed}`, '--', ':/']).split('\n').filter((c) => c !== '');
  expect(changed).toHaveLength(2);
  return { ...r, landed, changed };
};

/** Landed in two, and the undo cut after its first revert: the newest commit's. */
const oneRevertIn = async (): Promise<Ready & { readonly landed: string; readonly changed: readonly string[] }> => {
  const r = await landedInTwo();
  git(r.repo, ['revert', '--no-edit', r.landed]);
  return r;
};
/** The start says `line` of the undo and lets it go: the row still merged, no ref left. */
const letGo = async (r: Ready, line: string): Promise<void> => {
  expect(await finish(r)).toEqual([line]);
  expect([board(r.store, r.id)?.state, left(r)]).toEqual(['merged', '']);
};

it('says an undo cut between its reverts and how to revert the rest, and saves it at the start after that', async () => {
  const r = await oneRevertIn();
  const head = at(r.repo, 'HEAD'), rest = r.changed.slice(1);
  expect(r.changed[0]).toBe(r.landed);
  expect(await finish(r)).toEqual([`the undo of task #1 was cut by the last stop with 1 of 2 revert commits on main; nothing else was changed, and task #1 is still merged. \`git revert --no-edit ${rest.join(' ')}\` reverts the rest, and the next start saves the undo`]);
  expect([board(r.store, r.id)?.state, at(r.repo, 'HEAD'), left(r)]).toEqual(['merged', head, `refs/briefy/moving/task/${r.id}/undo/main`]);
  git(r.repo, ['revert', '--no-edit', ...rest]);
  await undoSaved(r);
});

it('lets go a cut undo whose one revert the user took back to keep the merge', async () => {
  const r = await oneRevertIn();
  expect(await finish(r)).toHaveLength(1);
  git(r.repo, ['revert', '--no-edit', 'HEAD']);
  await letGo(r, "no revert of task #1's merge stands on main; nothing was changed, and task #1 is still merged");
});

// "Nothing was changed" only where the checkout reads so, and a revert left standing is said with git's ways to end it.
it('says a revert a cut left standing, with what each way out does, and keeps the move for the next start', async () => {
  const r = await landedInTwo();
  writeFileSync(join(r.repo, 'WORK.md'), 'yours since\n');
  git(r.repo, ['commit', '-q', '-am', 'yours since']);
  expect(() => git(r.repo, ['revert', '--no-edit', ...r.changed])).toThrow();
  const conflict = readFileSync(join(r.repo, 'WORK.md'), 'utf8');
  expect(await finish(r)).toEqual(['the undo of task #1 was cut by the last stop with 1 of 2 revert commits on main, and in your checkout a revert is in progress: `git revert --continue` keeps what was resolved and goes on, and `git revert --abort` throws that away and puts back what stood before it began; task #1 is still merged, and the next start reads this again']);
  expect([board(r.store, r.id)?.state, left(r), readFileSync(join(r.repo, 'WORK.md'), 'utf8')]).toEqual(['merged', `refs/briefy/moving/task/${r.id}/undo/main`, conflict]);
});

it('says an undo cut before any revert stood over a checkout that changed, never that nothing was changed', async () => {
  const r = await landedInTwo();
  writeFileSync(join(r.repo, 'MORE.md'), 'half written\n');
  await letGo(r, 'the undo of task #1 was cut by the last stop before any revert commit stood, and your checkout has uncommitted changes, which may be what it wrote — `git status` shows them; task #1 is still merged');
});

it('takes no reverts with another commit between them as the undo', async () => {
  const r = await oneRevertIn();
  git(r.repo, ['commit', '-q', '--allow-empty', '-m', 'between']);
  git(r.repo, ['revert', '--no-edit', r.changed[1] ?? '']);
  await letGo(r, 'the undo of task #1 was cut by the last stop, and its revert commits are on main with another commit between them, so they are not taken as its undo; nothing else was changed, and task #1 is still merged');
});

it('lets go an undo ref older than the landing the row names now', async () => {
  const r = await landedInTwo();
  expect(orError(await revertMerge({ store: r.store, bus: recording(r.store).bus }, r.repo, r.id))).toContain('undid the merge of task #1');
  expect(await merge(r)).toContain('merged task #1');
  const again = landedOf(r), head = at(r.repo, 'HEAD');
  expect(again).not.toBe(r.landed);
  // The first undo's ref, as if its removal had failed: every revert it names is on main.
  git(r.repo, ['update-ref', `refs/briefy/moving/task/${r.id}/undo/main`, r.landed]);
  expect(await finish(r)).toEqual([]);
  expect([board(r.store, r.id)?.state, landedOf(r), at(r.repo, 'HEAD'), left(r)]).toEqual(['merged', again, head, '']);
});

it('lets go a landing ref whose merge was reverted since', async () => {
  const r = await ready(), sha = byHand(r);
  git(r.repo, ['revert', '--no-edit', '-m', '1', sha]);
  landingRef(r, sha);
  expect(await finish(r)).toEqual([]);
  expect([board(r.store, r.id)?.state, left(r)]).toEqual(['done', '']);
});

it('saves an undo cut after all its reverts, once however often the start runs', async () => {
  const r = await landedInTwo();
  git(r.repo, ['revert', '--no-edit', ...r.changed]);
  const head = at(r.repo, 'HEAD');
  await undoSaved(r);
  expect(at(r.repo, 'HEAD')).toBe(head);
  // The branch took the work back past the reverts, so a merge lands it whole again.
  expect(git(r.repo, ['merge-base', '--is-ancestor', head, branchOf(r)])).toBe('');
  expect(await finish(r)).toEqual([]);
  expect(board(r.store, r.id)?.state).toBe('done');
});

it('keeps an undone task done under the sweep where its branch could not take the work back, and merges a landing by hand by content', async () => {
  const r = await ready((repo) => {
    writeFileSync(join(repo, '.briefy.json'), '{"checks":[],"merge":"merge"}\n');
    git(repo, ['add', '.briefy.json']);
    git(repo, ['commit', '-q', '-m', 'land by merge']);
  });
  // Before the merge, which sets its branch aside.
  const tip = at(r.repo, branchOf(r));
  expect(await merge(r)).toContain('merged task #1');
  expect(orError(await revertMerge({ store: r.store, bus: recording(r.store).bus }, r.repo, r.id))).toContain('undid the merge of task #1');
  // Where the branch could not move past the revert, it stands where it was.
  git(r.repo, ['update-ref', `refs/heads/${branchOf(r)}`, tip]);
  const quiet = recording(r.store);
  expect((await sweptOnto({ store: r.store, bus: quiet.bus, repo: r.repo }, '')).ok).toBe(true);
  expect([board(r.store, r.id)?.state, quiet.seen.filter((e) => e.type === 'task.merged')]).toEqual(['done', []]);
  git(r.repo, ['revert', '--no-edit', 'HEAD']);
  expect((await sweptOnto({ store: r.store, bus: quiet.bus, repo: r.repo }, '')).ok).toBe(true);
  // By content: no commit of Briefy's made it, so none is kept on the row.
  const merged = quiet.seen.find((e) => e.type === 'task.merged');
  expect([board(r.store, r.id)?.state, landedOf(r), merged?.type === 'task.merged' ? merged.note : '']).toEqual(['merged', '', BY_CONTENT]);
});

it('refuses a merge asked while its repo stops, before the branch moves, and the stop waits for the move under way', async () => {
  const r = await ready(), main = at(r.repo, 'main'), steps = stepsOn(r.repo);
  stepping(r.repo, 'g9');
  let stopped = false;
  const closing = steps.close().then(() => { stopped = true; });
  const asked = await mergeTask({ store: r.store, bus: recording(r.store).bus }, r.repo, r.id);
  expect(asked.ok ? asked.value : asked.error).toContain('Briefy is stopping');
  expect([board(r.store, r.id)?.state, at(r.repo, 'main'), left(r), stopped]).toEqual(['done', main, '', false]);
  stepped(r.repo, 'g9');
  await closing;
  expect(stopped).toBe(true);
});

/** `step` run with git's lock held on the task's `what` record, so that record cannot be written: its line. */
const unrecorded = async (r: Ready, what: 'landing' | 'undo', step: () => Promise<string>): Promise<string> => {
  const lock = resolve(r.repo, git(r.repo, ['rev-parse', '--git-path', `refs/briefy/moving/task/${r.id}/${what}/main.lock`]).trim());
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, '');
  try { return await step(); } finally { rmSync(lock); }
};

it('lands all the same where git keeps no record of the landing, and says so on its line', async () => {
  const r = await ready(), line = await unrecorded(r, 'landing', () => merge(r));
  expect(line).toContain('nothing records this landing for the next start, so a cut midway through it would not be finished or said then (');
  expect([board(r.store, r.id)?.state, left(r)]).toEqual(['merged', '']);
});

it('undoes all the same where git keeps no record of the undo, and says so on its line', async () => {
  const r = await ready();
  expect(await merge(r)).toContain('merged task #1');
  const line = await unrecorded(r, 'undo', async () => orError(await revertMerge({ store: r.store, bus: recording(r.store).bus }, r.repo, r.id)));
  expect(line).toContain('undid the merge of task #1');
  expect(line).toContain('nothing records this undo for the next start, so a cut midway through it would not be finished or said then (');
  expect(left(r)).toBe('');
});
