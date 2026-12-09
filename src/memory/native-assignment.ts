// Protected assignment evidence survives cache pruning and never turns an unknown startup into confirmed closure.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { NativeAssignmentObserved, NativeAssignmentRecorder, NativeAssignmentStart } from '../core/native-assignment.js';
import type { EventBus } from '../core/events.js';
import type { Store } from './store.js';

const NATIVE_ASSIGNMENT_RECEIPT = 'native-assignment';
const PREFIX = `${NATIVE_ASSIGNMENT_RECEIPT}:`;
/** The event a claim commits with. */
export const CLAIMED = 'Native execution owner claimed.';
const positive = z.number().int().positive();
const launch = z.object({ launchId: z.uuid().nullable(), pid: positive, origin: z.object({ pid: positive, start: z.number().positive() }), generation: z.string().min(1) });
const observed = z.object({ profile: z.string().min(1), workerHome: z.string().min(1).nullable().optional(), owner: launch.nullable(), environmentId: z.string().min(1), threadId: z.string().min(1) });
const shape = z.object({ kind: z.literal(NATIVE_ASSIGNMENT_RECEIPT), route: z.literal('codex-native'), id: z.uuid(), taskId: z.string().min(1), ownerRevision: positive, ownerToken: z.string().min(1), workerId: z.string().min(1), leg: z.string().min(1), runtime: z.object({ version: z.string().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/u) }), state: z.enum(['intent', 'observed', 'closed']), attempts: z.array(z.object({ id: z.uuid(), request: z.string().min(1).optional(), observed: observed.optional() })), closedAt: z.number().optional() });
type NativeAssignmentRecord = z.infer<typeof shape>;
/** Nonsecret runtime metadata only after a recorded startup observation; intent alone proves no execution. */
export const assignmentRuntime = (body: string): { readonly key: string; readonly taskId: string; readonly workerId: string; readonly runtime: NativeAssignmentStart['runtime'] } | null => {
  try {
    const value: unknown = JSON.parse(body);
    const parsed = shape.safeParse(value);
    if (!parsed.success || !parsed.data.attempts.some((attempt) => attempt.observed !== undefined)) return null;
    return { key: `native-assignment:${parsed.data.id}`, taskId: parsed.data.taskId, workerId: parsed.data.workerId, runtime: parsed.data.runtime };
  } catch { return null; }
};
type Claimed = { readonly id: string; readonly ownerRevision: number; readonly ownerToken: string };
const unstarted = (body: string, claim: Claimed): boolean => {
  const parsed = attempt(() => shape.parse(JSON.parse(body)));
  if (!parsed.ok) return false;
  const { taskId, ownerRevision, ownerToken, attempts } = parsed.value;
  return taskId === claim.id && ownerRevision === claim.ownerRevision && ownerToken === claim.ownerToken && attempts.length === 0;
};
/** Whether a claim's own record proves no agent start was ever attempted under it. Startup intent commits before anything
 *  native is prepared, so an assignment with none started nothing. Every assignment the claim made must still be on
 *  record and say so; a claim with none, or one that cannot be read, proves nothing. */
export const neverStarted = (store: Pick<Store, 'events' | 'findReceipt'>, claim: Claimed): boolean => {
  const read = store.events(claim.id, Number.MAX_SAFE_INTEGER, ['task.alert']);
  if (!read.ok) return false;
  const alerts = read.value.filter((e) => e.type === 'task.alert');
  const from = alerts.findLastIndex((e) => e.detail === CLAIMED);
  if (from < 0) return false;
  const keys = new Set(alerts.slice(from).flatMap((e) => (e.why?.startsWith(PREFIX) === true ? [e.why] : [])));
  return keys.size > 0 && [...keys].every((key) => {
    const kept = store.findReceipt(key);
    return kept.ok && kept.value !== null && unstarted(kept.value.body, claim);
  });
};
type Context = { readonly store: Store; readonly bus: Pick<EventBus, 'inject'>; readonly taskId: string; readonly repo: string; readonly ownerRevision: number; readonly ownerToken: string };
export type AssignmentEvidence = NativeAssignmentRecorder & { readonly key: string; readonly close: () => Result<void, string> };
export const assignmentEvidence = (o: Context, start: NativeAssignmentStart): Result<AssignmentEvidence, string> => {
  let record: NativeAssignmentRecord = { kind: NATIVE_ASSIGNMENT_RECEIPT, route: 'codex-native', id: randomUUID(), taskId: o.taskId, ownerRevision: o.ownerRevision, ownerToken: o.ownerToken, ...start, state: 'intent', attempts: [] };
  const key = `${PREFIX}${record.id}`;
  const save = (next: NativeAssignmentRecord): Result<void, string> => {
    if (!shape.safeParse(next).success) return err('Native assignment evidence is invalid.');
    const saved = o.store.transaction(() => {
      const kept = o.store.keepReceipt({ key, repo: o.repo, head: '', tree: '', name: NATIVE_ASSIGNMENT_RECEIPT, at: Date.now(), body: JSON.stringify(next) });
      if (!kept.ok) return kept;
      const row = o.store.writeRowEvent({ kind: 'task', id: o.taskId, patch: { expectedOwnerRevision: o.ownerRevision, expectedOwnerToken: o.ownerToken } }, { type: 'task.alert', taskId: o.taskId, kind: 'declared', detail: `Native assignment ${next.state} recorded.`, why: key, repo: o.repo, at: Date.now() }, o.bus.inject);
      return row.ok ? ok(undefined) : row;
    });
    if (!saved.ok) return err(saved.error.message);
    record = next;
    return ok(undefined);
  };
  const first = save(record);
  if (!first.ok) return first;
  return ok({
    key,
    begin: (request) => {
      if (record.state === 'closed') return err('Native assignment evidence is already closed.');
      const id = randomUUID();
      const saved = save({ ...record, state: 'intent', attempts: [...record.attempts, { id, ...(request === undefined ? {} : { request }) }] });
      return saved.ok ? ok(id) : saved;
    },
    observed: (id, observation: NativeAssignmentObserved) => {
      const parsed = observed.safeParse(observation);
      if (!parsed.success || record.state === 'closed' || !record.attempts.some((attempt) => attempt.id === id && attempt.observed === undefined)) return err('Native assignment observation has no recorded startup intent.');
      const attempts = record.attempts.map((attempt) => attempt.id === id ? { ...attempt, observed: parsed.data } : attempt);
      const saved = save({ ...record, state: attempts.every((attempt) => attempt.observed !== undefined) ? 'observed' : 'intent', attempts });
      if (!saved.ok) return saved;
      return observation.owner?.launchId === null || observation.owner === null ? err('The native owner host-launch identity is unknown. Its task remains held; explicitly reconcile the legacy owner before retrying.') : ok(undefined);
    },
    close: () => {
      if (record.attempts.some((attempt) => attempt.observed?.owner?.launchId === null || attempt.observed?.owner?.launchId === undefined)) return err('Native startup has unresolved assignment evidence; ownership remains held.');
      return save({ ...record, state: 'closed', closedAt: Date.now() });
    },
  });
};
