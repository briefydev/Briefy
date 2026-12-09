import { goalApprovalBasis } from './goal-plan-filing.js';
// The plan card is the gate (A1): nothing of a goal runs until you answer it. Three answers, the same three a
// developer already knows (§12 phase 3): `1` runs it unattended, `2` runs it approving each edit, anything else
// you type is feedback and it plans again. `n` drops it; a card nobody was there to answer is not a decision, so
// it goes back up. The plan itself is a document on disk, so `^G` can open it and what you saved is what runs.
import type { EventBus, Stamped } from '../core/events.js';
import { CONFLICT } from './conflict.js';
import { err, ok, type Result } from '../core/result.js';
import { PLAN_ANSWERS, planCard, type Plan, type PlanVerdict } from '../core/goal.js';
import type { Profile } from './modes.js';
import type { GoalRow, Store } from '../memory/store.js';
import { cardId, EDIT_PREFIX, NO_CLIENT, WITHDRAWN, type Asker } from './ask.js';
import { planPath, readPlan, writePlan } from './plan-doc.js';
import { estimateFromStore, estimateLine } from './estimate.js';
import { WORKER } from '../core/budgets.js';
import { plural } from '../core/words.js';
import { homedir } from 'node:os';
import { underHome } from '../core/repo.js';
import { discardGoalPlan } from './goal-planning.js';
import { pausedByOwner } from './park.js';
import { answerJob } from './worker-answer.js';
import type { pendingPlans } from './goal-pause.js';
import type { GoalsOptions } from './goals.js';
import { rowSaved } from './row-news.js';
import { ownerResumeWords } from './task-stop.js';

/** An initial failure, with no executable tasks and no planner still holding its request. */
const initialFailed = (o: Pick<GoalsOptions, 'store' | 'running'>, g: GoalRow): Result<boolean, string> => {
  const work = o.store.goalTasks(g.id);
  if (!work.ok) return err(work.error.message);
  if (work.value.length > 0) return ok(false);
  const rows = o.store.tasks();
  if (!rows.ok) return err(rows.error.message);
  const planners = rows.value.filter((r) => r.goalId === g.id && r.mode === 'investigate' && answerJob(r));
  if (planners.some((r) => r.state !== 'failed' || o.running?.(r.id) === true)) return ok(false);
  return ok(g.state === 'failed' || planners.length > 0);
};

/** An open fallback card retries through its existing feedback loop; a stopped initial plan uses pendingPlans. */
export const retryInitialPlan = (
  o: Pick<GoalsOptions, 'store' | 'bus' | 'asker' | 'running'>, g: GoalRow | null,
  pending: ReturnType<typeof pendingPlans>, run: (g: GoalRow) => Promise<void>,
): Result<string, string> | null => {
  if (g === null || !['failed', 'awaiting', 'planning'].includes(g.state)) return null;
  const failed = initialFailed(o, g);
  if (!failed.ok) return failed;
  if (!failed.value) return null;
  const card = o.asker.pending().find((q) => q.kind === 'plan' && q.goalId === g.id);
  if (card !== undefined) o.asker.answer(card.questionId, 'Retry planning this goal after its planner failed.');
  else {
    if (pending.has(g.id)) return err(`goal ${g.id} is already planning`);
    const saved = o.store.updateGoal(g.id, { state: 'planning', fromStates: ['planning', 'awaiting', 'failed'], plan: '', summary: 'retrying its initial plan' });
    if (!saved.ok) return err(saved.error.message);
    void pending.run(g.id, () => run(g));
  }
  o.bus.emit({ type: 'goal.resumed', goalId: g.id });
  return ok(`goal ${g.id} carries on: retrying its initial plan`);
};

/** The three answers as words, so the card reads as choices rather than a legend to hunt for (R27, the owner:
 *  a prompt "controlled by the keyboard, exactly like the CLI" — the digits still work, for fingers and phones).
 *  The words are `core/goal.ts`'s one table, which the cockpit draws its rows and its key row from too (R7). */
const CARD_OPTIONS: readonly string[] = PLAN_ANSWERS.map((a) => a.answer);
const DROPPED = 'you dropped the plan';
/** A bare yes is what fingers type; anything longer is a sentence, and a sentence is feedback. */
const BARE: readonly (readonly [string, PlanVerdict])[] = [
  ['y', 'full-auto'],
  ['yes', 'full-auto'],
  ['allow', 'full-auto'],
  ['n', 'drop'],
  ['no', 'drop'],
  ['deny', 'drop'],
  ['drop', 'drop'],
];
/** Every answer that is one of the three, lowercased **once**, against what `verdictOf` lowercases on the way
 *  in: the label a row sends, its digit, and the bare words. Three sets held the labels as written while the
 *  comparison lowercased the answer, so a label never matched and fell through to feedback — the owner pressed
 *  `2` and the daemon planned again "for: Yes, manually approve edits" (D6, 2026-09-16). One table, one case. */
const VERDICTS: ReadonlyMap<string, PlanVerdict> = new Map([...PLAN_ANSWERS.flatMap((a, i): (readonly [string, PlanVerdict])[] => [[a.answer.toLowerCase(), a.means], [String(i + 1), a.means]]), ...BARE]);
const verdictOf = (answer: string): PlanVerdict | null => VERDICTS.get(answer.trim().toLowerCase()) ?? null;

/** What an approved plan runs as, so the answer to the card is also the answer to "how much may it do". */
export type Approved = { readonly plan: Plan; readonly profile: Profile; readonly acceptance?: { readonly expected: string; readonly plan: string } };

/** Puts the card up for `plan` and answers with what to run, or `null` once the goal is dropped and said. */
export type PlanCard = (goalId: string, line: string, plan: Plan, note: string) => Promise<Approved | null>;

type CardOptions = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly asker: Asker;
  readonly replan: (goalId: string, line: string, feedback: string) => Promise<Plan | null>;
  /** The dial as asked for. At full-auto the card is not raised: the owner, 2026-09-14, "if i am running in fully
   *  auto mode why is it asking me". A kept `never ask me` on another dial still raises it, as P12 left it: approving
   *  runs the crew unattended, which moves the dial, and a rule about who answers is not a yes to that. */
  readonly dial: () => Profile;
  readonly stopped?: () => boolean;
};

/** The plan approved as the first answer would approve it, with nobody asked, and said in the digest. */
const unattended = (o: CardOptions, goalId: string, plan: Plan, expected?: string): Approved => {
  const approval = accepted(plan, 'full-auto', expected);
  o.bus.emit({ type: 'supervisor.decided', taskId: goalId, what: `approved the plan — ${plural(plan.tasks.length, 'task')}, run unattended`, outcome: 'allowed', rule: '', lift: '', until: 0, routine: false });
  return approval;
};

const cardBasis = (o: CardOptions, goalId: string): string | undefined => {
  const row = o.store.goal(goalId);
  if (!row.ok) throw row.error;
  return row.value === null ? undefined : goalApprovalBasis(o.store, row.value);
};
const cardCurrent = (o: CardOptions, goalId: string, expected: string | undefined): boolean => cardBasis(o, goalId) === expected;
const accepted = (plan: Plan, profile: Profile, expected: string | undefined): Approved => ({
  plan, profile, ...(expected === undefined ? {} : { acceptance: { expected, plan: JSON.stringify(plan) } }),
});

/** The plan on the row is always the one last shown, so a restart puts the same card back up (R20 review). What the
 *  card says about it — `note` — travels on the event too: the cockpit draws the plan dialog from the event and
 *  hides the card behind it, so a note only the card carried was a note nobody saw (§25.87 row 6). */
/** **The plan's one estimate**: its goal's repo's own finished work, read once the same way for the card's words and for
 *  the dialog `goal.planned` draws (the first-time walk, 2026-11-28: two readings, two answers on one screen). */
const planEstimate = (o: Pick<CardOptions, 'store'>, goalId: string, plan: Plan): ReturnType<typeof estimateFromStore> => {
  const goal = o.store.goal(goalId);
  return estimateFromStore(o.store, plan, goal.ok ? goal.value?.repo ?? null : null);
};

const show = async (o: CardOptions, goalId: string, line: string, { plan, note }: { readonly plan: Plan; readonly note: string }): Promise<{ readonly expected?: string } | null> => {
  if (o.stopped?.() === true || discardGoalPlan(o.store, goalId)) return null;
  if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'awaiting', fromStates: ['planning', 'awaiting', 'running'], plan: JSON.stringify(plan) }))) return null;
  if (heldByOwner(o, goalId)) return null;
  const expected = cardBasis(o, goalId);
  await writePlan(goalId, line, plan);
  if (stale(o, goalId, expected)) return null;
  // What the plan will cost, from the tasks this repo has finished, before the card asks for a yes (§12 phase 3, S6).
  const estimate = planEstimate(o, goalId, plan);
  o.bus.emit({ type: 'goal.planned', goalId, line, tasks: plan.tasks.map((t) => ({ line: t.line, mode: t.mode, dependsOn: [...t.depends_on], ...(t.carries === undefined ? {} : { carries: t.carries }), ...(t.rules === undefined ? {} : { rules: t.rules }), ...(t.shares === undefined ? {} : { shares: t.shares }), ...(t.shares_on === undefined ? {} : { sharesOn: [...t.shares_on] }) })), estimate, note: [...(plan.notes ?? []), note].filter((n) => n !== '').join('\n'), file: underHome(planPath(goalId, line), homedir()) });
  return expected === undefined ? {} : { expected };
};

/** A late plan is retained on the row while the owner's pause continues to hold it. */
const heldByOwner = (o: CardOptions, goalId: string): boolean => {
  const read = o.store.goal(goalId);
  if (!read.ok || read.value === null || !pausedByOwner(read.value)) return false;
  o.bus.emit({ type: 'goal.waiting', goalId, taskId: '', reason: read.value.summary, words: read.value.owner });
  return true;
};

/** **Their feedback is their own words too, every round of it** (task row 102's review): a part named two rounds back is a
 *  part they named, and a round passed only its latest. Read the kept words again so a stale card cannot replace
 *  a settlement. The return stays the composed words even if writing fails; only a kept append is announced. */
export const ownedAfter = (store: Pick<Store, 'goal' | 'updateGoal'>, goal: { readonly id: string; readonly owner: string } | null, feedback: string, bus?: EventBus): string => {
  if (goal === null) return feedback;
  const latest = store.goal(goal.id);
  const before = latest.ok && latest.value !== null ? latest.value.owner : goal.owner;
  if (feedback.trim() === '') return before;
  const owner = [before, feedback].filter((w) => w !== '').join('\n');
  if (!latest.ok || latest.value === null) return owner;
  const written = store.updateGoal(goal.id, { owner });
  if (written.ok) bus?.emit({ type: 'goal.owner', goalId: goal.id, owner });
  return owner;
};

/** `ownedAfter` for a door that must say whether the words were kept: the goal's whole owner words once written, or
 *  why they were not — a read or write that failed, words with nothing in them, or a goal gone since it was read. */
export const keepOwner = (store: Pick<Store, 'goal' | 'updateGoal'>, goal: { readonly id: string; readonly owner: string }, words: string, bus?: EventBus): Result<string, string> => {
  if (words.trim() === '') return err('nothing to keep');
  let read: Error | undefined;
  let kept: Result<void, Error> = err(new Error(`goal ${goal.id} is gone`));
  const owner = ownedAfter({
    goal: (id) => { const r = store.goal(id); if (!r.ok) read = r.error; return r; },
    updateGoal: (id, patch) => (kept = store.updateGoal(id, patch)),
  }, goal, words, bus);
  if (read !== undefined) return err(read.message);
  return kept.ok ? ok(owner) : err(kept.error.message);
};

/** Whatever you typed that was not one of the three: feedback, and the planner answers it with another plan. */
const feedbackOn = async (o: CardOptions, at: { readonly goalId: string; readonly line: string }, answer: string): Promise<{ readonly plan: Plan | null; readonly note: string }> => {
  const said = answer.startsWith(EDIT_PREFIX) ? answer.slice(EDIT_PREFIX.length) : answer;
  const again = await o.replan(at.goalId, at.line, said);
  return again === null ? { plan: null, note: 'the planner could not answer that — this is the last plan it made' } : { plan: again, note: `planned again for: ${said}` };
};

const stoppedPlan = (o: CardOptions, goalId: string): boolean => o.stopped?.() === true || discardGoalPlan(o.store, goalId) || heldByOwner(o, goalId);
/** The card no longer answers for this goal: it changed since shown, or it was stopped, dropped or paused. */
const stale = (o: CardOptions, goalId: string, basis: string | undefined): boolean => !cardCurrent(o, goalId, basis) || stoppedPlan(o, goalId);
/** What is in the file wins over what the card is showing: `^G` may have rewritten it while the card waited. The file
 *  holds only lines, modes and needs: each task the file kept, by its mark, takes back what the card's plan carried. */
const fileWins = async (goalId: string, line: string, current: Plan): Promise<Plan> => { const saved = await readPlan(goalId, line, current); return saved.ok ? saved.value : current; };

const dropPlan = (o: CardOptions, goalId: string): null => {
    if (!rowSaved(o.bus, goalId, o.store.updateGoal(goalId, { state: 'dropped', fromStates: ['planning', 'awaiting', 'running', 'dropped'], summary: DROPPED }))) return null;
    o.bus.emit({ type: 'goal.dropped', goalId, reason: DROPPED });
    return null;
};

type CardSession = CardOptions & { readonly questions: Set<string> };
/** Feedback: the planner's next plan, or the last one kept, shown on the card again with what it was planned for. */
const replanned = async (o: CardOptions, at: { readonly goalId: string; readonly line: string; readonly current: Plan }, answer: string): Promise<{ readonly plan: Plan; readonly note: string; readonly basis: string | undefined } | null> => {
  const { plan: again, note } = await feedbackOn(o, at, answer);
  const plan = again === null ? at.current : structuredClone(again), shown = await show(o, at.goalId, at.line, { plan, note });
  return shown === null ? null : { plan, note, basis: shown.expected };
};

const askPlanQuestion = async (o: CardSession, goalId: string, line: string, { plan, note }: { readonly plan: Plan; readonly note: string }): Promise<string> => {
  if (stoppedPlan(o, goalId)) return WITHDRAWN;
  // What this will cost, before it starts, from what this repo has actually finished (§12 phase 3).
  const estimate = estimateLine(planEstimate(o, goalId, plan), WORKER.estimateWindowTokens);
  const id = cardId('plan');
  o.questions.add(id);
  try { return await o.asker.ask(planCard(line, plan, { note, where: planPath(goalId, line), estimate }), CARD_OPTIONS, { id, input: plan, kind: 'plan', kept: true, goalId }); }
  finally { o.questions.delete(id); }
};

const askPlan = async (o: CardSession, goalId: string, line: string, { plan, note, expected }: { readonly plan: Plan; readonly note: string; readonly expected?: string | undefined }): Promise<Approved | null> => {
    let current = plan;
    let hint = note;
    let basis = expected;
    // **The card waits; only the owner drops a goal** (the owner, 2026-12-05): eight rounds, a gone client's counted
    // too, used to drop it unasked. No client is no answer: the card is raised again.
    for (;;) {
      if (!cardCurrent(o, goalId, basis)) return null;
      const displayed = JSON.stringify(current);
      const answer = await askPlanQuestion(o, goalId, line, { plan: current, note: hint });
      if (JSON.stringify(current) !== displayed || stale(o, goalId, basis)) return null;
      if (answer === NO_CLIENT) continue;
      const verdict = verdictOf(answer);
      if (verdict === 'drop') return dropPlan(o, goalId);
      const filed = await fileWins(goalId, line, current);
      if (stale(o, goalId, basis)) return null;
      current = filed;
      if (verdict !== null) return accepted(current, verdict, basis);
      const next = await replanned(o, { goalId, line, current }, answer);
      if (next === null) return null;
      ({ plan: current, note: hint, basis } = next);
    }
  };

export const createCard = (o: CardOptions): PlanCard & { readonly stop: () => void } => {
  const questions = new Set<string>();
  let stopped = false;
  const owned = { ...o, questions, stopped: () => stopped || o.stopped?.() === true };
  const card: PlanCard = async (goalId, line, plan, note) => {
    // The note travels on the event either way: on full-auto nobody sees a card, and the dialog still says why.
    const presented = structuredClone(plan), displayed = JSON.stringify(presented);
    const shown = await show(owned, goalId, line, { plan: presented, note });
    if (shown === null || JSON.stringify(presented) !== displayed || owned.stopped() || !cardCurrent(owned, goalId, shown.expected)) return null;
    return o.dial() === 'full-auto' ? unattended(owned, goalId, presented, shown.expected) : askPlan(owned, goalId, line, { plan: presented, note, expected: shown.expected });
  };
  // A plan belongs to this controller, not to a task: close its exact questions without changing UI routing.
  return Object.assign(card, { stop: () => { stopped = true; for (const id of questions) o.asker.answer(id, WITHDRAWN); } });
};

/** Resume words belong to the task's actual goal; automated carries remain Briefy's own voice. Only a /resume that settles a
 *  conflict stands for the goal; any other go-ahead stays for this run (events.ts atResume). */
export const retainResume = (o: { readonly store: Pick<Store, 'task' | 'goal' | 'updateGoal'>; readonly bus: EventBus }, e: Stamped): void => {
  if (!ownerResumeWords(e)) return;
  const observed = <T>(result: Result<T, Error>): Result<T, Error> => { if (!result.ok) o.bus.emit({ type: 'task.alert', taskId: e.taskId, kind: 'declared', detail: `owner settlement could not be retained: ${result.error.message}` }); return result; };
  const source: Pick<Store, 'goal' | 'updateGoal'> = { goal: (id) => observed(o.store.goal(id)), updateGoal: (id, patch) => observed(o.store.updateGoal(id, patch)) };
  const task = observed(o.store.task(e.taskId));
  if (!task.ok || !task.value?.goalId || !task.value.summary.startsWith(`${CONFLICT}:`)) return;
  const goal = source.goal(task.value.goalId);
  if (goal.ok && goal.value?.repo === task.value.repo) ownedAfter(source, goal.value, e.text, o.bus);
};
