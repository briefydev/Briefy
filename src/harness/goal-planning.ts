// S230: a completed investigation feeds the goal's own planner before docs. Its source and pending plan are
// stored together: a restart offers that plan again, never loses it or asks the planner for the same source twice.
import { fileParentGoal } from './accounting-parent.js';
import { filePlanTasks, goalApprovalBasis, taskContinuationBasis } from './goal-plan-filing.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { z } from 'zod';
import { BRIEF, PLAN } from '../core/budgets.js';
import { fields, parsed } from '../core/json.js';
import { parsePlan, singlePlan, type Plan } from '../core/goal.js';
import { asMode, modeOf } from '../core/intent.js';
import { err, ok, type Result } from '../core/result.js';
import { log } from '../core/log.js';
import { taskIn, taskRows, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import { handoff } from '../workers/handoff.js';
import { emptyCheckpoint, parseWorkerOutput } from '../workers/report.js';
import { gitIn } from '../workers/worktree.js';
import { localMinute } from '../core/time.js';
import { causeOf } from './cause.js';
import { outOfCrew } from './crew.js';
import { CARRIES_ON, CARRIES_WHOLE, carrier, handedOn, mayHandOn } from './goal-block.js';
import { fileAloneRemainder } from './alone-remainder.js';
import type { GoalsOptions } from './goals.js';
import { clip, DONE_STATES } from './landing.js';
import { parseCheckpoint } from './legs.js';
import { STAT_LINES } from './results.js';
import { CAP_HANDOFF, overItsCap } from './watch.js';
import { goalInputs, planWithInputs, type GoalInputs } from './goal-external-files.js';
import { foundLines } from './findings.js';
import type { Approved, PlanCard } from './plan-card.js';
import type { Planner, PlanResult } from './planner.js';
import { GOAL_OVER } from './goal-pause.js';
import { windowShut } from './quota.js';
import { rowSaved } from './row-news.js';

export { goalInputs, planWithInputs } from './goal-external-files.js';

/** **The planner, said on the bus while it works** (g139, 2026-10-23): once as it starts and once a step, so the chat and
 *  the board show the goal planning on every front until its card comes, including a worker reading the code. */
export const planningOf = (o: Pick<GoalsOptions, 'bus' | 'planner'>, goalId: string, line: string): Planner => (asked, owner, followup) => {
  const step = (text: string): void => { o.bus.emit({ type: 'goal.planning', goalId, line, step: text }); };
  step('');
  return o.planner(asked, owner, { ...followup, step, goalId });
};

/** Input failures stop before the planner; only a model failure may fall back to a single task (R21), carrying your words. */
export const initialGoalPlan = async (o: Pick<GoalsOptions, 'repo' | 'planner' | 'bus'>, { id: goalId, line, owner }: Pick<GoalRow, 'id' | 'line' | 'owner'>): Promise<Result<{ readonly plan: Plan; readonly note: string }, string>> => {
  const inputs = await goalInputs(o, goalId, [line, owner]);
  if (!inputs.ok) return inputs;
  const asked = inputs.value(line), said = inputs.value(owner);
  const answer = await planningOf(o, goalId, line)(asked, said);
  const planned = answer.ok && answer.value.tasks.length === 0 ? err('the planner returned an empty initial plan') : answer;
  const headline = asked.split('\n')[0] ?? '';
  const plan = planned.ok ? planned.value : { tasks: singlePlan(asked, modeOf(headline, { goalFallback: true })).tasks.map((task) => task.mode === 'implement' ? { ...task, line: headline, carries: [asked, ...(asked.includes(said) ? [] : [said])] } : task) };
  return ok({ plan: planWithInputs(plan, inputs.value), note: planned.ok ? '' : `the planner did not answer (${clip(planned.error, PLAN.predecessorChars)}) — this runs as one task` });
};

/** A planner already answering cannot be stopped; its answer cannot revive a goal that is over (S240). */
export const discardGoalPlan = (store: Pick<Store, 'goals'>, goalId: string): boolean => {
  const rows = store.goals();
  const goal = rows.ok ? rows.value.find((g) => g.id === goalId) : undefined;
  if (goal === undefined || !GOAL_OVER.has(goal.state)) return false;
  log(`goal ${goalId} is ${goal.state}: dropped late plan`);
  return true;
};

export { filePlanTasks } from './goal-plan-filing.js';

const progressSchema = z.object({ plannedFrom: z.array(z.string()), pending: z.boolean(), retry: z.boolean() });
type Progress = z.infer<typeof progressSchema>;
const EMPTY: Progress = { plannedFrom: [], pending: false, retry: false };
const savedReport = (g: GoalRow | null): Record<string, unknown> => fields(parsed(g?.report ?? ''));
const progressOf = (g: GoalRow): Progress | null => {
  const saved = progressSchema.safeParse(savedReport(g)['followup'] ?? EMPTY);
  return saved.success ? saved.data : null;
};

/** The goal's own completed and landed investigations, including those an earlier follow-up already used. */
const investigationsOf = (rows: readonly TaskRow[], landed: ReadonlySet<string>, stateOf: Options['stateOf']): readonly TaskRow[] =>
  rows.filter((r) => r.mode === 'investigate' && r.reviewOf === null && DONE_STATES.has(stateOf(r)) && landed.has(r.id));

/** Its diff as `--stat` says it: the first files and the line that totals them, never a list as long as the change. */
const statOf = async (at: string, row: TaskRow): Promise<string> => {
  const ends = [row.base ?? '', row.branch ?? ''];
  if ([at, ...ends].includes('')) return 'its diff: it has no branch, so nothing of it was committed';
  const range = ends.join('..');
  const stat = await gitIn(at, ['diff', '--stat', range]);
  if (!stat.ok) return `its diff, ${range}, could not be read: ${stat.error.message}`;
  const lines = stat.value.split('\n');
  return `its diff, ${range}:\n${[...lines.slice(0, Math.min(STAT_LINES, lines.length - 1)), ...lines.slice(-1)].join('\n')}`;
};

/** **What a task stopped at its cap hands on** (Dependable, part 15): what it did and what it left, short — its last
 *  checkpoint and its diff — so the tasks that carry it on start in fresh sessions, never in its conversation again.
 *  The line naming it leads (`goal-block.ts CARRIES_ON`), and the checkpoint is cut to a brief's handoff segment. */
const capHandoff = async (repo: string, row: TaskRow): Promise<string> => {
  const line = row.brief.split('\n')[0] ?? '';
  const cp = parseCheckpoint(row.checkpoint) ?? emptyCheckpoint({ goal: line, remaining: [line] });
  const head = `${CARRIES_ON}${row.id}, stopped at its cap (${clip(row.summary, PLAN.predecessorChars)}). You start from its branch ${row.branch ?? ''}, which holds its commits: build on them, never redo them.`;
  return [head, await statOf(repo === '' ? row.worktree ?? '' : repo, row), clip(handoff(cp, null).text, BRIEF.handoff)].join('\n');
};


/** The planner's ask for what a capped task left: smaller tasks, none of it done again. */
const leftLine = (g: GoalRow, rows: readonly TaskRow[], row: TaskRow, handed: string): string => [
  g.line,
  `Task #${row.id} stopped at its cap with work left. Plan only what it left, as one or more tasks each smaller than it was, so each finishes well inside the cap. Its commits are kept and every task you plan starts from them: do not repeat what it did.`,
  `Already filed for this goal:\n${rows.map((r) => `#${r.id}: ${r.brief.split('\n')[0] ?? ''}`).join('\n')}`,
  handed,
].join('\n\n');

/** The planner's tasks for a capped task's rest — or, where it gave none, that task's own line as one, and why. */
const restOf = (planned: Result<Plan, string>, row: TaskRow): { readonly plan: Plan; readonly why: string } => {
  const plan = planned.ok ? parsePlan(planned.value, { allowEmpty: true }) : null;
  if (plan !== null && plan.tasks.length > 0) return { plan, why: '' };
  return { plan: singlePlan(row.brief.split('\n')[0] ?? '', asMode(row.mode)), why: planned.ok ? 'the planner returned no tasks for it' : `the planner did not answer (${planned.error})` };
};

type Options = Pick<GoalsOptions, 'store' | 'bus' | 'planner' | 'pin' | 'repo' | 'start'> & {
  readonly rowOf: (id: string) => GoalRow | null;
  readonly rowsOf: (id: string) => readonly TaskRow[];
  readonly stateOf: (row: TaskRow) => string;
  readonly card: PlanCard;
  readonly approve: (id: string, approved: Approved) => Promise<void>;
  readonly advance: (id: string) => void;
};

export const createGoalPlanning = (o: Options): {
  readonly finish: (g: GoalRow | null, landed: ReadonlySet<string>) => Promise<boolean>;
  readonly reoffer: (g: GoalRow) => Promise<void> | null;
  readonly resume: (id: string) => Result<string, string> | null;
  readonly report: (g: GoalRow | null, value: Record<string, unknown>) => string;
  readonly filed: (g: GoalRow | null) => string;
  /** A task stopped at its cap: file its rest on the goal, or as a standalone task — and whether a rest is left to hand on
   *  in the goal's next step, which is then taken before anything behind it is started or blocked. */
  readonly handOn: (g: GoalRow | null, taskId?: string) => Promise<boolean>;
  /** Whether one of these rows stopped at its cap with its rest still to hand on. */
  readonly capped: (rows: readonly TaskRow[]) => boolean;
} => {
  const offering = new Set<string>();
  /** A planner turn runs on a worker's login (`booted.ts goalsOf`): a shut window there is the vendor's "not yet", said
   *  with its reset, never "the planner could not answer" (10 goals on 10-30 hid "try again at Nov 4th … 2:01 PM"). */
  const plannerFailed = (failed: { readonly error: string; readonly vendor?: true }): string => {
    const shut = failed.vendor === true ? windowShut(failed.error) : null;
    if (shut === null) return `the planner could not answer (${failed.error})`;
    // Where no date of it is read, its own words stand: they may name a reset this reads none of.
    return `the planner's login is out of usage ${shut.resetsAt === null ? `(${failed.error})` : `until ${localMinute(shut.resetsAt)}`}`;
  };
  const report = (g: GoalRow | null, value: Record<string, unknown>): string => JSON.stringify({ ...savedReport(g), ...value });
  const waiting = (g: GoalRow, why: string, progress?: Progress): void => {
    const reason = `remaining work: ${why} — /resume ${g.id} to try again`;
    if (!rowSaved(o.bus, g.id, o.store.updateGoal(g.id, { state: 'awaiting', fromStates: ['planning', 'awaiting', 'running'], summary: reason, ...(progress === undefined ? {} : { report: report(g, { followup: { ...progress, retry: true } }) }) }))) return;
    o.bus.emit({ type: 'goal.waiting', goalId: g.id, taskId: '', reason, words: g.line });
  };
  const offer = async (g: GoalRow): Promise<void> => {
    if (offering.has(g.id)) return;
    offering.add(g.id);
    try {
      const plan = parsePlan(g.plan, { allowEmpty: true });
      if (plan === null) { waiting(g, 'the saved follow-up plan is invalid'); return; }
      const approved = await o.card(g.id, g.line, plan, 'remaining work from the completed investigation');
      if (approved !== null) await o.approve(g.id, approved);
    } catch (error) {
      waiting(o.rowOf(g.id) ?? g, `the follow-up plan could not be approved (${String(error)})`);
    } finally {
      offering.delete(g.id);
    }
  };
  const save = async (g: GoalRow, row: TaskRow, progress: Progress, plan: Plan): Promise<boolean> => {
    const next: Progress = { plannedFrom: [...progress.plannedFrom, row.id], pending: plan.tasks.length > 0, retry: false };
    // One row write makes the source marker and its plan durable before the card or any task is filed.
    const saved = o.store.updateGoal(g.id, { plan: JSON.stringify(plan), report: report(g, { followup: next }), ...(next.pending ? { state: 'awaiting', fromStates: ['planning', 'awaiting', 'running'], summary: `remaining work from investigation #${row.id}: awaiting plan approval` } : {}) });
    if (!saved.ok) { waiting(g, `the follow-up plan could not be saved (${saved.error.message})`, progress); return true; }
    if (next.pending) { const current = o.rowOf(g.id); if (current !== null) await offer(current); }
    return next.pending;
  };
  const investigate = async (g: GoalRow, row: TaskRow, progress: Progress, landed: ReadonlySet<string>): Promise<boolean> => {
    const rows = o.rowsOf(g.id);
    const findingCarries = new Map<string, string>();
    const reports: string[] = [];
    for (const source of investigationsOf(rows, landed, o.stateOf)) {
      const output = parseWorkerOutput(source.report);
      if (output?.kind !== 'report') { waiting(g, `#${source.id} has no usable investigation report`, progress); return true; }
      const findings = output.findings.map((f, i) => ({ id: `F${String(findingCarries.size + i + 1)}`, ...f }));
      for (const f of findings) findingCarries.set(f.id, foundLines([f]).join('\n'));
      reports.push(`Investigation #${source.id} report:\n${JSON.stringify({ summary: output.summary, decisions: output.decisions, findings, notes: output.notes ?? '' })}`);
    }
    const investigation = reports.join('\n\n');
    const line = [
      g.line,
      'Plan only the work this goal still needs after this investigation. Do not repeat completed or already planned work. Return {"tasks":[]} if nothing remains.',
      'Keep conflicting rows as findings and plan the buildable rows. A conflict finding does not fail the investigation or block independent work; leave that row for the developer to decide.',
      `Already landed:\n${rows.filter((r) => landed.has(r.id) && DONE_STATES.has(o.stateOf(r))).map((r) => `#${r.id}: ${r.brief.split('\n')[0] ?? ''}`).join('\n')}`,
      `Already filed for this goal:\n${rows.map((r) => `#${r.id} ${o.stateOf(r)}: ${r.brief.split('\n')[0] ?? ''}`).join('\n')}`,
      investigation,
    ].join('\n\n');
    // Only the goal's own words are staged: a worker's report names its own checkout, which is no input of the goal's.
    const inputs = await goalInputs(o, g.id, [g.line, g.owner], 'again');
    if (!inputs.ok) { waiting(g, inputs.error, progress); return true; }
    const planned = await o.planner(inputs.value(line), inputs.value(g.owner), { report: inputs.value(investigation), findings: findingCarries, goalId: g.id }).catch((error: unknown) => err(String(error)));
    return settle(g, { row, progress }, planned, inputs.value);
  };
  const settle = (g: GoalRow, at: { readonly row: TaskRow; readonly progress: Progress }, planned: PlanResult, inputs: GoalInputs): boolean | Promise<boolean> => {
    if (discardGoalPlan(o.store, g.id) || o.rowOf(g.id)?.state !== 'running') return true;
    if (!planned.ok) { waiting(g, plannerFailed(planned), at.progress); return true; }
    const plan = parsePlan(planned.value, { allowEmpty: true });
    if (plan === null) { waiting(g, 'the planner returned an invalid plan', at.progress); return true; }
    return save(g, at.row, at.progress, planWithInputs(plan, inputs));
  };
  /** A task of the goal its leg cap or token budget stopped (`cause.ts` 'budget') whose rest nothing carries on yet, and
   *  may still be handed on (`mayHandOn`). */
  const cappedTask = (rows: readonly TaskRow[], r: TaskRow): boolean =>
    r.reviewOf === null && o.stateOf(r) === 'failed' && causeOf(r.summary) === 'budget' && overItsCap(r.summary) && !outOfCrew(r) && !handedOn(rows, r.id) && mayHandOn(rows, r);
  const cappedOf = (rows: readonly TaskRow[]): TaskRow | undefined => rows.find((r) => cappedTask(rows, r));
  /** **A capped task hands its rest on, never resumed with its whole history** (Dependable, part 15): the planner files
   *  what it left as smaller tasks on its goal, each with the handoff and from its branch (`goals.ts launch`). A planner
   *  that cannot answer never holds the rest: it goes on as one task, and its brief says why. */
  const handOn = async (g: GoalRow | null, taskId?: string): Promise<boolean> => {
    if (g === null && taskId !== undefined) { await handOnAlone(taskId); return false; }
    const rows = runningRows(g);
    const row = cappedOf(rows);
    if (g === null || row === undefined || handing.has(row.id)) return false;
    handing.add(row.id);
    try { await carryOn(g, rows, row); } finally { handing.delete(row.id); }
    return leftToHandOn(g.id, row.id);
  };
  const runningRows = (g: GoalRow | null): readonly TaskRow[] => (g?.state === 'running' ? o.rowsOf(g.id) : []);
  /** The capped tasks whose rest was planned from a goal, or a row, that changed meanwhile. */
  const replanned = new Set<string>();
  /** Another capped task is next; this one, its rest unfiled as the goal changed meanwhile, is planned for once more. A
   *  second change waits for you: every ask is paid for. */
  const leftToHandOn = (goalId: string, handedId: string): boolean => {
    const g = o.rowOf(goalId), left = cappedOf(runningRows(g));
    if (g === null || left === undefined) return false;
    if (left.id !== handedId) return true;
    if (replanned.has(left.id)) { waitForRemainder(g, `#${left.id} stopped at its cap and the goal changed each time its rest was planned`); return false; }
    replanned.add(left.id);
    log(`goal ${goalId}: changed while the rest of #${left.id} was planned: planned once more`);
    return true;
  };
  /** The capped tasks being handed on now: a second pass while the planner answers files nothing again. */
  const handing = new Set<string>();
  /** A task of no goal that ended on its near-cap closing turn (`parking.ts nearCapEnd`), also one that crossed a cap
   *  as it committed, read as a goal's capped task is (`cappedTask`). */
  const handOnAlone = async (taskId: string): Promise<void> => {
    const row = taskIn(o.store, taskId);
    if (row?.goalId !== null || !row.summary.startsWith(CAP_HANDOFF) || handing.has(taskId)) return;
    const rows = taskRows(o.store).filter((r) => r.repo === row.repo);
    if (!cappedTask(rows, row)) return;
    handing.add(taskId);
    try { await fileAloneRemainder({ ...o, file: filePlanTasks, handoff: capHandoff }, row); } finally { handing.delete(taskId); }
  };
  const waitForRemainder = (g: GoalRow, reason: string): void => { waiting(g, reason, progressOf(g) ?? EMPTY); };
  const continuationHeld = (g: GoalRow, row: TaskRow, expected: string, expectedSource: string): boolean => {
    const current = o.rowOf(g.id);
    const source = taskIn(o.store, row.id);
    return source !== undefined && taskContinuationBasis(source) === expectedSource && current !== null && goalApprovalBasis(o.store, current) === expected && !handedOn(o.rowsOf(g.id), row.id);
  };
  const carryOn = async (g: GoalRow, rows: readonly TaskRow[], row: TaskRow): Promise<void> => {
    const expected = goalApprovalBasis(o.store, g), expectedSource = taskContinuationBasis(row);
    const handed = await capHandoff(o.repo, row);
    if (!continuationHeld(g, row, expected, expectedSource)) return;
    const planned = await o.planner(leftLine(g, rows, row, handed), g.owner, { report: handed, goalId: g.id }).catch((error: unknown) => err(String(error)));
    // A pass that overlapped this one's waits — a runner from before a restart — may have filed the rest already
    // (review of #2818): read again, and file in the same synchronous step, so it is filed once.
    if (discardGoalPlan(o.store, g.id) || !continuationHeld(g, row, expected, expectedSource)) return;
    const { plan, why } = restOf(planned, row);
    // A carrier filed again whole would stop at the same cap again, and again: the goal waits for you instead.
    if (why !== '' && carrier(row)) { waitForRemainder(g, `#${row.id} stopped at its cap again and ${why}`); return; }
    if (why !== '') log(`goal ${g.id}: #${row.id} goes on as one task: ${why}`);
    const filed = filePlanTasks({ ...o, expected, expectedSource, continuedFrom: `${row.id}@${String(row.at)}` }, g.id, plan, why === '' ? handed : `${handed}\n${why}: ${CARRIES_WHOLE}`);
    if (!filed.ok && continuationHeld(g, row, expected, expectedSource)) waitForRemainder(g, `#${row.id} stopped at its cap and its rest could not be filed (${filed.error})`);
  };
  return {
    report,
    handOn,
    capped: (rows) => cappedOf(rows) !== undefined,
    filed: (g) => report(g, { followup: { ...(g === null ? EMPTY : progressOf(g) ?? EMPTY), pending: false, retry: false } }),
    finish: async (g, landed) => {
      if (g === null) return false;
      const progress = progressOf(g);
      if (progress === null) { waiting(g, 'the stored follow-up state is invalid'); return true; }
      if (progress.pending) { await offer(g); return true; }
      const row = investigationsOf(o.rowsOf(g.id), landed, o.stateOf).find((r) => !progress.plannedFrom.includes(r.id));
      if (row === undefined) return false;
      if (await investigate(g, row, progress, landed)) return true;
      // An empty answer may leave another investigation to ask about before documentation.
      o.advance(g.id);
      return true;
    },
    reoffer: (g) => {
      const progress = progressOf(g);
      if (progress === null) { waiting(g, 'the stored follow-up state is invalid'); return Promise.resolve(); }
      if (progress.pending) return offer(g);
      return progress.retry ? Promise.resolve() : null;
    },
    resume: (id) => {
      const g = o.rowOf(id);
      if (g?.state !== 'awaiting') return null;
      const progress = progressOf(g);
      if (progress === null) return err('the stored follow-up state is invalid');
      if (offering.has(id)) return err(`goal ${id} is awaiting plan approval — answer its plan card`);
      if (!progress.pending && !progress.retry) return null;
      // The retry is taken: a later wait that saves none is never mistaken for one.
      if (!rowSaved(o.bus, id, o.store.updateGoal(id, { state: 'running', fromStates: ['planning', 'awaiting', 'running', 'done', 'failed'], summary: 'resuming remaining-work planning', report: report(g, { followup: { ...progress, retry: false } }) }))) return err('could not save work state');
      o.advance(id);
      return ok(`goal ${id} carries on: retrying its remaining-work plan`);
    },
  };
};

export const planParentGoal = (store: Store, input: { readonly line: string; readonly owner: string; readonly parent?: RequestIdentity }, start: (id: string) => void, o: { readonly unattended?: boolean } = {}): Result<{ readonly goalId: string; readonly ack: string }, string> => {
  const filed = fileParentGoal(store, input);
  if (!filed.ok) return err(filed.error.message);
  start(filed.value);
  return ok({ goalId: filed.value, ack: `→ goal ${filed.value}: planning "${clip(input.line, PLAN.predecessorChars)}" — ${o.unattended === true ? 'full-auto runs its plan with no card' : 'the plan card follows'}` });
};
