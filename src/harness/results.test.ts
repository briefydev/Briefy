// How a command on one piece of work finds its row (2026-11-24): `/diff`, `/pr` and `/drop` listed every task for it, and a
// listed row reads each field the listing does not keep back from the store, the whole row every time (`task-state.ts`).
// And what a merge does with the files its task's checks kept (`kept-saved.ts`): saves them into the project's Exports/.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EventBus, KeptFile, Stamped } from '../core/events.js';
import { CHECKS_RED, NOT_CHECKED } from '../core/made.js';
import { paths } from '../core/paths.js';
import { err, ok } from '../core/result.js';
import { taskRows, type Store } from '../memory/store.js';
import { tempDir } from '../workers/fixture.js';
import { freshStore, recording } from './fixture.js';
import { saveDraft } from './kept-saved.js';
import { fakeDone } from './completion-fixture.js';
import { mergeTask, withBranch } from './results.js';
import { board, branchOf, commitMore, git, keptBy, keptInStore, readyTask, type Ready } from './task-fixture.js';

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
