// How a command on one piece of work finds its row (2026-11-24): `/diff`, `/pr` and `/drop` listed every task for it, and a
// listed row reads each field the listing does not keep back from the store, the whole row every time (`task-state.ts`).
// And what a merge does with the files its task's checks kept (`kept-saved.ts`): saves them into the project's Exports/.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { EventBus, KeptFile, Stamped } from '../core/events.js';
import { CHECKS_RED, NOT_CHECKED } from '../core/made.js';
import { paths } from '../core/paths.js';
import { CUT_OFF, whyCut } from '../core/cut-off.js';
import { err, ok, orError, valuesOf } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { taskIn, taskRows, type Store } from '../memory/store.js';
import { tempDir, workedCheckout } from '../workers/fixture.js';
import * as daemon from '../workers/daemon-git.js';
import { renamedBranch } from '../workers/head.js';
import { reviewChanges } from './branch-diff.js';
import { freshStore, recording } from './fixture.js';
import { saveDraft } from './kept-saved.js';
import { fakeDone, fakeGoalDone } from './completion-fixture.js';
import { shortHash } from './identity.js';
import { landedFrom } from './merge-into.js';
import { git as landedGit, reconcileMerged, sweptOnto } from './landed.js';
import { setAside } from './set-aside.js';
import { approveGoal } from './accepted-goal-fixture.js';
import { BY_CONTENT } from '../workers/branch-history.js';
import { mergeTask, revertMerge, withBranch } from './results.js';
import { bareOrigin, board, branchOf, commitMore, filedTask, git, keptBy, keptInStore, landsByRebase, readyTask, type Ready } from './task-fixture.js';

it('reads the one task it was asked for by its id, once, and hands on the row the board lists', async () => {
  const store = freshStore();
  try {
    const filed = store.addTask('Review the change.\nThe whole of it', 'review', { originalRequest: 'review it', operation: 'review', targetId: '9', fixId: null, goalId: 'g1', repo: '/r', evidence: 'the diff '.repeat(500), inputState: { head: 'tip' } });
    if (!filed.ok) throw filed.error;
    const id = filed.value;
    // What a listing leaves to be read back when it is asked for, beside what it keeps.
    expect(store.updateTask(id, { branch: 'feat/work', base: 'tip', landsOn: 'main', name: 'Mine', legs: 3, reopen: '{"session":"s"}', report: '{"kind":"report"}', checkpoint: 'half way', reviewFindings: '[]', gated: '{}', summary: 'said '.repeat(1000) }).ok).toBe(true);
    expect([store.ensureTask('other', 'Something else', 'implement').ok, store.updateTask('other', { branch: 'feat/other' }).ok]).toEqual([true, true]);
    const listed = taskRows(store).find((r) => r.id === id);
    expect(listed?.evidence).toBe('the diff '.repeat(500));
    const reads: string[] = [];
    const counted: Store = { ...store, tasks: () => { reads.push('the board'); return store.tasks(); }, task: (at) => { reads.push(at); return store.task(at); } };
    const rowFor = (at: Store, of: string) => withBranch(at, of, (row) => Promise.resolve(ok(row)));
    expect(await rowFor(counted, id)).toEqual(ok({ ...listed, kind: 'task' }));
    expect(reads.splice(0)).toEqual([id]);
    // As before: no such task, and one that cannot be read, are both no task.
    expect(await rowFor(counted, '404')).toEqual(err('no task #404'));
    expect(reads).toEqual(['404']);
    expect(await rowFor({ ...store, task: () => err(new Error('database is locked')) }, id)).toEqual(err(`no task #${id}`));
  } finally {
    store.close();
  }
});

describe('a merge keeps as final what its checks kept, in the project’s Exports', () => {
  const TALL = { seconds: 3, width: 1080, height: 1920, sound: false };
  const tipOf = (r: Ready): string => git(r.repo, ['rev-parse', branchOf(r)]).trim();
  /** A completion's draft at the task's tip, as the runner saves it, on a bus the store keeps. */
  const drafted = (r: Ready, bus: EventBus, film: KeptFile, o: { readonly red?: true } = {}): Promise<void> => saveDraft({ store: r.store, bus }, r.repo, { taskId: r.id, head: tipOf(r), v: keptBy([film], o) });
  /** The task merged on that bus, and the files of every `task.saved` the merge said. */
  const taken = async (r: Ready, bus: EventBus, seen: readonly Stamped[]) => {
    const from = seen.length;
    const merged = await mergeTask({ store: r.store, bus }, r.repo, r.id);
    return { merged, said: seen.slice(from).flatMap((e) => (e.type === 'task.saved' ? [e.files] : [])) };
  };
  /** The repo's Exports kept out of git, as the first save keeps it, and `more` there, before the task's checkout is cut. */
  const excluded = (more: (repo: string) => void) => (repo: string): void => {
    appendFileSync(join(repo, '.git', 'info', 'exclude'), '/Exports/\n');
    more(repo);
  };
  const ending = (merged: Awaited<ReturnType<typeof mergeTask>>, tail: string): string | boolean => (merged.ok ? merged.value.endsWith(` · ${tail}`) || merged.value : merged.error);

  it('keeps as final the draft its completion saved, says so once, and ends the merge line on where it went', async () => {
    const film = await keptInStore(paths.artifacts, 'out/final.mp4', 'a film the merge takes', TALL);
    const r = await readyTask({ verification: keptBy([film]) }), { bus, seen } = recording(r.store);
    await drafted(r, bus, film);
    const [name = ''] = readdirSync(join(r.repo, 'Exports', 'Drafts'));
    expect(name).toMatch(new RegExp(`^${basename(realpathSync(r.repo))}_9x16_\\d{4}-\\d{2}-\\d{2}_v01\\.mp4$`, 'u'));
    const { merged, said } = await taken(r, bus, seen);
    expect(ending(merged, `kept as final in your ${basename(realpathSync(r.repo))} folder: Exports/Final/${name}`)).toBe(true);
    expect(said.map((files) => files.map((f) => [f.as, f.saved]))).toEqual([[['final', `Exports/Final/${name}`]]]);
    expect(createHash('sha256').update(readFileSync(join(r.repo, 'Exports', 'Final', name))).digest('hex')).toBe(film.sha256);
    expect([board(r.store, r.id)?.state, git(r.repo, ['status', '--porcelain'])]).toEqual(['merged', '']);
  });

  it('still merges where nothing can be saved, and says why on the line and in the record', async () => {
    const away = await tempDir();
    const film = await keptInStore(paths.artifacts, 'out/final.mp4', 'a film with a link in its way', TALL);
    const r = await readyTask({ before: excluded((repo) => { symlinkSync(away, join(repo, 'Exports')); }), verification: keptBy([film]) }), { bus, seen } = recording(r.store);
    await drafted(r, bus, film);
    const { merged, said } = await taken(r, bus, seen), why = 'Exports is a link, so Briefy wrote nothing there';
    expect(ending(merged, `not saved to your folder: ${why} — Briefy’s store keeps it at least 30 days after the task ends · /report ${r.id}`)).toBe(true);
    expect(said.map((files) => files.map((f) => [f.as, f.saved, f.why]))).toEqual([[['final', null, why]]]);
    expect([board(r.store, r.id)?.state, readdirSync(away)]).toEqual(['merged', []]);
  });

  it('does not merge a branch that writes under your ignored Exports/, and nothing lands', async () => {
    const r = await readyTask({ before: excluded((repo) => { mkdirSync(join(repo, 'Exports')); writeFileSync(join(repo, 'Exports', 'cut.mp4'), 'yours'); }) });
    mkdirSync(join(r.path, 'Exports'));
    writeFileSync(join(r.path, 'Exports', 'cut.mp4'), 'the worker’s');
    git(r.path, ['add', '-f', 'Exports/cut.mp4']);
    git(r.path, ['commit', '-q', '-m', 'a cut in Exports']);
    const head = git(r.repo, ['rev-parse', 'HEAD']), { bus, seen } = recording(r.store);
    const { merged } = await taken(r, bus, seen);
    expect(merged.ok ? merged.value : merged.error).toContain('writes Exports/cut.mp4 in Exports/, where git would replace a file of yours without a word, so nothing landed');
    expect([merged.ok, board(r.store, r.id)?.state, git(r.repo, ['rev-parse', 'HEAD']), readFileSync(join(r.repo, 'Exports', 'cut.mp4'), 'utf8')]).toEqual([false, 'done', head, 'yours']);
  });

  it('says nothing where its checks kept nothing, and keeps nothing as final where they did not all pass', async () => {
    const plain = await readyTask(), quiet = recording(plain.store);
    const none = await taken(plain, quiet.bus, quiet.seen);
    expect([none.merged.ok ? none.merged.value.includes('folder') : none.merged.error, none.said]).toEqual([false, []]);
    const film = await keptInStore(paths.artifacts, 'out/final.mp4', 'a film taken over red', TALL);
    const r = await readyTask({ verification: keptBy([film], { red: true }) }), { bus, seen } = recording(r.store);
    await drafted(r, bus, film, { red: true });
    const { merged, said } = await taken(r, bus, seen);
    expect(ending(merged, `not saved to your folder: ${CHECKS_RED} — Briefy’s store keeps it at least 30 days after the task ends · /report ${r.id}`)).toBe(true);
    expect([said.flat().map((f) => [f.as, f.saved]), existsSync(join(r.repo, 'Exports'))]).toEqual([[['final', null]], false]);
  });

  // The review of PR #513: the merged row's newest completion was not the version that landed once a fix was carried.
  it('keeps as final the version that landed — a fix carried onto the branch — and nothing where no completion checked it', async () => {
    const sent = await keptInStore(paths.artifacts, 'out/final.mp4', 'the cut the review sent back', TALL), fixed = await keptInStore(paths.artifacts, 'out/final.mp4', 'the cut its fix made', TALL);
    const r = await readyTask({ verification: keptBy([sent]) }), { bus, seen } = recording(r.store);
    await drafted(r, bus, sent);
    // The fix, a task of its own: its commit carried onto the task's branch, and its own draft at that commit.
    commitMore(r.path);
    const fix = r.store.addTask('fix what the review found', 'implement');
    if (!fix.ok) throw fix.error;
    r.store.updateTask(fix.value, { reviewOf: r.id, repo: r.repo });
    const done = fakeDone(r.store, fix.value, { summary: 'fixed it' });
    if (!done.ok) throw done.error;
    await saveDraft({ store: r.store, bus }, r.repo, { taskId: fix.value, head: tipOf(r), v: keptBy([fixed]) });
    const { merged } = await taken(r, bus, seen);
    expect(merged.ok).toBe(true);
    const [name = ''] = readdirSync(join(r.repo, 'Exports', 'Final'));
    expect(createHash('sha256').update(readFileSync(join(r.repo, 'Exports', 'Final', name))).digest('hex')).toBe(fixed.sha256);
    // A landing past every completion — a commit nobody checked — keeps nothing as final, and says so.
    const late = await readyTask({ verification: keptBy([sent]) }), second = recording(late.store);
    await drafted(late, second.bus, sent);
    commitMore(late.path);
    const unchecked = await taken(late, second.bus, second.seen);
    expect(ending(unchecked.merged, `not saved to your folder: ${NOT_CHECKED} — Briefy’s store keeps it at least 30 days after the task ends · /report ${late.id}`)).toBe(true);
    expect(existsSync(join(late.repo, 'Exports', 'Final'))).toBe(false);
  });
});

const at = (repo: string, ref: string): string => git(repo, ['rev-parse', ref]).trim();
/** The branch at what is committed in its checkout, as Briefy keeps it while a worker runs. */
const keepUp = (r: Ready): void => { git(r.repo, ['update-ref', `refs/heads/${branchOf(r)}`, at(r.path, 'HEAD')]); };
const merge = async (r: Ready, auto = false): Promise<string> => orError(await mergeTask({ store: r.store, bus: recording(r.store).bus }, r.repo, r.id, { auto }));
const undoSays = async (r: Ready, bus = recording(r.store).bus): Promise<string> => orError(await revertMerge({ store: r.store, bus }, r.repo, r.id));
/** Git keeps no reflog there, and what it kept is gone. */
const noReflog = (r: Ready): void => {
  git(r.repo, ['config', 'core.logAllRefUpdates', 'false']);
  rmSync(join(r.repo, '.git', 'logs'), { recursive: true, force: true });
};
/** Merged where the repo lands through a merge queue: its entry fetched, and not landed yet. */
const intoQueue = async (r: Ready): Promise<void> => {
  bareOrigin(r.repo);
  git(r.repo, ['push', '-q', 'origin', 'main']);
  git(r.repo, ['remote', 'set-head', 'origin', 'main']);
  git(r.repo, ['config', 'briefy.queue', 'on']);
  expect(await merge(r)).toContain('waits in the merge queue');
  git(r.repo, ['fetch', '-q', 'origin']);
};

describe('work whose merge was undone, merged again', () => {
  const commit = (dir: string, file: string, text: string): void => {
    writeFileSync(join(dir, file), text);
    git(dir, ['add', '-f', file]);
    git(dir, ['commit', '-qm', `write ${file}`]);
  };
  const declare = (repo: string, way: string): void => { commit(repo, '.briefy.json', `{"checks":[],"merge":"${way}"}\n`); };
  /** A finished task, `more` of its work committed too, in a repo that lands the `way` it declares. */
  const finished = async (way: string, o: { readonly before?: (repo: string) => void; readonly more?: (dir: string) => void } = {}): Promise<Ready> => {
    const r = await readyTask({ before: (repo) => { declare(repo, way); o.before?.(repo); } });
    onTestFinished(() => { r.store.close(); });
    o.more?.(r.path);
    keepUp(r);
    return r;
  };
  const filesOf = (repo: string, ref = 'HEAD'): string => git(repo, ['ls-tree', '-r', '--name-only', ref]);
  const inside = (repo: string, sha: string, ref = 'HEAD'): boolean => git(repo, ['merge-base', sha, ref]).trim() === at(repo, sha);
  const undo = async (r: Ready): Promise<void> => {
    expect(await undoSays(r)).toBe('undid the merge of task #1 with a revert commit');
    expect(filesOf(r.repo)).not.toContain('WORK.md');
  };
  /** A checkout of the task's branch, to go on with the work in. */
  const onBranch = (r: Ready, work: (dir: string) => void): void => {
    const dir = join(mkdtempSync(join(tmpdir(), 'again-')), 'w');
    git(r.repo, ['worktree', 'add', '-q', dir, branchOf(r)]);
    work(dir);
    git(r.repo, ['worktree', 'remove', '--force', dir]);
  };
  /** A task landed the `way` its repo declares, and undone: where your branch stood after each. */
  const undoneOnce = async (way: string, o?: Parameters<typeof finished>[1]): Promise<Ready & { readonly landed: string; readonly reverted: string }> => {
    const r = await finished(way, o);
    expect(await merge(r)).toContain('merged task #1');
    const landed = at(r.repo, 'HEAD');
    await undo(r);
    return { ...r, landed, reverted: at(r.repo, 'HEAD') };
  };
  /** Merged, its checkout kept for a file left uncommitted in it. */
  const keptAfter = async (way: string, o?: Parameters<typeof finished>[1]): Promise<Ready> => {
    const r = await finished(way, o);
    writeFileSync(join(r.path, 'LEFT.md'), 'not committed\n');
    expect(await merge(r)).toContain('merged task #1');
    return r;
  };
  /** Merged again: the work is back, on top of the first landing and its undo. */
  const backAgain = async (r: Awaited<ReturnType<typeof undoneOnce>>): Promise<void> => {
    expect(await merge(r)).toContain('merged task #1');
    expect(git(r.repo, ['show', 'HEAD:WORK.md'])).toBe('the worker wrote this\n');
    expect(board(r.store, r.id)).toMatchObject({ state: 'merged', landed: at(r.repo, 'HEAD') });
    expect([inside(r.repo, r.landed), inside(r.repo, r.reverted)]).toEqual([true, true]);
  };

  describe.each(['merge', 'rebase', 'squash'])('work landed by %s and undone', (way) => {
    it('lands again unchanged, as often as it is undone', async () => {
      const r = await undoneOnce(way);
      await backAgain(r);
      await undo(r);
      await backAgain(r);
    });

    it('lands again whole with what was committed since', async () => {
      const r = await undoneOnce(way);
      onBranch(r, (dir) => { commitMore(dir); });
      const more = at(r.repo, branchOf(r));
      await backAgain(r);
      expect(filesOf(r.repo)).toContain('MORE.md');
      expect(inside(r.repo, more)).toBe(way !== 'squash');
    });
  });

  it.each(['merge', 'squash'])('takes back all of what landed again by %s in one undo', async (way) => {
    const r = await undoneOnce(way);
    onBranch(r, (dir) => { commitMore(dir); });
    await backAgain(r);
    await undo(r);
    expect(filesOf(r.repo)).not.toContain('MORE.md');
  });

  describe.each(['merge', 'rebase', 'squash'])('work landed by %s, its branch committed to by hand before the undo', (way) => {
    it('lands again whole, those commits with it', async () => {
      const r = await keptAfter(way);
      commitMore(r.path);
      keepUp(r);
      const more = at(r.repo, branchOf(r));
      await undo(r);
      expect(inside(r.repo, more, branchOf(r))).toBe(true);
      expect(await merge(r)).toContain('merged task #1');
      expect(filesOf(r.repo).split('\n')).toEqual(expect.arrayContaining(['WORK.md', 'MORE.md']));
    });
  });

  it.each(['merge', 'rebase'])('leaves a branch as it is where its commits since the landing by %s do not merge with the work, and says so', async (way) => {
    const r = await keptAfter(way);
    commitMore(r.path);
    keepUp(r);
    commit(r.repo, 'MORE.md', 'yours\n');
    const more = at(r.repo, branchOf(r));
    const said = await undoSays(r);
    expect(said).toContain('could not take the work back, so a merge of it would not land all of it: it has commits newer than that merge');
    expect(said).toContain(`Reverting ${shortHash(at(r.repo, 'HEAD'))}, the revert commit, puts it back`);
    expect(at(r.repo, branchOf(r))).toBe(more);
  });

  it('says that the work is not whole on a branch whose last commit was rewritten since, rather than nothing', async () => {
    const r = await keptAfter('merge', { more: commitMore });
    writeFileSync(join(r.path, 'MORE.md'), 'more, reworded\n');
    git(r.path, ['commit', '-q', '--amend', '-a', '-m', 'more']);
    keepUp(r);
    expect(await undoSays(r)).toContain('could not take the work back');
  });

  it.each(['merge', 'rebase'])('keeps what you commit while the undo of a landing by %s is still at work', async (way) => {
    const r = await finished(way), { bus } = recording(r.store);
    expect(await merge(r)).toContain('merged task #1');
    bus.subscribe((e) => { if (e.type === 'task.reverted') commit(r.repo, 'YOURS.md', 'yours\n'); });
    expect(await undoSays(r, bus)).toBe('undid the merge of task #1 with a revert commit');
    expect(await merge(r)).toContain('merged task #1');
    expect(filesOf(r.repo).split('\n')).toEqual(expect.arrayContaining(['WORK.md', 'YOURS.md']));
  });

  it.each([['merge', true], ['squash', false]] as const)('says the work of a landing by %s is not put back where git keeps no reflog: %s', async (way, lost) => {
    const r = await finished(way);
    expect(await merge(r)).toContain('merged task #1');
    noReflog(r);
    const said = await undoSays(r);
    expect(said.includes('git keeps no reflog here')).toBe(lost);
    expect(said.includes('Reverting the revert commit puts it back')).toBe(lost);
  });

  it('waits for its turn in your checkout, behind what is landing there', async () => {
    const r = await finished('merge');
    expect(await merge(r)).toContain('merged task #1');
    let release = (): void => undefined;
    const landing = oneAtATime(r.repo, async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      expect(board(r.store, r.id)?.state).toBe('merged');
      commit(r.repo, 'OTHER.md', 'landed first\n');
    });
    const undoing = undoSays(r);
    // A whole task set up meanwhile: far more git than an undo that did not wait would need.
    await finished('merge');
    release();
    await landing;
    expect(await undoing).toBe('undid the merge of task #1 with a revert commit');
    expect(await merge(r)).toContain('merged task #1');
    expect(filesOf(r.repo).split('\n')).toEqual(expect.arrayContaining(['WORK.md', 'OTHER.md']));
  });

  it('is not begun for a phone cut off while it waited for the repo, and the user’s own is', async () => {
    const r = await finished('merge'), phone = new AbortController();
    expect(await merge(r)).toContain('merged task #1');
    const landed = at(r.repo, 'HEAD'), before = Promise.withResolvers<undefined>(), turn = oneAtATime(r.repo, () => before.promise);
    const asked = revertMerge({ store: r.store, bus: recording(r.store).bus, off: whyCut(phone.signal) }, r.repo, r.id);
    phone.abort();
    before.resolve(undefined);
    await turn;
    expect([await asked, at(r.repo, 'HEAD')]).toEqual([err(CUT_OFF), landed]);
    expect(await undoSays(r)).toBe('undid the merge of task #1 with a revert commit');
  });

  it('is not landed unattended where what became of it cannot be read', async () => {
    const r = await undoneOnce('squash'), read = r.store.events.bind(r.store);
    vi.spyOn(r.store, 'events').mockImplementation((id, limit, types, ...rest) => (types?.includes('task.reverted') === true ? err(new Error('the history is unreadable')) : read(id, limit, types, ...rest)));
    expect(await merge(r, true)).toContain('did not merge: the history is unreadable');
    expect(at(r.repo, 'HEAD')).toBe(r.reverted);
  });

  describe('work a merge commit landed and an undo took out', () => {
    it('lands again as one commit where the repo squashes by then, undone and merged once more too', async () => {
      const r = await undoneOnce('merge');
      declare(r.repo, 'squash');
      await backAgain(r);
      expect(git(r.repo, ['log', '-1', '--format=%p']).trim().split(' ')).toHaveLength(1);
      await undo(r);
      onBranch(r, (dir) => { commitMore(dir); });
      await backAgain(r);
      expect(filesOf(r.repo)).toContain('MORE.md');
    });

    it('lands again on the branch it lands on, your checkout on another one left as it is', async () => {
      const r = await undoneOnce('merge', { before: (repo) => { git(repo, ['branch', 'other']); } });
      expect(r.store.updateTask(r.id, { landsOn: 'main' }).ok).toBe(true);
      git(r.repo, ['checkout', '-q', 'other']);
      const other = at(r.repo, 'HEAD');
      expect(await merge(r)).toContain('into main');
      expect([filesOf(r.repo, 'main').includes('WORK.md'), inside(r.repo, r.reverted, 'main')]).toEqual([true, true]);
      expect([at(r.repo, 'HEAD'), git(r.repo, ['status', '--porcelain'])]).toEqual([other, '']);
    });

    it('goes to the merge queue with the work in it', async () => {
      const r = await undoneOnce('merge');
      await intoQueue(r);
      expect(filesOf(r.repo, 'origin/queue/task-1')).toContain('WORK.md');
    });

    it('is landed again by you, never by an unattended merge', async () => {
      const r = await undoneOnce('merge');
      expect(await merge(r, true)).toContain('its merge was undone — /merge 1 lands it again');
      expect(at(r.repo, 'HEAD')).toBe(r.reverted);
      await backAgain(r);
    });

    // Put back by hand, the work is in your branch without its commits: merged as it stands, with no second merge made.
    it.each(['your /merge', 'an unattended merge', 'the sweep'])('is merged by %s where you put it back by hand, no commit made, never said undone', async (by) => {
      const r = await undoneOnce('merge');
      git(r.repo, ['revert', '--no-edit', 'HEAD']);
      const before = at(r.repo, 'HEAD'), { bus, seen } = recording(r.store);
      const said = by === 'the sweep' ? (await sweptOnto({ store: r.store, bus, repo: r.repo }, '')).ok : orError(await mergeTask({ store: r.store, bus }, r.repo, r.id, { auto: by !== 'your /merge' }));
      expect(said).toBe(by === 'the sweep' ? true : 'task #1 is already in main: it landed outside Briefy, so it is marked merged now');
      expect([board(r.store, r.id)?.state, at(r.repo, 'HEAD'), at(r.repo, 'HEAD^{tree}')]).toEqual(['merged', before, at(r.repo, `${r.landed}^{tree}`)]);
      expect(seen.flatMap((e) => (e.type === 'task.merged' ? [e.note] : []))).toEqual([BY_CONTENT]);
    });

    it('stays done under the sweep while the undo stands', async () => {
      const r = await undoneOnce('merge'), { bus, seen } = recording(r.store);
      expect((await sweptOnto({ store: r.store, bus, repo: r.repo }, '')).ok).toBe(true);
      expect([board(r.store, r.id)?.state, seen.filter((e) => e.type === 'task.merged'), at(r.repo, 'HEAD')]).toEqual(['done', [], r.reverted]);
    });

    it('moves a checkout the merge kept along with its branch, what is uncommitted in it left there', async () => {
      const r = await keptAfter('merge');
      expect(board(r.store, r.id)?.worktree).toBe(r.path);
      await undo(r);
      expect(at(r.path, 'HEAD')).toBe(at(r.repo, branchOf(r)));
      expect(readFileSync(join(r.path, 'LEFT.md'), 'utf8')).toBe('not committed\n');
      expect(await merge(r)).toContain('merged task #1');
      expect(filesOf(r.repo)).toContain('WORK.md');
    });

    it('never writes over a file git ignores in the kept checkout', async () => {
      const r = await keptAfter('merge', { before: (repo) => { commit(repo, '.gitignore', 'notes.txt\n'); } });
      writeFileSync(join(r.path, 'notes.txt'), 'only here\n');
      commit(r.repo, 'notes.txt', 'yours\n');
      const before = at(r.repo, branchOf(r));
      expect(await undoSays(r)).toContain('could not take the work back');
      expect(readFileSync(join(r.path, 'notes.txt'), 'utf8')).toBe('only here\n');
      expect(at(r.repo, branchOf(r))).toBe(before);
    });

    it('never writes over a file git ignores in your Exports/', async () => {
      const r = await undoneOnce('merge', { more: (dir) => { mkdirSync(join(dir, 'Exports')); commit(dir, 'Exports/cut.txt', 'the work\n'); } });
      commit(r.repo, '.gitignore', 'Exports/\n');
      mkdirSync(join(r.repo, 'Exports'), { recursive: true });
      writeFileSync(join(r.repo, 'Exports', 'cut.txt'), 'yours\n');
      expect(await merge(r)).toContain(`${branchOf(r)} writes Exports/cut.txt`);
    });

    it('conflicts as any work does where your branch changed the same lines since, and lands once settled', async () => {
      const r = await undoneOnce('merge', { before: (repo) => { commit(repo, 'size.ts', 'one\n'); }, more: (dir) => { commit(dir, 'size.ts', 'the work\n'); } });
      const { bus, seen } = recording(r.store);
      commit(r.repo, 'size.ts', 'yours\n');
      const before = at(r.repo, 'HEAD');
      expect(orError(await mergeTask({ store: r.store, bus }, r.repo, r.id))).toContain('it conflicts with main in size.ts');
      expect([at(r.repo, 'HEAD'), seen.filter((e) => e.type === 'merge.conflicted')]).toMatchObject([before, [{ files: ['size.ts'] }]]);
      onBranch(r, (dir) => {
        expect(() => git(dir, ['merge', '-q', '--no-edit', 'main'])).toThrow(/merge/u);
        commit(dir, 'size.ts', 'both\n');
      });
      expect(await merge(r)).toContain('merged task #1');
      expect(git(r.repo, ['show', 'HEAD:size.ts'])).toBe('both\n');
    });
  });

  // A goal finished by a Briefy that kept no record of it: not put back, said in words, with what takes it back by hand.
  it('refuses to undo a goal with no record to put it back by, before git is touched', async () => {
    const r = await finished('merge');
    expect(r.store.addGoal('a goal that landed')).toEqual(ok('g1'));
    r.store.updateGoal('g1', { state: 'merged', branch: branchOf(r), landed: at(r.repo, 'HEAD') });
    const before = at(r.repo, 'HEAD');
    expect(await revertMerge({ store: r.store, bus: recording(r.store).bus }, r.repo, 'g1')).toEqual(err(`goal g1 was finished by a Briefy that kept no record of it to put it back by, so Briefy does not put it back — \`git revert ${shortHash(before)}\` takes it back by hand`));
    expect(at(r.repo, 'HEAD')).toBe(before);
  });

  // The goal's tasks left your branch list with it once it landed (`setAsideSpent`): undone, they are back under their
  // names, so the next landing carries them again — left out, they stayed done under a merged goal for good.
  it('undoes a goal’s merge with its tasks’ branches back, and its next landing carries them all again', async () => {
    const r = await finished('merge'), { bus } = recording(r.store), base = at(r.repo, 'main');
    git(r.repo, ['branch', 'feat/part', branchOf(r)]);
    git(r.repo, ['branch', 'goal/g1', branchOf(r)]);
    expect(r.store.addGoal('a goal of one part')).toEqual(ok('g1'));
    r.store.updateGoal('g1', { state: 'running', repo: r.repo, branch: 'goal/g1', base });
    const [part = ''] = approveGoal({ store: r.store, bus }, 'g1', ['the part']);
    expect(fakeDone(r.store, part, { branch: 'feat/part', base, repo: r.repo, summary: 'did the part' }).ok).toBe(true);
    expect(fakeGoalDone(r.store, 'g1', 'the part landed').ok).toBe(true);
    const land = async (): Promise<void> => {
      git(r.repo, ['merge', '-q', '--no-ff', 'goal/g1', '-m', 'Merge goal g1']);
      expect((await reconcileMerged({ store: r.store, bus }, r.repo, { kind: 'goal', id: 'g1', branch: 'goal/g1' }, { files: [], auto: false, sha: at(r.repo, 'HEAD'), into: 'main' })).ok).toBe(true);
      for (const row of [{ id: part, branch: 'feat/part' }, { id: 'g1', branch: 'goal/g1' }]) expect(await setAside(landedGit, r.repo, row)).toBe(true);
    };
    const carried = (): unknown => valuesOf(r.store.recent(['goal.merged'], 1)).at(0);
    await land();
    expect([carried(), board(r.store, part)?.state]).toEqual([expect.objectContaining({ carried: [part] }), 'merged']);
    // Notes of yours the undo does not write stay as they are, and it says so.
    writeFileSync(join(r.repo, 'NOTES.md'), 'my notes\n');
    const undone = orError(await revertMerge({ store: r.store, bus }, r.repo, 'g1'));
    expect(undone).toContain('undid the merge of goal g1 with a revert commit and 1 task of it with it, done again — /merge g1 lands it again');
    expect([undone.endsWith(' · NOTES.md is untracked and the undo writes nothing there, so it was left as it is'), readFileSync(join(r.repo, 'NOTES.md'), 'utf8')]).toEqual([true, 'my notes\n']);
    expect([git(r.repo, ['branch', '--list', 'feat/part', 'goal/g1']).split('\n').map((l) => l.trim()).filter(Boolean).sort(), board(r.store, part)?.state, filesOf(r.repo)]).toEqual([['feat/part', 'goal/g1'], 'done', expect.not.stringContaining('WORK.md')]);
    await land();
    expect([carried(), board(r.store, part)?.state, filesOf(r.repo)]).toEqual([expect.objectContaining({ carried: [part] }), 'merged', expect.stringContaining('WORK.md')]);
  });
});

// The daemon stopped after git squashed the work in and before its row said merged: the restart's take is recorded as
// the merge it was, with no second commit and no "nothing to merge".
it('records as merged work its own squash landed before the daemon stopped, the row still done, with no second commit', async () => {
  const r = await readyTask();
  git(r.repo, ['merge', '-q', '--squash', branchOf(r)]);
  git(r.repo, ['commit', '-q', '-m', 'add a file']);
  const before = at(r.repo, 'HEAD'), { bus, seen } = recording(r.store);
  const said = orError(await mergeTask({ store: r.store, bus }, r.repo, r.id, { auto: true }));
  expect([said, board(r.store, r.id)?.state, at(r.repo, 'HEAD')]).toEqual(['task #1 is already in main: it landed outside Briefy, so it is marked merged now', 'merged', before]);
  expect([seen.filter((e) => e.type === 'task.merged').length, said.includes('nothing to merge')]).toEqual([1, false]);
});

describe('undoing work a rebase landed', () => {
  const files = (r: Ready): readonly string[] => git(r.repo, ['ls-tree', '-r', '--name-only', 'HEAD']).split('\n').filter((f) => ['WORK.md', 'MORE.md', 'YOURS.md'].includes(f));
  const threeInAll = (dir: string): void => {
    git(dir, ['commit', '-q', '--allow-empty', '-m', 'nothing in it']);
    commitMore(dir);
  };
  /** A task of three commits, one of which changes nothing, in a repo that lands by rebase and moved on meanwhile. */
  const ready = async (work: (dir: string) => void = threeInAll): Promise<Ready> => {
    const r = await readyTask({ before: landsByRebase() });
    onTestFinished(() => { r.store.close(); });
    work(r.path);
    keepUp(r);
    yours(r, 'BEFORE.md', 'before it lands');
    return r;
  };
  const yours = (r: Ready, file: string, text: string): void => {
    writeFileSync(join(r.repo, file), text);
    git(r.repo, ['add', file]);
    git(r.repo, ['commit', '-q', '-m', `your ${file}`]);
  };
  const landed = async (work?: (dir: string) => void): Promise<Ready> => {
    const r = await ready(work);
    expect(await merge(r)).toContain('merged task #1');
    return r;
  };

  it('takes back every commit it landed and nothing that landed after it, by reverts on top', async () => {
    const r = await landed();
    const last = at(r.repo, 'HEAD');
    expect(files(r)).toEqual(['MORE.md', 'WORK.md']);
    yours(r, 'YOURS.md', 'after it landed');
    const before = at(r.repo, 'HEAD');
    const said = await undoSays(r);
    expect(files(r)).toEqual(['YOURS.md']);
    expect(said).toBe('undid the merge of task #1 with 2 revert commits');
    expect(git(r.repo, ['show', 'HEAD:BEFORE.md'])).toBe('before it lands');
    expect(at(r.repo, 'HEAD~2')).toBe(before);
    expect(git(r.repo, ['merge-base', last, 'HEAD']).trim()).toBe(last);
    expect(board(r.store, r.id)?.state).toBe('done');
  });

  it('lands again whole on what you committed the moment its reverts were in', async () => {
    const r = await landed(), { bus } = recording(r.store);
    bus.subscribe((e) => { if (e.type === 'task.reverted') yours(r, 'YOURS.md', 'between'); });
    expect(await undoSays(r, bus)).toBe('undid the merge of task #1 with 2 revert commits');
    expect(files(r)).toEqual(['YOURS.md']);
    expect(await merge(r)).toContain('merged task #1');
    expect(files(r)).toEqual(['MORE.md', 'WORK.md', 'YOURS.md']);
  });

  it('says which commits put the work back where git keeps no reflog to know its reverts by', async () => {
    const r = await landed();
    noReflog(r);
    const said = await undoSays(r);
    expect(files(r)).toEqual([]);
    expect(said).toContain('with 2 revert commits');
    expect(said).toContain('git keeps no reflog here, so which commit is the revert is not known. Reverting the revert commits puts it back');
  });

  it('takes back one commit as it always did', async () => {
    const r = await landed(() => undefined);
    expect(await undoSays(r)).toBe('undid the merge of task #1 with a revert commit');
    expect(files(r)).toEqual([]);
  });

  it('takes back every commit of a landing the merge queue made', async () => {
    const r = await ready();
    await intoQueue(r);
    git(r.repo, ['push', '-q', 'origin', 'origin/queue/task-1:refs/heads/main']);
    expect(await merge(r)).toContain('through the merge queue');
    expect(files(r)).toEqual(['MORE.md', 'WORK.md']);
    expect([(await undoSays(r)).includes('with 2 revert commits'), files(r)]).toEqual([true, []]);
  });

  it('changes nothing where one of its commits no longer reverts', async () => {
    const r = await landed();
    yours(r, 'WORK.md', 'yours since\n');
    const before = at(r.repo, 'HEAD'), said = await undoSays(r);
    expect([said.startsWith('the revert did not apply: '), said.endsWith(' — it was aborted, so nothing was changed')]).toEqual([true, true]);
    expect([at(r.repo, 'HEAD'), git(r.repo, ['status', '--porcelain']), board(r.store, r.id)?.state]).toEqual([before, '', 'merged']);
  });

  // ^Z begins its revert only over nothing unfinished: its own abort then ends its own revert, never one of yours.
  it('begins no revert over one of yours left standing: says it with git’s ways out, and leaves its conflict as it was', async () => {
    const r = await landed();
    yours(r, 'YOURS.md', 'one\n');
    const mine = at(r.repo, 'HEAD');
    yours(r, 'YOURS.md', 'two\n');
    expect(() => git(r.repo, ['revert', '--no-edit', mine])).toThrow();
    const conflict = readFileSync(join(r.repo, 'YOURS.md'), 'utf8'), before = at(r.repo, 'HEAD');
    expect(await undoSays(r)).toBe(`your checkout has uncommitted changes, and a revert is in progress in ${r.repo}: \`git revert --continue\` keeps what was resolved and goes on, and \`git revert --abort\` throws that away and puts back what stood before it began; undo needs a clean one`);
    expect([at(r.repo, 'HEAD'), existsSync(join(r.repo, '.git', 'REVERT_HEAD')), readFileSync(join(r.repo, 'YOURS.md'), 'utf8'), board(r.store, r.id)?.state]).toEqual([before, true, conflict, 'merged']);
  });

  // Git refuses a revert under a held lock but leaves its sequence's folder, which the abort cannot end under that lock.
  it('starts no revert under a held lock on your index, leaves no sequence behind, and never takes the lock away', async () => {
    const r = await landed();
    const lock = join(r.repo, '.git', 'index.lock'), before = at(r.repo, 'HEAD');
    writeFileSync(lock, '');
    expect(await undoSays(r)).toBe(`the revert did not apply: ${lock} is held in ${r.repo}, so nothing was started: a git may still be running there; once none is, remove ${lock}`);
    expect([at(r.repo, 'HEAD'), existsSync(lock), existsSync(join(r.repo, '.git', 'sequencer')), board(r.store, r.id)?.state]).toEqual([before, true, false, 'merged']);
  });

  it('reverts the last commit and says the rest may still be in, where the landing left no record', async () => {
    const r = await landed();
    const last = at(r.repo, 'HEAD');
    git(r.repo, ['update-ref', '-d', landedFrom(last)]);
    expect(await undoSays(r)).toContain(`with a revert commit of ${shortHash(last)} alone`);
    expect(files(r)).toEqual(['WORK.md']);
  });
});

describe('the title a task of several commits is squashed under', () => {
  it.each([
    ['typed as all its commits are, where the repo types its subjects', ['feat: add a list', 'fix: keep the order'], 'fix: work', 'fix: add a file'],
    ['the task’s own words, where its commits name no one type', ['feat: add a list', 'fix: keep the order'], 'work', 'add a file'],
    ['the task’s own words, where the repo types none', ['Add a list', 'Keep the order'], 'fix: work', 'add a file'],
  ] as const)('%s', async (_, history, subject, title) => {
    const r = await readyTask({ before: (repo) => { history.forEach((s) => git(repo, ['commit', '-q', '--allow-empty', '-m', s])); } }), more = subject.replace('work', 'more');
    commitMore(r.path);
    git(r.path, ['reset', '-q', '--soft', 'HEAD~2']);
    git(r.path, ['commit', '-q', '-m', subject, '--', 'WORK.md']);
    git(r.path, ['commit', '-q', '-m', more, '--', 'MORE.md']);
    const merged = await mergeTask({ store: r.store, bus: recording().bus }, r.repo, r.id);
    expect(merged.ok, merged.ok ? '' : merged.error).toBe(true);
    expect(git(r.repo, ['log', '-1', '--format=%B']).trim().split('\n\n').slice(0, 2)).toEqual([title, `- ${subject}\n- ${more}`]);
  });
});

// A room names its branch at its first prompt (`room-branch.ts rebranched`) while a read of it may be under way.
describe('a read of work whose branch is renamed under it', () => {
  /** A finished task whose checkout holds one commit past its base, and newer work of its landing branch merged in where
   *  `merged`. */
  const finishedOn = async (o: { readonly merged?: true } = {}) => {
    const { repo, w } = await workedCheckout('feat/old-name');
    writeFileSync(join(w.path, 'WORK.md'), 'the worker wrote this\n');
    git(w.path, ['add', 'WORK.md']);
    git(w.path, ['commit', '-q', '-m', 'work']);
    if (o.merged === true) {
      writeFileSync(join(repo, 'NEWER.md'), 'landed meanwhile\n');
      git(repo, ['add', 'NEWER.md']);
      git(repo, ['commit', '-q', '-m', 'newer work']);
      git(w.path, ['merge', '-q', '--no-edit', git(repo, ['rev-parse', 'HEAD']).trim()]);
    }
    const { store, id } = filedTask('add a file');
    fakeDone(store, id, { branch: w.branch, worktree: w.path, base: w.base, summary: 'did it', repo });
    return { repo, w, store, id };
  };
  type Finished = Awaited<ReturnType<typeof finishedOn>>;
  /** The rename as the room makes it: the ref moved, then the row written unless `row` is 'not yet' (between the two). */
  const rename = (f: Finished, row: 'written' | 'not yet'): Promise<string | null> => renamedBranch(f.w, () => {
    git(f.repo, ['branch', 'feat/new-name', f.w.branch]);
    git(f.repo, ['update-ref', '-d', `refs/heads/${f.w.branch}`]);
    if (row === 'written') f.store.updateTask(f.id, { branch: 'feat/new-name' });
    return Promise.resolve('feat/new-name');
  });
  /** The read, and what the repo's branches are after it. */
  const readOf = async (f: Finished) => {
    const read = await reviewChanges(f.store, f.repo, f.id);
    return { read: read.ok ? read.value.map((c) => c.file) : read.error, branches: git(f.repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/feat']).trim().split('\n') };
  };
  /** The read with the rename let in at the first daemon git call `at` matches, and that call: the place it fell. */
  const renamedAt = async (f: Finished, at: (args: readonly string[]) => boolean, row: 'written' | 'not yet') => {
    const real = daemon.daemonGit;
    let fell: readonly string[] = [];
    vi.spyOn(daemon, 'daemonGit').mockImplementation(async (path, args, io) => {
      if (fell.length === 0 && at(args)) {
        fell = args;
        await rename(f, row);
      }
      return real(path, args, io);
    });
    onTestFinished(() => { vi.restoreAllMocks(); });
    const read = await readOf(f);
    return { fell, ...read };
  };
  const WHOLE = { read: ['WORK.md'], branches: ['feat/new-name'] };
  const workOf = (f: Finished): string => git(f.w.path, ['rev-parse', 'HEAD']).trim();
  /** The branch the read forks from, as `results.ts baseOf` names it: the row's, else the repo's own. */
  const landingOf = (f: Finished): string => ((taskIn(f.store, f.id)?.landsOn ?? '') === '' ? git(f.repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim() : taskIn(f.store, f.id)?.landsOn ?? '');

  it.each([
    { row: 'written' as const }, { row: 'not yet' as const },
  ])('reads it whole, and makes no second branch, when it was renamed before the read began (row $row)', async ({ row }) => {
    const f = await finishedOn();
    await rename(f, row);
    expect(await readOf(f)).toEqual(WHOLE);
  });

  // Each place is the one call it names: the branch read in the checkout (`branch-aim.ts aimOf`), then, with the name
  // taken to its commit, where that commit forked (`diff-base.ts forkFrom`) and its tip (`laterFork`).
  const AIM = (f: Finished): readonly string[] => ['rev-parse', '--verify', '-q', `refs/heads/${f.w.branch}`];
  it.each([
    // Today the old name is made again: the read moved it after the rename took it away.
    { place: 'as its branch is read in the checkout', row: 'written' as const, merged: false, at: AIM },
    { place: 'as its branch is read in the checkout', row: 'not yet' as const, merged: false, at: AIM },
    // Today git's "unknown revision": the read moved it, then asked again of a name that was gone.
    { place: 'as where it forked is asked', row: 'not yet' as const, merged: false, at: (f: Finished): readonly string[] => ['merge-base', workOf(f), `refs/heads/${landingOf(f)}`] },
    { place: 'as the tip of a branch that took in newer work is read', row: 'not yet' as const, merged: true, at: (f: Finished): readonly string[] => ['rev-parse', '--verify', '--quiet', `${workOf(f)}^{commit}`] },
  ])('reads it whole, and makes no second branch, when the rename falls $place (row $row)', async ({ at, row, merged }) => {
    const f = await finishedOn(merged ? { merged: true } : {});
    const place = at(f);
    expect(await renamedAt(f, (args) => args.join(' ') === place.join(' '), row)).toEqual({ fell: place, ...WHOLE });
  });

  it('reads the work in its checkout where the user deleted its branch, and does not make the branch again', async () => {
    const f = await finishedOn();
    git(f.repo, ['update-ref', '-d', `refs/heads/${f.w.branch}`]);
    expect(await readOf(f)).toEqual({ read: ['WORK.md'], branches: [''] });
  });
});
