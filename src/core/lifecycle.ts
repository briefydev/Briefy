// The persisted lifecycles. These are row moves, not permissions to run, verify or merge: those doors retain
// their own evidence and ownership checks. Same-state writes still satisfy their source preconditions.
export const LIFECYCLE = {
  task: {
    initial: 'queued',
    unfinished: ['queued', 'running', 'verifying', 'paused', 'blocked'],
    moves: {
      // Admission can finish without a worker (legs.ts announce), or dismiss a no-work spec (spec-expand.ts).
      queued: ['running', 'done', 'failed', 'paused', 'blocked', 'dropped', 'merged'],
      // Quota admission requeues.
      running: ['queued', 'verifying', 'done', 'failed', 'paused', 'dropped', 'merged'],
      verifying: ['queued', 'running', 'done', 'failed', 'paused', 'merged'],
      paused: ['queued', 'failed', 'merged'],
      // The user pauses what waits behind a task too (clients/phone-renew.ts).
      blocked: ['queued', 'failed', 'paused', 'merged'],
      // Explicit room carry reopens completed work; rooms.ts can close a completed room as failed.
      done: ['queued', 'running', 'failed', 'merged'],
      failed: ['queued', 'merged'],
      // Resume controls can explicitly retry a dismissed spec; PR observation follows its branch.
      dropped: ['queued', 'merged'],
      // results.ts undo restores done; an explicit resume queues merged work before starting it.
      merged: ['queued', 'done'],
    },
  },
  goal: {
    initial: 'planning',
    unfinished: ['planning', 'awaiting', 'running'],
    moves: {
      planning: ['awaiting', 'running', 'failed', 'dropped', 'merged'],
      // A plan is filed again only from a failed goal (`plan-card.ts`): a goal awaiting its card is never re-planned.
      awaiting: ['running', 'failed', 'dropped', 'merged'],
      running: ['awaiting', 'done', 'failed', 'dropped', 'merged'],
      // goal-stack.ts joins work to a completed goal, and rechecks failed work.
      done: ['running', 'merged'],
      failed: ['planning', 'running', 'merged'],
      // A remote PR can land work whose local execution was stopped (pr-watch.ts).
      dropped: ['merged'],
      // results.ts undo restores done.
      merged: ['done'],
    },
  },
  pr: {
    initial: 'open',
    unfinished: ['open', 'waiting'],
    moves: {
      open: ['waiting', 'merged', 'closed', 'stopped'],
      waiting: ['merged', 'closed', 'stopped'],
      // pr-open.ts refuses merged, but adopts/replaces closed and stopped PRs. A stopped one may be merged or closed by its owner.
      merged: [],
      closed: ['open'],
      stopped: ['open', 'merged', 'closed'],
    },
  },
} as const;

export type Lifecycle = keyof typeof LIFECYCLE;
export type LifecycleState<K extends Lifecycle> = K extends Lifecycle ? keyof (typeof LIFECYCLE)[K]['moves'] & string : never;
/** A production operation's source-state precondition, checked against the persisted row in the store. */
export type LifecyclePatch = { readonly fromStates?: readonly string[] };

/** Exactly one of these owns unfinished work. A queue without its reason, or an unnamed hold, owns nothing.
 *  Evidence comes from existing runners, cards and queues; the table creates no parallel ownership registry. */
export type LifecycleOwner = { readonly kind: 'worker' | 'card' | 'queue' | 'blocker'; readonly key: string; readonly reason: string };
type Ownership = { readonly status: 'unknown' | 'finished' | 'ownerless' | 'owned' | 'multiple'; readonly owners: readonly LifecycleOwner[] };

export const lifecycleOwnership = (kind: Lifecycle, state: string, evidence: readonly LifecycleOwner[]): Ownership => {
  if (!lifecycleState(kind, state)) return { status: 'unknown', owners: [] };
  const unfinished: readonly string[] = LIFECYCLE[kind].unfinished;
  if (!unfinished.includes(state)) return { status: 'finished', owners: [] };
  const owners = evidence.filter((owner) => owner.key.trim() !== '' && owner.reason.trim() !== '');
  return { status: owners.length === 0 ? 'ownerless' : owners.length === 1 ? 'owned' : 'multiple', owners };
};

export const lifecycleState = <K extends Lifecycle>(kind: K, value: unknown): value is LifecycleState<K> =>
  typeof value === 'string' && Object.hasOwn(LIFECYCLE[kind].moves, value);

/** Stopped before its end, until something lifts it: a goal's card or its stopped task, and a pause. */
const HELD: ReadonlySet<string> = new Set<LifecycleState<'task'> | LifecycleState<'goal'>>(['awaiting', 'paused']);
const UNFINISHED: ReadonlySet<string> = new Set([...LIFECYCLE.task.unfinished, ...LIFECYCLE.goal.unfinished]);
/** Whether a task or goal in this state still moves, is held before its end, or is over. */
export const standing = (state: string): 'moving' | 'held' | 'over' => (HELD.has(state) ? 'held' : UNFINISHED.has(state) ? 'moving' : 'over');

const allowsMove = (kind: Lifecycle, from: string, to: string): boolean => {
  const moves: Readonly<Record<string, readonly string[]>> = LIFECYCLE[kind].moves;
  return from === to || (moves[from]?.includes(to) ?? false);
};
const destinationOf = (kind: Lifecycle, to: unknown): string => {
  if (!lifecycleState(kind, to)) throw new Error(`invalid ${kind} state: ${typeof to === 'string' ? to : typeof to}`);
  return to;
};

/** An omitted state is a metadata patch, even on an unrecognized historical row. An explicit state must be
 *  recognized on both sides; never reinterpret corrupt/future data as an initial state or silently repair it. */
export const guardLifecycle = (kind: Lifecycle, from: string, to: unknown, fromStates?: readonly string[]): void => {
  if (to === undefined) return;
  const target = destinationOf(kind, to);
  if (!lifecycleState(kind, from)) throw new Error(`invalid recorded ${kind} state: ${from}`);
  if (fromStates !== undefined && !fromStates.includes(from)) throw new Error(`invalid ${kind} source state: ${from} -> ${target}`);
  if (!allowsMove(kind, from, target)) throw new Error(`invalid ${kind} move: ${from} -> ${target}`);
};

/** Sources for a conditional UPDATE on the recorded state; null permits a metadata-only patch.
 *  Validate the destination before SQL, including writes to missing rows. */
export const lifecycleSources = (kind: Lifecycle, to: unknown, fromStates?: readonly string[]): readonly string[] | null => {
  if (to === undefined) return null;
  const target = destinationOf(kind, to);
  return Object.keys(LIFECYCLE[kind].moves).filter((from) =>
    (fromStates === undefined || fromStates.includes(from)) && allowsMove(kind, from, target));
};
