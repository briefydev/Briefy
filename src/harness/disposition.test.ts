import { recordExistingGoalParts } from './accepted-goal-fixture.js';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { ADAPTER_IDS } from '../workers/adapter.js';
import { identityOf as identity } from '../workers/adapter.js';
import { commitFiles, fixtureRepo, gitSync } from '../workers/fixture.js';
import type { EventBus, Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { emptyReport, type Report } from '../workers/report.js';
import * as gitOutput from '../core/git-output.js';
import { goalIn, taskIn, taskRows, type Store } from '../memory/store.js';
import type { TaskPatch } from '../memory/store-tasks.js';
import { DECLARATION, declarationText } from './checks.js';
import { createDisposition, disposeOf, type DispositionInput, type DispositionOptions } from './disposition.js';
import { finishedBefore, finishedBeforeNews, redAgain } from '../core/words.js';
import { valuesOf } from '../core/result.js';
import { filedTask, freshStore, markCutOff, markRemoved, recordedHarness, recording, settled } from './fixture.js';
import { fakeDone, fakeGoalDone } from './completion-fixture.js';
import type { Profile } from './modes.js';
import * as checks from './checks.js';
import { findingsOf } from './findings.js';
import { continueReviewFeedback, fixInSession } from './fix-line.js';
import * as mergeWait from './merge-wait.js';
import * as landed from './landed.js';
import * as history from '../workers/branch-history.js';
import * as landsOn from './lands-on.js';
import { createLandFix, refusedLanding } from './land-fix.js';
import { blockingIn, leftUnfixed } from './severity.js';
import type { SessionTeller } from './tell-card.js';
import { heldInShadow } from './shadow.js';
import * as mergeCard from './merge-card.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Disposition fixtures carry a real immutable prose diff; code without executed proof is tested separately. */
const reviewableProse = async (store: Store, cwd: string, id: string): Promise<void> => {
  const row = taskIn(store, id);
  if (!row?.branch) throw new Error('missing fixture branch');
  if (gitSync(cwd, ['branch', '--list', row.branch]).trim() === '') {
    gitSync(cwd, ['checkout', '-qb', row.branch]);
    await commitFiles(cwd, { 'README.md': `Work for task #${id}\n` }, 'document the work');
    gitSync(cwd, ['checkout', '-q', 'main']);
  }
  const base = gitSync(cwd, ['merge-base', 'main', row.branch]).trim();
  const saved = fakeDone(store, id, { repo: cwd, base });
  if (!saved.ok) throw saved.error;
};

/** A task that has earned a take: every gate green, on the one dial that means "act without asking". */
const takeable: DispositionInput = { profile: 'full-auto', state: 'done', blocking: 0, wroteIt: ['codex'], reviewedBy: 'raw-openai', declaredChecks: 2, goalId: null };

describe('disposeOf', () => {
  it('takes work that every gate already passed', () => {
    expect(disposeOf(takeable)).toEqual({ take: true, why: 'verified · independently reviewed · no blockers · checks declared' });
  });

  it('never takes on a dial that did not ask for it', () => {
    for (const profile of ['manual', 'auto-edits', 'plan'] as const) {
      const v = disposeOf({ ...takeable, profile });
      expect(v.take).toBe(false);
      expect(v.why).toContain(profile);
    }
  });

  it('never takes a blocked diff, whatever the dial says', () => {
    expect(disposeOf({ ...takeable, blocking: 1 })).toEqual({ take: false, why: 'review found 1 must-fix — they wait for you' });
  });

  // T57: `blockers` counted `severity === 'blocker'` alone, so a review that found four `must-fix` left this
  // gate reading zero and `full-auto` merged the diff unattended. It reads the whole blocking set now.
  it('a must-fix blocks the take exactly as a blocker does', () => {
    expect(disposeOf({ ...takeable, blocking: 4 }).take).toBe(false);
    expect(disposeOf({ ...takeable, blocking: 4 }).why).toContain('4 must-fix');
  });

  it('what blocks outranks the dial, so the reason names it and not the profile', () => {
    expect(disposeOf({ ...takeable, profile: 'manual', blocking: 2 }).why).toContain('must-fix');
  });

  // With the declared checks green, the review's placement is a note on the merge, never a hold.
  it('takes work a model reviewed of itself, with that said as a note', () => {
    const self = { ...takeable, reviewedBy: 'codex' };
    expect(disposeOf(self)).toMatchObject({ take: true });
    expect(disposeOf(self).why).toContain('not independent');
  });

  it('the blocker this gate shipped with: a rotated task is judged on every model that ran it', () => {
    // Written on codex, rotated at 60% of the window to raw-openai, so the row says raw-openai. The review
    // avoids raw-openai and lands on codex — which wrote the first half. Comparing against the row alone
    // called that independent and merged it unattended (R20 review).
    const rotated = { ...takeable, wroteIt: ['codex', 'raw-openai'], reviewedBy: 'codex' };
    expect(disposeOf(rotated).take).toBe(true);
    expect(disposeOf(rotated).why).toContain('note: reviewed by codex, which also wrote part of this');
  });

  it('notes when it cannot tell who wrote or who reviewed', () => {
    expect(disposeOf({ ...takeable, reviewedBy: '' }).take).toBe(true);
    expect(disposeOf({ ...takeable, reviewedBy: '' }).why).toContain('note: cannot tell which model wrote this');
    expect(disposeOf({ ...takeable, wroteIt: [] }).take).toBe(true);
  });

  it('takes where the project declares no checks, says so in its why, and adds no note', () => {
    expect([disposeOf({ ...takeable, declaredChecks: 0 }).take, disposeOf({ ...takeable, declaredChecks: 0 }).note]).toEqual([true, undefined]);
    expect(disposeOf({ ...takeable, declaredChecks: 0 }).why).toContain('no checks declared');
  });

  it('never takes unverified work', () => {
    for (const state of ['running', 'failed', 'parked', 'merged']) {
      expect(disposeOf({ ...takeable, state }).take).toBe(false);
    }
  });

  it("never takes a goal's task, which merges as one", () => {
    expect(disposeOf({ ...takeable, goalId: 'g1' }).why).toContain('goal g1');
  });

  // With the queue off, a publishing repo used to bypass the goal hold and open a PR for every member.
  it('holds a goal member, preserving other dispositions', () => {
    const member = { ...takeable, goalId: 'g1' };
    expect(disposeOf(member)).toEqual({ take: false, why: 'part of goal g1, which merges as one' });
    expect(disposeOf({ ...member, blocking: 1 }).why).toContain('review found 1 must-fix');
    expect(disposeOf({ ...member, profile: 'auto-edits' }).why).toContain('profile auto-edits');
    expect(disposeOf(takeable).take).toBe(true);
  });

  it('always says why, so a hold is never a silent nothing', () => {
    const inputs: DispositionInput[] = [takeable, { ...takeable, blocking: 1 }, { ...takeable, profile: 'manual' }, { ...takeable, reviewedBy: 'codex' }, { ...takeable, declaredChecks: 0 }, { ...takeable, state: 'failed' }, { ...takeable, goalId: 'g2' }];
    for (const i of inputs) expect(disposeOf(i).why).not.toBe('');
  });
});

// A11: identity is adapter *and* model. Judging on the adapter alone told a developer with one vendor that its
// bigger model reviewing its smaller one was "not independent", which is false — they are different models and
// they fail differently. The adapter id is read from the live list (R18 keeps vendor names out of here).
const [VENDOR = ''] = ADAPTER_IDS;

describe('independence is a fact about models, not about vendors', () => {
  it('takes work one model wrote and a different model of the same vendor reviewed', () => {
    const oneVendor = { ...takeable, wroteIt: [identity(VENDOR, 'small')], reviewedBy: identity(VENDOR, 'large') };
    expect(disposeOf(oneVendor).take).toBe(true);
  });

  it('still says the same model reviewing itself is not independent', () => {
    const itself = { ...takeable, wroteIt: [identity(VENDOR, 'small')], reviewedBy: identity(VENDOR, 'small') };
    expect(disposeOf(itself).take).toBe(true);
    expect(disposeOf(itself).why).toContain('not independent');
  });

  it('says so when the model is unknown: the adapter stands in, the old way', () => {
    const unknown = { ...takeable, wroteIt: [identity(VENDOR, '')], reviewedBy: identity(VENDOR, '') };
    expect(disposeOf(unknown).why).toContain('not independent');
  });
});

// R20 review, twice over: this gate has now been broken in two different ways, so the cases that matter are the
// ones where the two sides know *different* amounts about what ran.
describe('a leg whose model is unknown still collides', () => {
  it('notes when an earlier rotated leg is a bare adapter and the reviewer names a model', () => {
    // The task rotated: the last leg's model is on the row, the earlier leg's is not. A reviewer landing on the
    // earlier adapter must not slip through just because it can name its own model.
    const rotated = { ...takeable, wroteIt: [VENDOR, identity('raw-openai', 'large')], reviewedBy: identity(VENDOR, 'small') };
    expect(disposeOf(rotated).take).toBe(true);
    expect(disposeOf(rotated).why).toContain('not independent');
  });

  it('notes when the reviewer is a bare adapter and the writer named a model', () => {
    const unknownReview = { ...takeable, wroteIt: [identity(VENDOR, 'small')], reviewedBy: VENDOR };
    expect(disposeOf(unknownReview).why).toContain('not independent');
  });

  it('still takes when both sides name a model and the models differ (A11)', () => {
    const bothKnown = { ...takeable, wroteIt: [identity(VENDOR, 'small')], reviewedBy: identity(VENDOR, 'large') };
    expect(disposeOf(bothKnown).take).toBe(true);
  });
});

// Proof run 18 (2026-09-30): the daemon died with a PR in flight, and the task it was for — done, reviewed, clear — was
// never taken again. A restart takes up what full-auto meant to take and had not, and says the rest once.
describe('what a restart picks up again', () => {

  // The review of PR #27 (2026-12-10): a fix on its way, or work since its review read it, is no spent retry — a restart
  // would have merged commits nobody read. A done fix that never reached the branch lands nothing unreviewed.
  it('is over only with no fix on its way, and the branch at the commit its review read', async () => {
    const store = freshStore(), cwd = await fixtureRepo({ 'README.md': 'base\n' }, 'base');
    const id = filedTask({ store }, 'the work', { state: 'done', branch: 'task/w', repo: cwd });
    gitSync(cwd, ['checkout', '-qb', 'task/w']);
    await commitFiles(cwd, { 'a.txt': 'work\n' }, 'work');
    gitSync(cwd, ['checkout', '-qb', 'fix/w']);
    await commitFiles(cwd, { 'a.txt': 'fixed\n' }, 'fix');
    gitSync(cwd, ['checkout', '-q', 'main']);
    const row = taskIn(store, id);
    if (row === undefined) throw new Error('the task disappeared');
    const fix = filedTask({ store }, 'fix the work', { state: 'running', branch: 'fix/w', repo: cwd, reviewOf: id, mode: 'implement' });
    const readAt = (): void => { store.updateTask(id, { review: { state: 'reviewed', blocking: 1, other: 0, confidence: null, upTo: gitSync(cwd, ['rev-parse', 'task/w']).trim() } }); };
    const over = (): Promise<boolean> => mergeWait.retryOver(cwd, store, taskIn(store, id) ?? row, { fixTaskId: '' });
    readAt();
    const fixing = await over();
    store.updateTask(fix, { state: 'failed' });
    const unlanded = await over();
    gitSync(cwd, ['branch', '-f', 'task/w', 'fix/w']);
    expect([fixing, unlanded, await over()]).toEqual([false, true, false]);
  });

  /** A finished task of `cwd`'s on its way to main, reviewed clear on `bus` unless `reviewed` is false, its take reading no
   *  merge queue — and, as a daemon that stopped while full-auto meant to take it leaves it, marked, unless `mark` is false. */
  const finishedReviewed = async (store: Store, cwd: string, o: { readonly goalId?: string; readonly bus?: EventBus; readonly mark?: false; readonly reviewed?: false } = {}): Promise<string> => {
    const { goalId } = o;
    const id = filedTask({ store }, 'finished work', { state: 'done', branch: 'task/finished', landsOn: 'main', adapter: 'codex', repo: cwd, ...(goalId === undefined ? {} : { goalId }) });
    await reviewableProse(store, cwd, id);
    vi.spyOn(checks, 'vouchingFor').mockResolvedValue({ declared: 1, added: [] });
    vi.spyOn(landsOn, 'landingOf').mockResolvedValue(ok('main'));
    const runGit = gitOutput.git;
    vi.spyOn(gitOutput, 'git').mockImplementation((cwd, args, ...rest) => args[0] === 'config' && args.includes('briefy.queue') ? Promise.resolve(err('queue off')) : runGit(cwd, args, ...rest));
    if (o.reviewed !== false) reviewClear(o.bus ?? recording(store).bus.forRepo(cwd), id);
    if (o.mark !== false) store.markDeciding(id, 1);
    return id;
  };
  const reviewClear = (bus: EventBus, taskId: string): void => { bus.emit({ type: 'task.reviewed', taskId, reviewTaskId: '', adapter: 'raw-openai', blockers: 0, blocking: 0, fixTaskId: '', findings: [] }); };
  /** A fresh store and a one-file repo, and finished work in it that a review cleared. */
  const finishedAt = async (): Promise<{ readonly store: Store; readonly cwd: string; readonly id: string }> => {
    const store = freshStore(), cwd = await fixtureRepo({ 'README.md': 'base\n' }, 'base');
    return { store, cwd, id: await finishedReviewed(store, cwd) };
  };
  // A must-fix sent back into the task's session, and the daemon stopped: the restart decides the work again — taken
  // once that round changed nothing, never while it is still owed (the review of PR #27, 2026-12-10). A must-fix past its
  // one retry is taken too, and a take whose merge throws says so on the row: it was silent, its must-fix a note.
  const OWED = 'review feedback pending for task #1 — continuing in its saved session';
  const LATE = 'fix task #2 takes the must-fix its own session did not';
  it.each<{ readonly what: string; readonly said: string; readonly merges: number; readonly inSession?: true; readonly after?: string; readonly fix?: TaskPatch }>([
    { what: 'its round changed nothing', said: 'finished', merges: 1, inSession: true },
    { what: 'its round is still owed', said: OWED, merges: 0, inSession: true },
    { what: 'its retry is over and its merge throws', said: 'finished', merges: 1, after: 'not taken — the merge crashed' },
    // Its session took nothing, so a fix task did, and that task says where the round is (`merge-wait.ts roundOf`).
    { what: 'its late fix still runs', said: LATE, merges: 0, inSession: true, fix: { state: 'running' } },
    { what: 'its late fix was stopped by you', said: LATE, merges: 0, inSession: true, fix: { state: 'failed', stopReason: 'stopped by you' } },
    { what: 'its late fix was dropped', said: LATE, merges: 0, inSession: true, fix: { state: 'dropped' } },
    { what: 'its late fix failed', said: LATE, merges: 1, inSession: true, fix: { state: 'failed' } },
  ])('decides again on a restart work whose must-fix went into its session: $what', async (c) => {
    const { store, cwd, id } = await finishedAt();
    const upTo = gitSync(cwd, ['rev-parse', 'task/finished']).trim();
    store.updateTask(id, { lastAction: c.said, review: { state: 'reviewed', blocking: 1, other: 0, confidence: null, upTo }, reviewFindings: JSON.stringify([{ path: 'a.ts', line: 1, severity: 'must-fix', claim: 'x' }]) });
    recording(store).bus.forRepo(cwd).emit({ type: 'task.reviewed', taskId: id, reviewTaskId: '', adapter: 'raw-openai', blockers: 1, blocking: 1, fixTaskId: '', ...(c.inSession === true ? { inSession: true } : {}), findings: [] });
    if (c.fix !== undefined) filedTask({ store }, 'fix the must-fix', { reviewOf: id, mode: 'implement', repo: cwd, ...c.fix });
    const merge = vi.fn(() => (c.after === undefined ? Promise.resolve(ok('merged')) : Promise.reject(new Error('the merge crashed'))));
    try {
      const git = vi.mocked(gitOutput.git).mockClear();
      await booted(store, cwd, { merge, quiet: async () => {
        // A decision opens by reading the branch as the boot starts it: none read is none under way, with nothing to wait out.
        await settled();
        expect(git.mock.calls.some(([, args]) => args[0] === 'rev-parse')).toBe(c.merges > 0);
        await vi.waitFor(() => { expect(merge).toHaveBeenCalledTimes(c.merges); });
      } });
      await vi.waitFor(() => { expect([merge.mock.calls.length, taskIn(store, id)?.lastAction]).toEqual([c.merges, c.after ?? c.said]); });
    } finally {
      vi.restoreAllMocks();
      store.close();
    }
  });
  it.each(['a cut-off phone’s', 'the user’s own'])('takes after a restart finished work that is not a cut-off phone’s, and says once what lands one: %s', async (whose) => {
    const { store, cwd, id } = await finishedAt(), merge = vi.fn(() => Promise.resolve(ok('merged'))), held = whose !== 'the user’s own', alerts: string[] = [];
    if (held) markCutOff(store, id);
    const says = `not taken — a phone that was cut off started it: /merge ${id} lands it, /pr ${id} opens a pull request`;
    const boot = (): Promise<void> => booted(store, cwd, { merge, beside: (bus) => ({ stop: bus.subscribe((e) => { if (e.type === 'task.alert' && e.kind === 'no-take') alerts.push(e.detail); }) }), quiet: async () => {
      await vi.waitFor(() => { expect(held ? taskIn(store, id)?.lastAction : merge.mock.calls.length).toBe(held ? says : 1); });
      await settled();
    } });
    try {
      await boot();
      if (held) await boot();
      expect([merge.mock.calls.length, alerts]).toEqual(held ? [0, [says]] : [1, []]);
    } finally {
      vi.restoreAllMocks();
      store.close();
    }
  });
  // The user took it off the board: nothing lands it unasked, and the row alone says so, once, as no news.
  it.each(['at a restart', 'when a review ends after the removal'])('takes nothing the user removed from the board, said once on its row: %s', async (when) => {
    const { store, cwd, id } = await finishedAt(), merge = vi.fn(() => Promise.resolve(ok('merged'))), kinds: string[] = [];
    markRemoved(store, id);
    const line = `not taken — you removed it from the board — /merge ${id} lands it`;
    const beside = (bus: EventBus): { readonly stop: () => void } => {
      const stop = bus.subscribe((e) => { if (e.type === 'task.alert' && (e.kind === 'no-take' || e.kind === 'shadow-held')) kinds.push(e.kind); });
      if (when !== 'at a restart') bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: '', adapter: 'raw-openai', blockers: 0, blocking: 0, fixTaskId: '', findings: [] });
      return { stop };
    };
    try {
      await booted(store, cwd, { merge, beside, quiet: async () => { await vi.waitFor(() => { expect(taskIn(store, id)?.lastAction).toBe(line); }); await settled(); } });
      expect([merge.mock.calls.length, kinds]).toEqual([0, ['shadow-held']]);
    } finally { vi.restoreAllMocks(); store.close(); }
  });
  it('says nothing of a review that ends after its task was stopped, and leaves the row its reason', async () => {
    const { store, cwd, id } = await finishedAt(), why = 'stopped by Briefy: its work landed without it';
    expect(store.updateTask(id, { state: 'failed', summary: why, stopReason: why, lastAction: '' }).ok).toBe(true);
    const merge = vi.fn(() => Promise.resolve(ok('merged')));
    try {
      await booted(store, cwd, { merge, beside: (bus) => { bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: '', adapter: 'raw-openai', blockers: 0, blocking: 0, fixTaskId: '', findings: [] }); return { stop: () => undefined }; } });
      expect([merge.mock.calls.length, taskIn(store, id)?.lastAction, store.events(id, 10, ['task.alert'])]).toEqual([0, '', ok([])]);
    } finally { store.close(); }
  });
  // A task that ends asks for its own newest verdict: where that one's round went is read off the board, not every one's.
  it('lists the board no more often for the many verdicts stored than for one', async () => {
    const listed = async (others: number): Promise<number> => {
      const { store, cwd, id } = await finishedAt(), bus = recording(store).bus.forRepo(cwd);
      const sent = (taskId: string): void => { bus.emit({ type: 'task.reviewed', taskId, reviewTaskId: '', adapter: 'raw-openai', blockers: 1, blocking: 1, fixTaskId: '', inSession: true, findings: [] }); };
      for (let i = 0; i < others; i += 1) sent(filedTask({ store }, `other ${String(i)}`, { state: 'merged', repo: cwd }));
      sent(id);
      const tasks = vi.spyOn(store, 'tasks');
      try {
        await booted(store, cwd, { merge: () => Promise.resolve(ok('merged')) });
        return tasks.mock.calls.length;
      } finally { vi.restoreAllMocks(); store.close(); }
    };
    expect(await listed(40)).toBe(await listed(0));
  });
  // The say-once pass reads the board once for all the finished rows it asks about, and asks a start with every row said
  // nothing of the board: a project with hundreds of finished rows does not stand still on its first start.
  it('lists the board no more often for many finished rows than for one, at the first start and at the next', async () => {
    const listed = async (rows: number): Promise<readonly number[]> => {
      const { store, cwd, merge } = await freshRepo();
      for (let i = 0; i < rows; i += 1) await finishedReviewed(store, cwd, { mark: false });
      const tasks = vi.spyOn(store, 'tasks'), counts: number[] = [];
      try {
        for (let boot = 0; boot < 2; boot += 1) {
          tasks.mockClear();
          await booted(store, cwd, { merge });
          counts.push(tasks.mock.calls.length);
        }
        return counts;
      } finally { vi.restoreAllMocks(); store.close(); }
    };
    expect(await listed(20)).toEqual(await listed(1));
  });
  type Boot = { readonly merge: (bus: EventBus) => ReturnType<DispositionOptions['merge']>; readonly beside?: (bus: EventBus) => { readonly stop: () => void }; readonly quiet?: () => Promise<void>; readonly profile?: Profile };
  /** One boot, until `quiet`: `cwd`'s disposition, full-auto unless `profile` says, and what runs `beside` it, on a bus of its own. */
  const booted = async (store: Store, cwd: string, o: Boot): Promise<void> => {
    const bus = recording(store).bus.forRepo(cwd);
    const d = createDisposition({ store, bus, cwd, repo: cwd, profile: () => o.profile ?? 'full-auto', merge: () => o.merge(bus) });
    const beside = o.beside?.(bus);
    try {
      await (o.quiet ?? settled)();
    } finally { d.stop(); beside?.stop(); }
  };
  /** Two boots with both tips unchanged: one merge, and one line, between them. */
  const triedOnce = async (store: Store, o: { readonly id: string; readonly boot: () => Promise<void>; readonly merge: unknown; readonly said: string }): Promise<void> => {
    await o.boot();
    await o.boot();
    expect(o.merge).toHaveBeenCalledTimes(1);
    expect(store.events(o.id, 10, ['task.alert'])).toMatchObject({ ok: true, value: [{ detail: o.said }] });
  };

  it('tries and says a conflict once across two boots, until either tip moves or its fix lands', async () => {
    const store = freshStore();
    const cwd = await fixtureRepo({ 'README.md': 'base\n' }, 'base');
    const id = await finishedReviewed(store, cwd);
    const fix = filedTask({ store }, 'keep both sides', { state: 'running', repo: cwd }, { kind: 'land', ref: id });
    const refs = new Map([['main', 'main-1'], ['task/finished', 'task-1']]);
    vi.spyOn(history, 'tipOf').mockImplementation((_repo, ref) => Promise.resolve(refs.get(ref) ?? ''));
    const said = `task #${id} did not merge — it conflicts with main in src/engine/attach.ts · task #${fix} brings main into it and keeps both sides — /merge ${fix} lands both once it is checked and reviewed`;
    const merge = vi.fn((bus: EventBus) => {
      bus.emit({ type: 'merge.conflicted', workId: id, into: 'main', files: ['src/engine/attach.ts'], tip: refs.get('main') ?? '', from: refs.get('task/finished') ?? '' });
      return Promise.resolve(err(said));
    });
    const boot = (): Promise<void> => booted(store, cwd, { merge });
    const bus = recording(store).bus.forRepo(cwd);
    try {
      await triedOnce(store, { id, boot, merge, said: `not taken — ${said}` });
      expect(taskIn(store, id)?.lastAction).toBe(`not taken — ${said}`);
      refs.set('main', 'main-2');
      await boot();
      await boot();
      expect(merge).toHaveBeenCalledTimes(2);
      refs.set('task/finished', 'task-2');
      await boot();
      await boot();
      expect(merge).toHaveBeenCalledTimes(3);
      store.updateTask(fix, { state: 'merged' });
      bus.emit({ type: 'task.merged', taskId: fix, branch: 'fix/conflict', files: [], auto: true, into: 'main' });
      await boot();
      await boot();
      expect(merge).toHaveBeenCalledTimes(4);
      expect(store.events(id, 10, ['task.alert'])).toMatchObject({ ok: true, value: Array.from({ length: 4 }, () => ({ detail: `not taken — ${said}` })) });
      expect(checks.vouchingFor).toHaveBeenCalledTimes(8);
    } finally {
      vi.restoreAllMocks();
      store.close();
    }
  });

  // Never stall (wave 1): an unattended take your unsaved changes held is made again by itself once your checkout changes.
  it('takes again what your unsaved changes held, once your checkout changes', async () => {
    const { store, cwd, id } = await finishedAt();
    writeFileSync(join(cwd, 'README.md'), 'mine\n');
    const said = `README.md is uncommitted in your checkout, and merging task #${id} would land on top of it — ${mergeCard.ONCE_CLEAN}`;
    const merge = vi.fn((): ReturnType<DispositionOptions['merge']> => Promise.resolve(ok('merged'))).mockResolvedValueOnce(err(said));
    const real = mergeCard.watchClean;
    let watch: mergeCard.CleanWatch | undefined;
    vi.spyOn(mergeCard, 'watchClean').mockImplementation((...args) => (watch = real(...args)));
    const d = createDisposition({ store, bus: recording(store).bus.forRepo(cwd), cwd, repo: cwd, profile: () => 'full-auto', merge });
    try {
      await vi.waitFor(() => { expect(taskIn(store, id)?.lastAction).toBe(`not taken — ${said}`); });
      await settled();
      await watch?.tick();
      expect(merge).toHaveBeenCalledTimes(1);
      writeFileSync(join(cwd, 'README.md'), 'base\n');
      await vi.waitFor(async () => { await watch?.tick(); expect(merge).toHaveBeenCalledTimes(2); });
    } finally { d.stop(); vi.restoreAllMocks(); store.close(); }
  });

  // The goal judge (2026-10-29): a repo that lands by rebase was refused before its conflict was kept, so every boot
  // merged and said it again with both tips unchanged; so was a merge git aborted naming no path. Either is the
  // developer's: no fix is filed for it. A refusal that clears without a commit (a blocker filed meanwhile) is kept by
  // nothing, and tried again on the next boot (review of #2934).
  const aborted = 'task #1 did not merge — the merge failed and was aborted: git said no';
  const blocked = 'task #1 did not merge: a blocker was filed meanwhile; nothing landed';
  it.each([
    { what: 'a rebase repo’s conflict', merge: 'rebase', main: 'a.txt', refused: 'git refused', tries: 1, said: (id: string) => `task #${id} did not merge — it conflicts with main in a.txt · this repo lands work by rebase, so it is yours: \`git rebase main\` on task/finished, then /merge ${id}` },
    { what: 'a merge git aborted naming no path', merge: 'squash', main: 'b.txt', refused: aborted, tries: 1, said: () => aborted },
    { what: 'a held merge naming no path', merge: 'squash', main: 'b.txt', refused: blocked, tries: 2, said: () => blocked },
  ])('keeps $what without filing a fix, and tries and says it $tries time(s) across two boots', async (c) => {
    const store = freshStore();
    const cwd = await fixtureRepo({ '.briefy.json': `{"checks":[],"merge":"${c.merge}"}\n`, 'a.txt': 'base\n' }, `lands by ${c.merge}`);
    gitSync(cwd, ['checkout', '-qb', 'task/finished']);
    await commitFiles(cwd, { 'a.txt': 'the work\n' }, 'the work');
    gitSync(cwd, ['checkout', '-q', 'main']);
    await commitFiles(cwd, { [c.main]: 'main moved\n' }, 'main moved');
    const id = await finishedReviewed(store, cwd);
    const tasks = { start: vi.fn(), join: vi.fn(), kill: vi.fn() };
    // Real git outlasts two turns: a boot ends once every tip read and merge it started has answered.
    const pending: Promise<unknown>[] = [];
    const tracked = <T>(p: Promise<T>): Promise<T> => {
      pending.push(p);
      return p;
    };
    const { tipOf } = history;
    vi.spyOn(history, 'tipOf').mockImplementation((repo, ref, base) => tracked(tipOf(repo, ref, base)));
    const merge = vi.fn((bus: EventBus) => {
      const row = landed.workOf(store, id);
      if (row === null) throw new Error(`task #${id} has no row`);
      return tracked(refusedLanding({ store, bus }, { repo: cwd, onto: 'main' }, row, c.refused).then((said) => err(said)));
    });
    const quiet = async (): Promise<void> => {
      for (let seen = -1; seen !== pending.length; ) {
        seen = pending.length;
        await settled();
        await Promise.all(pending);
      }
      await settled();
    };
    const boot = (): Promise<void> => booted(store, cwd, { merge, beside: (bus) => createLandFix({ store, bus, repo: cwd, tasks }), quiet });
    try {
      await boot();
      await boot();
      expect(merge).toHaveBeenCalledTimes(c.tries);
      expect(store.events(id, 10, ['task.alert'])).toMatchObject({ ok: true, value: Array.from({ length: c.tries }, () => ({ detail: `not taken — ${c.said(id)}` })) });
      expect(tasks.start).not.toHaveBeenCalled();
      expect(tasks.join).not.toHaveBeenCalled();
      expect(taskRows(store).map((r) => r.id)).toEqual([id]);
    } finally {
      vi.restoreAllMocks();
      store.close();
    }
  });
  /** What the restart said of `id` on its row, and the lines of news it said of all such rows. */
  const saidOf = (store: Store, id: string): readonly unknown[] => [
    valuesOf(store.events(id, 10, ['task.alert'])).map((e) => (e.type === 'task.alert' ? [e.kind, e.detail] : [])),
    valuesOf(store.recent(['task.alert'], 50)).flatMap((e) => (e.type === 'task.alert' && e.taskId === '' ? [e.detail] : [])),
  ];
  const quietRow = (id: string): readonly unknown[] => [['shadow-held', finishedBefore(id)]];
  /** A fresh store, a one-file repo with a bus of its own, and a merge that answers merged. */
  const freshRepo = async (): Promise<{ readonly store: Store; readonly cwd: string; readonly bus: EventBus; readonly merge: Mock<() => Promise<Result<string, string>>> }> => {
    const store = freshStore(), cwd = await fixtureRepo({ 'README.md': 'base\n' }, 'base');
    return { store, cwd, bus: recording(store).bus.forRepo(cwd), merge: vi.fn(() => Promise.resolve(ok('merged'))) };
  };
  /** Work that answers only when the test lets it: answered at the test's end, it lets go of the rows it holds. */
  const unanswered = <T>(): { readonly promise: Promise<T>; readonly answer: (value: T) => void } => {
    let answer: (value: T) => void = () => undefined;
    const promise = new Promise<T>((resolve) => { answer = resolve; });
    return { promise, answer };
  };
  type Vouched = Awaited<ReturnType<typeof checks.vouchingFor>>;
  /** A live disposition under a watched dial that hears a finished task's clear review; with `hang`, its decision never
   *  answers while the test runs, as one cut by a stop. */
  const heardWatched = async (store: Store, cwd: string, o: { readonly merge: DispositionOptions['merge']; readonly hang?: ReturnType<typeof unanswered<Vouched>> }): Promise<string> => {
    const bus = recording(store).bus.forRepo(cwd), watched = createDisposition({ store, bus, cwd, repo: cwd, profile: () => 'auto-edits', merge: o.merge });
    const closed = vi.spyOn(store, 'clearDeciding'), id = await finishedReviewed(store, cwd, { bus, mark: false, reviewed: false });
    if (o.hang !== undefined) vi.mocked(checks.vouchingFor).mockReturnValueOnce(o.hang.promise);
    reviewClear(bus, id);
    await (o.hang === undefined ? vi.waitFor(() => { expect(closed).toHaveBeenCalledWith(id); }) : settled());
    watched.stop();
    return id;
  };
  /** `merges` made of `merge`, and `id` said once: quietly on its row, and in one line of news — once the pass, which
   *  asks git what `/merge` would meet, is over. */
  const saidOnce = async (store: Store, id: string, made: { readonly merge: { readonly mock: { readonly calls: readonly unknown[] } }; readonly merges: number }): Promise<void> => {
    await vi.waitFor(() => { expect([made.merge.mock.calls.length, ...saidOf(store, id)]).toEqual([made.merges, quietRow(id), [finishedBeforeNews([id])]]); });
  };

  // A start takes up what full-auto meant to take and had not, each decided as its live decision would be now.
  it.each<{ readonly what: string; readonly patch?: TaskPatch; readonly merges: number }>([
    { what: 'still done', merges: 1 },
    { what: 'stopped since', patch: { state: 'failed', summary: 'stopped by you: stopped with /kill', stopReason: 'stopped with /kill' }, merges: 0 },
    { what: 'merged since', patch: { state: 'merged' }, merges: 0 },
  ])('decides an open mark as its live decision would, and closes it: $what', async (c) => {
    const { store, cwd, id } = await finishedAt(), merge = vi.fn(() => Promise.resolve(ok('merged')));
    if (c.patch !== undefined) expect(store.updateTask(id, c.patch).ok).toBe(true);
    try {
      await booted(store, cwd, { merge, quiet: async () => { await settled(); await vi.waitFor(() => { expect(merge).toHaveBeenCalledTimes(c.merges); }); await settled(); } });
      expect([merge.mock.calls.length, valuesOf(store.takeDeciding(cwd))]).toEqual([c.merges, []]);
    } finally { vi.restoreAllMocks(); store.close(); }
  });

  // A take that brings the daemon down is tried at the next start once more, and never after: the start after says it.
  it('tries a take that never answered once more at the next start, then takes nothing and says it once', async () => {
    const { store, cwd, id } = await finishedAt(), never = unanswered<Result<string, string>>(), merge = vi.fn(() => never.promise);
    try {
      for (let boot = 0; boot < 3; boot += 1) await booted(store, cwd, { merge });
      await saidOnce(store, id, { merge, merges: 1 });
    } finally { never.answer(ok('merged')); await settled(); vi.restoreAllMocks(); store.close(); }
  });

  // No mark from the fixture: the live take marks it, the refusal in words keeps it, and the next start makes the take.
  it('makes after a restart a live take your unsaved changes refused, once your checkout is clean: merged once', async () => {
    const store = freshStore(), cwd = await fixtureRepo({ 'README.md': 'base\n' }, 'base'), bus = recording(store).bus.forRepo(cwd);
    const said = `README.md is uncommitted in your checkout, and merging it would land on top of it — ${mergeCard.ONCE_CLEAN}`;
    const merge = vi.fn((): ReturnType<DispositionOptions['merge']> => Promise.resolve(ok('merged'))).mockResolvedValueOnce(err(said));
    const live = createDisposition({ store, bus, cwd, repo: cwd, profile: () => 'full-auto', merge });
    try {
      const id = await finishedReviewed(store, cwd, { bus, mark: false });
      writeFileSync(join(cwd, 'README.md'), 'mine\n');
      await vi.waitFor(() => { expect(taskIn(store, id)?.lastAction).toBe(`not taken — ${said}`); });
      await settled();
      live.stop();
      writeFileSync(join(cwd, 'README.md'), 'base\n');
      await booted(store, cwd, { merge: () => merge(), quiet: async () => { await vi.waitFor(() => { expect(merge).toHaveBeenCalledTimes(2); }); await settled(); } });
      expect([await merge.mock.results[1]?.value, valuesOf(store.takeDeciding(cwd))]).toEqual([ok('merged'), []]);
    } finally { vi.restoreAllMocks(); store.close(); }
  });

  // A PR the lost run half opened is found by its branch on the road's next try (`pr-open.ts`, "adopts a PR the … branch
  // already has"): the start hands the take to the road once, and once it answers, no start hands it again.
  it('hands a take that was opening a PR when the daemon stopped to the PR road once more, and never again once it answers', async () => {
    const { store, cwd } = await finishedAt(), merge = vi.fn(() => Promise.resolve(ok('adopted PR #9 → main for finished work')));
    try {
      await booted(store, cwd, { merge });
      await booted(store, cwd, { merge });
      expect(merge).toHaveBeenCalledTimes(1);
    } finally { vi.restoreAllMocks(); store.close(); }
  });

  // The dial now decides: full-auto's mark is closed under a watched dial, a watched dial opens none even where its
  // decision is cut by a stop, and work a watched dial left is never taken.
  it.each(['full-auto, then watched', 'watched, then full-auto', 'watched, and stopped while deciding'])('takes nothing whose dial changed while Briefy was down, and says it once: %s', async (order) => {
    const { store, cwd, merge } = await freshRepo();
    const cut = unanswered<Vouched>();
    try {
      const id = order === 'full-auto, then watched' ? await finishedReviewed(store, cwd) : await heardWatched(store, cwd, { merge, ...(order === 'watched, then full-auto' ? {} : { hang: cut }) });
      if (order === 'full-auto, then watched') await booted(store, cwd, { merge, profile: 'auto-edits' });
      await booted(store, cwd, { merge });
      await booted(store, cwd, { merge });
      await saidOnce(store, id, { merge, merges: 0 });
    } finally { cut.answer({ declared: 1, added: [] }); await settled(); vi.restoreAllMocks(); store.close(); }
  });

  // Briefy's part is not over while a review runs, is filed again, or a fix of its must-fix is on its way: nothing is said
  // of such a row, at a start or on a switch, and it is taken once its review ends.
  it.each(['a switch to full-auto', 'a start'])('says nothing of work whose review is still to end, at %s, and takes it once it ends', async (when) => {
    const { store, cwd, bus, merge } = await freshRepo();
    let dial: Profile = when === 'a start' ? 'full-auto' : 'auto-edits';
    const id = await finishedReviewed(store, cwd, { bus, mark: false, reviewed: false });
    const review = filedTask({ store }, 'review the work', { state: when === 'a start' ? 'queued' : 'running', reviewOf: id, mode: 'review', repo: cwd });
    const d = createDisposition({ store, bus, cwd, repo: cwd, profile: () => dial, merge });
    try {
      dial = 'full-auto';
      bus.emit({ type: 'profile.changed', profile: dial });
      await settled();
      const before = saidOf(store, id);
      expect(fakeDone(store, review, { repo: cwd }).ok).toBe(true);
      reviewClear(bus, id);
      await vi.waitFor(() => { expect(merge).toHaveBeenCalledTimes(1); });
      expect([before, saidOf(store, id)]).toEqual([[[], []], [[], []]]);
    } finally { d.stop(); vi.restoreAllMocks(); store.close(); }
  });
  it('says nothing at a start of work whose must-fix fix is on its way, and takes nothing', async () => {
    const { store, cwd, merge } = await freshRepo();
    try {
      const id = await finishedReviewed(store, cwd, { mark: false, reviewed: false });
      const fix = filedTask({ store }, 'fix the must-fix', { state: 'running', reviewOf: id, mode: 'implement', repo: cwd });
      recording(store).bus.forRepo(cwd).emit({ type: 'task.reviewed', taskId: id, reviewTaskId: '', adapter: 'raw-openai', blockers: 1, blocking: 1, fixTaskId: fix, findings: [] });
      await booted(store, cwd, { merge });
      expect([merge.mock.calls.length, ...saidOf(store, id)]).toEqual([0, [], []]);
    } finally { vi.restoreAllMocks(); store.close(); }
  });
  // A decision in flight at the switch reads the dial after it: the row is its to take or say, not the switch's.
  it('says nothing on a switch to full-auto of work a decision holds that moment', async () => {
    const { store, cwd, bus, merge } = await freshRepo();
    const held = unanswered<Vouched>();
    let dial: Profile = 'auto-edits';
    const d = createDisposition({ store, bus, cwd, repo: cwd, profile: () => dial, merge });
    try {
      const id = await finishedReviewed(store, cwd, { bus, mark: false, reviewed: false });
      vi.mocked(checks.vouchingFor).mockReturnValueOnce(held.promise);
      reviewClear(bus, id);
      await settled();
      dial = 'full-auto';
      bus.emit({ type: 'profile.changed', profile: dial });
      await settled();
      expect(saidOf(store, id)).toEqual([[], []]);
    } finally { held.answer({ declared: 1, added: [] }); await settled(); d.stop(); vi.restoreAllMocks(); store.close(); }
  });

  // The update leaves no row marked: the first full-auto start after it takes nothing, says each row quietly and all of them
  // in one line of news, keeps a row's own word where Briefy already said why it was not taken, and never says any twice.
  it('takes nothing at the first start after the update, says each row once in one line of news, and keeps a row its own hold', async () => {
    const { store, cwd, bus, merge } = await freshRepo();
    const hold = 'not taken — task #3 did not merge — it conflicts with main in a.txt';
    try {
      const [a, b, held] = [await finishedReviewed(store, cwd, { mark: false }), await finishedReviewed(store, cwd, { mark: false }), await finishedReviewed(store, cwd, { mark: false })];
      store.updateTask(held, { lastAction: hold });
      bus.emit({ type: 'task.alert', taskId: held, kind: 'no-take', detail: hold });
      await booted(store, cwd, { merge });
      await booted(store, cwd, { merge });
      await vi.waitFor(() => {
        expect([merge.mock.calls.length, saidOf(store, a), saidOf(store, b)[0], saidOf(store, held)[0], taskIn(store, held)?.lastAction]).toEqual([
          0, [quietRow(a), [finishedBeforeNews([a, b])]], quietRow(b), [['no-take', hold]], hold,
        ]);
      });
    } finally { vi.restoreAllMocks(); store.close(); }
  });

  // A row whose last `/merge` was red on these same two commits is said with that red: `/merge N lands it` would be
  // refused again by the same checks on the same tree.
  it('says a finished row with the red its last merge met on the same two commits, in place of /merge N lands it', async () => {
    const { store, cwd, bus, merge } = await freshRepo();
    try {
      const id = await finishedReviewed(store, cwd, { mark: false });
      bus.emit({ type: 'merge.red', taskId: id, into: 'main', checks: ['test'], tip: gitSync(cwd, ['rev-parse', 'main']).trim(), from: gitSync(cwd, ['rev-parse', 'task/finished']).trim() });
      await booted(store, cwd, { merge });
      await vi.waitFor(() => { expect(saidOf(store, id)).toEqual([[['shadow-held', finishedBefore(id, redAgain(id, ['test']))]], [finishedBeforeNews([id], 1)]]); });
    } finally { vi.restoreAllMocks(); store.close(); }
  });

  // Turning the dial to full-auto while Briefy runs says what finished earlier as a start does: once per row, never taken.
  it('says finished work once when the dial turns to full-auto while Briefy runs, however often it turns', async () => {
    const { store, cwd, bus, merge } = await freshRepo();
    let dial: Profile = 'auto-edits';
    const d = createDisposition({ store, bus, cwd, repo: cwd, profile: () => dial, merge }), closed = vi.spyOn(store, 'clearDeciding');
    try {
      const id = await finishedReviewed(store, cwd, { bus, mark: false });
      await vi.waitFor(() => { expect(closed).toHaveBeenCalledWith(id); });
      for (const p of ['full-auto', 'auto-edits', 'full-auto'] as const) { dial = p; bus.emit({ type: 'profile.changed', profile: p }); }
      await settled();
      await saidOnce(store, id, { merge, merges: 0 });
    } finally { d.stop(); vi.restoreAllMocks(); store.close(); }
  });

  it.each([
    { adapter: 'raw-openai', passed: true, takesGoal: true, why: '' },
    { adapter: 'codex', passed: true, takesGoal: true, why: '' },
    { adapter: 'raw-openai', passed: false, takesGoal: false, why: 'accepted over red checks: test' },
    // A review that could not read the work records no commit it read (`review.ts fullRead`): taken with a note, as live.
    { adapter: 'raw-openai', passed: true, takesGoal: true, why: '', unread: true },
  ])('holds publishing goal members across review and restart, retaining their own verdict ($adapter, checks $passed, unread $unread)', async ({ adapter, passed, takesGoal, why, unread }) => {
    const store = freshStore();
    const cwd = await fixtureRepo({ 'README.md': 'base\n' }, 'base');
    const bus = recording(store).bus.forRepo(cwd);
    const goal = store.addGoal('ship as one');
    if (!goal.ok) throw goal.error;
    expect(store.updateGoal(goal.value, { state: 'running', repo: cwd }).ok).toBe(true);
    const id = await finishedReviewed(store, cwd, { goalId: goal.value });
    if (unread === true) expect(store.updateTask(id, { review: { state: 'reviewed', blocking: 0, other: 0, confidence: null, upTo: '' } }).ok).toBe(true);
    await recordExistingGoalParts({ store, bus }, goal.value);
    const merge = vi.fn<DispositionOptions['merge']>(() => Promise.resolve(ok('published')));
    const boot = () => createDisposition({ store, bus, cwd, repo: cwd, profile: () => 'full-auto', merge });
    let disposition = boot();
    try {
      bus.emit({ type: 'task.verified', taskId: id, passed, checks: [{ name: 'test', ok: passed, evidence: passed ? 'passed' : 'failed', rule: '' }] });
      bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: '', adapter, blockers: 0, blocking: 0, fixTaskId: '', findings: [] });
      // The task's own merge never comes: the calls below are the goal's alone.
      const heldForGoal = async (): Promise<void> => { await settled(); expect(merge).not.toHaveBeenCalled(); };
      await heldForGoal();
      disposition.stop();
      disposition = boot();
      await heldForGoal();
      // A goal's part holds nothing up, and is not said to (2026-12-15: "not taken" beside work that landed a second later).
      const alerts = store.recent(['task.alert'], 50);
      expect((alerts.ok ? alerts.value : []).filter((e) => e.type === 'task.alert' && e.taskId === id && e.detail.includes('which merges as one'))).toHaveLength(0);
      expect(store.updateGoal(goal.value, { branch: 'goal/ship-as-one' }).ok).toBe(true);
      expect(fakeGoalDone(store, goal.value, 'integrated').ok).toBe(true);
      const finished = store.recent(['goal.done'], 1);
      if (!finished.ok) throw finished.error;
      const event = finished.value[0];
      if (event === undefined) throw new Error('goal completion was not recorded');
      bus.inject(event);
      await vi.waitFor(() => {
        expect(merge.mock.calls.map(([workId]) => workId)).toEqual(takesGoal ? [goal.value] : []);
        if (!takesGoal) expect(goalIn(store, goal.value)?.summary).toContain(why);
      });
    } finally {
      disposition.stop();
      vi.restoreAllMocks();
      store.close();
    }
  });
});

// Row 41 (2026-10-01): a pytest that collected nothing is `ungated` on the task's row — and full-auto's take, which
// counts the checks the contract names, would have merged it a step later on "checks declared".
/** Full-auto's disposition — or the one on `dial`, read live — on a repo that declares `check`, what it merged, and the
 *  dial read each merge was handed to ask again before its branch moves. */
const fullAuto = async (check: { readonly name: string; readonly run: string } | null, dial: () => Profile = () => 'full-auto', shadowed: () => boolean = () => false, more: { readonly reviewerFor?: (against: string) => string; readonly refused?: string } = {}): Promise<{ readonly h: ReturnType<typeof recordedHarness>; readonly merged: readonly string[]; readonly dials: readonly (() => string | null)[]; readonly cwd: string; readonly noted: ReadonlyMap<string, string> }> => {
  const h = recordedHarness();
  const cwd = await fixtureRepo(check === null ? { 'notes.txt': 'no checks here\n' } : { [DECLARATION]: declarationText([check]) }, check === null ? 'declares nothing' : `declares ${check.name}`);
  const merged: string[] = [];
  const dials: (() => string | null)[] = [];
  const noted = new Map<string, string>();
  createDisposition({ store: h.store, bus: h.bus, cwd, profile: dial, shadowed, ...(more.reviewerFor === undefined ? {} : { reviewerFor: more.reviewerFor }), merge: (id, by) => {
    merged.push(id);
    if (by?.note !== undefined) noted.set(id, by.note);
    if (by?.dial !== undefined) dials.push(by.dial);
    return Promise.resolve(more.refused === undefined ? ok(`merged ${id}`) : err(more.refused));
  } });
  return { h, merged, dials, cwd, noted };
};

/** The review of `taskId` landing clear: nothing blocks it, no fix was filed. */
const reviewedClear = async (h: ReturnType<typeof recordedHarness>, taskId: string, cwd: string): Promise<void> => {
  await reviewableProse(h.store, cwd, taskId);
  h.bus.emit({ type: 'task.reviewed', taskId, reviewTaskId: '', adapter: 'raw-openai', blockers: 0, blocking: 0, fixTaskId: '', findings: [] });
};

/** `id` reviewed clear on the stand `s` and taken, the one merge made: the note on that merge, and every hold said. */
/** What the take said of one task it held, as it reads now. */
const noTakeOf = (h: ReturnType<typeof recordedHarness>, id: string) => (): string =>
  h.seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'no-take' && e.taskId === id ? [e.detail] : [])).join('');

/** `id` reviewed clear and not taken, `said` being what the take says of it. */
const heldSaying = async ({ h, id, cwd }: { readonly h: ReturnType<typeof recordedHarness>; readonly id: string; readonly cwd: string }, said: unknown): Promise<void> => {
  await reviewedClear(h, id, cwd);
  await vi.waitFor(() => { expect(noTakeOf(h, id)()).toEqual(said); });
};

const takenClear = async (s: Awaited<ReturnType<typeof fullAuto>>, id: string): Promise<readonly unknown[]> => {
  await reviewedClear(s.h, id, s.cwd);
  await vi.waitFor(() => { expect(s.merged).toEqual([id]); });
  return [s.noted.get(id), s.h.seen.filter((e) => e.type === 'task.alert' && e.kind === 'no-take')];
};

// 2026-10-28: on a dial reading full-auto that shadow held, finished work waited for a /merge with no line anywhere.
// The sixth walk, 2026-11-29: said as news too, the hold repeated the done line's `/merge N` — and from the second hold on,
// cut to "not taken". It is written on each task's row, whole, and never said as news.
it('says a clean finished task’s shadow hold on its row alone, whole for every task, and takes nothing', async () => {
  const { h, merged, cwd } = await fullAuto({ name: 'test', run: 'true' }, () => 'auto-edits', () => true);
  for (const n of [1, 2]) {
    const id = filedTask(h, `work ${String(n)}, in shadow`, { state: 'done', branch: `briefy/task-shadow-${String(n)}`, adapter: 'codex', model: 'm1' });
    await reviewedClear(h, id, cwd);
    await vi.waitFor(() => { expect(taskIn(h.store, id)?.lastAction).toBe(`not taken — ${heldInShadow(id)}`); });
  }
  // Said to the live row as `shadow-held`, which the chat never draws (`ui/forms.ts`) and the front is never told (`front-wake.ts`).
  expect([h.seen.filter((e) => e.type === 'task.alert' && e.kind === 'no-take'), h.seen.filter((e) => e.type === 'task.alert' && e.kind === 'shadow-held').length, merged]).toEqual([[], 2, []]);
});

// A fresh session can use the same subscription, and another model is optional: where the user's roles give the writer
// no other reviewer, a review in a fresh session on its model is the review there is.
describe('a review on the writer’s own model', () => {
  const alone = identity(VENDOR, 'small');
  const self = { ...takeable, wroteIt: [alone], reviewedBy: alone };

  it('is taken where no other model is set up, said so, and the dial still decides', () => {
    expect(disposeOf({ ...self, soleModel: [alone] })).toEqual({ take: true, why: 'verified · reviewed in a fresh session of the only model set up · no blockers · checks declared' });
    expect(disposeOf({ ...self, soleModel: [alone], profile: 'auto-edits' })).toEqual({ take: false, why: 'profile auto-edits — ready to take, /merge lands it' });
  });

  it('notes where another model is set up, and where an earlier leg’s model is unknown', () => {
    expect(disposeOf({ ...self, soleModel: [] })).toEqual({ take: true, why: `verified · reviewed · no blockers · checks declared · note: reviewed by ${alone}, which also wrote part of this — not independent`, note: `reviewed by ${alone}, which also wrote part of this — not independent`, notes: [`reviewed by ${alone}, which also wrote part of this — not independent`] });
    expect(disposeOf({ ...self, wroteIt: [VENDOR, alone], soleModel: [alone] }).why).toContain('not independent');
  });

  // The wiring: the disposition asks the user's roles as the review loop does (`boot.ts`).
  // Where another model is set up, the same-model review is a note on the merge, never a hold.
  it.each(['codex:m1', 'codex:m2'])('a clean review by the writer’s model, the roles giving %s: taken', async (reviewer) => {
    const { h, merged, cwd } = await fullAuto({ name: 'test', run: 'true' }, () => 'full-auto', () => false, { reviewerFor: () => reviewer });
    const id = filedTask(h, `the work, reviewer ${reviewer}`, { state: 'done', branch: `briefy/task-${reviewer.replace(':', '-')}`, adapter: 'codex', model: 'm1' });
    const review = filedTask(h, 'its review', { adapter: 'codex', model: 'm1' });
    await reviewableProse(h.store, cwd, id);
    h.bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: review, adapter: 'codex', blockers: 0, blocking: 0, fixTaskId: '', findings: [] });
    await vi.waitFor(() => { expect(merged).toEqual([id]); });
  });
});

describe('a verdict no check ran', () => {
  // A review that read nothing is a note on the take, never a hold: only a red declared check stops work.
  it('takes a zero-blocker event when a later review read nothing, said on its merge', async () => {
    const { h, merged, cwd, noted } = await fullAuto({ name: 'test', run: 'true' });
    const id = filedTask(h, 'the work, unread retry', { state: 'done', branch: 'briefy/task-unread', adapter: 'codex', model: 'm1', review: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' } });
    await reviewedClear(h, id, cwd);
    await vi.waitFor(() => { expect(merged).toEqual([id]); });
    expect(noted.get(id)).toContain('not reviewed');
  });

  it('takes work its reviewer could not read, and its merge says what was not read, never that it was reviewed', async () => {
    const { h, merged, cwd, noted } = await fullAuto({ name: 'test', run: 'true' });
    const id = filedTask(h, 'the workbook', { state: 'done', branch: 'briefy/task-blind', adapter: 'codex', model: 'm1', review: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' } });
    await reviewableProse(h.store, cwd, id);
    h.bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: '', adapter: 'raw-openai', blockers: 0, blocking: 0, fixTaskId: '', findings: [], unread: 'book.xlsx' });
    await vi.waitFor(() => { expect(merged).toEqual([id]); });
    expect(noted.get(id)).toBe('not reviewed: the reviewer could not read book.xlsx');
    expect(disposeOf({ ...takeable, unread: true })).toMatchObject({ take: true, why: 'verified · not reviewed · checks declared' });
  });

  // A run that ran nothing is no red of the project's own check — a note on the merge, never a hold.
  it('is taken under full-auto, with what ran nothing said as a note on its merge', async () => {
    const { h, merged, cwd, noted } = await fullAuto({ name: 'pytest', run: 'python3 -m pytest' });
    const reviewed = async ({ ungated }: { readonly ungated: boolean }): Promise<string> => {
      const id = filedTask(h, `the work, ungated ${String(ungated)}`, { state: 'done', branch: `briefy/task-${String(ungated)}`, adapter: 'codex', model: 'm1' });
      h.bus.emit({ type: 'task.verified', taskId: id, passed: true, ungated, checks: [] });
      await reviewedClear(h, id, cwd);
      return id;
    };
    const [ran, nothing] = [await reviewed({ ungated: false }), await reviewed({ ungated: true })];
    await vi.waitFor(() => { expect(merged).toEqual(expect.arrayContaining([ran, nothing])); });
    expect([noted.get(ran), noted.get(nothing), h.seen.filter((e) => e.type === 'task.alert' && e.kind === 'no-take')]).toEqual([undefined, 'ungated — no checks ran on it', []]);
  });

  // The bank run of 2026-12-05: five finished, reviewed tasks in repos with no checks sat unmerged on "nothing mechanical
  // vouches". Full-auto takes them. The task says it has no checks as it starts; said again on every merge it was a nag (2026-12-15).
  // A check the task declared itself, in a repo with none, could only print "all good": named on the merge, never counted.
  it.each([
    { added: [], note: undefined },
    { added: [{ name: 'all-good', run: 'echo all good' }], note: 'checks this task added itself, not counted as declared: all-good' },
  ])('takes work where the repo declares no checks, noting only checks the task added: $note', async ({ added, note }) => {
    const s = await fullAuto(null);
    const id = filedTask(s.h, 'the work, no checks anywhere', { state: 'done', branch: 'briefy/task-none', adapter: 'codex', model: 'm1', landsOn: 'main' });
    gitSync(s.cwd, ['checkout', '-qb', 'briefy/task-none']);
    await commitFiles(s.cwd, { 'README.md': 'the work\n', ...(added.length === 0 ? {} : { [DECLARATION]: declarationText(added) }) }, 'the work');
    gitSync(s.cwd, ['checkout', '-q', 'main']);
    s.h.bus.emit({ type: 'task.verified', taskId: id, passed: true, ungated: true, checks: [] });
    expect(await takenClear(s, id)).toEqual([note, []]);
  });

  // The read of the second build: where only the checks the task's own `.briefy.json` added ran, the hold said "no checks
  // ran" beside a green one. It says none of the project's did.
  it('says none of the project’s checks ran where only the task’s own did, as a note on the merge', async () => {
    const s = await fullAuto({ name: 'pytest', run: 'pytest -q' });
    const id = filedTask(s.h, 'the work, only its own checks ran', { state: 'done', branch: 'briefy/task-own', adapter: 'codex', model: 'm1' });
    const contract = { name: 'checks', ok: true, ungated: true, evidence: 'ungated — none of the project’s checks ran · .briefy.json: pytest', rule: '' };
    s.h.bus.emit({ type: 'task.verified', taskId: id, passed: true, ungated: true, checks: [contract], own: [{ name: 'render-short', ok: true, evidence: 'rendered', rule: '' }] });
    expect(await takenClear(s, id)).toEqual(['ungated — none of the project’s checks ran on it', []]);
  });

  // A worker that rewrote the script behind a declared check: the check ran on the base's script, and the merge names the change.
  it('names check files the task changed, which its checks ran as the base has them, as a note on the merge', async () => {
    const s = await fullAuto({ name: 'typecheck', run: 'sh scripts/tsc.sh' });
    const id = filedTask(s.h, 'the work, its check script rewritten', { state: 'done', branch: 'briefy/task-pinned', adapter: 'codex', model: 'm1' });
    s.h.bus.emit({ type: 'task.verified', taskId: id, passed: true, checks: [{ name: 'typecheck', ok: true, warning: true, pinned: ['scripts/tsc.sh'], evidence: 'warning: ran with the base’s script', rule: '' }] });
    expect(await takenClear(s, id)).toEqual(['this task changed files its declared checks run, and they ran as it left them and as the base has them — typecheck: scripts/tsc.sh', []]);
  });

  // A change of behaviour nobody asked for merges on full-auto, as a scope worry holds nothing; the merge says it whole,
  // with the one way back that holds today.
  it('says a change of behaviour nobody asked for on the merge, with ^Z, and keeps a harmless extra out of it', async () => {
    const s = await fullAuto({ name: 'pytest', run: 'pytest -q' });
    const id = filedTask(s.h, 'declare the checks', { state: 'done', branch: 'briefy/task-money', adapter: 'codex', model: 'm1' });
    const money = { path: 'ledger/billing/money.py', line: 8, severity: 'nit', claim: 'out of scope', unasked: 'changes-behaviour', effect: 'round_money(2.675) was 2.67, is 2.68' };
    s.h.store.updateTask(id, { reviewFindings: JSON.stringify([money, { path: 'p.py', line: 1, severity: 'nit', claim: 'strips spaces', unasked: 'harmless' }]) });
    s.h.bus.emit({ type: 'task.verified', taskId: id, passed: true, checks: [{ name: 'pytest', ok: true, evidence: '3 passed', rule: '', declared: true }] });
    expect(await takenClear(s, id)).toEqual(['changes behaviour nobody asked for: ledger/billing/money.py:8 — round_money(2.675) was 2.67, is 2.68 · ^Z takes the merge back while it is the newest thing done', []]);
  });

  // The user's dismissal is their word that the change is wanted, and a fix shown in the branch took it out: neither is said again.
  it.each([{ superseded: 'invoices round half up now' }, { fixed: 'rounds as before' }])('says nothing on the merge of a change nobody asked for once it is settled: %o', async (settled) => {
    const s = await fullAuto({ name: 'pytest', run: 'pytest -q' });
    const id = filedTask(s.h, 'declare the checks', { state: 'done', branch: 'briefy/task-settled', adapter: 'codex', model: 'm1' });
    s.h.store.updateTask(id, { reviewFindings: JSON.stringify([{ path: 'ledger/billing/money.py', line: 8, severity: 'nit', claim: 'out of scope', unasked: 'changes-behaviour', effect: 'round_money(2.675) was 2.67, is 2.68', ...settled }]) });
    s.h.bus.emit({ type: 'task.verified', taskId: id, passed: true, checks: [{ name: 'pytest', ok: true, evidence: '3 passed', rule: '', declared: true }] });
    expect(await takenClear(s, id)).toEqual([undefined, []]);
  });

  // Step 4 (#179): full-auto merged a task whose `test` read ✗, because the judge had taken its report. And front-door E5:
  // on 2026-10-27 58 tasks were accepted with their full test run only timed out, each waiting for a person's /merge —
  // where the merge queue takes the merge, its whole-suite run vouches for them; a check that failed still holds.
  it.each([
    { evidence: 'Startup Error', queue: 'on', taken: false },
    { evidence: 'timed out, not failed — stopped at 5m00s', queue: 'off', taken: false },
    { evidence: 'timed out, not failed — stopped at 5m00s', queue: 'on', taken: true },
  ] as const)('a verdict the judge took over a red test ($evidence, queue $queue): taken $taken', async ({ evidence, queue, taken }) => {
    const { h, merged, cwd } = await fullAuto({ name: 'test', run: 'true' });
    gitSync(cwd, ['config', 'briefy.queue', queue]);
    const id = filedTask(h, 'the work, taken over red', { state: 'done', branch: 'briefy/task-red', adapter: 'codex', model: 'm1' });
    h.bus.emit({ type: 'task.verified', taskId: id, passed: false, checks: [{ name: 'test', ok: false, evidence, rule: '' }] });
    await reviewedClear(h, id, cwd);
    const held = noTakeOf(h, id);
    if (taken) {
      await vi.waitFor(() => { expect(merged).toEqual([id]); });
      return;
    }
    await vi.waitFor(() => { expect(held()).toContain('accepted over red checks: test'); });
    // The line names the work it is yours to merge or drop (live drive, 2026-12-11: it was cut at "/merge or").
    expect(held()).toContain(`/merge ${id} checks it again and lands it if green, /drop ${id} discards it`);
    // Who took it is the alert's word (`recourse.ts acted`): the hold names no judge the person may not have seen.
    expect(held()).toContain(`accepted over red checks: test — /merge ${id} checks it again and lands it if green, /drop ${id} discards it`);
    expect(merged).toEqual([]);
  });

  // A clean review held only by a red verdict is decided again when a later leg ends on the commit it read with a
  // verdict that passed, as after a /resume once the check could start: once for each red that turns green. A red, a
  // person's /remove, a merge or a green after a green decides nothing more.
  describe('held by a red, then done again on the reviewed commit', () => {
    type Run = 'passed' | 'failed';
    /** One leg: its verdict, if it gives one, and what the row says first. `decides` is the merges and holds counted once
     *  a leg that must decide has; a leg that must decide nothing has none, and a later deciding leg's count shows it. */
    type Leg = { readonly verdict?: Run; readonly patch?: TaskPatch; readonly decides?: { readonly merges: number; readonly holds: number } };
    const doneAgain = async (o: { readonly first: Run; readonly legs: readonly Leg[]; readonly patch?: TaskPatch; readonly refused?: string }) => {
      const { h, merged, cwd } = await fullAuto({ name: 'test', run: 'true' }, undefined, undefined, o.refused === undefined ? {} : { refused: o.refused });
      const id = filedTask(h, 'the work, done again', { state: 'done', branch: 'briefy/task-again', adapter: 'codex', model: 'm1' });
      const verdict = (evidence: Run): void => { const passed = evidence === 'passed'; h.bus.emit({ type: 'task.verified', taskId: id, passed, checks: [{ name: 'test', ok: passed, evidence, rule: '' }] }); };
      const holds = (): number => h.seen.filter((e) => e.type === 'task.alert' && e.kind === 'no-take' && e.taskId === id).length;
      const counted = (): { readonly merges: number; readonly holds: number } => ({ merges: merged.length, holds: holds() });
      verdict(o.first);
      await reviewedClear(h, id, cwd);
      await vi.waitFor(() => { expect(holds() + merged.length).toBe(1); });
      const branch = taskIn(h.store, id)?.branch ?? '';
      expect(h.store.updateTask(id, { review: { state: 'reviewed', blocking: 0, other: 0, confidence: null, upTo: gitSync(cwd, ['rev-parse', branch]).trim() }, ...o.patch }).ok).toBe(true);
      // A leg's decision is fixed as its done is heard (`decided-again.ts`); only one that decides waits on git after.
      for (const leg of o.legs) {
        // A write the store refuses would leave the row as it was, and the leg would test nothing.
        if (leg.patch !== undefined) expect(h.store.updateTask(id, leg.patch).ok).toBe(true);
        if (leg.verdict !== undefined) verdict(leg.verdict);
        h.bus.emit({ type: 'task.done', taskId: id, summary: 'the work', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch, firstDone: false, reviewOf: null });
        const { decides } = leg;
        if (decides !== undefined) await vi.waitFor(() => { expect(counted()).toEqual(decides); });
      }
      return { id, merged, counted, store: h.store };
    };

    // A leg that must decide nothing is followed by one that must: one merge in all shows the first took none.
    it.each([
      { why: 'the verdict after the hold passed', patch: {}, legs: [{ verdict: 'passed', decides: { merges: 1, holds: 1 } }] },
      { why: 'a red leg came before the green one', patch: {}, legs: [{ verdict: 'failed' }, { verdict: 'passed', decides: { merges: 1, holds: 1 } }] },
      { why: 'a leg after the person removed it is left held, then taken once it is restored', patch: { dismissedAt: 1 }, legs: [{ verdict: 'passed' }, { patch: { dismissedAt: 0 }, decides: { merges: 1, holds: 1 } }] },
    ] as const)('takes it once where $why, the hold said once', async ({ legs, patch }) => {
      const s = await doneAgain({ first: 'failed', legs, patch });
      expect([s.merged, s.counted()]).toEqual([[s.id], { merges: 1, holds: 1 }]);
    });

    // Merged work comes back to done only through the user's undo (`task.reverted`); no row write brings it back.
    it('never merges merged work again, whatever verdicts follow', async () => {
      const s = await doneAgain({ first: 'passed', patch: { state: 'merged' }, legs: [{ verdict: 'passed' }, { verdict: 'failed' }, { verdict: 'passed' }] });
      // A merged row is turned away before git is read, so two turns see every leg decided.
      await settled();
      expect([s.merged, s.counted(), s.store.updateTask(s.id, { state: 'done' }).ok]).toEqual([[s.id], { merges: 1, holds: 0 }, false]);
    });

    // A refused take is said as a hold of its own; a green after a green tries nothing, the next green after a red does.
    it('tries a refused take once more on the next green only after a red, and says it once', async () => {
      const s = await doneAgain({ first: 'failed', refused: 'the checkout has uncommitted changes', legs: [
        { verdict: 'passed', decides: { merges: 1, holds: 2 } },
        { verdict: 'passed' },
        { verdict: 'failed' },
        { verdict: 'passed', decides: { merges: 2, holds: 3 } },
      ] });
      expect(s.counted()).toEqual({ merges: 2, holds: 3 });
    });
  });

  it('neither merges nor publishes work whose branch changes nothing, though a review read it', async () => {
    const { h, merged, cwd } = await fullAuto({ name: 'test', run: 'true' });
    const id = filedTask(h, 'nothing to do', { state: 'done', branch: 'briefy/task-empty', adapter: 'codex', model: 'm1' });
    h.bus.emit({ type: 'task.verified', taskId: id, passed: false, checks: [{ name: 'committed', ok: false, evidence: 'nothing was committed', rule: '', empty: true }] });
    await heldSaying({ h, id, cwd }, expect.stringContaining('it changed nothing, so there is nothing to merge'));
    expect(merged).toEqual([]);
  });

  // A red that was there before the work is not sent back to the worker, but it is still red: full-auto does not merge it.
  it('holds a verdict whose every red was already red on the base, said still red, as before', async () => {
    const { h, merged, cwd } = await fullAuto({ name: 'test', run: 'true' });
    const id = filedTask(h, 'the work, red only where main is', { state: 'done', branch: 'briefy/task-base', adapter: 'codex', model: 'm1' });
    h.bus.emit({ type: 'task.verified', taskId: id, passed: false, checks: [{ name: 'test', ok: false, evidence: '4 failed', rule: '' }] });
    h.bus.emit({ type: 'task.alert', taskId: id, kind: 'declared', detail: 'still red, as before: 4 tests already failing on main — the verifier: red on the base too', onBase: { tests: 4, branch: 'main' } });
    await heldSaying({ h, id, cwd }, `not taken — still red, as before: 4 tests already failing on main — /merge ${id} checks it again and lands it if green, /drop ${id} discards it`);
    expect(merged).toEqual([]);
  });
});

// Were the dial read only once, before the merge's checks run for minutes, the user turning full-auto off meanwhile
// would still land it. The merge carries a read of the dial as it is, asked last before the branch moves.
describe('an automatic merge asks its dial again', () => {
  it('hands the merge a read of the dial now, which refuses once full-auto is off', async () => {
    let dial: Profile = 'full-auto';
    const s = await fullAuto({ name: 'test', run: 'true' }, () => dial);
    const id = filedTask(s.h, 'the work, taken on full-auto', { state: 'done', branch: 'briefy/task-dial', adapter: 'codex', model: 'm1' });
    await takenClear(s, id);
    expect(s.dials.map((read) => read())).toEqual([null]);
    dial = 'auto-edits';
    expect(s.dials.map((read) => read())).toEqual([`the dial is auto-edits now, not the full-auto this merge was taken on — /merge ${id} lands it`]);
  });
});

// 2026-11-16: a race merged its winner on any dial, never asking the dial again, where a lone task waits for /merge.
describe('a race’s winner is taken as a lone task is', () => {
  /** Race r1's two attempts done and reviewed clear on `dial`: what was merged, the dial reads it was handed, and what
   *  the race said of its winner. */
  const raced = async (dial: Profile): Promise<{ readonly merged: readonly string[]; readonly dials: readonly (() => string | null)[]; readonly won: string }> => {
    const { h, merged, dials, cwd } = await fullAuto({ name: 'test', run: 'true' }, () => dial);
    const ids = ['1', '2'].map((n) => filedTask(h, 'the work', { state: 'done', branch: `briefy/task-race-${n}`, adapter: 'codex', model: 'm1' }, { kind: 'race', ref: 'r1', facts: { attempts: 2, by: 'codex' } }));
    for (const id of ids) await reviewedClear(h, id, cwd);
    const won = (): string => h.seen.flatMap((e) => (e.type === 'task.alert' && e.detail.startsWith('race r1: won') ? [e.detail] : [])).join('');
    await vi.waitFor(() => { expect(won()).not.toBe(''); });
    return { merged, dials, won: won() };
  };

  it('waits for /merge on a dial that holds a lone task, in the lone task’s words', async () => {
    const { merged, won } = await raced('auto-edits');
    expect(merged).toEqual([]);
    expect(won).toContain('not taken: profile auto-edits — ready to take, /merge lands it');
  });

  it('on full-auto is merged with the dial handed on, to be read again before the branch moves', async () => {
    const { merged, dials } = await raced('full-auto');
    expect(merged).toHaveLength(1);
    expect(dials.map((read) => read())).toEqual([null]);
  });
});

// The 2026-09-22 drive, row 5: under full-auto the review of #6 found must-fix, the one fix round ran, and the loop
// stopped with two unmerged branches, two open blockers and no closing word. The two moments nothing more will
// happen — findings with no fix coming, and what stands after a fix round — moved here from E139.
describe('where the work stands when nothing more will happen to it', () => {
  const FINDINGS = [
    { path: 'src/util.js', line: 12, severity: 'must-fix', claim: 'the retry loop has no ceiling' },
    { path: 'src/util.js', line: 40, severity: 'must-fix', claim: 'remove(id) never reports a miss' },
  ];
  /** A done task with both must-fix on its row, the verdict that found them, and every hold said about anything. */
  const reviewedOn = async (dial: Profile, readAt?: string) => {
    const { h, merged, noted, cwd } = await fullAuto({ name: 'test', run: 'true' }, () => dial);
    const of = filedTask(h, 'add a line to the README', { state: 'done', branch: 'briefy/task-1', adapter: 'codex', model: 'm1', summary: 'added the line', reviewFindings: JSON.stringify(FINDINGS) });
    if (readAt !== undefined) {
      await reviewableProse(h.store, cwd, of);
      h.store.updateTask(of, { review: { state: 'reviewed', blocking: 2, other: 0, confidence: null, upTo: gitSync(cwd, ['rev-parse', readAt]).trim() } });
    }
    const verdict = (fixTaskId: string, inSession = false): void => {
      h.bus.emit({ type: 'task.reviewed', taskId: of, reviewTaskId: '', adapter: 'raw-openai', blockers: 2, blocking: 2, fixTaskId, ...(inSession ? { inSession: true } : {}), findings: FINDINGS });
    };
    const said = (): readonly { readonly taskId: string; readonly detail: string }[] => h.seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'no-take' ? [{ taskId: e.taskId, detail: e.detail }] : []));
    return { h, of, verdict, said, merged, noted, cwd };
  };
  /** That task on full-auto with no finding left on its row, and then nobody read it: `why`. */
  const nobodyRead = async (why: Extract<Stamped, { type: 'task.unreviewed' }>['why']) => {
    const s = await reviewedOn('full-auto');
    s.h.store.updateTask(s.of, { reviewFindings: '' });
    s.h.bus.emit({ type: 'task.unreviewed', taskId: s.of, why });
    return s;
  };

  describe('session feedback narration', () => {
    const feedbackOn = () => {
      const h = recordedHarness();
      const of = filedTask(h, 'fix the retry loop', { state: 'done', reviewFindings: JSON.stringify(FINDINGS) });
      const vouching = vi.spyOn(checks, 'vouchingFor').mockResolvedValue({ declared: 1, added: [] });
      const merge = vi.fn<DispositionOptions['merge']>().mockResolvedValue(ok('unexpected merge'));
      const disposition = createDisposition({ store: h.store, bus: h.bus, cwd: '/r', profile: () => 'full-auto', merge });
      const row = taskIn(h.store, of);
      if (row === undefined) throw new Error('the reviewed task disappeared');
      return {
        h, of, row, merge, vouching, target: of,
        /** The verdict that sends its must-fix back into this session (decision 22), as the review says it: `inSession`. */
        review: (inSession = true) => h.bus.emit({ type: 'task.reviewed', taskId: of, reviewTaskId: '', adapter: 'raw-openai', blockers: 2, blocking: 2, fixTaskId: '', ...(inSession ? { inSession: true } : {}), findings: FINDINGS }),
        stop: () => { disposition.stop(); vouching.mockRestore(); },
      };
    };

    // A round that cannot start is a note in the same breath as its verdict (`review.ts unstarted`): the work lands.
    it('never calls work handed back that a newer verdict takes', async () => {
      const s = feedbackOn();
      try {
        s.review();
        s.h.store.updateTask(s.of, { reviewFindings: JSON.stringify(FINDINGS.map((f) => leftUnfixed(f, 'its fix round could not start'))), lastAction: '2 must-fix kept as a note' });
        s.h.bus.emit({ type: 'task.review-accepted', taskId: s.of, reviewTaskId: '', adapter: 'raw-openai', upTo: '', followups: '', noted: '2 must-fix kept as a note', findings: FINDINGS });
        await vi.waitFor(() => { expect(s.merge).toHaveBeenCalledTimes(1); });
        await settled();
        expect(s.merge).toHaveBeenCalledTimes(1);
        expect(s.h.seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'no-take' ? [e.detail] : []))).toEqual([]);
        expect(taskIn(s.h.store, s.of)?.lastAction).toBe('2 must-fix kept as a note');
      } finally { s.stop(); }
    });

    /** The round of `s`'s must-fix, its session asked through `runner`: how it ended, and what a fix task was filed for. */
    const roundOn = async (s: ReturnType<typeof feedbackOn>, runner: Pick<SessionTeller, 'tell' | 'resume'>) => {
      const filed: (readonly string[])[] = [];
      const read = () => { const findings = findingsOf(s.h.store, s.of); return { findings, blockers: blockingIn(findings) }; };
      const ended = await continueReviewFeedback({ ...s.h, runner: { whenIdle: () => Promise.resolve(), reopens: () => null, ...runner } }, s.row, {
        signal: new AbortController().signal, blockers: read().blockers, read,
        file: (blockers) => { filed.push(blockers.map((f) => f.claim)); return { fix: ok('9'), why: '' }; },
      });
      s.stop();
      return { ended, filed };
    };

    it('files no fix task once the session ran on the must-fix, though it ended in an error with the task done', async () => {
      const s = feedbackOn();
      const { ended, filed } = await roundOn(s, { tell: () => ok('queued'), resume: (id) => { s.h.bus.emit({ type: 'task.started', taskId: id, workerId: 'w', adapter: 'codex', cwd: '/', rulesHash: '', cardHash: '', reason: '', light: false }); return Promise.resolve(err('the end was not saved')); } });
      expect([ended, filed]).toEqual([err(`review feedback could not continue task #${s.of}: the end was not saved`), []]);
    });

    it('files nothing where every must-fix was dismissed meanwhile, and the row says so and how the work lands', async () => {
      const s = feedbackOn();
      const tell = (): ReturnType<SessionTeller['tell']> => { s.h.store.updateTask(s.of, { reviewFindings: JSON.stringify(FINDINGS.map((f) => ({ ...f, superseded: 'not now' }))) }); return err('refused'); };
      const { ended, filed } = await roundOn(s, { tell, resume: () => Promise.resolve(err('never asked')) });
      expect([ended, filed, taskIn(s.h.store, s.of)?.lastAction]).toEqual([ok(s.of), [], `its must-fix were dismissed, so no fix round follows · /merge ${s.of} lands the work`]);
    });

    it('files the fix task on what stands once the session refused, not on what was dismissed meanwhile', async () => {
      const s = feedbackOn();
      const tell = (): ReturnType<SessionTeller['tell']> => { s.h.store.updateTask(s.of, { reviewFindings: JSON.stringify(FINDINGS.map((f, i) => (i === 0 ? { ...f, superseded: 'not now' } : f))) }); return err('refused'); };
      const { ended, filed } = await roundOn(s, { tell, resume: () => Promise.resolve(err('never asked')) });
      expect([ended, filed]).toEqual([ok('9'), [[FINDINGS[1]?.claim]]]);
      expect(findingsOf(s.h.store, s.of)).toEqual([{ ...FINDINGS[0], superseded: 'not now' }, { ...FINDINGS[1], fix: '9' }]);
    });

    // Decision 22: a fix task is given every blocking finding, and so is the writer's session — `blocker` and an unknown
    // word included (`severity.ts isBlocking`); only a nit stays on the review.
    it.each([false, true])('forwards every blocking finding, and no nit, to the writer session (has must-fix: %s)', async (hasMustFix) => {
      const s = feedbackOn();
      const tell = vi.fn<SessionTeller['tell']>(() => ok('queued'));
      const resume = vi.fn(() => Promise.resolve(ok(emptyReport())));
      const [nit, ...blocking] = ['nit', 'blocker', 'critical'].map((severity) => ({
        path: 'src/util.js', line: 80, severity, claim: `keep ${severity} on the review`,
      }));
      const blockers = [...(hasMustFix ? FINDINGS : []), ...(nit === undefined ? [] : [nit]), ...blocking];
      try {
        await fixInSession({ ...s.h, runner: { whenIdle: () => Promise.resolve(), tell, resume, reopens: () => null } }, s.row, { blockers, signal: new AbortController().signal });
        expect(tell).toHaveBeenCalledExactlyOnceWith(s.target, expect.stringContaining('keep blocker on the review'), 'briefy');
        const sent = tell.mock.calls[0]?.[1] ?? '';
        expect(sent).toContain('keep critical on the review');
        expect(sent).not.toContain('keep nit');
        expect(sent.includes('the retry loop has no ceiling') && sent.includes('remove(id) never reports a miss')).toBe(hasMustFix);
        expect(resume).toHaveBeenCalledExactlyOnceWith(s.target, undefined, 'review');
      } finally { s.stop(); }
    });

    it('keeps pending correction visible and never announces a stop while that task resumes or runs', async () => {
      const s = feedbackOn();
      const idle = Promise.withResolvers<undefined>();
      const completed = Promise.withResolvers<Result<Report, string>>();
      const tell = vi.fn(() => ok('queued'));
      const resume = vi.fn(() => {
        s.h.store.updateTask(s.target, { state: 'queued', lastAction: '' });
        return completed.promise;
      });
      try {
        s.review();
        const correction = fixInSession({ ...s.h, runner: { whenIdle: () => idle.promise, tell, resume, reopens: () => null } }, s.row, { blockers: FINDINGS, signal: new AbortController().signal });
        await settled();
        const pending = `review feedback pending for task #${s.target} — continuing in its saved session`;
        expect(taskIn(s.h.store, s.target)?.lastAction).toBe(pending);
        expect(s.h.seen.filter((e) => e.type === 'task.alert')).toMatchObject([{ taskId: s.target, kind: 'declared', detail: pending }]);
        expect(tell).not.toHaveBeenCalled();
        idle.resolve(undefined);
        await settled();
        expect(tell).toHaveBeenCalledExactlyOnceWith(s.target, expect.stringContaining('the retry loop has no ceiling'), 'briefy');
        expect(resume).toHaveBeenCalledExactlyOnceWith(s.target, undefined, 'review');
        for (const state of ['queued', 'running', 'verifying']) {
          s.h.store.updateTask(s.target, { state, lastAction: 'correcting the findings' });
          s.review();
          await settled();
          expect(taskIn(s.h.store, s.target)?.lastAction).toBe('correcting the findings');
        }
        expect(s.h.seen.filter((e) => e.type === 'task.alert' && e.kind === 'no-take')).toEqual([]);
        expect(taskRows(s.h.store).map((r) => r.id)).toEqual([s.of]);
        completed.resolve(ok(emptyReport()));
        await correction;
        expect(s.h.seen.filter((e) => e.type === 'task.alert')).toMatchObject([{ taskId: s.target, kind: 'declared', detail: pending }]);
        expect(s.merge).not.toHaveBeenCalled();
      } finally {
        idle.resolve(undefined);
        completed.resolve(ok(emptyReport()));
        s.stop();
      }
    });

    it('announces where the loop stopped after a pending session delivery is aborted', async () => {
      const s = feedbackOn();
      const idle = Promise.withResolvers<undefined>();
      const stop = new AbortController();
      const tell = vi.fn(() => ok('queued'));
      const resume = vi.fn(() => Promise.resolve(ok(emptyReport())));
      try {
        const correction = fixInSession({ ...s.h, runner: { whenIdle: () => idle.promise, tell, resume, reopens: () => null } }, s.row, { blockers: FINDINGS, signal: stop.signal });
        expect(taskIn(s.h.store, s.of)?.lastAction).toBe(`review feedback pending for task #${s.of} — continuing in its saved session`);
        stop.abort();
        idle.resolve(undefined);
        await correction;
        const stopped = `review feedback stopped for task #${s.of} — not delivered`;
        expect(taskIn(s.h.store, s.of)?.lastAction).toBe(stopped);
        expect(s.h.seen.filter((e) => e.type === 'task.alert' && e.kind === 'no-start')).toMatchObject([{ taskId: s.of, detail: stopped }]);
        s.review();
        await settled();
        const endings = s.h.seen.flatMap((e) => e.type === 'task.alert' && e.kind === 'no-take' && e.taskId === s.of ? [e.detail] : []);
        expect(endings).toEqual([`handed back — nothing more will happen to this on its own · 2 must-fix were found and the fix round is spent · /report ${s.of} has them · /merge ${s.of} lands the work`]);
        expect(taskIn(s.h.store, s.of)?.lastAction).toBe(endings[0]);
        expect(tell).not.toHaveBeenCalled();
        expect(resume).not.toHaveBeenCalled();
        expect(s.merge).not.toHaveBeenCalled();
      } finally {
        idle.resolve(undefined);
        s.stop();
      }
    });

    /** One narration case: the row as `before` leaves it, its blocking verdict heard and settled, what `after` reads of
     *  it — and never a merge. */
    type Feedback = ReturnType<typeof feedbackOn>;
    const narrated = async (at: { readonly before: (s: Feedback) => Promise<unknown>; readonly after: (s: Feedback) => void; readonly inSession?: false }): Promise<void> => {
      const s = feedbackOn();
      try {
        await at.before(s);
        s.review(at.inSession ?? true);
        await settled();
        at.after(s);
        expect(s.merge).not.toHaveBeenCalled();
      } finally { s.stop(); }
    };

    // A running task has findings in its session on every loop now (decision 22), so no closing word is said over it. A
    // failed one sends them nowhere (`backInSession`): over work not verified, the loop's closing word.
    // (A done task is never paused: `lifecycle.ts` refuses the move; a done one is taken past its retry, R24 below.)
    it.each(['failed'] as const)('preserves the stopped-loop wording without correction (%s)', (state) => narrated({
      inSession: false,
      before: (s) => {
        s.h.store.updateTask(s.of, { state });
        return fixInSession(s.h, s.row, { blockers: FINDINGS, signal: new AbortController().signal });
      },
      after: (s) => {
        const detail = `handed back — nothing more will happen to this on its own · 2 must-fix were found and the fix round is spent · /report ${s.of} has them · /merge ${s.of} lands the work`;
        expect(taskIn(s.h.store, s.of)?.lastAction).toBe(detail);
        expect(s.h.seen.filter((e) => e.type === 'task.alert')).toMatchObject([{ taskId: s.of, kind: 'no-take', detail }]);
      },
    }));

    it.each(['running', 'pending'] as const)('says no closing word over findings in the writer session (%s)', (at) => narrated({
      before: (s) => Promise.resolve(s.h.store.updateTask(s.of, at === 'running' ? { state: 'running' } : { lastAction: `review feedback pending for task #${s.of} — continuing in its saved session` })),
      after: (s) => { expect(s.h.seen.filter((e) => e.type === 'task.alert')).toEqual([]); },
    }));

    it.each(['tell refusal', 'resume refusal', 'thrown delivery'] as const)('keeps genuine delivery failure visible after the verdict has read an older row: %s', async (failure) => {
      const s = feedbackOn();
      const gates = Promise.withResolvers<{ readonly declared: number; readonly added: readonly string[] }>(), one = { declared: 1, added: [] };
      s.vouching.mockReturnValue(gates.promise);
      const runner = {
        whenIdle: () => Promise.resolve(),
        tell: () => {
          if (failure === 'thrown delivery') throw new Error('delivery threw');
          return failure === 'tell refusal' ? err('tell refused') : ok('queued');
        },
        resume: () => Promise.resolve(err('resume refused')),
        reopens: () => null,
      };
      try {
        s.review();
        await fixInSession({ ...s.h, runner }, s.row, { blockers: FINDINGS, signal: new AbortController().signal });
        gates.resolve(one);
        await settled();
        const why = { 'tell refusal': 'tell refused', 'resume refusal': 'resume refused', 'thrown delivery': 'delivery threw' }[failure];
        const detail = `review feedback could not continue task #${s.of}: ${why}`;
        expect(taskIn(s.h.store, s.of)?.lastAction).toBe(detail);
        expect(s.h.seen.filter((e) => e.type === 'task.alert' && e.kind !== 'declared')).toMatchObject([{ taskId: s.of, kind: 'no-start', detail }]);
        expect(s.merge).not.toHaveBeenCalled();
      } finally { gates.resolve(one); s.stop(); }
    });
  });

  // Only money, publishing, deleting, secrets and the project's own red check hold work. Must-fix its
  // review sends nowhere more stand after Briefy's one retry: full-auto takes the work with them as its note.
  // A fix that failed ends Briefy's one retry: full-auto decides the task again and takes it, its must-fix the note.
  // One its own session refused is filed after the verdict, which names none (`fix-line.ts continueReviewFeedback`).
  it.each([{ late: false }, { late: true }])('takes on full-auto work whose fix failed, its must-fix the note (filed after the verdict: $late)', async ({ late }) => {
    const s = await reviewedOn('full-auto', 'briefy/task-1');
    const file = (): string => filedTask(s.h, 'fix the retry loop', { state: 'running', reviewOf: s.of, mode: 'implement' });
    if (late) s.h.store.updateTask(s.of, { lastAction: `review feedback could not continue task #${s.of}: refused` });
    const filed = late ? '' : file();
    // The verdict that filed the fix decides first, on the fix at work; the fake merge here never marks the row merged.
    const read: Promise<boolean>[] = [], real = mergeWait.retryOver;
    const reads = vi.spyOn(mergeWait, 'retryOver').mockImplementation((...args) => {
      const p = real(...args);
      if (args[0] === s.cwd) read.push(p); // an earlier test's decision may still be finishing on its own repo
      return p;
    });
    s.verdict(filed, late);
    await vi.waitFor(() => { expect(read).toHaveLength(1); });
    await Promise.all(read);
    await settled();
    reads.mockRestore();
    const fix = late ? file() : filed;
    expect([s.merged, s.said()]).toEqual([[], []]);
    s.h.store.updateTask(fix, { state: 'failed' });
    s.h.bus.emit({ type: 'task.failed', taskId: fix, message: 'the worker exited' });
    await vi.waitFor(() => { expect(s.merged).toEqual([s.of]); });
    expect([s.noted.get(s.of)?.includes('2 must-fix stand unfixed: src/util.js:12 the retry loop has no ceiling, and 1 more'), s.said()]).toEqual([true, []]);
  });

  // Never past the commit its review read: what came since is a new review's (the review of PR #27, 2026-12-10).
  it('takes on full-auto work whose fix round is spent, its must-fix the note, never past what its review read — and on a watched dial says nothing (R24)', async () => {
    // The watched twin decides first: the full-auto take's own repo is several git runs behind it.
    const watched = await reviewedOn('auto-edits');
    watched.verdict('');
    const [auto, moved] = [await reviewedOn('full-auto', 'briefy/task-1'), await reviewedOn('full-auto', 'main')];
    auto.verdict('');
    moved.verdict('');
    await vi.waitFor(() => { expect([auto.merged, moved.said().length]).toEqual([[auto.of], 1]); });
    expect([auto.noted.get(auto.of)?.includes('2 must-fix stand unfixed'), auto.said(), moved.merged]).toEqual([true, [], []]);
    expect([watched.merged, watched.said()]).toEqual([[], []]);
  });

  // A merge of a branch that changes no file is refused (`results.ts mergeTarget`, a squash with nothing to commit), and a
  // review of one reads nothing: neither is offered.
  it('says a finished task whose branch changes no file is handed back, and only the command that works on it', async () => {
    const s = await nobodyRead('unchanged');
    expect(s.said()).toEqual([{ taskId: s.of, detail: `handed back — nothing more will happen to this on its own · nothing read this: its branch changes no file · /report ${s.of} has the detail · /drop ${s.of} throws it away` }]);
  });

  // A trivial change no review reads must not be handed back with nobody asked, nor a review that read nothing twice
  // leave the work unmerged. On full-auto, with nothing red and no must-fix, each merges with why as a note.
  it.each([
    { why: 'quiet', note: 'nothing read this: its branch changes no file a review reads' },
    { why: 'clean', note: 'nothing read this: its merge met no conflict, so there was nothing to resolve' },
    { why: 'waived', note: 'not reviewed: the judge saw the task line and the report, not the diff, and asked for no review' },
    { why: 'unread', note: 'not reviewed: its review gave no verdict, and none when asked again' },
  ] as const)('takes a finished task nobody read on full-auto, with why as a note on its merge ($why)', async ({ why, note }) => {
    const s = await nobodyRead(why);
    await vi.waitFor(() => { expect(s.merged).toEqual([s.of]); });
    expect([s.noted.get(s.of), s.said()]).toEqual([note, []]);
  });

  it('hands back work nobody read where a must-fix stands, and takes nothing', async () => {
    const s = await reviewedOn('full-auto');
    s.h.bus.emit({ type: 'task.unreviewed', taskId: s.of, why: 'waived' });
    await vi.waitFor(() => { expect(s.said()).not.toEqual([]); });
    expect([s.merged, s.said()[0]?.detail.startsWith('handed back')]).toEqual([[], true]);
  });

  it.each(['waived', 'off', 'unchanged', 'quiet', 'clean'] as const)('hands back no task of a goal, whose landing is the goal’s (%s)', async (why) => {
    const s = await reviewedOn('full-auto');
    s.h.store.updateTask(s.of, { goalId: 'g1' });
    s.h.bus.emit({ type: 'task.unreviewed', taskId: s.of, why });
    expect(s.said()).toEqual([]);
  });

  it('says nothing while a fix round runs or as it lands, then closes on what still stands after it, naming the fix whose merge lands both', async () => {
    const s = await reviewedOn('full-auto');
    const fix = filedTask(s.h, 'fix what the review found', { reviewOf: s.of, branch: 'briefy/task-2', state: 'done', summary: 'fixed the one in scope' });
    s.verdict(fix);
    s.h.bus.emit({ type: 'task.done', taskId: fix, summary: 'fixed the one in scope', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-2', firstDone: false, reviewOf: s.of });
    s.verdict('');
    await vi.waitFor(() => {
      expect(s.said()).not.toEqual([]);
    });
    expect(s.said()).toEqual([{ taskId: s.of, detail: `handed back — nothing more will happen to this on its own · 2 must-fix still stand after fix #${fix} · /report ${s.of} has them · /merge ${fix} lands the work` }]);
  });
});

describe('a request that mentions a pull request', () => {
  const ASKED = 'Add a --json flag to the CLI, then open a PR.\nDone when: A pull request is open with the change';
  /** One finished task of `brief` reviewed with `blocking` must-fix on `dial`: what was published, merged and said. */
  const finished = async (o: { readonly brief: string; readonly dial: Profile; readonly blocking?: number; readonly branch?: string; readonly inSession?: true }) => {
    const h = recordedHarness();
    const cwd = await fixtureRepo({ [DECLARATION]: declarationText([{ name: 'test', run: 'true' }]) }, 'declares test');
    const published: string[] = [], merged: string[] = [];
    let dialRead = 0;
    createDisposition({ store: h.store, bus: h.bus, cwd, profile: () => { dialRead += 1; return o.dial; }, merge: (id) => { merged.push(id); return Promise.resolve(ok(`merged ${id}`)); } });
    const id = filedTask(h, o.brief, { state: 'done', branch: o.branch ?? `briefy/task-asked-${o.dial}`, adapter: 'codex', model: 'm1' });
    await reviewableProse(h.store, cwd, id);
    const blocking = o.blocking ?? 0;
    h.bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: '', adapter: 'raw-openai', blockers: blocking, blocking, fixTaskId: '', ...(o.inSession === undefined ? {} : { inSession: true }), findings: [] });
    await vi.waitFor(() => { expect(dialRead >= 1 || merged.length > 0).toBe(true); });
    await settled();
    const pushedSaid = (): number => h.seen.filter((e) => e.type === 'task.landing' && e.taskId === id && e.pushed !== undefined).length;
    return { h, id, published, merged, pushedSaid, cwd };
  };

  it('is never pushed or published by itself: only /pr, /publish or a card publishes', async () => {
    for (const dial of ['auto-edits', 'manual'] as const) {
      const { merged, pushedSaid, h } = await finished({ brief: ASKED, dial });
      expect([merged, pushedSaid(), h.seen.filter((e) => e.type === 'task.alert' && e.kind === 'pr').length]).toEqual([[], 0, 0]);
    }
  });

  // A must-fix that goes back into the task's session and a round that changes nothing must not leave the goal held.
  // That round is Briefy's one retry: on full-auto the work is taken, its must-fix the note — never on a commit the
  // review did not read, which a new review decides.
  it('takes on full-auto work its session round left as the review read it, its must-fix the note', async () => {
    const { h, id, merged, cwd } = await finished({ brief: ASKED, dial: 'full-auto', blocking: 1, inSession: true });
    const branch = taskIn(h.store, id)?.branch ?? '';
    h.store.updateTask(id, { reviewFindings: JSON.stringify([{ path: 'src/cli.js', line: 1, severity: 'must-fix', claim: 'the flag prints nothing' }]) });
    const done = async (upTo: string): Promise<void> => {
      expect(h.store.updateTask(id, { review: { state: 'reviewed', blocking: 1, other: 0, confidence: null, upTo } }).ok).toBe(true);
      h.bus.emit({ type: 'task.done', taskId: id, summary: 'add --json flag', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch, firstDone: false, reviewOf: null });
      await settled();
    };
    await done('0000000000000000000000000000000000000000');
    expect(merged).toEqual([]);
    await done(gitSync(cwd, ['rev-parse', branch]).trim());
    await vi.waitFor(() => { expect(merged).toEqual([id]); });
  });

  it('leaves a full-auto take to its own merge, which publishes where the repo does', async () => {
    const { id, merged, pushedSaid } = await finished({ brief: ASKED, dial: 'full-auto' });
    await vi.waitFor(() => { expect([merged, pushedSaid()]).toEqual([[id], 0]); });
  });
});
