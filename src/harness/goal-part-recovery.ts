// **A goal approved before its parts were kept** (plan S5): its accepted list was never recorded, and no later plan can
// reconstruct it, so its completion and every join on it hold (`goal-parts.ts LEGACY_HELD`). Only its owner can lift
// that: one card lists the goal's current work tasks beside the owner's own words, and "record these parts" keeps them
// as its required parts — a worker's later edits can then no more remove or reword them than an approved plan's. The
// card is asked on every dial, full-auto too: Briefy never accepts a part list for you. Nothing else changes while it
// is up; the goal's tasks run on, only its completion waits.
import { attempt, err, ok, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { hashOf } from '../core/prefix.js';
import { goalIn, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import { legacyGoal, saveGoalParts } from '../memory/goal-parts.js';
import type { Asker } from './ask.js';
import { outOfCrew } from './crew.js';

export const RECORD = 'record these parts';
const LEAVE = 'leave it held';
type Recovery = { readonly store: Store; readonly bus: Pick<EventBus, 'inject'>; readonly asker: Pick<Asker, 'ask' | 'pending'> };

/** The goal's own work: what it waits on, never a review, a review's fix or an answer, nor a task gone from its crew. */
const workOf = (store: Store, goalId: string): readonly TaskRow[] => {
  const crew = store.goalTasks(goalId);
  if (!crew.ok) throw crew.error;
  return crew.value.filter((task) => task.operation !== 'answer' && task.reviewOf === null && !outOfCrew(task));
};
/** What the card showed: the goal and every listed task as they stood, so an answer to an older list records nothing. */
const shownBasis = (row: GoalRow, work: readonly TaskRow[]): string => hashOf(JSON.stringify([row.id, row.at, row.owner, row.line, work.map((task) => [task.id, task.at, task.brief])]));
const currentGoal = (store: Store, goalId: string): GoalRow => {
  const row = goalIn(store, goalId);
  if (row === undefined) throw new Error('the goal is unavailable');
  return row;
};

/** Record the parts the owner accepted on the card, in one transaction with the event that names them. */
const recoverGoalParts = (o: Pick<Recovery, 'store' | 'bus'>, goalId: string, shown: string): Result<number, string> => {
  const saved = o.store.transaction(() => attempt(() => {
    const row = currentGoal(o.store, goalId), work = workOf(o.store, goalId);
    if (!legacyGoal(o.store, row)) throw new Error('this goal has no legacy approval left to recover');
    if (work.length === 0) throw new Error('this goal has no work task to keep as a part');
    if (shownBasis(row, work) !== shown) throw new Error('the goal or its tasks changed after its parts card was shown');
    const parent = o.store.ensureWorkRequest({ kind: 'goal', id: row.id, at: row.at }, { repo: row.repo ?? '', input: row.line });
    if (!parent.ok) throw parent.error;
    const planReceipt = saveGoalParts(o.store, { kind: 'goal-parts', goal: { id: row.id, at: row.at, repo: row.repo ?? '' }, parent: parent.value, owner: row.owner,
      basis: `recovery:${shown}`, source: 'recovery', previous: [], parts: work.map((task) => ({ text: task.brief, task: { id: task.id, at: task.at }, spec: { line: task.brief, mode: task.mode } })) });
    const kept = o.store.writeRowEvent({ kind: 'goal', id: row.id, patch: {} }, { type: 'goal.parts-recorded', goalId: row.id, planReceipt, source: 'recovery', repo: row.repo ?? '', at: Date.now() }, o.bus.inject);
    if (!kept.ok) throw kept.error;
    return work.length;
  }));
  return saved.ok ? ok(saved.value) : err(saved.error.message);
};

const cardId = (goalId: string): string => `goal-parts-${goalId}`;
const cardText = (row: GoalRow, work: readonly TaskRow[]): string => [
  `${row.id} was approved before Briefy kept a goal's required parts, so it cannot be judged done until you say which they are.`,
  `Your words for it:\n${row.owner === '' ? row.line : row.owner}`,
  `Its work now (${String(work.length)}):\n${work.map((task) => `#${task.id} ${task.brief.split('\n')[0] ?? ''}`).join('\n')}`,
  `Record these as its required parts? A worker can then mark one done with evidence, never remove or reword it.`,
].join('\n\n');

/** One card per legacy goal while none is up. Its answer records the parts only if nothing changed since it was shown. */
export const askGoalParts = (o: Recovery, goalId: string, said: (line: string) => void): void => {
  const known = attempt(() => { const row = currentGoal(o.store, goalId); return legacyGoal(o.store, row) ? { row, work: workOf(o.store, goalId) } : null; });
  if (!known.ok || known.value === null || known.value.work.length === 0 || o.asker.pending().some((q) => q.questionId === cardId(goalId))) return;
  const { row, work } = known.value, shown = shownBasis(row, work);
  void o.asker.ask(cardText(row, work), [RECORD, LEAVE], { id: cardId(goalId), kind: 'question', consequences: { [RECORD]: `keeps these ${String(work.length)} tasks as ${goalId}'s required parts — /recheck ${goalId} then judges it`, [LEAVE]: `${goalId} stays held; /recheck ${goalId} asks again` } }).then((answer) => {
    if (answer !== RECORD) return;
    const recorded = recoverGoalParts(o, goalId, shown);
    said(recorded.ok ? `${String(recorded.value)} required parts recorded for ${goalId} — /recheck ${goalId} judges it` : `${goalId}'s parts were not recorded: ${recorded.error}`);
  }, (error: unknown) => { said(`${goalId}'s parts card failed: ${String(error)}`); });
};
