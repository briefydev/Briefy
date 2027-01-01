import { goalApprovalBasis } from './goal-plan-filing.js';
// A goal is the pieces the chat listed (A1, A2, wave 7): the row and the ack are instant, the plan card is the
// developer's approval, and from there dependencies — not a model — decide what starts when. Every task of a goal
// branches from the goal's own branch and lands back on it by git; the goal finishes on its declared checks, once.
import { PLAN } from '../core/budgets.js'; import type { EventBus, Stamped } from '../core/events.js';
import { parsePlan, singlePlan, type Plan } from '../core/goal.js';
import { asMode, type Mode } from '../core/intent.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { log } from '../core/log.js';
import { rowSaved } from './task-row.js'; import { goalShutdown } from './goal-shutdown.js';
import { beforeGoalReport, saveGoalReport } from './goal-report.js'; import type { GoalProof } from '../memory/goal-completion.js';
import type { Compiled } from '../memory/compile.js';
import { partsOrRows } from '../memory/goal-parts.js';
import { goalIn, taskIn, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import { letGoIn, letGoOf, letGoSaid, notInGoal, partSaid } from '../memory/removed.js';
import type { Jail } from '../workers/jail.js';
import type { Worktree } from '../workers/worktree.js';
import type { Asker } from './ask.js';
import { creditedWhereTaken } from './credit.js';
import { isFrom, type PlanFrom } from '../memory/work-origin.js';
import { git } from './results.js';
import { worded } from './merge-way.js';
import { landingNow } from './lands-on.js';
import { goalCompletion, verifiedGoal } from './goal-check.js';
import { awaitsGoalJudgment, holdsWork } from '../core/goal-recheck.js';
import { joinOptions, type JoinAfter, dependencyGoal, fileGoalTask, joinGoal, openGoalBranch, recheckGoal, type JoinTask } from './goal-stack.js';
import { clip, createLanding, DONE_STATES, FAILED_STATES, TERMINAL } from './landing.js';
import { judgedInHome } from './landed.js';
import type { Profile } from './modes.js';
import { createCard, retainResume, retryInitialPlan, type Approved } from './plan-card.js';
import { withinCeiling } from './ceiling.js';
import { createOwnerPause, killGoal, pauseLanded, pendingPlans, type OwnerPause, type OwnerPauseOptions } from './goal-pause.js';
import { blockBehind, createGoalConflicts, handedOn, heldBy, heldToday, leftOn, predecessors, ranOn, startsFrom, turnsOf, unblock, waitsOn, type GoalConflicts } from './goal-block.js';
import { createGoalRest } from './goal-rest.js'; import { goalCheckout, goalFolder } from './goal-folder.js';
import { outOfCrew } from './crew.js';
import { afterRow, STARTING_ROW, taskOutcome } from '../core/words.js';
import type { TaskControls } from '../tools/types.js'; import { pausedGoal, pausedByParks } from './park.js'; import { nobodyAskedFor } from './never.js'; import { landingTitleOf } from '../ui/work-title.js';
import { allLetGo, backToGoal, goalShut, goalStarts, missedBecause, says, startsWithout, withPredecessors } from './goal-waits.js';
import { planParentGoal, discardGoalPlan, filePlanTasks } from './goal-planning.js';
import { goalInputs, planWithInputs } from './goal-external-files.js';
import type { WorkerAnswer } from './worker-answer.js'; import { joinedBy, type MoveOpen } from '../workers/sandbox-move.js';

export type GoalsOptions = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly asker: Asker;
  /** The same fire-and-forget start a plain task uses (§3); `from` is the branch the work starts on. */
  readonly start: (taskId: string, line: string, mode: Mode, opts?: { readonly from?: string }) => void;
  readonly profile: () => Profile;
  /** Set the dial when a plan is approved: the answer to the card says how much its crew may do (§12 phase 3). */
  readonly setProfile: TaskControls['setProfile']; readonly dialMoves: TaskControls['dialMoves'];
  /** The repo this goal integrates in, and the rules a goal's checkout carries. */
  readonly repo: string;
  readonly rules: (goalId: string) => Compiled;
  /** A plan may name the model for a task; that is a pin, honoured like one you typed (A6). */
  readonly pin: (target: string, adapter: string) => Result<string, string>;
  /** The boundary the goal branch is verified inside (M11.1). */
  readonly jail: (w: Worktree) => Jail;
  /** The controls a goal uses on its tasks: `kill` stops one now — what `/kill g1` does to each live task (M11.5) — and
   *  `pause`, `resume` and `hold` are what `/pause g1` and `/resume g1` do to them (S197). */
  readonly tasks: OwnerPauseOptions['tasks'] & { readonly kill: (taskId: string) => Result<string, string> };
  /** Whether a finished task's review is still being made (`review.ts reviewing`): its goal waits for the verdict. */
  readonly reviewing?: (taskId: string) => boolean;
  /** Runner ownership before a worker is visible, and completion after it releases a resumed task. */
  readonly running?: (taskId: string) => boolean; readonly whenIdle?: (taskId: string) => Promise<void>;
  readonly worker?: WorkerAnswer; /** Moves the workers open on a goal that a task not the user's own joined. */ readonly moves?: MoveOpen;
};

/** The goal's id and the line the developer sees until its card goes up. */
type Planning = { readonly goalId: string; readonly ack: string }; const ADVANCE_FAILED = 'planned work could not continue: ';
/** What the card of a goal filed before wave 7 with no list says: its line runs as one task. */
const OLD_GOAL = 'filed before goals took the chat’s list: its line runs as one task';

export type Goals = { /** An admitted planning/advancement chain, rather than the repository attachment. */ readonly owns: (goalId: string) => boolean;
  /** Files the goal with the pieces the chat listed, acks instantly, then puts the plan card up. `owner`: the user's
   *  own words that made it, as the door knew them — '' where nobody typed any. */
  readonly plan: (line: string, plan: Plan, owner: string | undefined, from: PlanFrom) => Result<Planning, string>;
  /** Pick every goal that was running back up: after a restart nothing else would ever land or report it. */
  readonly resume: () => void;
  /** Stop a goal: every live task stopped, the goal dropped — the exit a parked or wedged goal never had (M11.5). */
  readonly kill: (goalId: string) => Result<string, string>;
  /** `/recheck gN` and `goal.recheck`: retry failed checks, or finish one older goal left awaiting its judge, its tasks as they are. */
  readonly recheck: (goalId: string) => Result<string, string>;
  /** `/pause g1` (S197): the goal waits, its queued tasks held and its running ones paused, until `/resume g1`.
   *  `relaunch`: `/resume` of a task of a goal that never ran sends it back to its goal, which starts it after its
   *  predecessors; null for any other task, which the runner resumes. Two on a line: this file is at its 300-line cap (R6). */
  readonly pause: OwnerPause['pause']; readonly unpause: OwnerPause['unpause'];
  readonly relaunch: (taskId: string, cleared?: number) => Result<string, string> | null;
  /** One more task on a goal that is not merged yet (`goal-stack.ts`): from its branch, back onto it. */
  readonly join: JoinTask;
  /** A task's review let go of it: its goal takes the next step it was waiting for. */
  readonly reviewed: (taskId: string) => void;
  readonly stop: () => void; readonly whenIdle?: () => Promise<void>;
};


/** What its landing and branch say against a goal: work not integrated, no branch at all (it integrated nothing: never a
 *  quiet green), and its branch's red check, the one gap a task may close (`goalCompletion`). */
const landingNotes = (g: { readonly problems: readonly string[]; readonly noBranch: boolean; readonly verdict: GoalProof['checks'] }): { readonly notes: readonly string[]; readonly red: string } => ({
  notes: [...g.problems.map((p) => `not integrated: ${p}`), ...(g.noBranch ? ['this work never got a branch: nothing was integrated'] : [])],
  red: g.verdict?.passed === false ? `its branch fails its own checks: ${g.verdict.text}` : '',
});

export const createGoals = (input: GoalsOptions): Goals => { const shutdown = goalShutdown(input), o = shutdown.options;
  const fail = (goalId: string, reason: string): void => { const row = goalRow(goalId); if (stopped || goalShut(row) !== null) return; rowSaved(o.bus, goalId, o.store.writeRowEvent({ kind: 'goal', id: goalId, patch: { state: 'failed', fromStates: ['planning', 'awaiting', 'running', 'failed'], summary: reason } }, { type: 'goal.dropped', goalId, state: 'failed', reason, repo: row?.repo ?? '', at: Date.now() }, o.bus.inject)); };
  const card = createCard({ store: o.store, bus: o.bus, asker: o.asker, dial: o.profile, dialMoves: o.dialMoves, stopped: () => stopped });
  // What the bus already said about a task, so a dependent never waits on a board row written a tick later.
  const outcome = new Map<string, 'done' | 'failed'>(); const started = new Set<string>(); let stopped = false;
  /** A goal asks about its ceiling once: a card per step would be worse than no ceiling at all. */
  const asked = new Set<string>();
  /** …and says once that a rule of the user's is paying for this goal: one line per goal, not per step. */
  const listed = new Set<string>();
  // One goal, one queue: two tasks finishing at the same moment must not merge into the same branch at once.
  const chains = new Map<string, Promise<void>>();
  // A task done on a failed goal reopens it at its turn in that queue, not when the event comes : a report already
  // under way writes first, and the check of what this task landed writes last.
  const landedOn = new Set<string>();
  const conflicts: GoalConflicts = createGoalConflicts({ ...o, beside: (goalId) => rest.held(goalId), moving: (goalId) => rest.moving(goalId) });

  // A goal's own rows, and its row, read by their keys: its listener runs on every event of each of its tasks.
  const rowsOf = (goalId: string): readonly TaskRow[] => { const rows = o.store.goalTasks(goalId); return rows.ok ? rows.value : []; };
  const goalRow = (goalId: string): GoalRow | null => goalIn(o.store, goalId) ?? null;
  /** The goal's checkout, when it has one; a goal outside a git repo (tests, evals) runs without integration. */
  const checkoutOf = (goalId: string): Worktree | null => goalCheckout(goalRow(goalId), o.repo);
  const stateOf = (row: TaskRow): string => outcome.get(row.id) ?? row.state;

  // A dropped goal files nothing more (`goalShut`): its landing's merge fixes and a join both come through here.
  const fileTask = (goalId: string, brief: string, mode: Mode, after: JoinAfter): Result<string, string> => {
    const meta = joinOptions(after), shut = goalShut(goalRow(goalId));
    if (shut !== null) return err(shut);
    const filed = fileGoalTask(o, goalId, brief, { mode, ...meta });
    if (filed.ok) { o.moves?.open(goalId, joinedBy(goalId, taskIn(o.store, filed.value) ?? { id: filed.value })); o.moves?.left(goalId); }
    return filed;
  };

  const block = (row: TaskRow, on: readonly TaskRow[], why: string): void => { started.add(row.id); blockBehind({ store: o.store, bus: o.bus }, row, on, why); };

  const landing = createLanding({ bus: o.bus, rowsOf, stateOf, letGo: (id) => letGoIn(o.store, id), fileTask: (goalId, brief, mode, { of, files }) => fileTask(goalId, brief, mode, { dependsOn: [of], origin: { kind: 'merge-fix', ref: of, facts: { files } } }), alone: () => nobodyAskedFor(o.profile()), titleOf: (row) => landingTitleOf(row.id, o.store), credit: (message) => creditedWhereTaken({ git, store: o.store, repo: o.repo, inShort: true }, message), worded: (message, at) => worded(git, o.repo, { message, ...at }), landsOn: () => landingNow(o.repo) });

  type Ready = { readonly rows: readonly TaskRow[]; readonly from: string | null; readonly landed: ReadonlySet<string> };

  /** A dependent starts once its predecessors are *on the goal branch*: "inherits their commits" has to be true, not
   *  nearly true. Work stuck behind a conflict waits for its fix task. Only money or your own stop holds it (`heldBy`):
   *  past a predecessor that failed on its own, or will never land, it starts as the branch stands, told so. */
  const launch = (row: TaskRow, ready: Ready): void => { if (halted(row.goalId ?? '')) return;
    // A wait only a shared file made lets go of a task that stopped (S264): it starts once, from the branch as it is.
    const deps = predecessors(ready.rows, row, stateOf), held = heldBy(deps, stateOf);
    if (held.length > 0) { block(row, held, 'did not finish'); return; }
    const failed = deps.filter((d) => FAILED_STATES.has(stateOf(d)) || stateOf(d) === 'dropped');
    const running = deps.filter((d) => !DONE_STATES.has(stateOf(d)) && !failed.includes(d));
    if (running.length > 0) { says(o, row, afterRow(running.map((d) => d.id))); return; }
    // The plan dial holds every task at the gate; saying so on the row is the difference between a dial and a bug.
    if (o.profile() === 'plan') { o.store.updateTask(row.id, { summary: 'planned, not started (plan profile — Shift+Tab to change, /resume it to start)' }); return; }
    // A fix task is the thing that lands its dependency: it must never wait for it to be landed first.
    const missing = isFrom(row, 'merge-fix') ? [] : deps.filter((d) => !failed.includes(d) && !ready.landed.has(d.id));
    // Not landed yet is not the same as never landing: a predecessor whose landing has not been concluded waits. One the
    // user let go never lands by itself, so it is started without, unless whether they did could not be read.
    const letGo = missing.map((d) => ({ d, gone: letGoOf(o.store, d) }));
    const unread = letGo.flatMap((x) => (x.gone !== null && 'unread' in x.gone ? [`${afterRow([x.d.id])} — ${letGoSaid(x.gone)}`] : []));
    if (unread.length > 0) { says(o, row, unread.join(' · ')); return; }
    const unlanded = letGo.filter((x) => x.gone === null && !landing.stuck(ready.rows, x.d)).map((x) => x.d);
    if (unlanded.length > 0) { says(o, row, afterRow(unlanded.map((d) => d.id))); return; }
    const missed = [...failed, ...missing];
    const why = (d: TaskRow): string => missedBecause(stateOf(d), letGo.find((x) => x.d === d)?.gone ?? null);
    started.add(row.id);
    const brief = withPredecessors(row, deps, missed, why);
    o.store.updateTask(row.id, { brief });
    says(o, row, STARTING_ROW);
    if (missed.length > 0) o.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: startsWithout(missed, why) });
    o.start(row.id, brief, asMode(row.mode), startsFrom(ready.rows, row, ready.from, ready.landed));
  };

  // Not settled while a review is out, whose fix would come after the report. A row the day's ceiling holds rests until a `/resume` (`waitedOn`).
  const settled = (goalId: string): boolean => rowsOf(goalId).every((r) => (TERMINAL.has(stateOf(r)) || heldToday(r, stateOf)) && o.reviewing?.(r.id) !== true);
  /** Nothing of it moves by itself, and it is not settled: it waits on what is paused (`goal-rest.ts`), judged by nobody. */
  const rest = createGoalRest({ ...o, rowOf: goalRow, rowsOf, stateOf, started, conflicts, fixes: landing.openFixes });

  /** **No branch check on work that has not landed**: work not integrated fails the goal whatever the checks say
   *  (`goalCompletion`), so they run only once everything is on the branch; none without a branch. */
  const branchVerdict = (g: { readonly goalId: string; readonly goal: Worktree | null; readonly rows: readonly TaskRow[]; readonly unlanded: readonly string[] }, summary: string): Promise<GoalProof['checks']> => g.goal === null || g.unlanded.length > 0 ? Promise.resolve(null) : verifiedGoal({ ...o, rows: g.rows }, g.goalId, g.goal, summary);

  /** Task outcomes, integration and branch checks decide; a known gap is one task, once, then a note (wave 7). */
  const report = async (goalId: string, goal: Worktree | null): Promise<void> => {
    if (!runningGoal(goalId)) return; const at = await beforeGoalReport(o.store, goalRow(goalId), goal);
    const rows = rowsOf(goalId);
    // The goal is the work you asked for: a review, and the fix a review asked for, are said in the summary but
    // never counted as the goal's own success or failure (R20 review).
    const mine = rows.filter((r) => r.reviewOf === null);
    // A part the user let go none of whose work ever landed (`memory/removed.ts notInGoal`) is not the goal's work.
    const gone = new Map(rows.map((r) => [r.id, notInGoal(o.store, r)]));
    const parts = rows.map((r) => `#${r.id} ${partSaid(gone.get(r.id) ?? null, goalId) ?? taskOutcome({ state: stateOf(r), summary: clip(r.summary, PLAN.predecessorChars) })}`);
    const problems = goal === null ? [] : await landing.notIntegrated(goalId, goal); const verdict = await branchVerdict({ goalId, goal, rows, unlanded: problems }, parts.join(' · '));
    const { notes, red } = landingNotes({ problems, noBranch: goal === null && o.repo !== '', verdict });
    const done = mine.filter((r) => DONE_STATES.has(stateOf(r)) && gone.get(r.id) === null).length;
    // A task you stopped, or removed from the crew, remains failed in the store, but is neither a success nor a failure
    // of the goal's requirements: the goal is read as it stands (`outOfCrew`, the rows `waitedOn` waits on none of).
    const failed = mine.filter((r) => !DONE_STATES.has(stateOf(r)) && !outOfCrew({ ...r, state: stateOf(r) }) && !handedOn(rows, r.id)).length + notes.length;
    // Every part let go with none of it in: not met, nothing failed, and nothing filed to close a gap (`allLetGo`).
    const allGone = allLetGo(mine, gone);
    const gaps: string[] = allGone === '' ? [] : [allGone];
    const state = allGone !== '' ? 'failed' : goalCompletion({ ...o, rows, failed, red, ...gapJoin(goalId), noted: (gap) => gaps.push(`note: ${gap}`) }, goalRow(goalId));
    if (state === 'awaiting') return;
    const judgment: GoalProof['judgment'] = state === 'done' ? { verdict: 'met', gap: '' } : null;
    // Why it failed leads (task row 102): the news a reader is woken with is the summary's head, and the red check's own
    // words sat behind four tasks' lines, past what the chat was told. A green branch is said last.
    // Parts whose record cannot be read hold nothing: the goal is judged from its tasks as they are, and says so.
    const rowsSaid = [partsOrRows(o.store, at.row).unread].filter((u) => u !== '').map((u) => `judged from its tasks as they are: its accepted parts could not be read — ${u}`);
    const said = [...notes, red, ...gaps].filter((w) => w !== '');
    const summary = [...said, ...rowsSaid, ...parts, ...(verdict?.passed === true ? [`goal branch: ${verdict.text}`] : [])].join(' · ');
    await saveGoalReport({ ...o, goal, at, current: () => runningGoal(goalId), proof: { state, summary, report: JSON.stringify({ goalId, tasks: parts, notes: said }), done, failed: failed + Number(red !== ''), notes: notes.length + Number(red !== ''), checks: verdict, judgment } });
  };

  /** Its branch already in main, it is merged (g169, `landed.ts judgedInHome`), never judged from main's tip. */
  const reported = async (goalId: string, goal: Worktree | null): Promise<void> => {
    if (!(await judgedInHome({ store: o.store, bus: o.bus, repo: o.repo }, goalId))) await report(goalId, goal);
  };

  // Its folder gone from the disk is cut again on its branch, or the goal is held (`goal-folder.ts`). `onward` false asks
  // for it only to land in: nothing due, none is cut, and a goal that then goes nowhere has made no folder.
  const folder = (goalId: string, onward = true): Promise<Worktree | null> => goalFolder({ ...o, due: onward ? null : (at) => landing.due(goalId, at) }, goalId, checkoutOf(goalId)); const landWork = async (goalId: string, onward = true): Promise<Worktree | null> => { const goal = await folder(goalId, onward); if (goal !== null) await landing.land(goalId, goal); return goal; }; const runningGoal = (goalId: string): boolean => !stopped && goalRow(goalId)?.state === 'running'; const finish = async (goalId: string): Promise<void> => {
    if ((await rest.rested(goalId)) || !runningGoal(goalId) || !settled(goalId)) return;
    // Everything is terminal — but a task that finished while the last pass was landing is not integrated yet, and
    // landing it may file a fix task. A goal is finished only once nothing is left to land (E29 caught this).
    const goal = await landWork(goalId);
    // A task of it stopped: it waits on that task — finished once it is carried on (plan step 3).
    if (!runningGoal(goalId)) return; if (!settled(goalId)) { advance(goalId); return; }
    if (await conflicts.finish(goalRow(goalId), rowsOf(goalId), stateOf)) return;
    await reported(goalId, goal);
  };

  // Landing first, then launching: a dependent must start from a goal branch that already holds its predecessors.
  const halted = (goalId: string): boolean => stopped || holdsWork(goalRow(goalId)) || goalShut(goalRow(goalId)) !== null; const canLand = (goalId: string): boolean => goalShut(goalRow(goalId)) === null;
  const step = async (goalId: string): Promise<void> => {
    if (!canLand(goalId)) return;
    await landWork(goalId, false);
    // A goal awaiting you starts nothing more: its parked tasks — or its ceiling — are the reason, and launching
    // past them was the pause that stopped nothing (R20 pass 6, B5). What already finished still lands above. One
    // awaiting only its completion judge (a goal from before wave 7) is no pause: the work it has goes on.
    // One whose unfinished work is all paused has nothing to spend on: it waits, its ceiling unasked (`goal-rest.ts`).
    if (halted(goalId) || (await rest.restedUnasked(goalId))) return;
    if (!(await withinCeiling({ store: o.store, bus: o.bus, asker: o.asker, repo: o.repo, dial: o.profile, goal: owner }, goalId, rowsOf(goalId), { asked, listed }))) return;
    // The ceiling's card is a question, and the goal ran on while it was up: two parks in that time paused it, and a
    // yes to spending is not a yes past them (R20 pass 7 review), nor past a drop (`goalShut`).
    if (halted(goalId)) return;
    const goal = await folder(goalId), landed = await landing.integratedIds(goalId, goal);
    const ready: Ready = { rows: rowsOf(goalId), from: goal?.branch ?? null, landed };
    // A review, and the fix a review asks for, are started by the review loop that filed them (A3). A task that
    // already has a worker is not started again, whoever resumed it (R20 review).
    for (const row of ready.rows.filter((r) => r.state === 'queued' && r.workerId === null && !started.has(r.id) && o.running?.(r.id) !== true && goalStarts(r))) launch(row, ready);
    await finish(goalId);
  };

  /** Goals checked again by hand (`/recheck`): their tasks as they are, so their next finish files no gap task. */
  const checkOnly = new Set<string>();
  const gapJoin = (goalId: string): { readonly join?: Goals['join'] } => (checkOnly.delete(goalId) ? {} : { join: joined });
  const reopen = (goalId: string): boolean => rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'running', fromStates: ['awaiting', 'running', 'done', 'failed'] }));
  // Carrying on approves no new plan: keep the approval feed and the existing tasks' drafts intact.
  const resumeWaiting = (goalId: string, taskId?: string): boolean => {
    if (!waitsOn(goalRow(goalId), taskId)) return false;
    if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'running', fromStates: ['awaiting'], summary: '' }))) return false; o.bus.emit({ type: 'goal.resumed', goalId }); return true; };
  const joined: Goals['join'] = (goalId, brief, mode, input = []) => joinGoal({ row: goalRow(goalId), file: (b, m) => {
    const meta = joinOptions(input), after = dependencyGoal(o.store, goalId, meta.dependsOn);
    return after.ok ? fileTask(goalId, b, m, { ...meta, dependsOn: [...new Set(meta.dependsOn)] }) : after;
  }, reopen: () => resumeWaiting(goalId) || reopen(goalId), advance: () => { advance(goalId); } }, goalId, brief, mode);
  const landed = (goalId: string): void => { if (landedOn.delete(goalId) && goalRow(goalId)?.state === 'failed') reopen(goalId); };
  const advance = (goalId: string): void => { if (stopped) return; const next = (chains.get(goalId) ?? Promise.resolve()).then(() => { if (!stopped) landed(goalId); return shutdown.run(() => step(goalId)).catch((first: unknown) => { log(`${ADVANCE_FAILED}${String(first)} — trying once more`); return stopped ? undefined : shutdown.run(() => step(goalId)); }); }).catch((error: unknown) => { const reason = `${ADVANCE_FAILED}${String(error)} — /resume ${goalId} to carry on`; const recorded = attempt(() => { const goal = goalRow(goalId); if (stopped || goal?.state !== 'running') { log(reason); return; } const saved = o.store.writeRowEvent({ kind: 'goal', id: goalId, expectedState: 'running', patch: { state: 'awaiting', fromStates: ['planning', 'awaiting', 'running'], summary: reason } }, { type: 'goal.waiting', goalId, taskId: '', reason, words: goal.owner, repo: goal.repo ?? '', at: Date.now() }, (event) => { const told = attempt(() => { o.bus.inject(event); }); if (!told.ok) log(`${reason} — could not deliver the hold: ${String(told.error)}`); }); if (!saved.ok) throw saved.error; });
      if (!recorded.ok) attempt(() => { log(`${reason} — could not record the hold: ${String(recorded.error)}`); }); }); chains.set(goalId, next); };

  /** The goal's branch exists before its first task does, so every task starts from it (§11m). Without a repo
   *  (tests, a boot outside a checkout) there is nothing to integrate into and the goal simply runs its tasks.
   *  A branch that could not be made is said out loud, here and in the goal's report (R20 review). */
  const openBranch = async (goalId: string, expected: string): Promise<void> => {
    if (o.repo === '' || checkoutOf(goalId) !== null) return;
    const opened = await openGoalBranch({ store: o.store, repo: o.repo, rules: o.rules(goalId), fresh: { bus: o.bus, asker: o.asker, dial: o.profile, goalId } }, goalRow(goalId)?.line ?? goalId);
    if (!stillAccepted(goalId, expected)) return;
    if (opened.ok) {
      o.store.updateGoal(goalId, { worktree: opened.value.path, branch: opened.value.branch, base: opened.value.base });
      return;
    }
    o.store.updateGoal(goalId, { summary: `no goal branch (${clip(opened.error.message, PLAN.predecessorChars)}): tasks run, nothing is integrated` });
    o.bus.emit({ type: 'goal.landed', goalId, taskId: '', outcome: 'conflict', detail: `no goal branch: ${clip(opened.error.message, PLAN.predecessorChars)}`, fixTaskId: '' });
  };

  /** Approving is also the answer to "how much may it do": option 1 runs the crew unattended, option 2 keeps a
   *  card on every edit. The dial moves with the plan, so nobody has to remember to set it (§12 phase 3). */
  // The accepted plan — restored, edited or answered — names the copies, made again from the goal's words: an input
  // gone since it was planned is read from the copy filed then, and one never copied stays as written (`goalInputs`).
  const planHeld = (id: string): boolean => { const g = goalRow(id); return stopped || goalShut(g) !== null || (g !== null && pausedGoal(g)); };
  /** The approval still stands: the goal is as the card showed it, and nothing has stopped, dropped or paused it. */
  const stillAccepted = (goalId: string, expected: string): boolean => { const g = goalRow(goalId); return g !== null && !planHeld(goalId) && goalApprovalBasis(o.store, g) === expected; };
  const approve = async (goalId: string, { plan: shown, profile, here, acceptance }: Approved): Promise<void> => {
    // A plan approved after its goal was dropped, before or while its branch opens, files nothing and fails nothing (`goalShut`).
    const g = goalRow(goalId); if (g === null || acceptance?.plan !== JSON.stringify(shown) || !stillAccepted(goalId, acceptance.expected)) return;
    const { expected } = acceptance, accepted = structuredClone(shown), inputs = await goalInputs(o, goalId, [g.line, g.owner], 'again');
    if (!stillAccepted(goalId, expected)) return;
    if (!inputs.ok) { fail(goalId, inputs.error); return; }
    const plan = planWithInputs(accepted, inputs.value);
    o.setProfile(profile, { here: here === o.dialMoves() }); await openBranch(goalId, expected);
    if (planHeld(goalId)) return;
    const filed = filePlanTasks({ ...o, approval: { expected, accepted } }, goalId, plan);
    if (filed.ok) advance(goalId); else if (stillAccepted(goalId, expected)) fail(goalId, filed.error);
  };

  /** **The pieces the chat listed go up on the card** (wave 7): the row keeps them from its filing, and the card shows
   *  them naming the copies of the outside inputs their words name (`goalInputs`) — one missing fails the goal before
   *  anything is filed. A goal from before wave 7, filed with no list, runs its line as one task, and says so. */
  const run = async (g: Pick<GoalRow, 'id' | 'line' | 'owner'>): Promise<void> => {
    const inputs = await goalInputs(o, g.id, [g.line, g.owner]);
    if (stopped || discardGoalPlan(o.store, g.id)) return;
    if (!inputs.ok) { fail(g.id, inputs.error); return; }
    const kept = parsePlan(goalRow(g.id)?.plan ?? null), asked = inputs.value(g.line);
    const whole = { tasks: singlePlan(asked, 'implement').tasks.map((t) => ({ ...t, line: asked.split('\n')[0] ?? '', carries: [asked] })) };
    const plan = planWithInputs(kept ?? whole, inputs.value);
    const note = kept === null ? OLD_GOAL : '';
    // The card retains a late answer under the user's pause without approving or starting it.
    const approved = await card(g.id, g.line, plan, note); if (approved !== null) await approve(g.id, approved);
  };
  const preparing = pendingPlans();

  /** After a restart nothing else would ever land, report or answer these: a running goal is chased on, and a card
   *  that was still up goes back up with the plan it showed. Terminal goals are left exactly as they are (R20 review). */
  const revive = (g: GoalRow): void => {
    if (g.state === 'running') {
      const rows = rowsOf(g.id);
      // Carried on past a conflict whose question was still up: that question is asked again, the work going on.
      if (conflicts.leftAsked(g, rows, stateOf)) void preparing.track(shutdown.run(() => conflicts.reoffer(g, rowsOf(g.id), stateOf) ?? Promise.resolve()));
      advance(g.id);
    }
    else if (g.state === 'planning') void preparing.run(g.id, () => shutdown.run(() => run(g)));
    else if (g.state === 'awaiting') void preparing.track(shutdown.run(() => reoffer(g)));
  };

  // A goal that already has tasks was parked, not carded: re-carding it would file its tasks a second time, and
  // running it would spend past what stopped it (R20 review, M3). Restore the reason before offering any plan.
  const restoreTasks = (g: GoalRow): boolean => {
    if (rowsOf(g.id).length === 0) return false;
    // A goal its parked tasks paused before that pause was retired (2026-12-13) carries on; its tasks wait as they were.
    const restored = pausedByParks(g.summary) && rowSaved(o.bus, g.id, o.store.updateGoal(g.id, { state: 'running', fromStates: ['awaiting'], summary: 'carried on after a restart' })); if (restored) advance(g.id);
    // A goal waiting on a task keeps that row: that task resuming or starting carries it on.
    // A goal you paused stays paused by you: only your `/resume g1` carries it on (S197).
    if (restored || waitsOn(g) || pausedGoal(g) || g.summary.startsWith(ADVANCE_FAILED)) return true;
    asked.add(g.id); o.store.updateGoal(g.id, { summary: 'parked at its ceiling before the restart — /resume one of its tasks to carry on' }); return true;
  };

  /** A revived card: the plan the row carries, or its line as one task where the row never got one (`run`). */
  const reoffer = async (g: GoalRow): Promise<void> => {
    if (stopped || pausedGoal(g)) return; if (awaitsGoalJudgment(g)) return;
    const pending = conflicts.reoffer(g, rowsOf(g.id), stateOf); if (pending !== null) return pending; if (restoreTasks(g)) return;
    const plan = parsePlan(g.plan);
    if (plan === null) return preparing.run(g.id, () => shutdown.run(() => run(g)));
    const approved = await card(g.id, g.line, plan, 'this card was still up when briefy restarted');
    if (approved !== null) await approve(g.id, approved);
  };

  const goalOf = (taskId: string): string | null => taskIn(o.store, taskId)?.goalId ?? null;

  /** A goal parked at its ceiling comes back only when the developer resumes one of its tasks — an explicit
   *  `task.started` under an `awaiting` goal — and the ceiling question is asked again at the next overrun. */
  const onStarted = (taskId: string): void => {
    const goalId = goalOf(taskId);
    if (goalId === null) return;
    if (ranOn(o.store, goalRow(goalId), taskId)) return;
    if (owner.onStart(goalId, taskId) || goalRow(goalId)?.state !== 'awaiting' || !asked.has(goalId)) return;
    asked.delete(goalId);
    rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'running', fromStates: ['awaiting'], summary: `resumed by you at task #${taskId}` }));
  };

  /** task.resumed is emitted before run takes ownership, and task.paused before it gives it up: observe its promise after
   *  that call returns. */
  const whenOver = (taskId: string, look: () => void): void => { if (o.whenIdle !== undefined) void preparing.track(shutdown.run(async () => { await Promise.resolve(); await o.whenIdle?.(taskId); if (!stopped) look(); })); };
  /** Forget a resumed task's old ending; only a task this goal waits on carries it on. Runner ownership is checked when
   *  dispatching, since a resumed run may be refused before a worker starts — and paused again, its goal waits again. */
  const onResumed = (taskId: string): void => { const goalId = goalOf(taskId); if (goalId === null) return; outcome.delete(taskId); started.delete(taskId); if (!resumeWaiting(goalId, taskId)) return; advance(goalId);
    whenOver(taskId, () => { const row = taskIn(o.store, taskId); if (rest.resting(goalId) || (goalRow(goalId)?.state === 'running' && row?.state === 'queued' && row.workerId === null && o.running?.(taskId) !== true)) advance(goalId); }); };

  const owner = createOwnerPause({ store: o.store, bus: o.bus, rowOf: goalRow, rowsOf, asked, tasks: o.tasks, carryOn: (goalId) => {
    const g = goalRow(goalId); if (g !== null && rowsOf(goalId).length === 0) { if (!preparing.has(goalId)) void preparing.track(shutdown.run(() => reoffer(g))); return; } advance(goalId); } });

  /** A task this goal waited on that ended instead — stopped by you while paused — is nothing to wait on (`goal-rest.ts`). */
  const onSettled = (taskId: string, settled: 'done' | 'failed'): void => {
    outcome.set(taskId, settled);
    const goalId = goalOf(taskId);
    if (goalId === null) return;
    if (settled === 'done') { unblock({ store: o.store, bus: o.bus, rows: rowsOf(goalId), stateOf, goal: goalRow(goalId), forget: [started, outcome] }, taskId); landedOn.add(goalId); }
    resumeWaiting(goalId, taskId); advance(goalId);
  };

  /** A pause the day's ceiling took is at rest until a `/resume`: the goal steps on to wait on it, as it did when that
   *  hold was a failure (S115, E47). So does any pause a task waits on only for a shared file (S264), and the one that
   *  leaves nothing of the goal moving (`goal-rest.ts`) — once its run is over, where that is still ending. Any other
   *  pause leaves the goal where it is. */
  const onPaused = (taskId: string): void => {
    outcome.delete(taskId);
    const goalId = goalOf(taskId); if (goalId === null) return;
    if (!owner.landed(goalId, taskId) && (rest.resting(goalId) || rowsOf(goalId).some((r, _, rows) => (r.id === taskId && heldToday(r, stateOf)) || (r.state === 'queued' && turnsOf(rows, r).includes(taskId))))) advance(goalId);
    whenOver(taskId, () => { if (rest.resting(goalId)) advance(goalId); });
  };

  /** **A task that leaves the crew is nothing to wait on**: the goal runs on to its report, as for a task you stopped. */
  const onLeft = (taskId: string): void => { const goalId = goalOf(taskId);
    if (goalId !== null && leftOn(o.store, goalRow(goalId), taskId)) advance(goalId); };
  /** Nor is one whose own pull request merged while its goal waited on it. */
  const onMerged = (taskId: string): void => { const goalId = goalOf(taskId); if (goalId !== null && resumeWaiting(goalId, taskId)) advance(goalId); };
  /** The phone that started a task this goal waits on was cut off: the wait is said anew, as only the user starts that task again. */
  const onCut = (taskId: string): void => {
    const goalId = goalOf(taskId);
    if (goalId !== null && waitsOn(goalRow(goalId), taskId)) void preparing.track(shutdown.run(async () => { await conflicts.finish(goalRow(goalId), rowsOf(goalId), stateOf); }));
  };
  const onGone = (e: Stamped): void => { if (e.type === 'task.alert' && e.kind === 'cut-off') onCut(e.taskId); else if (e.type === 'task.dismissed') onLeft(e.taskId); else if (e.type === 'task.merged') onMerged(e.taskId); };

  const unsubscribe = o.bus.subscribe((e) => {
    retainResume({ store: o.store, bus: o.bus }, e);
    if (e.type === 'task.resumed') onResumed(e.taskId);
    else if (e.type === 'task.started') onStarted(e.taskId);
    else if (e.type === 'task.done') onSettled(e.taskId, 'done');
    // A pause is not a failure: the task is waiting for you, and its goal waits with it (R20 review).
    else if (pauseLanded(e)) onPaused(e.taskId);
    else if (e.type === 'task.failed') onSettled(e.taskId, 'failed');
    else onGone(e);
  });

  const kill = (goalId: string): Result<string, string> => killGoal({ ...o, rowOf: goalRow, rowsOf, stateOf }, goalId);

  return { owns: (id) => !stopped && (preparing.has(id) || chains.has(id)),
    kill, pause: owner.pause, unpause: (id, by) => { const g = goalRow(id); if (g?.state === 'awaiting' && g.heldBy !== 'user' && g.summary.startsWith(ADVANCE_FAILED)) { const saved = o.store.updateGoal(id, { state: 'running', fromStates: ['awaiting'], summary: '' }); if (!rowSaved(o.bus, id, saved)) return err(saved.error.message); o.bus.emit({ type: 'goal.resumed', goalId: id }); advance(id); return ok(`${g.line} carries on`); }
      return g !== null && pausedGoal(g) ? owner.unpause(id, by) : retryInitialPlan(o, g, preparing, (row) => shutdown.run(() => run(row))) ?? owner.unpause(id, by); }, relaunch: (taskId, cleared) => backToGoal({ store: o.store, bus: o.bus }, taskId, (goalId) => { started.delete(taskId); advance(goalId); }, cleared),
    join: joined,
    recheck: (goalId) => recheckGoal({ row: goalRow(goalId), reopen: () => reopen(goalId), advance: () => { checkOnly.add(goalId); advance(goalId); } }, goalId),
    reviewed: (taskId) => { if (stopped) return; const goalId = goalOf(taskId); if (goalId !== null) advance(goalId); },
    resume: () => {
      const goals = o.store.goals();
      if (!goals.ok) return;
      for (const goal of goals.value) revive(goal);
    },
    plan: (line, plan, owner = line, from) => planParentGoal(o.store, { line, plan, owner, ...from }, (id) => { void preparing.run(id, () => shutdown.run(() => run(goalRow(id) ?? { id, line, owner }))); }, { unattended: o.profile() === 'full-auto' }),
    stop: () => { if (stopped) return; stopped = true; conflicts.stop(); unsubscribe(); card.stop(); shutdown.stop(); }, whenIdle: async () => { do { const pending = [...chains]; await Promise.all([preparing.whenIdle(), ...pending.map(([, chain]) => chain)]); for (const [id, chain] of pending) if (chains.get(id) === chain) chains.delete(id); } while (chains.size > 0 || preparing.busy()); await shutdown.drain(); },
  };
};
