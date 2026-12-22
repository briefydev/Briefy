// **Every wait attributable and wakeable** (front-door E4, docs/research/front-door-2026-10-27.md C4): why a task is not
// running, as a type beside the words its row already says, and what lifts it. The words stay the owners' — `queued · …`
// (`limits.ts queuedLine`), `held: …` (`heldLine`), `after #N` (`words.ts afterRow`), a quota's `waitSaid`, the merge
// queue's line — and this is what rides beside them on the `task.alert` that says each one and on the board row, so a
// reader counts the waits by kind and knows the event that ends each, and never reads a kind out of a sentence.
import { z } from 'zod';
import { wireEnum } from './schema.js';

/** Six holders, each lifted by something different: a slot or memory freeing, a vendor's window reopening, the tasks it
 *  builds on landing, a person answering a card, a check or review it needs coming in, and the owner's own word. */
const WAIT_KINDS = ['capacity', 'quota', 'vendor', 'dependency', 'card', 'evidence', 'held'] as const;
type WaitKind = (typeof WAIT_KINDS)[number];

export const waitReason = z.object({
  kind: wireEnum(WAIT_KINDS),
  /** What it waits on: `slot`, `repo` or `memory` for capacity; the task ids for a dependency (`131,132`); the queue's
   *  ref for evidence; the goal for a hold of one; `reset` for a window whose vendor named the hour it reopens; ''
   *  where nothing narrower is known. */
  on: z.string(),
  /** The event that lifts it (`wip.changed`, `task.merged`, `task.resumed`, `question.answered`), or `clock` for a wait a
   *  time ends. */
  wake: z.string(),
  /** When a `clock` wake is due (epoch ms); absent where an event, not a time, ends it. */
  until: z.number().nonnegative().optional(),
});
export type Wait = z.infer<typeof waitReason>;

/** The semaphore's own admission hold (`semaphore.ts blockedBy`) as what capacity waits on: '' and `count` are a slot.
 *  `door`: Briefy's block of doors is full (`workers/env.ts doorsFull`), which the gate looks at again each second. */
const CAPACITY_ON: Readonly<Record<'memory' | 'count' | 'here' | 'door' | '', string>> = { memory: 'memory', here: 'repo', count: 'slot', door: 'door', '': 'slot' };

/** A window whose vendor named the hour it reopens, as a quota wait's `on` says it. */
const RESET = 'reset';

/** Each kind's wait, built where it is set: one builder per holder, so no site spells a wake of its own. */
export const waitFor = {
  capacity: (blocked: 'memory' | 'count' | 'here' | 'door' | '' = ''): Wait => ({ kind: 'capacity', on: CAPACITY_ON[blocked], wake: blocked === 'door' ? 'clock' : 'wip.changed' }),
  /** A vendor's window: due at `until` where its reset is known — a spend limit, or a row read back, knows none. */
  quota: (until?: number): Wait => ({ kind: 'quota', on: '', wake: 'clock', ...(until === undefined || !Number.isFinite(until) ? {} : { until }) }),
  /** A vendor's window that reopens at the hour the vendor named: the row promises the start for then (`startsAt`). A
   *  backoff of ours names none, and is `quota`'s. */
  reset: (until: number): Wait => ({ kind: 'quota', on: RESET, wake: 'clock', until }),
  vendor: (model: string): Wait => ({ kind: 'vendor', on: model, wake: 'clock' }),
  /** The day's ceiling (`park.ts heldByTheDay`): a `/resume` once a day has passed, or a raised rule, carries it on. */
  day: (): Wait => ({ kind: 'quota', on: 'day', wake: 'task.resumed' }),
  dependency: (ids: readonly string[]): Wait => ({ kind: 'dependency', on: ids.join(','), wake: 'task.merged' }),
  card: (questionId: string): Wait => ({ kind: 'card', on: questionId, wake: 'question.answered' }),
  evidence: (ref: string): Wait => ({ kind: 'evidence', on: ref, wake: 'task.merged' }),
  held: (on: string): Wait => ({ kind: 'held', on, wake: 'task.resumed' }),
} as const;

/** **When the start a wait promises is due**, or null: only a window with a named reset promises an hour. What holds
 *  the machine, the daemon and the folder until then (`harness/awake.ts`). */
export const startsAt = (wait: Wait | undefined): number | null => (wait?.kind === 'quota' && wait.on === RESET ? wait.until ?? null : null);

/** What lifts each kind, in the words `/status` says it with. */
const LIFTED_BY: Readonly<Record<WaitKind, string>> = {
  capacity: 'a slot frees',
  quota: 'the window reopens or you /resume',
  vendor: 'the model answers or its session retries',
  dependency: 'the tasks they build on land',
  card: 'you answer',
  evidence: 'its check or review comes in',
  held: 'you /resume',
};

/** **The waits in one line, by kind and with what lifts each** (`/status`): `waiting · 2 capacity (a slot frees) · 1
 *  dependency (the tasks they build on land)`, or '' with nothing waiting. Kinds in `WAIT_KINDS` order. */
export const waitsSaid = (waits: readonly Wait[]): string => {
  const kinds = WAIT_KINDS.map((kind) => [kind, waits.filter((w) => w.kind === kind).length] as const).filter(([, n]) => n > 0);
  return kinds.length === 0 ? '' : `waiting · ${kinds.map(([kind, n]) => `${String(n)} ${kind} (${LIFTED_BY[kind]})`).join(' · ')}`;
};
