// A tell is never lost between legs. S46: one said to a paused task was refused as "not running", and the words were
// gone by the time it was resumed. S150: one said while a task was handed from one worker to the next interrupted the
// worker taking over, and reached it only a leg late.
import { createBus } from '../core/events.js';
import { reachNow } from '../workers/check-door.js';
import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import type { AdapterId, SpawnOptions } from '../workers/adapter.js';
import { sleep } from '../core/time.js';
import { parsed } from '../core/json.js';
import { CHECKPOINT_PROMPT, emptyCheckpoint, emptyReport, type ReportContext } from '../workers/report.js';
import { checkpointEvent, countOf, observeMany, reportEvent, taskState, toolEvent, untilEvent, type WorkerAdapter, type WorkerEvent } from '../evals/kit.js';
import { SCRIPTED, reportWith, scriptedWorker } from '../evals/scripted.js';
import { commitFiles, fixtureRepo, gitIn, until } from '../workers/fixture.js';
import { board } from './task-fixture.js';
import { err, ok } from '../core/result.js';
import { keptTells, tellSession } from './tell-card.js';
import { givenBack, reclaimSpent } from './reclaim.js';
import { reviewOnRecord } from './findings.js';
import { executedReviewCheck } from './review-fixture.js';
import { taskRows, type TaskRow } from '../memory/store.js';
import * as verification from './verify.js';
import * as progress from './progress.js';

const LEG_MS = 250;
/** How long a landing may take before the case fails, so the failure prints the row before the case's own limit. */
const LANDING_MOST_MS = 60_000;
/** The model the stand-in CLI is set to: Briefy names none for it, so the row learns it from the turn it serves. */
const SET_TO = 'x-opus-5';
const FEEDBACK = { ...SCRIPTED, models: [SET_TO] };

/** A session-capable stand-in records the session that actually receives each input. */
type BadFeedback = { readonly kind: 'identity' | 'schema'; readonly count: number };
const badFeedbackOutput = (kind: BadFeedback['kind'], brief: string): WorkerEvent => kind === 'schema'
  ? { type: 'error', message: 'report did not match the schema' }
  : { type: 'output', output: emptyReport({ summary: 'finished the work', brief }) };
const feedbackError = (at: { readonly refuses: boolean; readonly prior: string | undefined; readonly fails: boolean; readonly turn: number }): string | null => {
  if (at.refuses && at.prior !== undefined) return 'No conversation found with session ID';
  return at.fails && at.turn === 2 ? 'feedback delivery failed' : null;
};
const feedbackOutput = async (at: { readonly cwd: string; readonly changed: boolean; readonly turn: number; readonly brief: string }): Promise<WorkerEvent> => {
  if (!at.changed) return { type: 'output', output: emptyReport({ summary: 'finished the work', brief: at.brief }) };
  // Review preflight needs a patch; scriptedWorker otherwise supplies only a merge that changes no file.
  await commitFiles(at.cwd, { 'WORK.md': at.turn === 1 ? '1 + 1 = 3\n' : '1 + 1 = 2\n' }, 'Update arithmetic');
  return reportWith('finished the work', ['WORK.md'], at.turn === 1 ? 'added' : 'modified');
};

const feedbackWorker = (fails = false, changed = false, refuses = false, bad?: BadFeedback) => {
  const inputs: { readonly session: string; readonly text: string; readonly cwd: string; readonly brief: string }[] = [];
  let originalBrief = '';
  let rejected = 0;
  const spawn = (o: SpawnOptions) => {
    const prior = o.resume ?? o.kept?.session;
    const session = prior ?? (inputs.length === 0 ? 'original-session' : `fresh-session-${String(inputs.length)}`);
    let brief = '';
    const worker = scriptedWorker(o, async function* (text): AsyncGenerator<WorkerEvent> {
      inputs.push({ session, text, cwd: o.cwd, brief });
      if (inputs.length === 1) originalBrief = brief;
      const error = feedbackError({ refuses, prior, fails, turn: inputs.length });
      if (error !== null) {
        yield { type: 'error', message: error };
        return;
      }
      yield { type: 'context', contextTokens: 0, model: o.model ?? SET_TO };
      if (bad !== undefined && inputs.length > 1 && rejected++ < bad.count) {
        yield badFeedbackOutput(bad.kind, originalBrief);
        return;
      }
      yield await feedbackOutput({ cwd: o.cwd, changed, turn: inputs.length, brief });
    });
    return {
      ...worker,
      send: (text: string, signal?: AbortSignal, report?: ReportContext) => {
        brief = report?.brief ?? '';
        return worker.send(text, signal, report);
      },
      kept: () => ({ home: o.vendorHome ?? o.cwd, cwd: o.cwd, session }),
      ...(prior === undefined ? {} : { resumed: prior }),
    };
  };
  return { inputs, adapter: { capability: FEEDBACK, spawn } };
};

const feedbackHarness = async (name: string, at: { readonly fails?: boolean; readonly changed?: boolean; readonly refuses?: boolean; readonly bad?: BadFeedback; readonly reviewer?: WorkerAdapter } = {}) => {
  const cwd = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [] }) }, name);
  const worker = feedbackWorker(at.fails, at.changed, at.refuses, at.bad);
  const { b, seen } = await observeMany([worker.adapter, ...(at.reviewer === undefined ? [] : [at.reviewer])], cwd);
  const runner = b.runner;
  if (runner === null) { await b.stop(); throw new Error('no runner'); }
  return { ...worker, cwd, b, seen, runner };
};

type CompletedFeedback = TaskRow & { readonly branch: string; readonly worktree: string };
const feedbackCompletion = (row: TaskRow | undefined, session = 'original-session'): CompletedFeedback => {
  if (!row?.branch || !row.worktree) throw new Error('the completion lost its checkout or branch');
  expect(parsed(row.report ?? '')).toMatchObject({ kind: 'report', summary: 'finished the work' });
  expect(parsed(row.reopen ?? '')).toMatchObject({ session, cwd: row.worktree, why: 'awaiting feedback' });
  return { ...row, branch: row.branch, worktree: row.worktree };
};

/** A row as plain values, read while the store is open. A listing's row reads its bodies from the store on demand
 *  (`task-state.ts`), and vitest reads a failed assertion's actual value to print its diff only after `finally` has
 *  closed the store: the failure then surfaced as "database is not open" instead of its diff (2026-11-16). */
const plainRow = (row: TaskRow | undefined): TaskRow | undefined => (row === undefined ? undefined : { ...row });

it('stops pending session feedback before touching a runner the review loop released', async () => {
  const idle = Promise.withResolvers<undefined>();
  const stop = new AbortController();
  const told: string[] = [];
  const resumed: string[] = [];
  const pending = tellSession({
    whenIdle: () => idle.promise,
    tell: (_id, text) => { told.push(text); return ok('queued'); },
    resume: (id) => { resumed.push(id); return Promise.resolve(ok(emptyReport({ summary: 'finished' }))); },
  }, '1', 'fix arithmetic', stop.signal);
  stop.abort();
  idle.resolve(undefined);
  expect(await pending).toEqual(err('feedback stopped'));
  expect({ told, resumed }).toEqual({ told: [], resumed: [] });
});

/** What one model was sent, input by input, and how often it was interrupted. */
type Seen = { readonly inputs: string[]; interrupts: number };

/** A model whose first leg works until it is interrupted — unless it `takesOver` — that checkpoints when asked (note
 *  #945), and reports on any other leg once it has worked a moment: an interrupt ends that leg early, with no report. */
const model = (id: AdapterId, seen: Seen, takesOver = false): WorkerAdapter => {
  const capability = { ...SCRIPTED, id };
  return {
    capability,
    spawn: (o) => {
      const cut = new AbortController();
      const stopped = new Promise<void>((resolve) => {
        cut.signal.addEventListener('abort', () => { resolve(); }, { once: true });
      });
      const send = async function* (input: string): AsyncGenerator<WorkerEvent> {
        seen.inputs.push(input);
        if (input.startsWith(CHECKPOINT_PROMPT)) {
          yield checkpointEvent('write the note', ['opened note.md']);
          return;
        }
        yield toolEvent('Write', { file_path: 'note.md' });
        if (seen.inputs.length === 1 && !takesOver) await stopped;
        else if (!(await Promise.race([stopped.then(() => true), sleep(LEG_MS).then(() => false)]))) yield reportEvent('wrote note.md');
      };
      return { ...scriptedWorker(o, send), capability, interrupt: () => { seen.interrupts += 1; cut.abort(); return Promise.resolve(); } };
    },
  };
};

/** How often `words` is in `text`. */
const times = (text: string, words: string): number => text.split(words).length - 1;

// Decision 22: a finished task keeps its session, so its review's findings can go back into it.
it('retains a saved session before work and completion are published', async () => {
  const cwd = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [] }) }, 'session-retention');
  const adapter: WorkerAdapter = {
    capability: FEEDBACK,
    spawn: (o) => ({
      ...scriptedWorker(o, async function* (): AsyncGenerator<WorkerEvent> {
        yield toolEvent('Read', { file_path: 'note.md' });
        yield await Promise.resolve(reportEvent('read the note'));
      }),
      kept: () => ({ home: o.vendorHome ?? o.cwd, cwd: o.cwd, session: 'original-session' }),
    }),
  };
  const { b } = await observeMany([adapter], cwd);
  const saved: (string | undefined)[] = [], completed: (string | undefined)[] = [];
  b.store.onRow((_id, row) => { if (row?.state === 'done') completed.push(row.reopen); });
  b.bus.subscribe((e) => {
    if ((e.type === 'worker.tool' || e.type === 'task.done') && e.taskId === '1') saved.push(board(b.store, '1')?.reopen);
  });
  try {
    expect((await b.runner?.run('1', 'read the note', 'review'))?.ok).toBe(true);
    expect(saved).toHaveLength(2);
    expect(completed).toHaveLength(1);
    for (const kept of [...saved, ...completed]) expect(kept).toContain('"session":"original-session"');
    expect(completed[0]).toContain('"why":"awaiting feedback"');
  } finally { await b.stop(); }
});

it('delivers an approved verifier retry once on the same task and session', async () => {
  const { inputs, b, seen, runner } = await feedbackHarness('verifier-feedback', {});
  const evidence = 'src/sum.ts:7 expected number, got string';
  // The gate runs under the site policy the booted repo made for its workers, as this task: '' is none.
  let reach = '';
  const checks = vi.spyOn(verification, 'verifyWorktree')
    .mockImplementationOnce(() => { reach = reachNow(); return Promise.resolve({ passed: false, checks: [{ name: 'typecheck', ok: false, evidence }] }); })
    .mockResolvedValue({ passed: true, checks: [] });
  try {
    const result = await runner.run('1', 'implement arithmetic', 'implement');
    expect(result.ok ? result.value.summary : result.error).toBe('finished the work');
    expect(inputs.map(({ session }) => session)).toEqual(['original-session', 'original-session']);
    expect(times(inputs[1]?.text ?? '', evidence)).toBe(1);
    expect(inputs[1]?.text).toContain('fix what the verifier refused and report again');
    expect(seen.filter((e) => e.type === 'task.told')).toEqual([]);
    expect(seen.filter((e) => e.type === 'task.started').map((e) => e.taskId)).toEqual(['1']);
    expect(seen.filter((e) => e.type === 'worker.rotated')).toEqual([]);
    expect(b.store.tasks()).toMatchObject({ ok: true, value: [{ id: '1', state: 'done' }] });
    expect(reach).toBe('[[],[],false]');
    expect(checks).toHaveBeenCalledTimes(2);
  } finally { checks.mockRestore(); await b.stop(); }
});

it('stops the watch a send-back started after a swap when the move it then asked for finds no worker', async () => {
  const { b, runner } = await feedbackHarness('swap-sendback-no-worker', {});
  const stops: number[] = [];
  const watching = vi.spyOn(progress, 'watchProgress').mockImplementation(() => {
    const at = stops.push(0) - 1;
    return { stop: () => { stops[at] = (stops[at] ?? 0) + 1; }, history: () => [] };
  });
  const checks = vi.spyOn(verification, 'verifyWorktree').mockImplementationOnce(async (input) => {
    // The packages are swapped, so the watch stops; a move to a worker this machine lacks is asked meanwhile.
    input.ownInstall?.before();
    expect((await runner.switch('1', { adapter: 'raw-ollama' })).ok).toBe(true);
    return { passed: false, checks: [{ name: 'typecheck', ok: false, evidence: 'src/sum.ts:7 expected number, got string' }] };
  });
  try {
    const result = await runner.run('1', 'implement arithmetic', 'implement');
    expect(result.ok).toBe(false);
    // The first watch: stopped at the swap, then by the finish; the send-back's own, once, when the move failed.
    expect(stops).toEqual([2, 1]);
  } finally { checks.mockRestore(); watching.mockRestore(); await b.stop(); }
});

it.each([
  { delivery: 'sent', changed: true, diff: 'WORK.md', sessions: ['original-session', 'original-session'] },
  { delivery: 'refused', changed: true, diff: 'WORK.md', sessions: ['original-session', 'fresh-session-1'] },
  { delivery: 'unfiled', changed: true, diff: 'WORK.md', sessions: ['original-session'] },
  { delivery: 'reopen-failed', changed: true, diff: 'WORK.md', sessions: ['original-session', 'original-session', 'fresh-session-2'] },
  { delivery: 'sent', changed: false, diff: '', sessions: ['original-session'] },
] as const)('returns a must-fix review to the task’s session, recovering from its checkpoint if reopening fails ($delivery, changed: $changed)', async ({ delivery, changed, diff, sessions }) => {
  const releaseReview = Promise.withResolvers<undefined>();
  const releaseFeedback = Promise.withResolvers<undefined>();
  // A must-fix goes back for its one round only with a check (`round-check.ts`): this one passes once WORK.md is right.
  const check = executedReviewCheck("assert.equal(require('node:fs').readFileSync(require.resolve('../WORK.md'), 'utf8').trim(), '1 + 1 = 2');");
  const reviews: SpawnOptions[] = [];
  let calls = 0;
  const reviewer: WorkerAdapter = {
    capability: { ...SCRIPTED, id: 'codex-native', models: ['x-opus-6'] },
    spawn: (o) => {
      return scriptedWorker(o, async function* (): AsyncGenerator<WorkerEvent> {
        reviews.push(o);
        const first = calls++ === 0;
        await releaseReview.promise;
        yield { type: 'output', output: emptyReport({ summary: 'reviewed arithmetic', confidence: 1, findings: first ? [{ path: 'WORK.md', line: 1, severity: 'must-fix', claim: 'fix arithmetic', check: check.check }] : [] }) };
      });
    },
  };
  const { inputs, b, seen, runner, cwd } = await feedbackHarness('review-feedback', { changed, refuses: delivery === 'reopen-failed', reviewer });
  const started: string[] = [];
  const completed: TaskRow[] = [];
  const unsubscribe = b.bus.subscribe((e) => {
    if (e.type === 'task.started' && board(b.store, e.taskId)?.reviewOf === '1') started.push(e.taskId);
    if (e.type !== 'task.done' || e.taskId !== '1') return;
    const row = board(b.store, e.taskId);
    if (row !== undefined) completed.push({ ...row });
  });
  const recycle = vi.fn(() => Promise.resolve(true));
  // The review loop writes the finished task's row while it judges it (its "review: none · no changes to review" note,
  // its filing): the copy is taken once its flight has landed and every review it filed has started, so only the
  // give-back and the sweep below can write the row between the two copies (2026-11-16, the row moved under them).
  const reviewSettled = (id: string): boolean => !b.tasks.reviewing(id) && taskRows(b.store).filter((r) => r.reviewOf === id).every((r) => started.includes(r.id));
  // A small change's review is one reviewer job held inside the review (`review.ts oneCall`): its flight lands only with
  // the verdict, so the copy is taken while that job is held — started, and the review's price said on the row.
  const reviewHeld = (id: string): boolean => b.tasks.reviewing(id) && reviews.length === 1 && started.length === 1 && seen.some((e) => e.type === 'review.priced' && e.taskId === id);
  const retained = async (original: CompletedFeedback): Promise<void> => {
    expect(await until(() => reviewHeld(original.id), 10_000)).toBe(true);
    const before = feedbackCompletion(board(b.store, original.id));
    expect(await givenBack(b.store, cwd, { recycle, bus: createBus() }, original.id)).toBeNull();
    expect(await reclaimSpent(b.store, cwd)).toEqual({ swept: 0, kept: 0, checkouts: [] });
    expect(recycle).not.toHaveBeenCalled();
    expect(plainRow(board(b.store, original.id))).toEqual(before);
    expect(before).toMatchObject({ id: original.id, worktree: original.worktree, branch: original.branch, brief: original.brief, state: 'done' });
    expect(existsSync(original.worktree)).toBe(true);
    const rows = b.store.tasks();
    expect(rows.ok ? rows.value.filter((r) => r.reviewOf === null).map((r) => r.id) : []).toEqual([original.id]);
  };
  /** Whether the landing after the round's note has ended: with its merge, or the word that it did not merge
   *  (`disposition.ts held`). */
  const landingOver = (id: string): boolean => {
    const noted = seen.findLastIndex((e) => e.type === 'task.review-accepted' && e.taskId === id);
    return seen.slice(noted + 1).some((e) => (e.type === 'task.merged' || (e.type === 'task.alert' && e.kind === 'no-take')) && e.taskId === id);
  };
  /** Once the review has spoken, the checkout is not held for it any more (`reclaim.ts awaitsFeedback`, #257, decision
   *  22): the review loop gives it back after a clean verdict or word that none comes, the next give-back after a delivery
   *  that failed. The row keeps its branch, brief and finished state — merged where the round’s note let the work go on. */
  const released = async (original: CompletedFeedback, state: 'done' | 'merged' = 'done'): Promise<void> => {
    expect(await until(() => reviewSettled(original.id), 10_000)).toBe(true);
    await givenBack(b.store, cwd, { recycle, bus: createBus() }, original.id);
    expect(await until(() => (board(b.store, original.id)?.worktree ?? '') === '', 10_000)).toBe(true);
    const landing = state === 'merged' ? `the landing ${await until(() => landingOver(original.id), LANDING_MOST_MS) ? 'ended' : 'said no end'}, and ` : '';
    const row = board(b.store, original.id);
    expect(row?.state, `${landing}the row says: ${row?.lastAction ?? 'nothing'}`).toBe(state);
    expect(plainRow(board(b.store, original.id))).toMatchObject({ id: original.id, branch: original.branch, brief: original.brief, state });
  };
  /** Nothing to read: no reviewer is bought, the ending is said, and the checkout goes back with it. The review says
   *  its own note; then, on full-auto — where a folder nobody dialled is (`shadow.ts DEFAULT_PROFILE`, 2026-12-04) — the
   *  loop's closing word stands on the row over it (`disposition.ts nobodyRead`). */
  const unread = async (original: CompletedFeedback): Promise<void> => {
    expect(await until(() => !b.tasks.reviewing('1'), 10_000)).toBe(true);
    expect(seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === '1' && e.kind === 'declared' ? [e.detail] : []))).toContain('review: none · no changes to review');
    expect(board(b.store, '1')?.lastAction).toBe('handed back — nothing more will happen to this on its own · nothing read this: its branch changes no file · /report 1 has the detail · /drop 1 throws it away');
    expect(calls).toBe(0);
    expect(started).toEqual([]);
    expect(reviews).toEqual([]);
    expect(seen.filter((e) => e.type === 'task.reviewed' || e.type === 'task.told')).toEqual([]);
    expect(inputs.map(({ session }) => session)).toEqual(['original-session']);
    expect(seen.filter((e) => e.type === 'task.unreviewed')).toMatchObject([{ taskId: '1', why: 'unchanged' }]);
    await released(original);
  };
  const failure = 'feedback delivery refused';
  /** The session took nothing, so its one round is a fix task's, whose end closes it as any round's does. */
  const refused = async (original: CompletedFeedback): Promise<void> => {
    expect(await until(() => seen.some((e) => e.type === 'task.review-accepted' && e.taskId === '1'), 10_000)).toBe(true);
    expect(seen.flatMap((e) => (e.type === 'task.alert' && e.detail.includes(failure) ? [[e.taskId, e.kind]] : []))).toEqual([['1', 'no-start']]);
    expect(tellSpy.mock.calls.map(([id]) => id)).toEqual(['1']);
    const fixes = taskRows(b.store).filter((r) => r.mode === 'implement' && r.reviewOf === '1');
    expect(fixes.map((r) => times(r.brief, 'fix arithmetic'))).toEqual([1]);
    expect(inputs.map(({ session }) => session)).toEqual(sessions);
    expect(seen.flatMap((e) => (e.type === 'task.review-accepted' ? [e.noted] : []))).toEqual(['one fix round done: 1 of 1 must-fix now pass their check · what stands is a note, and the work goes on — /review 1 reads them']);
    expect(gitIn(cwd, ['show', `${original.branch}:WORK.md`])).toBe('1 + 1 = 2');
    await released(original, 'merged');
    // One round and one review, whoever took the round; and nobody was told the work was theirs to land.
    expect(taskRows(b.store).filter((r) => r.mode === 'implement' && r.reviewOf === '1')).toHaveLength(1);
    expect(reviews).toHaveLength(1);
    expect(seen.filter((e) => e.type === 'task.alert' && e.kind === 'no-take')).toEqual([]);
  };
  const unfiled = async (original: CompletedFeedback): Promise<void> => {
    expect(await until(() => seen.some((e) => e.type === 'task.alert' && e.detail.includes('feedback could not continue')), 10_000)).toBe(true);
    // A round that could not start is a note on the work, and the work goes on (`review.ts unstarted`).
    expect(await until(() => seen.some((e) => e.type === 'task.review-accepted' && e.taskId === '1'), 10_000)).toBe(true);
    const row = board(b.store, '1');
    expect(row?.review?.blocking).toBe(0);
    expect(check.ran).not.toHaveBeenCalled();
    expect(row?.lastAction).toContain('the fix round could not start (the blockers could not be filed as a fix task: disk full) · WORK.md:1 fix arithmetic — the work goes on');
    expect(seen.flatMap((e) => e.type === 'task.alert' && e.kind === 'no-start' ? [[e.taskId, e.detail]] : []))
      .toContainEqual(['1', expect.stringContaining(failure)]);
    expect(inputs.map(({ session }) => session)).toEqual(['original-session']);
    expect(completed).toHaveLength(1);
    expect(row?.reopen).toBe(original.reopen);
    await released(original, 'merged');
    // The merge says what it carries, so nobody has to open the review to know.
    expect(seen.flatMap((e) => (e.type === 'task.merged' ? [e.note] : []))).toEqual([expect.stringContaining('1 must-fix not shown fixed: WORK.md:1 fix arithmetic')]);
  };
  const endings = { refused, unfiled };
  const recovered = (original: CompletedFeedback, tip: string): void => {
    if (delivery !== 'reopen-failed') return;
    expect(inputs.at(-1)?.text).toContain('correct the arithmetic without losing the saved work');
    expect(gitIn(original.worktree, ['merge-base', '--is-ancestor', tip, 'HEAD'])).toBe('');
    expect(gitIn(original.worktree, ['show', 'HEAD:WORK.md'])).toBe('1 + 1 = 2');
    expect(taskRows(b.store).filter((r) => r.mode === 'implement').map((r) => r.id)).toEqual([original.id]);
  };
  const tell = runner.tell, resume = runner.resume;
  const tellSpy = vi.spyOn(runner, 'tell').mockImplementation((...args) => {
    if (delivery === 'unfiled') vi.spyOn(b.store, 'addTaskFrom').mockReturnValue(err(new Error('disk full')));
    return delivery in endings ? err(failure) : tell(...args);
  });
  const resumeSpy = vi.spyOn(runner, 'resume').mockImplementation(async (...args) => {
    await releaseFeedback.promise;
    return resume(...args);
  });
  try {
    await b.tasks.setReviewMode('on');
    // The user names the reviewer (`/role reviewer`): with none named, the default path reviews on the writer's own
    // model, where lean's writer floor picked another.
    await b.front.chooseRole('reviewer', 'codex-native:x-opus-6');
    // The session review the default policy buys at high effort (`effort.ts reviewWay`), as lean always bought one.
    await b.tasks.setEffort('high', { askFast: false });
    expect((await runner.run('1', 'implement arithmetic', 'implement')).ok).toBe(true);
    await runner.whenIdle('1');
    const original = feedbackCompletion(completed[0]);
    const tip = gitIn(cwd, ['rev-parse', original.branch]);
    expect(gitIn(cwd, ['diff', '--name-only', `${String(original.base)}..${original.branch}`])).toBe(diff);
    if (!changed) {
      await unread(original);
      return;
    }
    await retained(original);
    if (delivery === 'reopen-failed') b.store.updateTask('1', { checkpoint: JSON.stringify(emptyCheckpoint({ goal: 'implement arithmetic', done: ['recorded arithmetic in WORK.md'], remaining: ['correct the arithmetic without losing the saved work'] })) });
    releaseReview.resolve(undefined);
    expect(await until(() => seen.some((e) => e.type === 'task.reviewed'), 10_000)).toBe(true);
    expect(started).toHaveLength(1);
    expect(taskRows(b.store).slice(0, 2).map(plainRow)).toMatchObject([{ id: '1' }, { id: started[0], mode: 'review', reviewOf: '1', state: 'done', model: 'x-opus-6' }]);
    expect(reviews.map((r) => [r.mode, r.resume, r.kept])).toEqual([['review', undefined, undefined]]);
    releaseFeedback.resolve(undefined);
    if (delivery === 'refused' || delivery === 'unfiled') {
      await endings[delivery](original);
      return;
    }
    // The round's end: its check run once on the head the round left, and the must-fix a note — no second review.
    expect(await until(() => seen.some((e) => e.type === 'task.review-accepted' && e.taskId === '1'), 10_000)).toBe(true);
    expect(check.ran).toHaveBeenCalledTimes(1);
    expect(seen.flatMap((e) => (e.type === 'task.review-accepted' ? [e.noted] : []))).toEqual(['one fix round done: 1 of 1 must-fix now pass their check · what stands is a note, and the work goes on — /review 1 reads them']);
    const session = sessions.at(-1);
    expect(inputs.map(({ session, cwd: at }) => [session, at])).toEqual(sessions.map((session) => [session, original.worktree]));
    expect(times(inputs.at(-1)?.text ?? '', 'fix arithmetic')).toBe(1);
    recovered(original, tip);
    expect(seen.filter((e) => e.type === 'task.told').map((e) => [e.taskId, e.by])).toEqual([['1', 'briefy']]);
    expect(seen.flatMap((e) => e.type === 'task.started' && e.taskId === '1' ? [e.taskId] : [])).toEqual(sessions.map(() => '1'));
    const reviewed = board(b.store, '1')?.review;
    expect(reviewed?.blocking).toBe(0);
    expect(reviewOnRecord(b.store, '1')).toContain('fixed WORK.md:1 — not a blocker, as its check passes after the one fix round — fix arithmetic');
    const identity = { id: original.id, worktree: original.worktree, branch: original.branch, brief: original.brief, state: 'done' };
    expect(completed.map((row, index) => feedbackCompletion(row, index === 0 ? 'original-session' : session))).toMatchObject([identity, identity]);
    expect(gitIn(cwd, ['rev-parse', original.branch])).not.toBe(tip);
    expect(reviewed?.upTo).toBe(gitIn(cwd, ['rev-parse', original.branch]));
    await runner.whenIdle('1');
    await Promise.all(started.map((id) => runner.whenIdle(id)));
    // The must-fix is a note now, and nothing holds the work: on a folder nobody dialled (full-auto) it lands.
    await released(original, 'merged');
    expect(started).toHaveLength(1);
    expect(reviews.map((r) => [r.mode, r.resume, r.kept])).toEqual([['review', undefined, undefined]]);
  } finally { releaseReview.resolve(undefined); releaseFeedback.resolve(undefined); unsubscribe(); await b.stop(); tellSpy.mockRestore(); resumeSpy.mockRestore(); check.ran.mockRestore(); }
});

describe('a tell to a paused task (S46)', () => {
  it('is kept and said to be queued, the task stays paused, and its resumed leg is handed it once', async () => {
    const seen: Seen = { inputs: [], interrupts: 0 };
    const { b, seen: events } = await observeMany([model('raw-openai', seen), model('raw-ollama', { inputs: [], interrupts: 0 })]);
    if (!b.runner) throw new Error('no runner');
    const first = b.runner.run('1', 'write a note', 'review');
    await untilEvent(b, (e) => e.type === 'worker.tool');
    b.tasks.pause('1');
    await first;
    const told = [b.tasks.tell('1', 'use pnpm'), b.tasks.tell('1', 'and keep it short')];
    const parked = taskState(b, '1');
    // What a runner started after a restart reads back from the store: the two words, until a leg has taken them.
    const repo = taskRows(b.store).find((r) => r.id === '1')?.repo ?? '';
    const afterRestart = keptTells(b.store, repo);
    const before = seen.inputs.length;
    await b.runner.resume('1');
    const afterLeg = keptTells(b.store, repo);
    await b.stop();

    expect([...afterRestart]).toEqual([['1', ['use pnpm', 'and keep it short']]]);
    expect([...afterLeg]).toEqual([]);
    expect(parked).toBe('paused');
    const resumed = seen.inputs[before] ?? '';
    expect(resumed).toContain('## from the user\n- use pnpm\n- and keep it short');
    expect([times(resumed, 'use pnpm'), times(resumed, 'keep it short')]).toEqual([1, 1]);
    expect(seen.inputs.slice(before + 1).some((input) => input.includes('use pnpm'))).toBe(false);
    expect(countOf(events, (e) => e.type === 'task.told')).toBe(2);
    expect(told.map((t) => (t.ok ? t.value : t.error))).toEqual([0, 1].map(() => 'task #1 is paused — your message is queued for its next leg; it stays paused until you /resume it'));
  });

  // 2026-10-28: steers to #2602 and #2761 were refused as "not running" while each waited for a slot.
  it('is kept for a task still queued, and its first leg is handed it once', async () => {
    const seen: Seen = { inputs: [], interrupts: 0 };
    const { b } = await observeMany([model('raw-openai', seen, true)]);
    if (!b.runner) throw new Error('no runner');
    b.store.ensureTask('1', 'write a note', 'review');
    const told = b.tasks.tell('1', 'use pnpm');
    await b.runner.run('1', 'write a note', 'review');
    await b.stop();

    expect(told).toEqual({ ok: true, value: 'task #1 has not started — your message goes with its first leg' });
    const first = seen.inputs[0] ?? '';
    expect(first).toContain('## from the user\n- use pnpm');
    expect(times(first, 'use pnpm')).toBe(1);
  });

  it('is still refused for a task that was never filed', async () => {
    const { b } = await observeMany([model('raw-openai', { inputs: [], interrupts: 0 })]);
    const told = b.tasks.tell('9', 'use pnpm');
    await b.stop();
    expect(told.ok ? '' : told.error).toContain('task #9 is not running');
  });
});

describe('a tell said while one worker hands the task to the next (S150)', () => {
  it('is queued, interrupts neither worker, and the worker taking over is handed every word once, in order', async () => {
    const from: Seen = { inputs: [], interrupts: 0 };
    const to: Seen = { inputs: [], interrupts: 0 };
    const { b } = await observeMany([model('raw-openai', from), model('raw-ollama', to, true)]);
    if (!b.runner) throw new Error('no runner');
    const told: string[] = [];
    b.bus.subscribe((e) => {
      if (e.type !== 'worker.rotated') return;
      for (const words of ['first', 'second']) { const t = b.tasks.tell('1', words); told.push(t.ok ? t.value : t.error); }
    });
    const running = b.runner.run('1', 'write a note', 'review');
    await untilEvent(b, (e) => e.type === 'worker.tool');
    const switched = b.runner.switch('1', { adapter: 'raw-ollama' });
    await running;
    await switched;
    await b.stop();

    // The switch's own interrupt is the first worker's only one; the worker taking over is cut by nothing.
    expect([from.interrupts, to.interrupts]).toEqual([1, 0]);
    const handed = to.inputs[0] ?? '';
    expect(handed).toContain('## from the user\n- first\n- second');
    expect([times(handed, '- first'), times(handed, '- second')]).toEqual([1, 1]);
    expect(to.inputs.slice(1).some((input) => input.includes('- first'))).toBe(false);
    expect(told).toEqual([0, 1].map(() => 'task #1 is between legs — your message is queued for its next leg'));
  });
});
