// The task loop (§3 task path, R15): brief → warm worker → legs → checkpoint → handoff → fresh session; never
// compaction. A report passes the verifier before the developer sees it (E9); a watcher can rotate or kill a
// task (E13); WIP is limited; a task resumes from its last checkpoint by id (E11).
import { cleanupHeld, cleanupHold, WorkerCleanupError } from '../workers/cleanup.js'; import { asMode, type Mode } from '../core/intent.js'; import { NO_WORKER, type AssignTask, type Placement } from './assign.js';
import { err, ok, toError, tryCatch, type Result } from '../core/result.js'; import { BY_A_RESTART, OWN_FAULT, STARTUP_SPENT, STOPPED_BY_BRIEFY, stopWords, taskWord } from '../core/words.js';
import { taskIn, type TaskRow } from '../memory/store.js';
import type { AdapterId, WorkerScreen } from '../workers/adapter.js'; import { attachControls, keptScreens, screenOfLease } from './screen.js'; import { handoff } from '../workers/handoff.js';
import { WARM_PREFIX, WARMING, type Leased } from '../workers/pool.js'; import { untestedOn, type Untested } from '../workers/route-versions.js'; import { BY_YOU, type TaskControls } from '../tools/types.js';
import { emptyCheckpoint, type Checkpoint, type Report } from '../workers/report.js'; import { splitSpec } from './spec.js';
import { createRouteRefusals, noStart, refusedLogin, workerRoute } from './login-refused.js';
import { taskChecks, taskDiffBase } from './checks.js'; import { keptBase } from './diff-base.js';
import { leasedCredit } from './credit.js'; import { advisedStart } from './start-notes.js'; import { createProving } from './route-proof.js';
import { identify, type Identity } from './identity.js'; import { keepStart } from './goal-waits.js';
import { watchProgress, type ProgressWatch } from './progress.js';
import { announce, board, briefFor, ceilingOf, charged, cutShort, failureOf, fromCheckout, knownWindow, leg, oneRun, pausedOf, pausedOutcome, pauseIdle, reportLeg, requestLine, settled, waiting, type Leg, type Paused, type Progress, type TaskRunnerOptions } from './legs.js'; import { rowSaved } from './row-news.js'; import { sayLanding } from './lands-on.js';
import { reviewCheckFollowup } from './review-check-followup.js';
import { browseOnTask } from './browsers.js';
import { allowanceUnavailable, legForMode, refusedWorkerAdmission, taskWatch } from './spend.js';
import { handBack, requeueLight } from './relight.js';
import { STARTUP_HOLD, startupFailure } from './silence.js'; import { loadedRefusals, clearRefusal, creationRefusal, owedCorrection, prepareRetryAdmission, startupCorrection, finishRetryAttempt, endedStartup } from './retry-limits.js';
import { createGate } from './gate.js'; import { quotaWaiting, retryQuota } from './quota.js';
import { createParking, nearCapEnd, SHELVED, type Checkpointed } from './parking.js';
import { afterRefusal, goalRedCarry, onto, type Next as Judged, type Refusals } from './recourse.js';
import { verifyWorktree } from './verify.js'; import { verifiedRows, rulesOf } from './verified-check.js'; import { withCheckWaiting } from './check-lane.js'; import { watchGate } from './gate-run.js';
import { readied } from './dispute.js'; import { inputBasis, rebriefed, preparedProgress, projectionAfterMetadata, projectionLine, needsFreshInput, type RequestBasis } from './task-completion.js'; import { createCompletions } from './completion-run.js';
import { testedFirst, type Tested } from './tester.js';
import { queuedTells, tellPaused, tellRunning } from './tell-card.js';
import { earlyStep, fromTheUser, taken, type Step } from './early-ask.js';
import { rideOut } from './offline.js';
import { diedBuilding, keptOn } from './salvage.js';
import type { Alert } from './watch.js';
import { createSwitcher, type SwitchOn, type Wanted } from './task-switch.js';
import { createRotation, sentBack } from './rotation.js';
import { createLeaving, recheckTask } from './update-leave.js';
import { createHolds, endedByUs, stopLimit, type Sent } from './pause-hold.js';
import { createBeside } from './spec-beside.js'; import { gaveBack, startedOrBack, timedMap, workersHeld, type HeldHere } from './held-work.js';
import { createGiveBacks } from './reclaim.js'; import { taskCapacity } from './capacity.js'; import { switchedLease } from './task-routing.js';
import { answerInput, headForAnswer, preparedAnswer } from './worker-answer.js'; import type { Rank } from '../core/semaphore.js'; import { againstOf, claimed, freshOf, handedTo, heldRun, leftKept, orFresh, reopened, reopenInput, resumeControls, sessionLease, sessionPlacements, sessionReply, startSaid, heldStart, type Kept, type Reopen } from './reopen.js';
import { endedForStop, failedTaskStop, finishTaskStop, requestTaskStop, taskRunStopped, taskStopReason, taskStopRevision } from './task-stop.js'; import { ownedTaskRun, bindTaskOwner } from './work-owner.js'; import { withoutCancellation } from '../core/abort.js';

export type { TaskRunnerOptions } from './legs.js';

/** `from`: the branch this task's work starts on — its goal's branch when it waited for another task (A2). */
type RunOptions = Reopen & { readonly taskAt?: number; readonly stopRevision?: number; /** The held row before this resume starts, for its existing probe and handoff. */ readonly recovery?: TaskRow; /** One read-only report; its caller owns validation and retries, without compiling or running checks. */ readonly answer?: true; /** The goal picker's model and reason, retained beside the actual assignment on its start event. */ readonly assignmentReason?: string; readonly checkpoint?: Checkpoint | null; readonly from?: string; /** A slot wait carried across a restart retains the owner's /first — and, given only there, is a wait the queue's bound never refuses. */ readonly rank?: Rank; /** The identity that wrote what this task reads: a review never runs on the model it reviews (A3, A11). */ readonly against?: string; /** What the next worker is told beside the same spec — P16's re-placement hands over the checks that refused the light worker's report. It rides the handoff segment, so the brief keeps one grammar. */ readonly carry?: string };

/** tell: your words reach the session at its next leg (a session mid-leg checkpoints first) · pause: stop after the
 *  next checkpoint, resumable by id · kill: stop now, the worktree stays for /diff and /merge. */
export type TaskRunner = Pick<TaskControls, 'tell' | 'pause' | 'kill' | 'first' | 'hold' | 'attach' | 'detach'> & Required<Pick<TaskControls, 'leaveForUpdate'>> & Pick<ReturnType<typeof createLeaving>, 'stop'> & {
  readonly run: (taskId: string, line: string, mode: Mode, options?: RunOptions) => Promise<Result<Report, string>>;
  /** Move a running task to another model (`task-switch.ts`): live on its session where it can, else at its checkpoint. */
  readonly switch: (taskId: string, to: SwitchOn) => Promise<Result<string, string>>;
  /** Continue a task that is not running from its last checkpoint on the board — `carry`, told to it beside that. */
  readonly resume: (taskId: string, carry?: string, rank?: Rank, permittedStopRevision?: number) => Promise<Result<Report, string>>;
  /** Whether that task could be resumed at all, answered before anything starts: a caller that cannot wait for
   *  the run still has to tell the truth about it (§13, `/resume`'s false success). */
  readonly resumable: (taskId: string) => Result<TaskRow, string>;
  /** Owns this run from its slot queue through its final leg, before any worker is visible. `reopens`: why a finished
   *  task's saved session cannot take a review's findings, or null (`reopen.ts`); `giveBack`: its checkout, once the review has spoken. */
  readonly running: (taskId: string) => boolean; /** What a stop would cut (`held-work.ts`). */ readonly holding: () => readonly HeldHere[]; readonly restoreHolds: () => void; readonly reopens: (taskId: string) => string | null; readonly giveBack: (taskId: string) => Promise<void>;
  /** Completion after ownership clears; without an id, drain all runs and any pending shutdown. */
  readonly whenIdle: (taskId?: string) => Promise<void>;
  readonly screen: (taskId: string) => Result<WorkerScreen, string>; // the worker's real terminal (M17 17.2), kept after it finishes (17.3)
};

type Attempt = { readonly kept?: string | null | undefined; readonly outcome: Result<Report, string>; readonly touched: boolean; readonly refused?: true };
/** A task's progress watch before the build has started (P10): nothing is measured while the tester writes. */
const NOT_YET: ProgressWatch = { stop: () => undefined, history: () => [] };
type Next = { readonly p: Progress; readonly input: string }; type Stepped = { readonly outcome: Result<Report, string> } | { readonly next: Next };
const stepOf = (r: Result<Next, string>): Stepped => (r.ok ? { next: r.value } : { outcome: r });


export const createTaskRunner = (options: TaskRunnerOptions): TaskRunner => {
  // Tasks an update leaves at its deadline say nothing more (scale step 4, `update-leave.ts`).
  const leaving = createLeaving(options); const o: TaskRunnerOptions = { ...options, ...leaving.guard, recover: (p, input, turn) => recovered(p, input, turn), spendAllowed: (p, dispatch) => { const held = gate.reserveToday({ taskId: p.taskId, mode: p.mode }, p.lease.worker.id, dispatch); return held === '' ? '' : pausedOutcome(held); }, spendSettled: (p, dispatch) => { gate.settleSpend(p.taskId, dispatch); }, unreachable: (p, reason) => { capacity.down(p, reason); } }; const rowOf = (taskId: string): TaskRow | undefined => taskIn(o.store, taskId);
  const switches = new Map<string, Wanted>(); const screens = keptScreens(); const active = timedMap<Leased>(); const told = new Map<string, string[]>(); const completions = createCompletions(o, () => !halted, told, (p) => o.pool.park(p.lease));
  /** Words told to a paused task, kept for the first leg its resume runs (S46). */
  const kept = new Map<string, string[]>();
  const pauses = new Map<string, string>(); const checkpointing = new Set<string>();
  // Set by the daemon's stop: a run that was compiling or queued then never starts after it, where the store is shut
  // (CI 2026-11-07: a hand-on's remainder read its row after the test closed the store, an unhandled rejection).
  const userKills = new Map<string, string>(); let halted = false;
  // The spec written beside a worker that started on its sized line (S205): told as Briefy's own message, and one the
  // developer's answer refused pauses the worker as `/pause` does — queued for its first leg where none has it yet.
  const beside = createBeside({ told, killed: (id) => userKills.has(id), tell: (id, text) => void tellRunning({ asker: o.asker, bus: o.bus, told, interrupt, steer, between: (i) => holds.isCut(i) || waits(i) }, id, text, 'briefy'), stop: (id, why) => { if (!askWorker(id, 'pauses: its spec was refused', () => pauses.set(id, why)).ok) pauses.set(id, why); } });
  /** Tasks between taking a slot and having a worker: a kill here is answered as "asked to stop", and honoured. */
  const starting = new Set<string>();
  /** Tasks with a run under way, from its ask to its end (`legs.ts oneRun`): `active` holds one only once a worker has it.
   *  A run that ended gives its checkout back once it is no longer going (`reclaim.ts createGiveBacks`). On one line: R6. */
  const going = new Map<string, ReturnType<TaskRunner['run']>>(); const back = createGiveBacks({ store: o.store, repo: o.repo, pool: o.pool, going: (taskId) => going.has(taskId), failed: (taskId, e) => o.bus.emit({ type: 'task.alert', taskId, kind: 'reclaim', detail: 'its checkout could not be given back', why: String(e) }) }); const refusals = createRouteRefusals({ ...o, idle: (id) => going.get(id), killed: (id) => halted || userKills.has(id), current: (taskId, mode) => { const against = o.assign.filed?.(taskId)?.against; return o.assign.rank({ taskId, mode, spec: rowOf(taskId)?.brief ?? '', ...(against === undefined ? {} : { against }) })[0]; }, resume: async (taskId, outcome) => { const row = rowOf(taskId); if (!halted && row?.state === 'paused' && row.summary === outcome) { const resumed = await resume(taskId); if (!resumed.ok) throw new Error(resumed.error); } } });
  /** What a resume, or a run, of a task already under way is told (row 41): running once a worker holds it, else starting. */
  const busy = (taskId: string): string => `task #${taskId} is already ${active.has(taskId) ? 'running' : 'starting'}`;
  /** Tasks whose tester is writing (P10): a message, a pause or a switch waits for the builder rather than cutting
   *  the tests short and then throwing the builder's first report away at a checkpoint nobody needed. A kill does not. */
  const testing = new Set<string>(); const flushAnswers = (taskId: string): void => o.answerer.flush?.(taskId);
  const notWhileTesting = (taskId: string): Result<string, string> | null => (testing.has(taskId) ? err(`task #${taskId}'s tester is writing the acceptance tests — say it again once the builder has started`) : null);

  // Whether a worker may start at all: the day's ceiling, a vendor's shut window, the slot itself, and what the
  // queue's rows say while none of the three has let this task through (P14, `gate.ts`).
  const gate = createGate({ ...o, resumeHeld: (taskId) => { void resume(taskId); } });
  // A worker that waited long enough on a person gave its process back; this is how its task comes back (P15).
  const parking = createParking(o, (taskId) => userKills.get(taskId));

  // What one rotation is — the checkpoint saved before the next worker exists, which the task holds at once (`rotation.ts`).
  const rotation = createRotation({ o, active });

  const withQuota = <T>(taskId: string, adapter: AdapterId, run: () => Promise<T>, error: (result: T) => string | null): Promise<T> => retryQuota(o.quota, adapter, { run: () => { if (quotaWaiting(rowOf(taskId)?.lastAction ?? '')) { const saved = board(o, taskId, { state: active.has(taskId) ? 'running' : 'queued', fromStates: ['queued', 'running'] }); if (!saved.ok) throw saved.error; waiting(o, taskId, 'quota wait ended — carrying on'); } return run(); }, error, wait: () => gate.waitOutQuota(taskId, [adapter], () => userKills.has(taskId)), stopped: () => userKills.has(taskId) });
  // Every harness turn passes here (`legs.ts leg`): the builder's, the tester's, a dispute's and a checkpoint ask
  // each wait out a usage cap on their own route, again on the session capacity left them, rather than failing the task.
  const recovered: NonNullable<TaskRunnerOptions['recover']> = (p, input, turn) => { let on = p; return withQuota(p.taskId, p.lease.adapter, async () => { const r = await capacity.run(on, input, queuedTells(told, turn)); on = r.p; return r; }, (r) => r.leg.error); };
  const roomy = (p: Progress, paused: Paused): boolean => paused.contextTokens === null || paused.contextTokens <= ceilingOf(paused.window, knownWindow(p.lease.worker.capability, p.lease.model)); const inputFor = (p: Progress): Promise<string> => p.lease.answer === true ? Promise.resolve(answerInput(o.store, p, told.get(p.taskId) ?? [])) : briefFor(o, p, () => told.get(p.taskId) ?? []);
  /** A worker that paused continues in place while its context is small — unless a switch is pending or it is not. */
  const proceed = async (p: Progress, paused: Paused, kills: ReadonlyMap<string, string>): Promise<Result<Next, string>> => {
    const wanted = switches.get(p.taskId) ?? (paused.fresh === true ? capacity.instead(p) : null);
    switches.delete(p.taskId);
    // A kill while they were awaited ends the task here, before a session is reopened or a new one spawned (`parking.answers`).
    const answers = await parking.answers(p, paused.cp.open_questions, kills);
    if (!answers.ok) return answers;
    const extra = `${cutShort(paused)}${answers.value}`;
    // Tells stay queued through the hand-over, a rotation's awaits included, and are handed to the leg that takes over
    // once the last of them is past, so none falls between two legs (S150) and none is in the brief as well.
    const handed = (r: Result<Next, string>): Result<Next, string> => (r.ok ? ok({ ...r.value, input: `${r.value.input}${fromTheUser(taken(told, p.taskId))}` }) : r);
    if (wanted === null && paused.fresh !== true && roomy(p, paused)) return handed(await parking.inPlace(p, paused.cp, `Continue.\n${handoff(paused.cp, p.prev).text}\n${extra}`));
    const rotated = await rotation.rotate(p, paused, wanted);
    if (!rotated.ok) return rotated;
    const input = `${await inputFor(rotated.value)}\n${extra}`;
    // A kill said once the next worker took the task — on `worker.rotated`, or while its brief was built — sends it nothing.
    const killed = parking.killed(p.taskId, kills);
    return killed === null ? handed(ok({ p: rotated.value, input })) : err(killed);
  };

  /** The runner has asked this worker to stop mid-leg: a switch, a message, a pause, or a context at its ceiling — a
   *  pause held on a card that never reached the worker (`unsent`) is not one, and the leg's own error is its own. */
  const asked = (taskId: string, h: Sent = { unsent: false }): boolean => switches.has(taskId) || told.has(taskId) || (pauses.has(taskId) && !h.unsent);
  /** The task waits on a person: a card of its run is up, or its worker gave its process back to wait (P15). */
  const waits = (taskId: string): boolean => { const lease = active.get(taskId); return o.asker.waitedOn(taskId).length > 0 || (lease !== undefined && o.pool.parked(lease) !== null); };
  // A held pause reaches the worker once the calls it waited on have run, and never while a card is up (S112). The
  // interrupt then takes the road every pause takes.
  const holds = createHolds({ bus: o.bus, waits, interrupt: (taskId, how) => active.get(taskId)?.worker.interrupt(how === 'soft' ? { soft: true } : undefined) });

  /** An alert interrupts the leg: mismatch, trajectory and a context at its ceiling all rotate on the same
   *  adapter; a kill ends the task. `switches` plus the interrupt is the whole of it — `forcedPause` then asks
   *  for the checkpoint in the session that still has room to write one, and `proceed` rotates on the path a
   *  `/switch` has always taken. */
  const onAlert = (p: Progress, kills: Map<string, string>) => (a: Alert) => {
    o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: a.kind, detail: a.detail });
    if (a.kind === 'kill') kills.set(p.taskId, a.detail);
    else if (!switches.has(p.taskId)) switches.set(p.taskId, { adapter: p.lease.adapter });
    holds.cut(p.taskId);
  };

  /** One attempt is over. It is only the task's outcome when the worker did something: an adapter that never got
   *  going hands the task to the next one, and announcing that as a failure would block the task's dependents on a
   *  verdict that is about to be replaced (R20 review). */
  const spent = (taskId: string): void => { pauses.delete(taskId); holds.end(taskId); told.delete(taskId); switches.delete(taskId); active.delete(taskId); };
  const finish = async (p: Progress, tried: Attempt, l: Loop): Promise<Attempt | Next> => {
    p.progress.stop(); let outcome = !tried.outcome.ok && cleanupHeld(tried.outcome.error) ? tried.outcome : await keptOn((tried.touched ? await refusals.check({ taskId: p.taskId, pick: workerRoute(p), mode: p.mode, last: tried.outcome, killed: userKills.has(p.taskId) }) : null) ?? tried.outcome, { kills: l.kills, byYou: userKills, cwd: p.lease.worktree.path, taskId: p.taskId, reported: tried.kept, died: diedBuilding(p, tried) });
    // Stopping the follow is also its last word: whatever the worker left, the branch is on it before anything
    // reads the result (1.40).
    await p.head.stop();
    // A stop you asked for is said whatever the leg did: one that landed before a resumed worker's first call left an
    // untouched leg, so nothing was announced and the row said `running` for good (phone live proof, 2026-10-01).
    // …and, short of the task's end, what its next worker needs to take this session up again (5a, `reopen.ts`), first.
    // A daemon stop can close the store during the head flush: a late report must not save or learn anything.
    if (!halted) { const next = await completions.finish(p, outcome, { touched: tried.touched, killed: userKills.has(p.taskId) }); if ('retry' in next) return { p: { ...p, progress: await progressFor(p.taskId, p.lease), head: headForAnswer(p.lease, p.lease.answer) }, input: next.retry }; outcome = next.outcome; }
    // Other routes retire before completion is published. Native success stages its row first, then retirement
    // releases the owner and publishes it. Park revokes old park notifications before its first await.
    if (halted || p.lease.worker.closesLeg === true) outcome = await completions.closeAfterPublication(p, outcome); finishRetryAttempt(o, p, l.refused, outcome);
    if (p.lease.worker.screen !== undefined) screens.keep(p.taskId, p.lease.worker.screen);
    // A pause is spent with the run it was asked of, however that run ended: one the worker never answered —
    // it fell over, or it reported instead — used to sit here and pause the *next* task to carry this id,
    // throwing away the report that task had just finished (2026-09-05).
    // A tell is spent with its run too: the owner's words no leg read are on the bus already, so the next run's brief
    // carries them above the task (S97, S98) — left queued, that brief left them out for a leg its worker may never reach.
    spent(p.taskId); return { outcome, touched: tried.touched };
  };

  /** The row's own reading of the declared check as the task runs (M11.4): started with the task, stopped with it. */
  const progressFor = async (taskId: string, lease: Leased): Promise<ProgressWatch> => {
    // Where git could not say which commit the checks are read at, the row says so and nothing is watched.
    const at = await taskChecks(lease, rowOf(taskId));
    if (!at.ok) board(o, taskId, { checks: at.error });
    // Only an implement task is checked (`verify.ts`): a reviewer edits nothing, and its watch ran the check on a tree already gated.
    const check = at.ok && asMode(rowOf(taskId)?.mode ?? 'implement') === 'implement' ? at.value.checks[0] : undefined;
    return watchProgress({
      taskId,
      cwd: lease.worktree.path, base: lease.worktree.base,
      // On a clean, committed tree the watch runs the verifier's own gate, as the verifier reads it (`gate-run.ts`).
      jail: lease.jail, busy: () => holds.busy(taskId), gate: watchGate({ lease, row: () => rowOf(taskId), rules: () => rulesOf(o) }),
      check: check ?? null,
      bus: o.bus,
      onRow: bindTaskOwner((line, excerpt) => { board(o, taskId, { checks: line, excerpt }); }, lease.ownerCheck),
      // A run going backwards is a note on the row, and nothing more: no message that cuts the worker's turn, no stop.
      // Every red the watch counts is on a tree the worker changed since the last run (`progress.ts once`), so a rename
      // half done across files reads as going backwards. Bench task h-56675221 (2026-11-16) was cut to be told the step
      // it had just announced, then stopped 9 s after it wrote that the tests came next; each of the 5 tasks this stopped
      // in the 30 days before needed a person to resume it, and all 5 then merged. A check red at the report is the
      // verifier's, sent back into the same session; time, usage and the correction limit do the stopping.
      onBackwards: bindTaskOwner((detail: string) => { o.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail }); }, lease.ownerCheck),
    });
  };

  const readReport = async (p: Progress, r: Leg, l: Loop): ReturnType<typeof readied> => readied(o, p, { said: settled(r), cwd: p.lease.worktree.path, base: await taskDiffBase(p.lease, rowOf(p.taskId)), checks: await taskChecks(p.lease, rowOf(p.taskId)), tested: rowOf(p.taskId)?.tested ?? '', hold: (lease) => active.set(p.taskId, lease), queued: () => told.get(p.taskId) ?? [] }, l.refused);

  /** A report is accepted only when the worktree verifies; a refused one is the judge's call (`recourse.ts`, fix 3):
   *  back with a note, accepted, the owner's card, or the task failing on the verifier's word. */
  const verify = async (p: Progress, r: Leg, l: Loop): Promise<Judged> => {
    const ready = await readReport(p, r, l); if (!('report' in ready)) return ready;
    const checking = board(o, p.taskId, { state: 'verifying', fromStates: ['running'] }); if (!checking.ok) return { outcome: err(checking.error.message) }; leaving.checking(p.taskId, ready.report, p.request ?? '');
    const ruled = rulesOf(o); const at = await completions.before(p); if (!at.ok) { leaving.checked(p.taskId); return completions.refused(p, at.error); } let swapped = false; const watchedAgain = async (n: Judged): Promise<Judged> => (swapped && 'retry' in n ? { ...n, p: { ...(n.p ?? p), progress: await progressFor(p.taskId, p.lease) } } : n);
    // The gate on screen (fix 5): the row says which checks are running while they run. Only implement mode runs any. The
    // watch stops before its checkout's packages are swapped (`verify.ts ownInstall`): its run would read the swap as red.
    o.bus.emit({ type: 'task.verifying', taskId: p.taskId, checks: p.mode === 'implement' ? [...ready.checks.checks, ...ruled].map((c) => c.name) : [] });
    const v = await withCheckWaiting((line) => { waiting(o, p.taskId, line); }, () => verifyWorktree({ cwd: p.lease.worktree.path, repo: p.lease.worktree.repo, base: ready.base, mode: p.mode, report: ready.report, jail: p.lease.jail, brief: requestLine(p), briefId: p.briefId, ruleChecks: ruled, checksRef: ready.checks.ref, tested: rowOf(p.taskId)?.tested ?? '', ownInstall: { before: () => { swapped = true; p.progress.stop(); } }, ...(o.browse === undefined ? {} : { browse: browseOnTask(o, p, { alert: onAlert(p, l.kills), held: (next) => { p = next; active.set(p.taskId, p.lease); }, stopped: (next, alert) => killed(next, alert, l.kills) }) }) }));
    leaving.checked(p.taskId); o.bus.emit({ type: 'task.verified', taskId: p.taskId, passed: v.passed, ungated: v.ungated === true, ...verifiedRows(v) });
    if (v.passed) { clearRefusal(o, p, l.refused); return watchedAgain(await completions.checked(p, { at: at.value, v }, { outcome: ok(ready.report) })); }
    const retrying = board(o, p.taskId, { state: 'running', fromStates: ['verifying'] }); if (!retrying.ok) return { outcome: err(retrying.error.message) };
    const next = await afterRefusal({ ...o, start: (id, line, mode, opts) => void run(id, line, mode, opts ?? {}) }, p, { v, report: ready.report }, l.refused); return watchedAgain(await completions.checked(p, { at: at.value, v }, next));
  };

  /** What this leg is judged to have failed at — nothing when the runner interrupted it. That error is ours,
   *  not the worker's, and counting it would kill a task for rotating: three handovers wear one signature. */
  /** The runner asked this leg to stop, its session went silent past the limit, or it reached the worker CLI's turn
   *  cap (`error_max_turns`): either way the leg's error is not the worker's failure. A silent session is never asked
   *  for a checkpoint — it cannot answer — and goes on from its checkout (`stopped`, 2026-10-28: #2585, #2624 and #2572
   *  failed waiting on a stalled vendor for one); the others write one on their own session (2026-10-27: #2188, #2192). */
  const toCheckpoint = (p: Progress, r: Leg, h: Sent): boolean => (asked(p.taskId, h) && !(beside.reasks(p.taskId, r) && !switches.has(p.taskId) && !pauses.has(p.taskId))) || r.timedOut === true || r.error?.startsWith('error_max_turns') === true;
  const failedAfter = (p: Progress, r: Leg, h: Sent, cap: Alert | null): Alert | null => cap ?? p.watch.failure(toCheckpoint(p, r, h) && r.error !== null ? null : failureOf(r, p.prev));

  /** What this leg left: the checkpoint the worker wrote, or — any of the asks above, mid-leg — the one the runner asks
   *  for after interrupting it. The interrupted leg's own error is **ours** — a vendor ends an interrupted turn as an
   *  error by design (`error_during_execution`, 2026-09-08) — so it is no reason not to ask, and the leg that
   *  answers the ask is the one whose outcome stands, on the session that answered it (`parking.checkpoint`). */
  // The preceding turn was cut; the checkpoint ask still uses the task's normal capacity recovery.
  const stopped = async (p: Progress, r: Leg, kills: ReadonlyMap<string, string>, h: Sent): Promise<Checkpointed> => { if (r.timedOut === true) return fromCheckout(p, r); if (pausedOf(r) !== null || !toCheckpoint(p, r, h)) return { p, paused: pausedOf(r), leg: r }; checkpointing.add(p.taskId); try { return await parking.checkpoint(p, kills, (lease) => active.set(p.taskId, lease)); } finally { checkpointing.delete(p.taskId); } };

  const killed = (p: Progress, byWatch: Alert | null, kills: Map<string, string>): string | null => {
    // Recorded where a kill raised mid-leg is, so the task ends on the one path that keeps its work (`attempt`, S110).
    if (byWatch) { o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'kill', detail: byWatch.detail, ...(byWatch.why === undefined ? {} : { why: byWatch.why }) }); kills.set(p.taskId, kills.get(p.taskId) ?? byWatch.detail); }
    return kills.get(p.taskId) ?? null;
  };

  type StartOptions = RunOptions & { readonly projection?: RequestBasis }; type Start = { readonly taskId: string; readonly line: string; readonly mode: Mode; readonly pick: Placement; readonly options: StartOptions; readonly wanted: AssignTask }; type Beginning = { readonly base: string; readonly handed: string; readonly projection?: RequestBasis | undefined; /** A CLI outside its route's tested versions (`route-versions.ts`): said on the start line, or held where nobody is asked. */ readonly untested: Untested; /** Why this worker took the task, read before the start is on its row: after that the row says only that it resumed. */ readonly why: string };
  const runningPatch = (s: Start, lease: Leased, id: Identity, base: string) => ({ state: 'running', fromStates: ['queued', 'running'], workerId: lease.worker.id, adapter: lease.adapter, worktree: lease.worktree.path, branch: lease.worktree.branch, base, rulesHash: id.rulesHash, cardHash: id.cardHash, dismissedAt: 0, reopen: reopened(s.options, lease) ? JSON.stringify(s.options.reopen) : '', model: lease.model ?? '' });
  type Loop = { readonly kills: Map<string, string>; readonly refused: Refusals; touched: boolean };

  const freshBranch = (row: TaskRow | undefined): boolean => (row?.branch ?? '') === '';
  const warming = (s: Start): void => { if (o.pool.spares(s.pick.adapter) === 0) waiting(o, s.taskId, WARMING); }; const proving = createProving({ pool: o.pool, store: o.store, bus: o.bus, waiting: (taskId, line) => { waiting(o, taskId, line); } });
  const startedOn = (s: Start, lease: Leased, id: Identity, { base, untested, why }: Pick<Beginning, 'base' | 'untested' | 'why'>): void => {
    o.bus.emit({ type: 'task.started', taskId: s.taskId, workerId: lease.worker.id, adapter: lease.adapter, cwd: lease.worktree.path, rulesHash: id.rulesHash, cardHash: id.cardHash, reason: [why, s.options.assignmentReason].filter((part) => part !== undefined && part !== '').join(' · ') + `${lease.warm ? ` · ${WARM_PREFIX}` : ''}${startSaid(s.options, lease)}${untested.said}`, light: s.pick.light ?? false, model: lease.model, base });
  };

  const begin = (s: Start, lease: Leased, id: Identity, { base, handed, projection, untested, why }: Beginning): Result<Progress, string> => {
    const stopped = taskStopReason(options.store, s.taskId, s.options.stopRevision); if (stopped !== '') return err(stopped); if (untested.held !== '') return err(heldStart(o, s.taskId, untested.held)); const watch = taskWatch(o, s.taskId); if (!watch.ok) return err(heldStart(o, s.taskId, allowanceUnavailable(watch.error))); const saved = projectionAfterMetadata(o.store, s.taskId, { source: projection, update: () => { const stopped = taskStopReason(o.store, s.taskId, s.options.stopRevision); if (stopped !== '') throw new Error(stopped); const written = o.store.updateTask(s.taskId, runningPatch(s, lease, id, base)); if (!written.ok) throw written.error; } }); if (!rowSaved(o.bus, s.taskId, saved)) return err(saved.error.message); const prepared = saved.value.current; void sayLanding(o, s.taskId, { path: lease.worktree.path, branch: lease.worktree.branch });
    const cp = s.options.checkpoint ?? null;
    // The checkpoint's handoff, and whatever a re-placement carries over (P16), in the one segment the brief has
    // for "what the worker before you left" — never a second grammar for the same thing. The carry goes first: the
    // segment's lines rank by position (`handoff.ts`), and below a long checkpoint it was cut (1345, 2026-10-22).
    // The branch follows the worker's commits while it works, so the owner's own `git log feat/…` in their own
    // terminal is current (1.40, `head.ts`). Correctness does not rest on it: `/diff` advances before it reads,
    // and a checkout is never reclaimed before its branch has been. This is what makes the branch *live*.
    const p: Progress = switcher.held({ taskId: s.taskId, stopRevision: taskStopRevision(s.options), lease, line: projectionLine(saved.value, s.line), prepared, preparedLease: lease, mode: s.mode, handoffText: [s.options.carry ?? '', handed].filter((t) => t !== '').join('\n'), prev: cp, rotations: 0, watch: watch.value, progress: NOT_YET, head: headForAnswer(lease, s.options.answer), briefId: id.brief, role: legForMode(s.mode) });
    active.set(s.taskId, lease);
    // `warm prefix` says this repo sent a brief inside the cache window, so the bytes in front of this ask were
    // already paid for (M17 E6). It rides the reason rather than a new field: nothing about the event's shape
    // changes, and the one line a developer reads about why this worker took this task now says it.

    // The fork point is recorded once, when the branch is made: a resume must not re-attribute a goal branch's
    // commits to this task (R20 review). `base` is it, where it is this repo's (`diff-base.ts keptBase`), else the lease's.
    // The model this spawned on is the assignment a resume and a review read. Only an unnamed assignment learns
    // its model from usage; an older call must never undo a live switch. Clear an earlier session's model when
    // this worker names none, so a tester's model cannot stand in for the builder's.
    // …and back in the crew, if the owner had removed its row (row 20): a worker is on it again, and the tree
    // reads the same off `task.started` — the row and the event say one thing (R29).
    startedOn(s, lease, id, { base, untested, why });
    if (s.pick.model !== null && lease.model !== s.pick.model) waiting(o, s.taskId, `${s.pick.model} at capacity: on ${lease.model ?? ''}`);
    return ok(p);
  };

  /** A park that interrupted the leg on purpose, or the network that ended it: the worker's own outcome waits (`offline.ts`). */
  // …and before both, an ask that met a leg with no call in it (`early-ask.ts`): nothing to checkpoint, no vendor failed.
  const settle = async (p: Progress, r: Leg, l: Loop): Promise<Step<Progress> | Awaited<ReturnType<typeof parking.afterLeg>> | Awaited<ReturnType<typeof rideOut<Progress>>>> => earlyStep(r, p, { pauses, told }, () => pausedHere(p, l, null, null)) ?? (await parking.afterLeg(p, l.kills)) ?? (await rideOut(o, p, { error: r.error, killed: () => userKills.get(p.taskId) })) ?? startupFailure(r.error, l);
  /** A pause lands with a checkpoint on the row: the leg's, else the last one, else one naming the goal and the error
   *  the checkpoint ask ended in (S112). The worker was there, so it is never "this adapter never got going". */
  const pausedHere = (p: Progress, l: Loop, paused: Paused | null, error: string | null): { readonly outcome: Result<Report, string> } => { l.touched = true; board(o, p.taskId, { checkpoint: JSON.stringify(paused?.cp ?? p.prev ?? emptyCheckpoint({ goal: splitSpec(p.line).line, remaining: [splitSpec(p.line).line], hypothesis: `paused before it wrote a checkpoint${error === null ? '' : ` (its checkpoint ask ended: ${error})`}; its work is in the worktree and on its branch` })) }); return { outcome: err(pausedOutcome(pauses.get(p.taskId) ?? BY_YOU)) }; };
  /** Whether a pending pause lands on what the leg left: a checkpoint, or — once the pause reached the worker — a leg
   *  short of a report and a kill that ended on no error or on ours: the checkpoint ask a vendor ends at once ends in
   *  `error_during_execution`. Any other error of that ask is the worker's, and the task fails with it said —
   *  never a clean pause on the last checkpoint that hides it (#297's re-check). A pause held on a card that never
   *  reached the worker (`unsent`) lands only on a checkpoint: a leg that failed on its own fails (#291's review). */
  const lands = (taskId: string, left: Checkpointed, kills: ReadonlyMap<string, string>, h: Sent): boolean => pauses.has(taskId) && (left.paused !== null || (!h.unsent && left.leg.output?.kind !== 'report' && endedByUs(left.leg.error) && !userKills.has(taskId) && !kills.has(taskId)));
  /** After a leg: killed, paused (continue or rotate), or reported (verify, maybe send back). */
  const afterStopped = async (p: Progress, r: Leg, l: Loop, at: { readonly nearCap: string }): Promise<Stepped> => {
    const refused = refusedWorkerAdmission(r, userKills.get(p.taskId));
    if (refused !== null) return { outcome: refused };
    // Before anything reads the leg's error: a park interrupted it on purpose, and the leg that counts is the resumed one.
    const back = await settle(p, r, l);
    // Past a park, the leg is over: a pause from here is the checkpoint asked for below, never an interrupt of that ask.
    if (back !== null) return back;
    const sent = holds.over(p.taskId); const cap = charged(p, r); const closing = nearCapEnd(o, p, r, { input: at.nearCap, cap }); if (closing !== null) { l.kills.set(p.taskId, closing); return { outcome: err(closing) }; } const kill = killed(p, failedAfter(p, r, sent, cap), l.kills);
    if (kill !== null) return { outcome: err(`killed: ${kill}`) };
    // Every leg lands its lifecycle before a spec correction can ask for another.
    const left = await stopped(beside.on(p), r, l.kills, sent);
    // The checkpoint ask's own turns are this leg's spend (`parking.checkpoint`).
    if (left.over !== undefined || left.leg.error === SHELVED) return { outcome: err(left.over === undefined ? SHELVED : `killed: ${killed(p, left.over, l.kills) ?? left.over.detail}`) };
    return lands(p.taskId, left, l.kills, sent) ? pausedHere(left.p, l, left.paused, left.leg.error) : onward(left, l); };
  const afterLeg = async (p: Progress, r: Leg, l: Loop, at: { readonly nearCap: string }): Promise<Stepped> => { const cleanup = await holds.stopped(p.taskId, r.cleanup); if (cleanup === null) return afterStopped(p, r, l, at); l.touched = true; return { outcome: cleanup }; };

  /** Keep the checkpoint/rotation path, carrying its spec answer into the session that continues. */
  const checkpointReply = async (p: Progress, paused: Paused, l: Loop, reply: Stepped | null): Promise<Stepped> => {
    if (reply !== null && 'outcome' in reply) return reply;
    const next = await proceed(beside.on(p), paused, l.kills);
    return stepOf(next.ok && reply !== null ? ok({ ...next.value, input: `${next.value.input}\n${reply.next.input}` }) : next);
  };
  /** What follows a leg that did not end the task: a checkpoint carries on (`proceed`), and so does a report sent back
   *  while a ceiling or a switch was pending — sent to the same session, it grew on past every alert, so the next
   *  worker takes it over, told the report and the note it went back with (g22, `rotation.ts sentBack`). A move that
   *  fails stops the watch the send-back started after a swap (`verify watchedAgain`): finish stops only `was`'s. */
  const sentOn = async (back: Next, was: Progress, paused: Paused, l: Loop): Promise<Stepped> => { const moved = await proceed(back.p, paused, l.kills); if (!moved.ok && back.p.progress !== was.progress) back.p.progress.stop(); return stepOf(moved); };
  const onward = async ({ p, paused, leg }: Checkpointed, l: Loop): Promise<Stepped> => {
    // A report that came before its spec reached the worker goes on to its checks (`spec-beside.ts owed`).
    const reply = p.lease.answer === true ? null : await beside.owed(p, leg);
    if (paused !== null) return checkpointReply(p, paused, l, reply);
    if (reply !== null) return reply;
    p = rebriefed(o.store, beside.on(p), { kept: beside.kept(p.taskId) });
    const check = await reviewCheckFollowup(o, p, leg, l.refused);
    if (check !== null) return check;
    const v = p.lease.answer === true ? await completions.answer(p, leg) : await verify(p, leg, l);
    if ('outcome' in v) return v;
    const back = onto(p, v); return switches.has(back.p.taskId) ? sentOn(back, p, sentBack(back.p, leg, v.retry), l) : { next: back };
  };

  /** A worker on the placement the role named — its model rides to the spawn (16.5) — in the task's worktree, on
   *  the branch and under the signed identity this task starts with (§5, `identity.ts`). */
  const leaseFor = (s: Start, id: Identity, on: { readonly fresh: boolean; readonly attribution: string; readonly coauthor: boolean; readonly line?: string }): ReturnType<typeof o.pool.acquire> =>
    { const stopped = taskStopReason(options.store, s.taskId, s.options.stopRevision); if (stopped !== '') return Promise.resolve(err(stopped)); const held = gate.overToday({ taskId: s.taskId, mode: s.mode, ...againstOf(s.options) }); return held !== '' ? Promise.resolve(err(pausedOutcome(held))) : switchedLease(o.store, s.taskId, o.pool.acquire({ adapter: s.pick.adapter, taskId: s.taskId, mode: s.mode, branch: id.branch, brief: s.line, fresh: on.fresh, commit: { brief: id.brief, attribution: on.attribution, coauthor: on.coauthor, ...(on.line === undefined ? {} : { line: on.line }) }, ...(s.options.answer === undefined ? {} : { answer: s.options.answer }), ...(s.pick.model === null ? {} : { model: capacity.model(s.pick.adapter, s.pick.model, s.taskId) ?? s.pick.model }), ...claimed(s.options, s.pick.adapter), ...(s.options.from === undefined ? {} : { from: s.options.from }) }), o.pool.park).then((lease) => sessionLease(s.options, lease, o.pool.park)) };

  /** The task's progress on the lease it holds now, which a checkpoint ask resumed across a park has moved. */
  const onHeld = (p: Progress): Progress => ({ ...p, lease: active.get(p.taskId) ?? p.lease });

  /** A task stopped while its worker was starting: the worker parked if one was leased, its checkout and branch on the row so the sweep gives them back (developer drive, 2026-12-10: a review stopped 0.3 s into its start left both for good), and the stop said on the row. */
  const stoppedStarting = async (taskId: string, acquired: Awaited<ReturnType<typeof leaseFor>>): Promise<Attempt> => {
    const outcome: Result<Report, string> = err(stopWords(userKills.get(taskId) ?? rowOf(taskId)?.stopReason, 'killed by you: stopped while its worker was starting'));
    if (acquired.ok) { board(o, taskId, { worktree: acquired.value.worktree.path, branch: acquired.value.worktree.branch }); await o.pool.park(acquired.value); } announce(o, taskId, outcome, acquired.ok ? acquired.value.worker.id : ''); return { outcome: err('stopped while starting'), touched: false };
  };

  /** What the first leg runs on, once the tests are written: the brief — or, back from `/resume` on a park it shelved
   *  (S57), the session reopened on the answers its cards raised again got, the task pausing on them once more if none
   *  came. The repo's check watches the build and not the tests being written: a tester's red is the point, never a
   *  run going backwards. A tell said once the task started is queued for the next leg (`tell-card.ts`), never in this
   *  brief as well (E26); one said while it was paused is this leg's (S46), once, as `## from the user`, on either. */
  // A brief that cannot be built is this task's failure, ended as every one is (`finish`): thrown past it, the run kept its worker and its followers (the third walk, 2026-11-28).
  const opening = async (tested: Tested, l: Loop, again?: Kept): Promise<Attempt | Next> => { const stop = tested.stop ?? beside.stopped(tested.p.taskId); if (stop !== null) return finish(tested.p, { outcome: err(stop), touched: true }, l); const prepared = preparedProgress(o.store, tested.p, again); const p: Progress = beside.on({ ...prepared, progress: await progressFor(tested.p.taskId, tested.p.lease) }); const shelved = await parking.afterLeg(p, l.kills); const owed = taken(kept, p.taskId); if (shelved !== null) return 'outcome' in shelved ? finish(p, { outcome: shelved.outcome, touched: true }, l) : { ...shelved.next, input: `${shelved.next.input}${fromTheUser(owed)}` }; const first = needsFreshInput(again) ? await tryCatch(() => briefFor(o, p, () => [...owed, ...(told.get(p.taskId) ?? [])])) : ok(reopenInput(again, p.handoffText)); return first.ok ? { p, input: `${first.value}${owedCorrection(o.store, p.taskId)}${fromTheUser(owed)}` } : finish(p, { outcome: err(`${OWN_FAULT}${first.error.message}`), touched: true }, l); };

  /** What the first leg runs on — or, for a task whose checks an update cut (`update-leave.ts`), those checks again on the
   *  report they were on, no new leg. */
  // An answer run a pause ended is paused, as any task's is, never the vendor's words for being cut (g165's judge and
  // g166's planner, 2026-10-28: each read as failed when an update paused it, and each goal then waited on a person).
  const answerFirst = (on: Progress): Next => { const p = preparedAnswer(o.store, on); const owed = taken(kept, p.taskId); return { p, input: `${answerInput(o.store, p, [...owed, ...(told.get(p.taskId) ?? [])])}${fromTheUser([...owed, ...taken(told, p.taskId)])}` }; };
  const firstOf = async (s: Start, tested: Tested, l: Loop): Promise<Attempt | Next> => { if (s.options.answer === true) return answerFirst(tested.p); const report = await recheckTask(o.store, s.taskId); if (report === undefined) { const carry = s.options.recovery === undefined ? undefined : await goalRedCarry(o, s.options.recovery); const p = carry === undefined ? tested.p : { ...tested.p, handoffText: `${carry}\n${tested.p.handoffText}` }; return opening({ ...tested, p }, l, reopened(s.options, p.lease) ? s.options.reopen : undefined); } const p = { ...tested.p, request: report.request }; const step = await onward({ p, paused: null, leg: reportLeg(report.report) }, l); return 'outcome' in step ? finish(p, { outcome: step.outcome, touched: true }, l) : step.next; };

  const rejectedStart = (s: Start, error: string): Attempt => { const cleanup = cleanupHeld(error); if (cleanup) announce(o, s.taskId, err(error), ''); return { outcome: err(error), touched: cleanup }; };
  const admittedAttempt = async (s: Start): Promise<Attempt> => {
    starting.add(s.taskId);
    // The spare is gone and this task pays for a boot: five seconds on one vendor's client, nine to twelve on
    // the other, and the row said nothing at all for every one of them (P14). `poolSize` is one, so the second
    // task of any burst is always this one.
    // The board alone reaches only the next client to attach, which is what the gate learnt about its own waits
    // (R29): said on the bus, this is the last step of the wait a client watches from `queued` to `started`.
    warming(s);
    const was = rowOf(s.taskId);
    const stamped = projectionAfterMetadata(o.store, s.taskId, { source: s.options.projection, update: () => identify({ store: o.store, repo: o.repo }, { taskId: s.taskId, line: s.line, mode: s.mode, from: s.options.from }, was) }); if (!stamped.ok) { starting.delete(s.taskId); return { outcome: err(stamped.error.message), touched: false, refused: true }; } const { value: id, basis: projection } = stamped.value;
    const fresh = freshBranch(was);
    const acquired = await withQuota(s.taskId, s.pick.adapter, async () => leaseFor(s, id, { fresh, ...(await leasedCredit(o, s.taskId)) }), (r) => r.ok ? null : r.error);
    starting.delete(s.taskId);
    // Stopped while its worker was still booting: parked without a leg, never run and then stopped twice (R20 review, M4).
    // Asked before the lease's own failure: a stop takes the task's cards down, a lease waiting on one then fails on
    // that refusal, and a task whose failed lease nobody announced sat `queued` for good (ask-in-auto review, round 3).
    if (taskRunStopped(o.store, s.taskId, s.options.stopRevision, userKills)) return stoppedStarting(s.taskId, acquired);
    if (!acquired.ok) return rejectedStart(s, acquired.error);
    const l: Loop = { kills: new Map(), refused: loadedRefusals(o, s.taskId), touched: false };
    // The tests before the build (P10): a session of its own, on the mind the role table says is not the builder's,
    // committing the acceptance lines as failing tests; the task comes back on the builder's session, on that commit.
    // `was`, read before `identify` stamped it: a row no identity had stamped, run `from` somewhere, forked where its lease was cut (`keptBase`).
    // Leased, and not the task's to give back yet (`begin` sets it): a throw in here parks the worker itself, or it stayed open (an independent read, 2026-11-29).
    const began = await startedOrBack(o.pool, acquired.value, () => active.get(s.taskId) === acquired.value, async () => begin(s, acquired.value, id, { base: await keptBase(acquired.value, was, s.options.from), handed: await handedTo(s.options, acquired.value, s.options.checkpoint), projection, why: o.assign.reason(acquired.value.adapter, s.wanted), untested: advisedStart(o, { taskId: s.taskId, lease: acquired.value }, await proving.start(s.taskId, acquired.value, await untestedOn(acquired.value, o.nobodyAsked), () => userKills.has(s.taskId))) }));
    if (!began.ok) { board(o, s.taskId, { worktree: acquired.value.worktree.path, branch: acquired.value.worktree.branch }); await o.pool.park(acquired.value); return { outcome: err(began.error), touched: false, refused: true }; }
    const tested = await testedFirst(o, { p: began.value, fresh, hold: (lease) => active.set(s.taskId, lease), testing, stopped: () => userKills.get(s.taskId), parked: parking.resumed }); flushAnswers(s.taskId);
    const first = await firstOf(s, tested, l);
    if ('outcome' in first) return first;
    let { p, input } = first; active.set(s.taskId, p.lease);
    for (;;) {
      holds.leg(s.taskId, pauses.has(s.taskId)); const nearCap = p.watch.nearCap();
      // Close near either cap, including the first turn after a resume with earlier spend.
      const r = await leg(o, p, { input: `${input}${nearCap}`, onAlert: onAlert(p, l.kills), reply: sessionReply(o, p.lease, () => rowOf(p.taskId)) }); p = switcher.held(r.on); l.touched ||= r.touched;
      const step = await afterLeg(p, r, l, { nearCap });
      // Finished on the lease the task holds now: a checkpoint ask that resumed across a park ends its leg on the
      // session it reopened (`parking.checkpoint`), and parking the one before left that worker open until the pool closed.
      // Common finish keeps the work a cap or watch kill stopped.
      const next = 'outcome' in step ? await finish(onHeld(p), { outcome: step.outcome, touched: l.touched, kept: r.kept }, l) : step.next; if ('outcome' in next) return next;
      p = beside.on(next.p);
      active.set(s.taskId, p.lease);
      input = next.input;
    }
  };

  /** Said out loud: this adapter produced nothing, and the next one takes it (or nothing does). */
  const passedOn = (taskId: string, from: AdapterId, next: Placement | undefined, error: string): void => { if (next !== undefined) o.bus.emit({ type: 'task.alert', taskId, kind: 'no-start', ...noStart(from, next.adapter, error) }); };

  const endUnstarted = (taskId: string, last: Result<Report, string>): Result<Report, string> => { const ended = refusedLogin(last); if (!ended.ok) announce(o, taskId, ended, ''); return ended; }; const attempt = (s: Start): Promise<Attempt> => { const reason = taskStopReason(o.store, s.taskId, s.options.stopRevision); return reason === '' ? admittedAttempt(s) : Promise.resolve({ outcome: err(reason), touched: false, refused: true }); };
  const attempts = async (taskId: string, line: string, mode: Mode, options: StartOptions): Promise<Result<Report, string>> => {
    let last: Result<Report, string> = err(NO_WORKER);
    const wanted: AssignTask = { taskId, mode, spec: line, ...againstOf(options) };
    await o.assign.fitted(wanted);
    const order = sessionPlacements(options, o.assign.rank(wanted));
    const shut = await refusals.check({ taskId, pick: order[0], mode, killed: userKills.has(taskId) });
    if (shut !== null) { announce(o, taskId, shut, ''); return shut; }
    await gate.waitOutQuota(taskId, order.map((p) => p.adapter), () => userKills.has(taskId));
    // Stopped with the slot taken and no worker yet — through the compile, or the wait on a vendor's window: the
    // kill closed the row (`stopNow`), and the first attempt was what warmed a worker for it and failed it a second
    // time, "stopped while its worker was starting" (the owner's run, 2026-09-16, #2). Nothing more to say.
    if (userKills.has(taskId)) return err('stopped before it started');
    for (const [i, pick] of order.entries()) { const owed = kept.get(taskId);
      // Retry the kept session's CLI from its checkpoint before the usual walk to another adapter (`orFresh`).
      const { outcome, touched, refused } = await orFresh(options, pick.adapter, { kept: () => attempt({ taskId, line, mode, pick, options, wanted }), fresh: (why) => { if (owed !== undefined && !kept.has(taskId)) kept.set(taskId, owed); board(o, taskId, { reopen: '' }); return attempt({ taskId, line, mode, pick, options: freshOf(options, why), wanted }); }, stopped: () => userKills.has(taskId) }); if (refused === true) return outcome;
      last = outcome;
      // A vendor that answered 429 has shut its window, whether or not it sent the signal for it: recorded, so
      // the next task through here queues behind the wait instead of walking the same list into it again (P14).
      const held = await refusals.check({ taskId, pick, mode, last: outcome, killed: userKills.has(taskId) }); if (held !== null) { announce(o, taskId, held, ''); return held; }
      // A worker that did work and then failed is a real failure; one that never started lets the next adapter try
      // — out loud, because a model that quietly produces nothing is exactly what the developer needs to know (R27).
      //
      // A task you killed is neither. Stopping a worker leaves exactly the same trace as a worker that never
      // produced anything, so the rotation read the kill as a vendor failing and handed the task to the next
      // model — which started, and asked for permission, on work the developer had just stopped (R27 session).
      // `handBack` answers with the outcome unchanged unless it is a light worker's report the verifier would
      // not take, and then the vendor's worker takes the task over once and answers for it (P16).
      if (outcome.ok || touched || userKills.has(taskId)) return handBack({ bus: o.bus, taskId, order, pick, outcome, retake: (p, carry) => { const queued = requeueLight(o.store, taskId, options.stopRevision, outcome.ok ? undefined : outcome.error); return queued.ok ? attempt({ taskId, line, mode, pick: p, options: { ...options, carry }, wanted }).then((a) => a.outcome) : Promise.resolve(queued); } });
      if (!startupCorrection(o, taskId, outcome.error)) {
        last = err(pausedOutcome(`${outcome.error}; ${STARTUP_HOLD}; ${STARTUP_SPENT}`));
        break;
      }
      // Why it produced nothing is the whole question, and the outcome has been carrying the answer all along:
      // the rotation announced the symptom and dropped the reason, which is why "a vendor produces nothing under
      // concurrent spawn" stayed a mystery through three sessions (§13). Say it.
      passedOn(taskId, pick.adapter, order[i + 1], outcome.error);
    }
    // Every adapter refused or fell over before doing anything: only now is that the task's outcome, and it is
    // said out loud — never a silent row that stays queued while its goal waits for it. A refused login pauses instead,
    // with its fix (`login-refused.ts`).
    return endUnstarted(taskId, endedStartup(last));
  };

  const compileFor = async (taskId: string, line: string, mode: Mode, options: RunOptions): Promise<Awaited<ReturnType<typeof beside.compile>>> => o.compile === undefined || options.answer === true ? { brief: line, refused: '' } : await beside.compile(o.compile, { taskId, line, mode, cwd: o.repo, base: '', stopped: () => userKills.get(taskId), whole: sessionPlacements(options, o.assign.rank({ taskId, mode, ...againstOf(options), spec: line }))[0]?.adapter === 'codex-native' }); const compiledRefusal = (taskId: string, compiled: { readonly refused: string; readonly closed?: boolean }): Result<never, string> | null => { if (compiled.refused === '') return null; if (compiled.closed !== true) announce(o, taskId, err(pausedOutcome(compiled.refused)), ''); return err(compiled.refused); };
  const runOnce: TaskRunner['run'] = async (taskId, said, mode, options = {}) => {
    // A kill is spent the moment the task stops. Nothing ever cleared it, so `^Z` on a killed task — which the
    // undo table offers as the inverse of a kill — spawned a worker, ran a leg, and failed with the same
    // "killed by you" every time, forever (R20 review). Starting it again is the developer saying otherwise.
    // Where it was asked to start goes on its row before it queues, kept by the time it leaves the queue (#1483, `keepStart`).
    const stopped = prepareRetryAdmission(o, { taskId, said, mode, ...options }); if (stopped !== '') return err(stopped); userKills.delete(taskId); const kept = keepStart(o, rowOf(taskId), options.from);
    // The day's ceiling, before every spawn — it was written down and enforced nowhere (§25.26 row 10, P14).
    // On one line: this file is at its 300-line cap (R6). `asked` is also where the start is placed (S213).
    const asked: AssignTask = { taskId, mode, ...againstOf(options) }; const today = gate.overToday(asked); if (today !== '') { announce(o, taskId, err(pausedOutcome(today)), ''); return err(today); }
    // A refused selected route waits on its incident, even when every slot is occupied. Check again after the
    // grant: its login may have lapsed while this start waited for capacity.
    const checking = refusals.check({ taskId, pick: sessionPlacements(options, o.assign.rank({ ...asked, spec: said }))[0], mode, killed: userKills.has(taskId) }); const admission = checking === null ? null : await checking; if (admission !== null) { await kept; announce(o, taskId, admission, ''); return admission; }
    // Waiting is a state with a reason, not a row that looks stuck: which limit is holding this task, and where
    // it stands, are written where the pane already reads them — and rewritten every time the queue moves
    // (§13, §25.26 row 11). A task stopped while it waited never takes a slot (M11.5). A resume (`recovery`: every wait
    // a restart carries but a short job's), a carried `/first` (`rank`) and a goal's own planner, judge or conflict reader
    // (`answer`) are kept: the queue's bound refuses only a new start (`gate.ts`).
    const got = await tryCatch(() => gate.slotFor(asked, options.rank, options.stopRevision, { kept: options.recovery !== undefined || options.rank !== undefined || options.answer === true })); await kept;
    if (!got.ok) { announce(o, taskId, err(got.error.message), ''); return err(got.error.message); }
    try { const admission = await refusals.check({ taskId, pick: sessionPlacements(options, o.assign.rank({ ...asked, spec: said }))[0], mode, killed: userKills.has(taskId) }); if (admission !== null) { announce(o, taskId, admission, ''); return admission; }
      // The line a worker is actually given (M17 E1): compiled into a spec of six parts once, before the first
      // leg, and written back to the row by the compiler — so the brief, the reviewer, a resume and the verifier
      // all read one contract rather than four readings of a sentence. Here rather than at the five filing call
      // sites, one of which is the front, because a task compiled in one of them and not the others is the split
      // contract this item exists to close (R7). Off the ack's path: the ack was on screen long before this runs.
      // `stopped` is how a kill that lands mid-compile reaches it: no card raised and no spec written for a row
      // the kill has already closed (the owner's run, 2026-09-16, #2).
      // Raced against its sizing (S205, `spec-beside.ts`): a line sized as work starts its worker at once, and the spec
      // written beside it is handed over when it is in.
      const projection = inputBasis(o.store, taskId), compiled = await compileFor(taskId, said, mode, options);
      // A spec whose own Accept line the developer's answer forbids never becomes a worker's contract (T58 row 2):
      // the row says which line and which answer, and `/resume` puts the card back up. Paused rather than failed —
      // nothing went wrong, and the one thing that can settle it is another word from them.
      const refused = compiledRefusal(taskId, compiled); if (refused !== null) return refused;
      return halted ? err(BY_A_RESTART) : await attempts(taskId, compiled.brief, mode, { ...options, projection });
    } finally {
      gate.freeSlot(taskId); beside.end(taskId); capacity.forget(taskId);
    }
  };
  /** A task's run, one at a time (row 41): every door that starts one comes here — a resume, a plan card's `start`, a
   *  goal's next task — and one asked for while another is under way starts nothing (`legs.ts oneRun`). One that ended
   *  gives its checkout back (`back`): the next warm slot, or gone; one asked while that is under way waits for it. */
  // Brief construction and learning can read after shutdown closed the store too: even a voided run keeps its Result.
  const run: TaskRunner['run'] = (taskId, said, mode, options) => { const identity = creationRefusal(o, taskId, options?.taskAt); if (identity !== null) return Promise.resolve(err(identity)); const revision = options?.stopRevision ?? rowOf(taskId)?.stopRevision ?? 0; let entered = false; return withoutCancellation(() => halted ? Promise.resolve(err(BY_A_RESTART)) : options?.answer === true && mode !== 'investigate' && mode !== 'review' ? Promise.resolve(err('a worker answer must be investigate or review')) : oneRun(going, taskId, busy(taskId), () => heldRun(o, rowOf(taskId)) ?? ownedTaskRun(o.store, taskId, busy(taskId), () => { entered = true; return back.settled(taskId).then(() => halted ? err(BY_A_RESTART) : runOnce(taskId, said, mode, { ...options, stopRevision: revision })).catch(async (cause: unknown) => { const lease = active.get(taskId), held = cause instanceof WorkerCleanupError ? cleanupHold(cause) : await gaveBack(o.pool, lease); if (held === null) spent(taskId); const outcome = err(held ?? toError(cause).message); announce(o, taskId, outcome, lease?.worker.id ?? ''); return outcome; }); })).finally(() => { if (entered && !halted) void back.ended(taskId); })); };

  // On one line: this file is at its 300-line cap (R6).
  const interrupt = (taskId: string, verb: string): Result<string, string> => { if (!active.has(taskId)) return err(`task #${taskId} is not running`); holds.cut(taskId); return ok(`task #${taskId} ${verb}`); }; const steer = (taskId: string, text: string, back: () => void): boolean => !holds.isCut(taskId) && !waits(taskId) && active.get(taskId)?.worker.steer?.(text, back) === true;

  /** A control asked of the worker that is running — a pause, a switch — and the note the runner keeps for the
   *  next checkpoint. The note is kept only where the ask was taken: written before it, a `/pause` refused as
   *  "not running" stayed in the set for ever, and the next task to carry that id was paused by it and lost the
   *  report it had just finished (2026-09-05, R29 — a note nothing accepted is not a request).
   *  **No second interrupt** (S112): a leg the runner already interrupted lands the pause at the checkpoint that follows,
   *  and cutting that ask short was #262's `task.failed`. A worker on a card, or parked, is held (`pause-hold.ts`) —
   *  a tell at its card interrupted nothing, so it is held then too: nothing it waits on is answered, skipped or taken
   *  down, and the pause reaches it once the calls it waited on have run. */
  const askWorker = (taskId: string, verb: string, keep: () => void): Result<string, string> => {
    const hold = !holds.isCut(taskId) && waits(taskId);
    const said = notWhileTesting(taskId) ?? ((hold || holds.isCut(taskId)) && active.has(taskId) ? ok(`task #${taskId} ${verb}`) : interrupt(taskId, verb));
    if (said.ok) { if (hold) holds.hold(taskId); keep(); }
    return said;
  };

  const switcher = createSwitcher({ store: o.store, bus: o.bus, active, switches, told, blocked: notWhileTesting, allowsModel: o.assign.allowsModel, interrupt, board: (taskId, patch) => { board(o, taskId, patch); } }); const capacity = taskCapacity(o, switcher, (id) => userKills.has(id) || pauses.has(id) || (holds.isCut(id) && !checkpointing.has(id)));

  /** What a kill does to a task that is not finished, by where it is: a worker is asked, a starting one is caught
   *  after its boot, a queued one leaves the queue, one with no worker is closed now. */
  const stopNow = (taskId: string, state: string, announced = false): Result<string, string> => {
    // The ask is a **fact about the task**, not a reply to whoever typed it (P5). Without it only the client that
    // ran `/kill` could know, and every other client — and the relay, and the phone — went on drawing `working`
    // until the outcome arrived. `kill` is the kind the supervisor's own kill already uses, so this adds no event
    // and no kind, and the room draws neither of them (`ui/forms.ts` `ACTED`) because the row now says it. On one
    // line because this file is at its 300-line cap and the emit is part of the guard, not a branch of its own.
    // A worker parking is let go of here, at the kill (R20 review, M3; R29): `pool.park` forgets its hold before its first
    // await, so a park that ends while the runner is still settling the stop has no hold to announce `worker.parked` from.
    // A close that fails is said by `finish`, whose own park closes it again.
    const lease = active.get(taskId); if (lease !== undefined) { if (o.pool.parked(lease) !== null) void o.pool.park(lease).catch(() => undefined); if (!announced) o.bus.emit({ type: 'task.alert', taskId, kind: 'kill', detail: userKills.get(taskId) ?? 'asked to stop' }); parking.wake(taskId, 'stopped'); return interrupt(taskId, `is asked to stop — the row says stopped when the worker has; its worktree stays${stopLimit(lease.worker.capability)}`); }
    o.asker.withdraw(taskId, 'stopped'); if (starting.has(taskId)) return ok(`task #${taskId} is asked to stop — its worker was still starting; the row says stopped when it has`);
    // WIP is a limit on the developer's attention, so it belongs to the daemon and not to one repo: the semaphore
    // arrives from the shared boot (`o.slots`), and three attached repos share the six slots they claimed to (§13).
    if (gate.cancel(taskId)) return ok(`task #${taskId} was queued and is out of the queue`);
    if (endedForStop(state)) return ok(`task #${taskId} is stopped; explicitly resume it to start again`); const saved = announce({ ...o, ownerStop: true }, taskId, err(stopWords(userKills.get(taskId), `killed by you while ${state}`)), '');
    return saved.ok ? ok(`task #${taskId} was ${state} with no worker; it is stopped`) : err(saved.error.message);
  };

  const { resume, resumable, reopens } = resumeControls(o, { going, active, rowOf, busy, held: rotation.held, run });

  return {
    run,
    // A task waiting on your card is not interrupted by a tell, and a line that only answers is sent back to the card
    // (`tell-card.ts`), and nor is one between legs: no leg to cut, it is asked to stop or over, or waits on a person (S150).
    // A paused task keeps the words for its next leg (S46).
    tell: (taskId, text, by) => (active.has(taskId) ? (notWhileTesting(taskId) ?? tellRunning({ asker: o.asker, bus: o.bus, told, interrupt, steer, between: (id) => holds.isCut(id) || waits(id) }, taskId, text, by)) : tellPaused({ bus: o.bus, kept, row: rowOf(taskId), repo: o.repo, resumable }, taskId, text, by)),
    // A queued task is paused where it stands (S197): out of the slot queue, or a row with no run under way; else its worker's.
    pause: (taskId, why = BY_YOU) => gate.pause(taskId, why) ?? (going.has(taskId) || active.has(taskId) ? null : pauseIdle(o, rowOf(taskId), why)) ?? askWorker(taskId, 'pauses at next checkpoint', () => pauses.set(taskId, why)),
    // `/kill` says what is true (M11.5, E50): a worker is asked to stop and the row says stopped when it has; a task
    // still queued is taken out of the queue now; a paused one is closed now; a finished one has nothing to stop.
    kill: (taskId, door) => {
      const row = rowOf(taskId);
      if (!row) return err(`no task #${taskId}`);
      if (endedForStop(row.state) && !failedTaskStop(o.store, taskId)) return err(`task #${taskId} is already ${taskWord(row)} — nothing to stop; remove it from the crew to clear its row`);
      const reason = door === undefined ? 'stopped from the board' : door.startsWith(STOPPED_BY_BRIEFY) ? door : `stopped with ${door}`; const saved = requestTaskStop(options, row, reason); userKills.set(taskId, reason);
      return finishTaskStop(saved, () => stopNow(taskId, row.state, true), [() => { gate.cancel(taskId); }, () => { parking.wake(taskId, 'stopped'); }, () => { holds.cut(taskId, 'hard'); }]);
    },
    switch: switcher.switch, first: gate.first, hold: gate.hold,
    resumable, running: (taskId) => going.has(taskId) || active.has(taskId), holding: () => workersHeld(active, { waits, checking: (taskId) => rowOf(taskId)?.state === 'verifying', reviewing: (taskId) => rowOf(taskId)?.mode === 'review' }),
    whenIdle: (taskId) => taskId === undefined ? Promise.allSettled([...going.values()]).then(() => undefined) : going.get(taskId)?.then(() => undefined, () => undefined) ?? Promise.resolve(),
    screen: (taskId) => { const lease = active.get(taskId); return lease === undefined ? screens.screen(taskId) : screenOfLease(taskId, lease); },
    // `^A a` and Esc reach the **running** worker only: a finished one's screen is kept to look at, and there
    // is no session left to resume (17.3).
    ...attachControls((taskId) => {
      const lease = active.get(taskId);
      // A parked worker has no process to attach to, and a terminal opened on its session would write it beside the
      // resumed worker (R20 review, B1): the session reopens when the answer comes, and `^A a` works from then.
      if (lease !== undefined && o.pool.parked(lease) !== null) return err(`task #${taskId} is parked on your answer — its session reopens once you give it`);
      return lease === undefined ? err(`task #${taskId} is not running`) : ok(lease.worker);
    }),
    // An update's deadline (scale step 4): the task left where it stands, the next daemon's to take up (`update-leave.ts`);
    // the daemon's stop: every task left as a crash leaves it, each one's session kept the same way for its resume.
    // Wake task-owned cards after marking shutdown, before closeWorkers drains the runner: nobody can answer
    // a parked card after that drain, and its resolved answer must never reopen a stopped session.
    leaveForUpdate: (taskId) => { leftKept(options.store, active.get(taskId), rowOf(taskId)); return leaving.leave(taskId); }, stop: () => { if (halted) return; halted = true; refusals.stop(); proving.stop(); for (const [taskId, lease] of active) leftKept(options.store, lease, rowOf(taskId), BY_A_RESTART); leaving.stop(); for (const taskId of going.keys()) { userKills.set(taskId, BY_A_RESTART); parking.wake(taskId); gate.cancel(taskId); } },
    resume, restoreHolds: refusals.restore, reopens, giveBack: back.ended,
  };
};
