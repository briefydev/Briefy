// Diagnostics observe existing authority; neither a label nor a failed label write authorizes another attempt.
import { isDeepStrictEqual } from 'node:util';
import { asStamped, goalOutcome, type EventBus, type RequestCause, type Stamped } from '../core/events.js';
import { attempt, ok, orThrow, type Result } from '../core/result.js';
import { log } from '../core/log.js';
import { stoppedBy } from '../core/words.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Store } from '../memory/store.js';
import { recordLog } from './keep-log.js';
import type { RetryState } from '../memory/task-retries.js';

export const DIAGNOSTIC_SOURCES = ['task.failed', 'task.correction', 'task.review-decision', 'goal.done', 'goal.dropped'] as const;
type Source = Extract<Stamped, { readonly type: (typeof DIAGNOSTIC_SOURCES)[number] }>;
export type Diagnostic = Extract<Stamped, { readonly type: 'request.diagnostic' }>;
export const diagnosticKind = (event: Source): Diagnostic['kind'] | null => {
  if (event.type === 'task.failed') return stoppedBy(event.message) === null ? 'failure' : null;
  if (event.type === 'task.correction') return 'correction';
  if (event.type === 'goal.done') return goalOutcome(event) === 'failed' ? 'failure' : null;
  if (event.type === 'goal.dropped') return event.state === 'failed' ? 'failure' : null;
  return event.choice === 'waiting' ? 'owner-needed' : null;
};
export const diagnosticSource = (event: Stamped): Source | null =>
  event.type === 'task.failed' || event.type === 'task.correction' || event.type === 'task.review-decision' || event.type === 'goal.done' || event.type === 'goal.dropped' ? event : null;

type Work = Parameters<Store['workRequest']>[0];
export const diagnosticWork = (event: Source): Pick<Work, 'kind' | 'id'> =>
  'taskId' in event ? { kind: 'task', id: event.taskId } : { kind: 'goal', id: event.goalId };
const canonical = (event: Stamped): Stamped => asStamped(event, { seq: event.seq, at: event.at, ...(event.repo === undefined ? {} : { repo: event.repo }) });
const committedSource = (store: Store, event: Source): void => {
  const source = 'taskId' in event ? store.events(event.taskId, 1, [event.type], event.seq + 1)
    : store.recent([event.type], 1, event.repo, { seq: event.seq, order: 'oldest' });
  if (!source.ok) throw source.error;
  const stored = source.value[0];
  if (stored?.seq !== event.seq || !isDeepStrictEqual(canonical(stored), canonical(event))) throw new Error('diagnostic source differs from the committed event');
};
const sourceWork = (store: Store, event: Source): Work | null => {
  const row = 'taskId' in event ? orThrow(store.task(event.taskId)) : orThrow(store.goal(event.goalId));
  if (row === null || event.at < row.at) return null;
  if (event.type === 'task.correction' && event.taskAt !== row.at) return null;
  committedSource(store, event);
  return { ...diagnosticWork(event), at: row.at };
};
export const diagnosticParent = (store: Store, work: Parameters<Store['workRequest']>[0]): (RequestIdentity & { readonly origin: 'front' }) | null => {
  const parent = orThrow(store.workRequest(work));
  if (parent?.origin !== 'front') return null;
  const request = store.findRequest(parent.repo, parent.ref);
  if (!request.ok || request.value?.at !== parent.at) throw request.ok ? new Error('diagnostic request is missing or replaced') : request.error;
  return { ...parent, origin: 'front' };
};
const ANNOTATION_PAGE = 1000;
const alreadyRecorded = (store: Store, event: Source, requestRepo: string): boolean => {
  const read = 'taskId' in event ? store.events(event.taskId, Number.MAX_SAFE_INTEGER, ['request.diagnostic'])
    : store.recent(['request.diagnostic'], ANNOTATION_PAGE, requestRepo, { seq: event.seq, order: 'oldest' });
  if (!read.ok) throw read.error;
  if (!('taskId' in event) && read.value.length === ANNOTATION_PAGE) throw new Error('goal diagnostic deduplication coverage is unknown');
  return read.value.some((item) => item.type === 'request.diagnostic' && item.source.seq === event.seq);
};
const annotate = (store: Store, event: Source): void => {
  const kind = diagnosticKind(event);
  if (kind === null) return;
  const work = sourceWork(store, event);
  if (work === null) return;
  const parent = diagnosticParent(store, work);
  if (parent === null || alreadyRecorded(store, event, parent.repo)) return;
  const cause = event.type === 'task.correction' ? event.cause : 'unknown';
  const seq = store.nextSeq({ type: 'request.diagnostic', request: parent, ...('taskId' in event ? { taskId: event.taskId } : {}), work,
    source: { seq: event.seq, type: event.type }, kind, cause, classification: cause === 'unknown' ? 'unknown' : 'rule', repo: parent.repo, at: event.at });
  if (seq === null) throw new Error('request diagnostic store is closed');
};
const observed = (result: Result<void, Error>): void => {
  if (!result.ok) attempt(() => { log(`request diagnostics unavailable: ${result.error.message}`); });
};
/** All grant callers converge here after the existing durable charge. No grant token is copied to the log. */
type Correction = { readonly taskId: string; readonly taskAt: number; readonly state: RetryState; readonly cause: RequestCause };
const persistCorrection = (store: Store, { taskId, taskAt, state, cause }: Correction): void => {
  observed(attempt(() => {
    const saved = store.transaction(() => attempt(() => {
      const row = orThrow(store.task(taskId));
      if (row?.at !== taskAt) throw new Error('correction task is missing or replaced');
      const event = { type: 'task.correction', taskId, taskAt: row.at, revision: state.revision, retries: state.retries, startup: state.startup, cause, repo: row.repo ?? '', at: Date.now() } as const;
      const seq = store.nextSeq(event);
      if (seq === null) throw new Error('correction diagnostic store is closed');
      annotate(store, { ...event, seq });
    }));
    if (!saved.ok) throw saved.error;
  }));
};
/** Observe only after the grant's enclosing transaction commits; never endanger its authority. */
export const recordCorrection = (store: Store, correction: Correction): void => {
  observed(attempt(() => {
    orThrow(store.transaction(() => ok(undefined), () => { persistCorrection(store, correction); }));
  }));
};
/** Attach once to the root bus, before task producers. Diagnostic events never feed this observer recursively. */
export const observeRequestDiagnostics = (store: Store, bus: EventBus): (() => void) => bus.subscribe((event) => {
  const source = diagnosticSource(event);
  if (source === null || source.type === 'task.correction') return;
  observed(attempt(() => {
    orThrow(store.transaction(() => attempt(() => { annotate(store, source); })));
  }));
});

/** Root transcript and diagnostic observers share intake and shutdown. */
export const recordRequestLog = (store: Store, bus: EventBus, options: Parameters<typeof recordLog>[2]): ReturnType<typeof recordLog> => {
  const transcript = recordLog(store, bus, options);
  const stop = observeRequestDiagnostics(store, bus);
  return { drain: () => { stop(); return transcript.drain(); }, close: () => { stop(); transcript.close(); } };
};
