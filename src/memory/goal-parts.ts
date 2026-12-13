import type { Stamped } from '../core/events.js';
// Accepted parts are immutable receipt bodies; later plans append work, never replace accepted obligations.
import { z } from 'zod';
import { hashOf } from '../core/prefix.js';
import { attempt } from '../core/result.js';
import type { Store, GoalRow } from './store.js';

const NAME = 'goal-parts';
const identity = z.object({ id: z.string(), at: z.number() });
const part = z.object({ text: z.string().min(1), task: identity, spec: z.unknown() });
const shape = z.object({ kind: z.literal(NAME), goal: identity.extend({ repo: z.string() }), parent: z.object({ repo: z.string(), ref: z.string().min(1), at: z.number(), origin: z.enum(['front', 'legacy-work']).optional() }), owner: z.string(), ownerSeq: z.number().int().nonnegative(), basis: z.string(), source: z.enum(['approval', 'continuation', 'addition', 'recovery']), previous: z.array(z.string()), parts: z.array(part) });
export type AcceptedParts = z.infer<typeof shape>;
type Source = Pick<Store, 'recent' | 'findReceipt' | 'workRequest'>;
const HISTORY = 5000;
/** Why a goal approved before parts were kept has none: it is judged from its tasks as they are (`partsOrRows`). */
export const LEGACY_PARTS = 'it was approved before Briefy kept a goal’s required parts';
/** A goal approved before parts were kept, with none recorded since: the one its owner's recovery card is for. */
export const legacyGoal = (store: Source, row: GoalRow): boolean => acceptedGoalParts(store, row).length === 0 && goalPartEvents(store, row, ['goal.approved']).some(legacyApproval);
/** Task events cannot read goalId-only records. Overflow is a hold, never a truncated acceptance history. */
export const goalPartEvents = (store: Pick<Store, 'recent'>, row: Pick<GoalRow, 'id' | 'at' | 'repo'>, types: readonly string[]): readonly Stamped[] => {
  const read = store.recent(types, HISTORY + 1, row.repo ?? '', { at: row.at, goalId: row.id, order: 'oldest' });
  if (!read.ok) throw read.error;
  if (read.value.length > HISTORY) throw new Error('goal acceptance history exceeds its safe read bound');
  return read.value.filter((event) => 'goalId' in event && event.goalId === row.id && event.at >= row.at && (event.repo ?? '') === (row.repo ?? '')).toSorted((a, b) => a.seq - b.seq);
};
const keyOf = (body: string): string => `${NAME}:${hashOf(body)}`;
const verifiedReceipt = (store: Source, key: string, row: GoalRow) => {
  const saved = store.findReceipt(key);
  if (!saved.ok) throw saved.error;
  if (saved.value?.name !== NAME || saved.value.repo !== (row.repo ?? '') || saved.value.key !== keyOf(saved.value.body)) throw new Error('accepted goal parts are missing or changed');
  return saved.value;
};
const readPart = (store: Source, key: string, row: GoalRow): AcceptedParts => {
  const saved = verifiedReceipt(store, key, row);
  const kept = shape.parse(JSON.parse(saved.body));
  if (kept.goal.id !== row.id || kept.goal.at !== row.at || kept.goal.repo !== (row.repo ?? '')) throw new Error('accepted goal parts belong to different work');
  if (kept.source === 'continuation' && kept.parts.length === 0) throw new Error('an empty continuation cannot fulfill an accepted part');
  const parent = store.workRequest({ kind: 'goal', id: row.id, at: row.at });
  if (!parent.ok) throw parent.error;
  if (JSON.stringify(parent.value) !== JSON.stringify(kept.parent)) throw new Error('accepted goal parts lost their original request');
  return kept;
};
const checkEvent = (event: Stamped, key: string, value: AcceptedParts): void => {
  if (!('planReceipt' in event) || event.planReceipt !== key) return;
  if ((event.repo ?? '') !== value.goal.repo) throw new Error('accepted part event belongs to a different repository');
  if (event.type === 'goal.approved') {
    if (value.source !== 'approval' || JSON.stringify(event.taskIds) !== JSON.stringify(value.parts.map((part) => part.task.id))) throw new Error('accepted part event differs from its approved tasks');
  } else if (event.source !== value.source) throw new Error('accepted part event source changed');
};
/** An approval from before parts were kept: it names no receipt. */
const legacyApproval = (event: Stamped): boolean => event.type === 'goal.approved' && event.planReceipt === undefined;
/** Only the owner's recovery may follow a legacy approval, and only as the first record; none may come after it. */
const legacyCovered = (relevant: readonly Stamped[], first: AcceptedParts | undefined): boolean => {
  const recovered = relevant.find((event) => event.type === 'goal.parts-recorded' && event.source === 'recovery');
  return first?.source === 'recovery' && recovered !== undefined && !relevant.some((event) => legacyApproval(event) && event.seq > recovered.seq);
};
export const acceptedGoalParts = (store: Source, row: GoalRow): readonly { readonly key: string; readonly value: AcceptedParts }[] => {
  const relevant = goalPartEvents(store, row, ['goal.approved', 'goal.parts-recorded']);
  const keys = [...new Set(relevant.flatMap((e) => (e.type === 'goal.approved' || e.type === 'goal.parts-recorded') && e.at >= row.at && e.planReceipt !== undefined ? [e.planReceipt] : []))];
  const first = keys[0] === undefined ? undefined : readPart(store, keys[0], row);
  if (keys.length > 0 && relevant.some(legacyApproval) && !legacyCovered(relevant, first)) throw new Error('accepted plan history includes an unknown legacy approval');
  if (first?.source === 'recovery' && !relevant.some(legacyApproval)) throw new Error('a recovered part list needs the legacy approval it recovers');
  return keys.map((key, index) => {
    const value = readPart(store, key, row);
    if (JSON.stringify(value.previous) !== JSON.stringify(keys.slice(0, index))) throw new Error('accepted goal part history is incomplete');
    for (const event of relevant) checkEvent(event, key, value);
    return { key, value };
  });
};
/** **A part joined later is another task's requirement, not this one's** (2026-11-12). A goal's closing docs step, a
 *  gap's fix and a follow-up each join as one new part with one new task (`goal-part-addition.ts`). Bound into every
 *  earlier task's review, each one made every clean review before it read as a review of a changed request — so a goal
 *  whose parts were all reviewed clean never merged itself once its docs step was filed. What a task's review is held
 *  to is the accepted plan and the task's own addition; a later part's code is caught by the reviewed head moving. */
const partsFor = (kept: ReturnType<typeof acceptedGoalParts>, taskId: string): ReturnType<typeof acceptedGoalParts> =>
  kept.filter(({ value }) => value.source !== 'addition' || value.parts.some((part) => part.task.id === taskId));

export const requireGoalParts = (store: Source, row: GoalRow): ReturnType<typeof acceptedGoalParts> => {
  const parts = acceptedGoalParts(store, row);
  const first = parts[0]?.value;
  if (first === undefined || !['approval', 'recovery'].includes(first.source) || first.parts.length === 0) throw new Error(LEGACY_PARTS);
  return parts;
};
/** **Judged from its rows as they are** (owner, 2026-12-05: Briefy's own bookkeeping never holds work). The parts a goal
 *  was accepted with; none where it has none, or where their record cannot be read — its tasks and checks judge it then,
 *  and `unread` says why, for its report to say. */
export const partsOrRows = (store: Source, row: GoalRow): { readonly parts: ReturnType<typeof acceptedGoalParts>; readonly unread: string } => {
  const read = attempt(() => requireGoalParts(store, row));
  return read.ok ? { parts: read.value, unread: '' } : { parts: [], unread: read.error.message };
};
/** `forTask`: the parts that bind **one task's review** — the accepted plan, and of the parts joined later only the
 *  task's own (`partsFor`). Absent, every retained part, as the goal and its workers are told them. */
export const acceptedPartsText = (store: Source, row: GoalRow, o: { readonly forTask?: string } = {}): string => {
  const all = acceptedGoalParts(store, row), kept = o.forTask === undefined ? all : partsFor(all, o.forTask);
  if (all.length === 0) return 'Accepted plan history is unknown (legacy work); no accepted list is inferred from the current plan.';
  const ownerEvents = goalPartEvents(store, row, ['goal.owner']);
  const steering = ownerEvents.findLast((event) => event.type === 'goal.owner' && event.owner === row.owner && event.at >= row.at);
  const reference = steering === undefined ? '' : `Current owner words have durable steering reference goal.owner sequence ${String(steering.seq)}.`;
  return [reference, ...kept.map(({ key, value }) => [
    `Retained ${value.source} parts, receipt ${key}:`,
    ...value.parts.map((p, index) => `Part ${key}:${String(index + 1)}, task #${p.task.id} at ${String(p.task.at)}:\n${p.text}`),
  ].join('\n\n'))].filter((text) => text !== '').join('\n\n');
};
export const saveGoalParts = (store: Pick<Store, 'keepReceipt' | 'recent'>, input: Omit<AcceptedParts, 'ownerSeq'>): string => {
  const owners = goalPartEvents(store, input.goal, ['goal.owner']);
  const ownerSeq = owners.at(-1)?.seq ?? 0;
  const value = shape.parse({ ...input, ownerSeq }), body = JSON.stringify(value), key = keyOf(body);
  const saved = store.keepReceipt({ key, name: NAME, repo: value.goal.repo, head: '', tree: '', at: Date.now(), body });
  if (!saved.ok) throw saved.error;
  return key;
};
