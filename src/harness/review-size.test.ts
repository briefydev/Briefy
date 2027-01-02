import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { KeptFile } from '../core/events.js';
import type { Finding } from '../core/hunks.js';
import { taskIn, type TaskRow } from '../memory/store.js';
import { branchedRepo, BRANCHED, commitFiles, fixtureRepo, gitSync, headSha } from '../workers/fixture.js';
import { reviewChanges } from './branch-diff.js';
import { bootHarness, filedTask, judgeSaying, recording } from './fixture.js';
import { changedLines, depthOf, notReviewed, SMALL_CHANGE_LINES, standsUnchanged, startFiledReview, unreadOn, waivedTrivial } from './review-size.js';
import { reviewMissing } from './reviewed.js';
import * as daemon from '../workers/daemon-git.js';
import { err } from '../core/result.js';
import { withSpec, type Spec } from './spec.js';

const SPEC: Spec = { size: 'small', files: [], follow: '', outOfScope: [], acceptance: [], omissions: [], interfaces: [], assumptions: [], answers: [], notes: [], dropped: [] };
const lines = (n: number): string => `${Array.from({ length: n }, (_, i) => `export const v${String(i)} = ${String(i)};`).join('\n')}\n`;

const rowOf = (h: ReturnType<typeof bootHarness>, id: string): TaskRow => {
  const row = taskIn(h.store, id);
  if (row === undefined) throw new Error('no row');
  return row;
};

/** A fix committed on the task's branch: resolves to the commit before it, the one its review had read. */
const fixedOn = async (repo: string, fix: Readonly<Record<string, string>>): Promise<string> => {
  gitSync(repo, ['checkout', '-q', BRANCHED.branch]);
  const reviewed = headSha(repo);
  await commitFiles(repo, fix, 'the fix');
  gitSync(repo, ['checkout', '-q', '-']);
  return reviewed;
};

/** A finished task on a real branch, sized as `size`, and what its depth comes to — with whether the judge was asked.
 *  `kept`: the files its verdict's passing check kept, as the runner records them. */
const measured = async (then: Readonly<Record<string, string>>, size: Spec['size'], repoOverride?: string, o: { readonly callable?: boolean; readonly full?: boolean; readonly own?: boolean; readonly owed?: boolean; readonly kept?: readonly KeptFile[]; readonly fix?: Readonly<Record<string, string>>; readonly since?: string; readonly found?: readonly Finding[] } = {}): Promise<{ readonly depth: string; readonly said: readonly string[]; readonly asked: number }> => {
  const { kept = [], fix, since, found = [], full, ...deps } = o;
  const h = bootHarness();
  const { repo, base } = await branchedRepo({ ...BRANCHED, then });
  const reviewed = fix === undefined ? undefined : await fixedOn(repo, fix);
  const read = reviewed === undefined ? {} : { previous: { tip: since ?? reviewed, findings: found } };
  const id = filedTask(h, withSpec('add the thing', { ...SPEC, size }), { branch: 'briefy/task-1', base, state: 'done', summary: 'done' });
  if (full === true) askedFull(h, id);
  if (kept.length > 0) h.store.appendEvent({ type: 'task.verified', taskId: id, passed: true, checks: [{ name: 'render', ok: true, evidence: 'rendered', rule: '', kept: [...kept] }], seq: 1, at: 1 });
  const { judge, asked } = judgeSaying({ depth: 'none' });
  const { bus, seen } = recording();
  const depth = await depthOf({ store: h.store, repo: repoOverride ?? repo, bus, judge, callable: true, ...read, ...deps }, rowOf(h, id));
  return { depth, said: seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : [])), asked: asked.depth.length };
};

/** The chat filed this task with the person's ask for a full review (`delegate` `review`). */
const askedFull = (h: ReturnType<typeof bootHarness>, id: string): void => {
  h.store.appendEvent({ type: 'task.created', taskId: id, brief: 'add the thing', compiled: null, review: 'full', seq: 9, at: rowOf(h, id).at, repo: '' });
};
const ASKED = 'review: full · you asked for a full review — a reviewer’s session reads the branch';

describe('how much review a finished change gets at medium: measured past a trivial one (task row 60)', () => {
  // A 328-line change was sized as 169 lines with its tests left out, and got a quick review: every line counts.
  it('counts every line a change moved, its tests and docs too', () => {
    expect(changedLines([{ file: 'src/a.ts', added: 10, removed: 2 }, { file: 'src/a.test.ts', added: 400, removed: 0 }, { file: 'tests/b.py', added: 50, removed: 0 }, { file: 'README.md', added: 3, removed: 1 }])).toBe(466);
  });

  it('a small change: one call on another model, said on the row, and no judge asked', async () => {
    const r = await measured({ ...BRANCHED.then, 'src/a.js': lines(20) }, 'small');
    expect(r).toEqual({ depth: 'one-call', said: ['review: quick · 21 lines changed, a small change — one call on another model'], asked: 0 });
  });

  // The final race, 2026-12-03: one model built and reviewed, so each of 8 changes got a full session, 7 of them small.
  it('a small change where the writer’s model is the only one: one call in a fresh session of it, said on the row', async () => {
    const r = await measured({ ...BRANCHED.then, 'src/a.js': lines(20) }, 'small', undefined, { own: true });
    expect(r).toEqual({ depth: 'one-call', said: ['review: quick · 21 lines changed, a small change — one call in a fresh session of the writer’s model'], asked: 0 });
  });

  // The final race, 2026-12-03: its one big change, 267 lines, took a second full session for a fix of 9.
  it('after a fix, measures what moved since the commit its verdict read; the whole change where that cannot be read', async () => {
    const big = { ...BRANCHED.then, 'src/a.js': lines(SMALL_CHANGE_LINES + 50) }, fix = { 'src/b.js': lines(8) };
    expect(await measured(big, 'large', undefined, { fix })).toEqual({ depth: 'one-call', said: ['review: quick · 8 lines changed since its review, a small change — one call on another model'], asked: 0 });
    expect(await measured(big, 'large', undefined, { fix, since: 'no-such-commit' })).toEqual({ depth: 'session', said: [`review: full · ${String(SMALL_CHANGE_LINES + 59)} lines changed, a big change — a reviewer reads the branch`], asked: 0 });
  });

  // The call after a fix is handed the fix's diff and the files it touches, and a must-fix it does not say again is
  // cleared: one on a file the fix left alone was never before it.
  it('after a fix, one call reads it only where it shows every file a must-fix stands on; else a session reads the branch', async () => {
    const stands = (path: string): readonly Finding[] => [{ path, line: 1, severity: 'must-fix', claim: 'the count is off by one' }];
    const fix = { 'src/b.js': lines(8) };
    expect((await measured({ ...BRANCHED.then, 'src/a.js': lines(20) }, 'small', undefined, { fix, found: stands('src/b.js') })).said).toEqual(['review: quick · 8 lines changed since its review, a small change — one call on another model']);
    expect(await measured({ ...BRANCHED.then, 'src/a.js': lines(20) }, 'small', undefined, { fix, found: stands('src/a.js') })).toEqual({ depth: 'session', said: ['review: 29 lines changed — a reviewer reads the branch'], asked: 0 });
    // One about the whole change stands on no file a fix could show.
    expect((await measured({ ...BRANCHED.then, 'src/a.js': lines(20) }, 'small', undefined, { fix, found: stands('') })).depth).toBe('session');
  });

  // Task row 107: the dry run has no model, and "one call on another model" was a promise it then broke.
  it('a small change with no model to call: a session, said as one', async () => {
    const r = await measured({ ...BRANCHED.then, 'src/a.js': lines(20) }, 'small', undefined, { callable: false });
    expect(r).toEqual({ depth: 'session', said: ['review: 21 lines changed — a reviewer reads the branch'], asked: 0 });
  });

  it(`a big change — past ${String(SMALL_CHANGE_LINES)} lines, its tests counted — a reviewer's session`, async () => {
    const r = await measured({ ...BRANCHED.then, 'src/a.js': lines(100), 'src/a.test.js': lines(SMALL_CHANGE_LINES - 90) }, 'large');
    expect(r.depth).toBe('session');
    expect(r.said).toEqual([`review: full · ${String(SMALL_CHANGE_LINES + 11)} lines changed, a big change — a reviewer reads the branch`]);
    expect(r.asked).toBe(0);
  });

  it('a trivial change, or one whose diff cannot be read, keeps the judge’s call', async () => {
    expect(await measured({ ...BRANCHED.then, 'src/a.js': lines(400) }, 'trivial')).toMatchObject({ depth: 'none', asked: 1 });
    expect(await measured({ ...BRANCHED.then }, 'small', '/nonexistent-repo-for-row-60')).toMatchObject({ depth: 'none', asked: 1 });
  });

  it('a trivial change whose read is owed is measured, or a session’s where its diff cannot be read, and no judge is asked', async () => {
    const owed = { owed: true };
    expect(await measured({ ...BRANCHED.then, 'src/a.js': lines(20) }, 'trivial', undefined, owed)).toMatchObject({ depth: 'one-call', asked: 0 });
    expect(await measured({ ...BRANCHED.then }, 'trivial', '/nonexistent-repo-for-row-60', owed)).toMatchObject({ depth: 'session', asked: 0 });
  });

  // "The judge read this change as its own review" said a read had happened; nothing reads a trivial change.
  it('says plainly that the change was not reviewed, and why', () => {
    const trivial = withSpec('rename the branch', { ...SPEC, size: 'trivial' });
    expect(notReviewed(trivial)).toBe('not reviewed: the task was sized as trivial, and a trivial change gets no review');
    expect(notReviewed(withSpec('add the thing', SPEC))).toBe('not reviewed: the judge saw the task line and the report, not the diff, and asked for no review');
  });
});

// The walk of 2026-11-29: a new user asked for a 30-second Short, the task moved 83 code lines and kept a 15-second
// film, and the quick read of those lines passed it. The lines measure code; what a task made is a session's to open.
describe('a task that made a file is read by a reviewer session, whatever its lines and its size', () => {
  const FILM: KeptFile = { path: 'out/final.mp4', sha256: 'ab'.repeat(32), bytes: 4096, at: 'ab/abab/final.mp4', facts: { seconds: 15, width: 1080, height: 1920, sound: true }, sheet: 'ab/abab/sheet.png' };
  const DECK: KeptFile = { path: 'out/pitch.pptx', sha256: 'cd'.repeat(32), bytes: 9000, facts: { slides: 7 } };
  const PDF: KeptFile = { path: 'out/brief.pdf', sha256: 'ef'.repeat(32), bytes: 9000, facts: { pages: 3 }, sheet: 'ef/efef/sheet.png' };
  /** What its row says, where it made one file of this kind: the picture Briefy drew of it is opened, or, where Briefy
   *  draws none (a .pptx deck, a workbook), what Briefy measured of it is checked — never a promise to open the unopenable. */
  const madeSaid = (kind: string, looks = true): string => `review: full · it made a ${kind} — a reviewer ${looks ? 'opens its picture and checks it' : 'checks what Briefy measured of it'} against what was asked`;
  /** The live task's change: 82 lines of code and the README's one. */
  const SHORT = { ...BRANCHED.then, 'src/cut.js': lines(82) };

  it('a film kept over 83 code lines: a session, said on its row, and no judge asked — the same change keeping nothing gets one call, as today', async () => {
    expect(await measured(SHORT, 'small', undefined, { kept: [FILM] })).toEqual({ depth: 'session', said: [madeSaid('film')], asked: 0 });
    expect(await measured(SHORT, 'small')).toEqual({ depth: 'one-call', said: ['review: quick · 83 lines changed, a small change — one call on another model'], asked: 0 });
  });

  it.each([
    ['a deck', [DECK], madeSaid('deck', false)],
    ['a PDF', [PDF], madeSaid('PDF')],
    ['a film and a deck', [FILM, DECK], 'review: full · it made 2 files — a reviewer opens the pictures Briefy drew and checks them against what was asked'],
    ['two decks', [DECK, { ...DECK, path: 'out/two.pptx', sha256: '12'.repeat(32) }], 'review: full · it made 2 files — a reviewer checks what Briefy measured of them against what was asked'],
  ] as const)('%s kept counts the same', async (_what, kept, said) => {
    expect(await measured(SHORT, 'small', undefined, { kept })).toEqual({ depth: 'session', said: [said], asked: 0 });
  });

  it('a trivial task that kept a film is still a session’s: no judge asked, its diff unread', async () => {
    expect(await measured(SHORT, 'trivial', undefined, { kept: [FILM] })).toEqual({ depth: 'session', said: [madeSaid('film')], asked: 0 });
    expect(await measured(SHORT, 'trivial', '/nonexistent-repo-for-a-film', { kept: [FILM] })).toEqual({ depth: 'session', said: [madeSaid('film')], asked: 0 });
  });

  // "Have someone review it properly" got a 19-second quick read of a small change, and a trivial one is waived unread.
  it('a change the person asked to have reviewed in depth: a session however small, and a trivial one is not waived', async () => {
    expect(await measured({ ...BRANCHED.then, 'src/a.js': lines(20) }, 'small', undefined, { full: true })).toEqual({ depth: 'session', said: [ASKED], asked: 0 });
    const h = bootHarness();
    const id = filedTask(h, withSpec('trim the film', { ...SPEC, size: 'trivial' }), { branch: 'briefy/task-1', state: 'done' });
    expect(waivedTrivial(h.store, rowOf(h, id))).toBe(true);
    askedFull(h, id);
    expect(waivedTrivial(h.store, rowOf(h, id))).toBe(false);
  });

  // With own calls on, a trivial task is waived before any depth is read (`review.ts bySize`): only while it made nothing.
  it('a trivial task is waived only while it made nothing — a verdict that did not pass kept nothing', () => {
    const h = bootHarness();
    const id = filedTask(h, withSpec('trim the film', { ...SPEC, size: 'trivial' }), { branch: 'briefy/task-1', state: 'done' });
    h.store.appendEvent({ type: 'task.verified', taskId: id, passed: false, checks: [{ name: 'render', ok: false, evidence: 'too short', rule: '' }], seq: 1, at: 1 });
    expect(waivedTrivial(h.store, rowOf(h, id))).toBe(true);
    h.store.appendEvent({ type: 'task.verified', taskId: id, passed: true, checks: [{ name: 'render', ok: true, evidence: 'rendered', rule: '', kept: [FILM] }], seq: 2, at: 2 });
    expect(waivedTrivial(h.store, rowOf(h, id))).toBe(false);
  });
});

describe('what a branch no review found a change on holds over the branch it lands on', () => {
  /** A finished task on a branch holding `work` over main, its row's base `at` that branch. */
  const finishedOn = async (work: Readonly<Record<string, string>>, at: 'fork' | 'tip', landsOn = 'main') => {
    const h = bootHarness();
    const { repo, base } = await branchedRepo({ ...BRANCHED, then: work });
    const id = filedTask(h, 'add the thing', { branch: BRANCHED.branch, base: at === 'fork' ? base : gitSync(repo, ['rev-parse', BRANCHED.branch]), landsOn, state: 'done' });
    const row = rowOf(h, id);
    return { repo, row, read: (folder = repo) => unreadOn({ repo: folder }, row) };
  };

  it('a branch with its fork’s files holds no change, a lock file alone is one no review reads', async () => {
    const s = await finishedOn({ 'package-lock.json': '{}\n' }, 'fork');
    expect(await s.read()).toBe('quiet');
    gitSync(s.repo, ['checkout', '-q', BRANCHED.branch]);
    gitSync(s.repo, ['rm', '-q', 'package-lock.json']);
    gitSync(s.repo, ['commit', '-qm', 'take it back']);
    expect(await s.read()).toBe('unchanged');
  });

  // The rest of a task handed on near its cap starts at the capped tip: it added nothing, and all of it still lands.
  it('work the branch carries from before its row began is no such ending', async () => {
    const s = await finishedOn(BRANCHED.then, 'tip');
    expect(headSha(s.repo)).not.toBe(s.row.base);
    expect(await s.read()).toBeNull();
  });

  it('a landing branch that moved on is read from where the work left it', async () => {
    const s = await finishedOn(BRANCHED.then, 'fork');
    await commitFiles(s.repo, { 'later.txt': 'later\n' }, 'main moved');
    expect(await s.read()).toBeNull();
  });

  it('says nothing where git cannot tell', async () => {
    const s = await finishedOn(BRANCHED.then, 'tip');
    expect(await s.read('/nonexistent-repo-for-unread')).toBeNull();
  });
});

// A repair's review reads its resolutions alone; where that read is empty, git says by each merge whether it met a
// conflict: none did, and nothing was left to resolve, or one did and the merge kept it as git wrote it.
describe('a repair of a conflict, read by its resolutions', () => {
  /** git's own step, which exits non-zero on the conflict the test wants. */
  const tried = (repo: string, args: readonly string[]): void => { spawnSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args]); };
  type How = 'resolved' | 'clean' | 'markers' | 'rebase' | 'lock';
  /** The task changes a.txt and adds b.txt (only a lock file where `how` is lock); the landing changes a.txt too (c.txt
   *  where `how` is clean); the repair, cut from the landing's tip, brings the task in: merged and resolved, merged clean,
   *  merged with the conflict committed as git wrote it, or picked onto the tip, resolved. */
  const repairOn = async (how: How, origin: 'land' | 'merge-fix') => {
    const h = bootHarness();
    const repo = await fixtureRepo({ 'a.txt': 'base\n', 'c.txt': 'c\n' }, 'base');
    gitSync(repo, ['checkout', '-q', '-b', 'feat/work']);
    await commitFiles(repo, how === 'lock' ? { 'package-lock.json': '{}\n' } : { 'a.txt': 'task\n', 'b.txt': 'more\n' }, 'the task');
    gitSync(repo, ['checkout', '-q', 'main']);
    await commitFiles(repo, how === 'clean' ? { 'c.txt': 'moved\n' } : { 'a.txt': 'main\n' }, 'the landing moved');
    const base = headSha(repo);
    gitSync(repo, ['checkout', '-q', '-b', 'fix/merge']);
    tried(repo, how === 'rebase' || how === 'lock' ? ['cherry-pick', 'feat/work'] : ['merge', '-q', '--no-edit', 'feat/work']);
    if (how === 'resolved' || how === 'rebase') writeFileSync(`${repo}/a.txt`, 'task and main\n');
    if (how === 'resolved' || how === 'rebase' || how === 'markers') { gitSync(repo, ['add', '-A']); gitSync(repo, ['commit', '-q', '-m', 'keep both sides']); }
    gitSync(repo, ['checkout', '-q', 'main']);
    const id = filedTask(h, 'keep both sides', { branch: 'fix/merge', base, landsOn: 'main', state: 'done' }, { kind: origin, ref: '' });
    return { h, repo, id };
  };
  /** What its review lists, and the ending an empty read of it comes to. */
  const readOf = async (how: How, origin: 'land' | 'merge-fix') => {
    const { h, repo, id } = await repairOn(how, origin);
    const read = await reviewChanges(h.store, repo, id);
    return { files: read.ok ? read.value.map((c) => c.file) : read.error, unread: await unreadOn({ repo }, rowOf(h, id)) };
  };
  const HELD = 'not reviewed: its merge committed the conflict in a.txt as git wrote it, so there is no resolution to read';
  /** git's answer to every merge-tree: a conflict in a.txt, as its exit and its output say one. */
  const conflicted = (): void => {
    const real = daemon.daemonGit;
    vi.spyOn(daemon, 'daemonGit').mockImplementation((path, args, io) => (args[0] === 'merge-tree' ? Promise.resolve(err(Object.assign(new Error('conflict'), { code: 1, stdout: 'tree\0a.txt\0' }))) : real(path, args, io)));
    onTestFinished(() => { vi.restoreAllMocks(); });
  };

  it.each(['land', 'merge-fix'] as const)('reads only the resolution of a merge that resolved a conflict (%s)', async (origin) => {
    expect((await readOf('resolved', origin)).files).toEqual(['a.txt']);
  });

  it.each(['land', 'merge-fix'] as const)('says nothing was left to resolve where the merge met no conflict (%s)', async (origin) => {
    expect(await readOf('clean', origin)).toEqual({ files: [], unread: 'clean' });
  });

  // Its read shows the markers wherever git labels them otherwise than the worker's merge did; where it shows nothing,
  // this is the ending, a hold in its own words. Never nothing to review.
  it.each(['land', 'merge-fix'] as const)('holds, in those words, a merge that committed the conflict as git wrote it (%s)', async (origin) => {
    expect((await readOf('markers', origin)).unread).toEqual({ held: HELD });
  });

  it('reads a repair made by rebase whole: no merge on its line shows its resolution alone', async () => {
    expect((await readOf('rebase', 'merge-fix')).files).toEqual(['a.txt', 'b.txt']);
  });

  it('asks a repair with no merge on its line what any change is asked: a lock file alone is quiet', async () => {
    expect(await readOf('lock', 'merge-fix')).toEqual({ files: [], unread: 'quiet' });
  });

  // A saved review started again after a restart reads nothing, and the hold is said on the reviewed task after the empty
  // read's own word, as the live road says it; nothing asks it again from here.
  it('says the hold on the reviewed task where a saved review started again finds nothing to read', async () => {
    const { h, repo, id } = await repairOn('clean', 'merge-fix');
    conflicted();
    const { bus, seen } = recording();
    const review = filedTask(h, `review #${id}`, { reviewOf: id, mode: 'review', state: 'queued' });
    let started = 0;
    await startFiledReview({ store: h.store, repo, bus }, rowOf(h, review), () => { started += 1; });
    const said = reviewMissing({ taskId: id, reviewTaskId: review, why: HELD });
    expect([started, rowOf(h, id).lastAction, seen.filter((e) => e.type === 'task.alert' && e.taskId === id).map((e) => e.type === 'task.alert' && e.detail)]).toEqual([0, said, ['review: none · no changes to review', said]]);
  });
});

// The fifth walk's fix, its other half: a leg that changed nothing says what of its review still stands
// (`review.test.ts`) — but a must-fix a fix still on its way took is that fix's, and "no fix task" over it was false.
describe('what a leg that changed nothing says of a must-fix a fix took', () => {
  it.each([
    ['still on its way: nothing is said', 'queued', ['as it was', 0]],
    ['failed: it took nothing away, and the line stands', 'failed', ['1 must-fix standing, no fix task — nothing changed since its review · /review 1 reads them', 1]],
  ] as const)('a fix %s', (_what, state, said) => {
    const h = bootHarness();
    const { bus, seen } = recording();
    const found = [{ path: 'src/a.ts', line: 3, severity: 'must-fix', claim: 'the proof fails', fix: '2' }];
    const id = filedTask(h, 'add the thing', { branch: 'briefy/task-1', state: 'done', summary: 'done', reviewFindings: JSON.stringify(found) });
    filedTask(h, 'fix the proof', { branch: 'briefy/task-2', state, reviewOf: id });
    const was = rowOf(h, id).lastAction;
    standsUnchanged({ store: h.store, repo: '', bus }, rowOf(h, id));
    const now = rowOf(h, id).lastAction;
    expect([now === was ? 'as it was' : now, seen.filter((e) => e.type === 'task.alert' && e.kind === 'no-take').length]).toEqual(said);
  });
});
