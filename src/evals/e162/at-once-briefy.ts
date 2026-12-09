// Each historical fixture attaches to one shared boot: the real fleet, account pressure and day budget are shared.
import { bootShared, attachRepo, type Booted, type BootOptions } from '../../harness/boot.js';
import { ownCheckLane, useCheckLane, weighChecksInto } from '../../harness/check-lane.js';
import { machineLoad, machineMemory } from '../../harness/pressure.js';
import { DEFAULT_TESTS } from '../../harness/tests-mode.js';
import { taskRows } from '../../memory/store.js';
import type { Stamped } from '../../core/events.js';
import { err, tryCatch, type Result } from '../../core/result.js';
import type { Report } from '../../workers/report.js';
import { runOne, unattended } from '../scripted.js';
import { endOf, stillReviewing } from './arm-briefy.js';
import { benchLogin, prepareBriefy, usageDuring } from './briefy-settings.js';
import { benchStore, briefySaid, lastMove, settled } from './door-chat.js';
import { usageSample, usageStatus } from './summary.js';
import { usageEvidence } from './usage-tokens.js';
import { correctionCount, storyDuring } from './what-happened.js';
import { taskTimings } from './task-timing.js';
import { runtimeDuring } from './runtime.js';
import { awaitingAnswer, experienceOf } from './at-once-observation.js';
import { batchWindow, type BatchEnd } from './at-once-window.js';
import type { Job, Outcome } from './arms.js';

const SECOND_MS = 1000;
const POLL_WINDOW_MS = 2000;
export type BatchRun = { readonly end: BatchEnd; readonly outcomes: readonly Outcome[]; readonly events: readonly Stamped[]; readonly limits: unknown; readonly knownTokens: number | null; readonly usageIssues: readonly string[]; readonly ledger?: ReturnType<typeof usageEvidence> };
type Attached = { readonly job: Job; readonly b: Booted; readonly settings: Awaited<ReturnType<typeof prepareBriefy>>; readonly story: ReturnType<typeof storyDuring>; taskId: string; readonly seen: Stamped[]; filedAt?: number; endedAt?: number; end?: ReturnType<typeof endOf>; settled?: boolean; result?: Result<Report, string> };
type Options = { readonly timeoutMs: number; readonly tokenLimit: number | null; readonly boot?: Partial<BootOptions>; readonly prepare?: typeof prepareBriefy };

const attachAll = async (shared: Parameters<typeof attachRepo>[0], jobs: readonly Job[], options: BootOptions, prepare: typeof prepareBriefy): Promise<Attached[]> => {
  const attached: Attached[] = [];
  try {
    for (const job of jobs) {
      const got = await attachRepo(shared, { ...options, cwd: job.repo });
      if (!got.ok) throw new Error(got.error);
      const b = got.value;
      // Keep the attachment in the cleanup list even if setup refuses a model or full-auto.
      try {
        await unattended(b); await b.tasks.setReviewMode('on');
        const settings = await prepare(b);
        attached.push({ b, job, settings, story: storyDuring(b.store), taskId: '', seen: [] });
      } catch (error) { await b.stop(); throw error; }
    }
    return attached;
  } catch (error) { await Promise.allSettled(attached.map(({ b }) => b.stop())); throw error; }
};

const fileAll = (attached: readonly Attached[]): void => {
  for (const item of attached) {
    const filed = item.b.store.addTask(item.job.line, 'implement');
    if (!filed.ok) throw filed.error;
    item.taskId = filed.value; item.filedAt = Date.now();
    item.b.bus.emit({ type: 'task.created', taskId: item.taskId, brief: item.job.line, compiled: null });
  }
};
const runAttached = async (item: Attached, until: number, signal: AbortSignal): Promise<void> => {
  item.result = await runOne(item.b, item.taskId, item.job.line).catch((error: unknown) => err(String(error)));
  const busy = () => !signal.aborted && (stillReviewing(item.b, item.taskId) || awaitingAnswer(item.seen) || taskRows(item.b.store).some((r) => r.state === 'paused'));
  while (!signal.aborted && Date.now() < until) {
    item.settled = await settled(item.b, item.seen, Math.min(until, Date.now() + POLL_WINDOW_MS), busy);
    if (item.settled) break;
  }
  if (signal.aborted) return;
  item.endedAt = lastMove(item.seen, item.filedAt ?? 0); item.end = endOf(item.b, item.taskId);
};

const finalState = (item: Attached, state: string): 'timed-out' | 'failed' | 'settled' => item.settled !== true ? 'timed-out' : state === 'failed' ? 'failed' : 'settled';
const experienceFor = (item: Attached, events: readonly Stamped[], window: BatchEnd) => {
  const end = item.end ?? endOf(item.b, item.taskId), unfinished = item.settled !== true;
  const filedAt = item.filedAt ?? window.filedAt;
  const endedAt = unfinished ? window.endedAt : Math.min(window.endedAt, item.endedAt ?? window.endedAt);
  const state = finalState(item, end.state);
  const experience = experienceOf(events, { filedAt, endedAt, state });
  if (unfinished && (experience.waits.some((w) => w.open) || experience.needs.length > 0)) experience.state = 'waiting';
  return { experience, end, unfinished };
};
const resultError = (item: Attached, reason: string): string => {
  if (item.result === undefined) return `batch ${reason}; work remains unfinished`;
  return item.result.ok ? '' : item.result.error;
};
const readOutcome = (item: Attached, seen: readonly Stamped[], usage: ReturnType<typeof usageDuring>, window: BatchEnd): Outcome => {
  const { b, taskId } = item, events = seen.filter((e) => e.repo === b.folder);
  const ids = new Set(taskRows(b.store).map((r) => r.id));
  const rows = usage.rows.filter((r) => r.taskId !== null && ids.has(r.taskId)), story = item.story();
  const { experience, end, unfinished } = experienceFor(item, events, window);
  const issues = [...usage.issues, ...(rows.length === 0 ? ['no task usage observation'] : []), ...(unfinished ? ['work unfinished; in-flight usage may be missing'] : [])];
  const { filedAt, endedAt } = experience;
  // Where its work is now, never where it was when it settled: a task that settled early lands minutes later, and
  // landing takes its branch away. On 2026-11-22 three merged tasks of eight had no branch left to grade.
  return { done: item.result?.ok === true, branch: endOf(b, taskId).branch, seconds: Math.max(0, endedAt - filedAt) / SECOND_MS,
    ...usageSample(rows, taskId, events), ...usageEvidence(rows, events, correctionCount(story)), ...usageStatus(rows, issues),
    ...briefySaid(item.settings, 'runner', { rows, issues }), experience, touches: experience.needs.length,
    taskTimes: taskTimings(b.store, events, 'current', [taskId]), workerRuntimes: runtimeDuring(b.store, events, 'current'),
    error: resultError(item, window.reason), result: item.result ?? null,
    taskRows: { taskId, usage: issues.length === 0 ? rows : null, events: story, review: { doneAt: endedAt, seconds: 0, settled: !unfinished, ended: end.state, final: end.final, fixes: end.fixes } } };
};

/** What a stop or a close that failed said: the batch's results stand, and its usage is marked as possibly short. */
const unresolved = (ended: readonly PromiseSettledResult<unknown>[]): string[] => ended.flatMap((r) => (r.status === 'rejected' ? [`cleanup unresolved; later usage may be missing: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`] : []));

export const briefyTogether = async (jobs: readonly Job[], o: Options): Promise<BatchRun> => {
  const first = jobs[0]; if (first === undefined) throw new Error('at-once needs at least one task');
  const options: BootOptions = { cwd: first.repo, db: benchStore(), workers: 'cold', preferred: null, tests: DEFAULT_TESTS, ...benchLogin(), load: machineLoad, memory: machineMemory, ...o.boot };
  const started = await bootShared(options); if (!started.ok) throw new Error(started.error);
  const shared = started.value, events: Stamped[] = [], controller = new AbortController();
  // Its checks wait in the machine's one line and book their memory, as `daemon.ts` (the product's) puts its own. With
  // no line every task's typecheck and tests ran at once: on 2026-11-22 six of them took a 10-core, 16 GB machine to a
  // load of 998 and a 12 s typecheck past its 5-minute cap.
  ownCheckLane(shared);
  let attached: readonly Attached[] = [];
  // A worker whose processes outlive the stop is said beside the results, never in place of them: that batch's
  // deadline stop threw `Native leg cleanup remains unresolved`, and 30 minutes of eight tasks left no result file.
  const cleanup: string[] = [];
  const off = shared.bus.subscribe((e) => { events.push(e); attached.find((item) => item.b.folder === e.repo)?.seen.push(e); });
  const measured = await tryCatch(async (): Promise<BatchRun> => {
    attached = await attachAll(shared, jobs, options, o.prepare ?? prepareBriefy);
    events.length = 0;
    const usage = usageDuring(shared.store);
    const limits = { effective: shared.limits.view(first.repo), configured: shared.config().limits, scale: shared.config().scale };
    let running: readonly Promise<void>[] = [];
    const stop = async () => { controller.abort(); for (const item of attached) item.end ??= endOf(item.b, item.taskId); cleanup.push(...unresolved(await Promise.allSettled(attached.map(({ b }) => b.stop())))); await Promise.allSettled(running); };
    const end = await batchWindow(() => {
      fileAll(attached);
      const until = Date.now() + o.timeoutMs;
      running = attached.map((item) => runAttached(item, until, controller.signal));
      return running;
    }, { timeoutMs: o.timeoutMs, stop, over: () => o.tokenLimit !== null && usageSample(usage.rows, null).tokens >= o.tokenLimit });
    usage.restore();
    const outcomes = attached.map((item) => readOutcome(item, events.filter((e) => e.at <= end.endedAt), usage, end));
    const measuredEnd = { ...end, filedAt: Math.min(...attached.map((item) => item.filedAt ?? end.filedAt)),
      endedAt: end.reason === 'settled' ? Math.max(...outcomes.map((o) => o.experience?.endedAt ?? end.endedAt)) : end.endedAt };
    return { end: measuredEnd, outcomes, events: events.filter((e) => e.at <= measuredEnd.endedAt), limits, ledger: usageEvidence(usage.rows, events, null),
      knownTokens: usage.rows.length === 0 ? null : usageStatus(usage.rows, usage.issues).knownTokens, usageIssues: [...new Set([...usage.issues, ...outcomes.flatMap((out) => out.usageIssues ?? [])])] };
  });
  off(); useCheckLane(); weighChecksInto();
  cleanup.push(...unresolved(await Promise.allSettled(attached.map(({ b }) => b.stop()))), ...unresolved(await Promise.allSettled([shared.close()])));
  if (!measured.ok) throw measured.error;
  return { ...measured.value, usageIssues: [...new Set([...measured.value.usageIssues, ...cleanup])] };
};
