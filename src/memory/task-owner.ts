// Capture one supervised run's authority independently of its reusable worker/session ids.
import { assignmentEvidence, CLAIMED, neverStarted } from './native-assignment.js';
import type { NativeAssignmentRecorder, NativeAssignmentStart } from '../core/native-assignment.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { err, ok, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import type { Store, TaskPatch, TaskRow } from './store.js';

type Claim = { readonly revision: number; readonly token: string; readonly repo: string };
type Retirement = { state: 'active' | 'closing' | 'retired' | 'failed'; readonly done: Promise<void>; readonly end: () => void };
type Completion = { readonly check: () => Promise<Result<void, string>>; readonly publish: (checked: Result<void, string>) => Result<Result<void, string>, Error> };
type Scope = { readonly key: Store['close']; readonly store: Store; readonly id: string; claim: Claim | null; denied: boolean; readonly assignments: Retirement[]; release: (() => Result<void, string>) | null; completion: Completion | null; retryGrant: string; readonly retryRun: string; retryTaskAt: number | null; closed: boolean };
const current = new AsyncLocalStorage<Scope>();
export type NativeAssignment = { readonly owns: () => Result<void, string>; readonly check: () => Result<void, string>; readonly closing: () => void; readonly evidence?: NativeAssignmentRecorder; readonly retired: () => void; readonly failed: () => void };
type Context = { readonly store: Store; readonly bus: Pick<EventBus, 'inject'> };
const held = 'Prior native execution is unresolved; reconcile its shutdown before starting another owner.';

/** Native success waits for every assignment; other routes retain their existing publication order. */
export const deferNativeCompletion = (store: Store, id: string, completion: Completion): boolean => {
  const scope = current.getStore();
  if (scope?.key !== store.close || scope.id !== id || scope.claim === null) return false;
  scope.completion = completion;
  return true;
};

/** Controls outside the runner keep their existing authority. Runner writes compare its captured claim in SQL. */
export const taskOwnerPatch = (key: Store['close'] | undefined, id: string, patch: TaskPatch): TaskPatch => {
  const scope = current.getStore();
  if (scope === undefined || scope.key !== key || scope.id !== id || patch.stopRevision !== undefined) return patch;
  if (scope.denied) throw new Error(held);
  if (scope.claim === null) return { ...patch, expectedOwnerToken: '' };
  return { ...patch, expectedOwnerRevision: scope.claim.revision, expectedOwnerToken: scope.claim.token };
};
const checkClaim = (o: Pick<Context, 'store'>, id: string, claim: Claim): Result<void, string> => {
  const row = o.store.task(id);
  return row.ok && row.value !== null && row.value.ownerRevision === claim.revision && row.value.ownerToken === claim.token
    ? ok(undefined) : err(held);
};
const releaseClaim = (o: Context, id: string, claim: Claim, detail = 'Native execution owner retired.'): Result<void, string> => {
  const saved = o.store.writeRowEvent({ kind: 'task', id, patch: { ownerToken: '', expectedOwnerRevision: claim.revision, expectedOwnerToken: claim.token } }, { type: 'task.alert', taskId: id, kind: 'declared', detail, repo: claim.repo, at: Date.now() }, o.bus.inject);
  return saved.ok ? ok(undefined) : err(saved.error.message);
};
/** **A resume takes a claim back** (2026-12-15): a crash left it on the row, and the run it names ended with
 *  its daemon, whose processes the next one stops at boot (`workers/reap.ts`). Refusing it left one way on: drop the work. */
export const takeBackClaim = (o: Context, row: TaskRow | undefined): Result<void, string> =>
  row === undefined || (row.ownerToken ?? '') === '' ? ok(undefined)
    : releaseClaim(o, row.id, { revision: row.ownerRevision ?? 0, token: row.ownerToken ?? '', repo: row.repo ?? '' }, 'An earlier agent run of it was never confirmed ended; this resume takes the work over.');
/** **A claim an ended run left, given back where its own record proves no agent start was ever attempted** (2026-11-20:
 *  two tasks waiting for their vendor's window stayed claimed by a daemon that crashed). Any other stays held. Proof and
 *  release are one transaction on that claim's token, so a run still holding it can record no start once it is given
 *  back. The row's claim as it now stands. */
export const releaseUnstarted = (o: Context, row: TaskRow): TaskRow => {
  const { ownerRevision = 0, ownerToken = '' } = row;
  if (ownerToken === '') return row;
  const released = o.store.transaction(() => {
    const given = neverStarted(o.store, { id: row.id, ownerRevision, ownerToken })
      ? releaseClaim(o, row.id, { revision: ownerRevision, token: ownerToken, repo: row.repo ?? '' }, 'Native execution owner released: its record shows no agent start was attempted.') : err(held);
    return given.ok ? given : err(new Error(given.error));
  });
  return released.ok ? { ...row, ownerToken: '' } : row;
};
const claimableRow = (o: Context, id: string): Result<TaskRow, string> => {
  const read = o.store.task(id);
  if (!read.ok || read.value === null) return err('Native task ownership cannot be read.');
  if ((read.value.ownerToken ?? '') !== '') return err(held);
  if ((read.value.stopReason ?? '') !== '') return err('Native task is stopped.');
  return ok(read.value);
};
const claimTask = (o: Context, scope: Scope): Result<Claim, string> => {
  if (scope.claim !== null) return checkClaim(o, scope.id, scope.claim).ok ? ok(scope.claim) : err(held);
  const read = claimableRow(o, scope.id);
  if (!read.ok) return read;
  const row = read.value;
  const claim = { revision: (row.ownerRevision ?? 0) + 1, token: randomUUID(), repo: row.repo ?? '' };
  const saved = o.store.writeRowEvent({ kind: 'task', id: scope.id, expectedStopRevision: row.stopRevision ?? 0, patch: { ownerRevision: claim.revision, ownerToken: claim.token, expectedOwnerRevision: row.ownerRevision ?? 0, expectedOwnerToken: '' } }, { type: 'task.alert', taskId: scope.id, kind: 'declared', detail: CLAIMED, repo: claim.repo, at: Date.now() }, o.bus.inject);
  if (!saved.ok) return err(saved.error.message);
  scope.claim = claim;
  scope.release = () => releaseClaim(o, scope.id, claim);
  return ok(claim);
};

/** Called once per native assignment, while its supervised runner is current. Never steal a saved claim. */
export const claimNativeAssignment = (o: Context, id: string | null, start?: NativeAssignmentStart): Result<NativeAssignment, string> => {
  const scope = current.getStore();
  if (id === null || scope?.key !== o.store.close || scope.id !== id) return err('Native execution has no supervised task owner.');
  if (scope.assignments.some((assignment) => assignment.state !== 'retired')) return err('Prior native assignment retirement is unresolved; a new assignment cannot start.');
  const claimed = claimTask(o, scope);
  if (!claimed.ok) { scope.denied = true; return claimed; }
  const completion = Promise.withResolvers<undefined>();
  const proof: Retirement = { state: 'active', done: completion.promise, end: () => { completion.resolve(undefined); } };
  scope.assignments.push(proof);
  const evidence = start === undefined ? ok(null) : assignmentEvidence({ ...o, taskId: id, repo: claimed.value.repo, ownerRevision: claimed.value.revision, ownerToken: claimed.value.token }, start);
  if (!evidence.ok) { proof.state = 'failed'; proof.end(); scope.denied = true; return evidence; }
  return ok({
    ...(evidence.value === null ? {} : { evidence: evidence.value }),
    owns: () => checkClaim(o, id, claimed.value),
    check: () => proof.state !== 'active' ? err('This native assignment is retiring or has retired.') : checkClaim(o, id, claimed.value),
    closing: () => { if (proof.state === 'active') proof.state = 'closing'; },
    retired: () => { const saved = evidence.value?.close(); if (saved?.ok === false) { proof.state = 'failed'; proof.end(); throw new Error(saved.error); } if (proof.state !== 'failed') proof.state = 'retired'; proof.end(); },
    failed: () => { proof.state = 'failed'; proof.end(); },
  });
};

/** Only one supervised run holds a committed correction grant: the run that charged it, or the one it was moved to by the
 *  durable write that names that run (`retry-limits.ts recoverRetryAttempt`). */
export const authorizeTaskRetry = (store: Store, id: string, grant: string): void => {
  const scope = current.getStore();
  if (scope?.key !== store.close || scope.id !== id || scope.closed || taskRetryRun(store, id) === '') throw new Error('correction has no supervised task owner');
  scope.retryGrant = grant;
};
const retryScope = (key: Store['close'], id: string): Scope | null => {
  const scope = current.getStore();
  return scope?.key === key && scope.id === id && !scope.denied && !scope.closed ? scope : null;
};
export const taskRetryGrant = (store: Store, id: string): string => {
  const scope = retryScope(store.close, id);
  if (scope === null) return '';
  if (scope.claim !== null && !checkClaim({ store }, id, scope.claim).ok) return '';
  return scope.retryGrant;
};

export const taskRetryRun = (store: Pick<Store, 'close' | 'task'>, id: string): string => {
  const scope = retryScope(store.close, id);
  if (scope === null) return '';
  const row = store.task(id);
  if (!row.ok || row.value === null) return '';
  scope.retryTaskAt ??= row.value.at;
  return scope.retryTaskAt === row.value.at ? scope.retryRun : '';
};
export const guardTaskRetryOwner = (store: Pick<Store, 'close' | 'task'>, id: string): void => {
  const scope = current.getStore();
  if (scope?.key === store.close && scope.id === id && taskRetryRun(store, id) === '') throw new Error('task correction creation authority changed');
};
/** Node callbacks supplied by shared watchers retain their registering runner, rather than the emitter's scope. */
export const bindTaskOwner = <A extends readonly unknown[]>(action: (...args: A) => void, active?: () => Result<void, string>): ((...args: A) => void) => {
  const scope = current.getStore(), claim = scope?.claim;
  if (scope === undefined || claim === undefined || claim === null) return action;
  return (...args) => {
    if ((active?.().ok ?? true) && checkClaim({ store: scope.store }, scope.id, claim).ok) current.run(scope, () => { action(...args); });
  };
};

/** A resolved run is insufficient: every assignment must have independently confirmed retirement. */
export const withTaskOwner = <T>(store: Store, id: string, run: () => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const prior = store.task(id);
  if (!prior.ok || (prior.value?.ownerToken ?? '') !== '') return Promise.resolve(err(held));
  const scope: Scope = { key: store.close, store, id, claim: null, denied: false, assignments: [], release: null, completion: null, retryGrant: '', retryRun: randomUUID(), retryTaskAt: prior.value?.at ?? null, closed: false };
  return current.run(scope, async () => {
    const result = await run();
    if (scope.denied) return err(held);
    if (scope.release === null) return result;
    await Promise.all(scope.assignments.filter((assignment) => assignment.state === 'closing').map((assignment) => assignment.done));
    if (scope.assignments.some((assignment) => assignment.state !== 'retired')) return err(held);
    if (result.ok && scope.completion !== null) {
      const completion = scope.completion, release = scope.release;
      const checked = await completion.check();
      // The release CAS takes the write lock before completion. Roll back both on refusal; publish outside
      // the obsolete scope, so learning and listeners see the cleared owner and cannot inherit its authority.
      const committed = current.exit(() => store.transaction(() => {
        const released = release();
        return released.ok ? completion.publish(checked) : err(new Error(released.error));
      }));
      return !committed.ok ? err(committed.error.message) : committed.value.ok ? result : committed.value;
    }
    const released = current.exit(scope.release);
    return released.ok ? result : released;
  }).finally(() => { scope.closed = true; });
};

/** The durable owner fields decoded and compared by the task row writer. */
export const ownerFields = (row: Record<string, unknown>): Pick<TaskRow, 'ownerRevision' | 'ownerToken'> => ({
  ...(Number(row['owner_revision'] ?? 0) === 0 ? {} : { ownerRevision: Number(row['owner_revision']) }),
  ...(typeof row['owner_token'] === 'string' && row['owner_token'] !== '' ? { ownerToken: row['owner_token'] } : {}),
});
export const ownerArguments = (patch: TaskPatch): readonly (number | string | null)[] => {
  const revision = patch.expectedOwnerRevision ?? null, token = patch.expectedOwnerToken ?? null;
  return [revision, revision, token, token];
};

/** Listings preserve authority fields without making omitted legacy fields into new claims. */
export const listedOwnerFields = (row: TaskRow): Pick<TaskRow, 'ownerRevision' | 'ownerToken'> => ({ ...(row.ownerRevision === undefined ? {} : { ownerRevision: row.ownerRevision }), ...(row.ownerToken === undefined ? {} : { ownerToken: row.ownerToken }) });
