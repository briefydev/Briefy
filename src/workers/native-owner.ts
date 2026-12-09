import { NATIVE_RUNTIME_IDENTITY } from '../providers/native-runtime.js';
import type { NativeAssignmentStart } from '../core/native-assignment.js';
import type { RoomClaim } from './pool-room.js';
import type { EventBus } from '../core/events.js';
// Bind native dispatch and streamed progress to the assignment that created them, never ambient callback context.
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { NATIVE_REFUSED } from '../core/words.js';
import type { NativeAssignment } from '../memory/task-owner.js';
import type { SpawnOptions, Worker, WorkerRef } from './adapter.js';

export type NativeOwner = (ref: WorkerRef, start?: NativeAssignmentStart) => Result<NativeAssignment, string>;
type OwnerOptions = { readonly adapter: string; readonly read: NativeOwner | undefined; readonly ref: () => WorkerRef; readonly policy: Pick<SpawnOptions, 'sessionAuthority'>; readonly cleanup?: ((close: () => Promise<void>) => Promise<Result<void, string>>) | undefined; readonly denied?: () => void; readonly room?: RoomClaim | undefined; readonly start?: Pick<NativeAssignmentStart, 'workerId' | 'leg'> };
export const nativeOwner = (options: OwnerOptions): { readonly settings: Pick<SpawnOptions, 'sessionAuthority' | 'nativeAssignment'>; readonly wrap: (worker: Worker) => Worker; readonly valid: () => Result<void, string>; readonly owns: () => Result<void, string>; readonly bus: (bus: EventBus) => EventBus; readonly admit: (ref: WorkerRef) => void } => {
  const { adapter, read, ref, policy, cleanup = async (close: () => Promise<void>) => { await close(); return ok(undefined); }, denied = () => undefined, room, start } = options;
  if (room === undefined && adapter === 'codex-native' && read === undefined) throw new Error(`${NATIVE_REFUSED.authority} Native ownership reader is unavailable.`);
  const identity = start === undefined ? undefined : { ...start, runtime: NATIVE_RUNTIME_IDENTITY };
  const claim = room === undefined && adapter === 'codex-native' ? read : undefined;
  let assigned: ReturnType<NativeOwner> | null = null;
  let taskId: string | null = null;
  const admit = (assignment: WorkerRef): void => {
    if (claim === undefined || assignment.taskId === null) return;
    if (assigned === null) { taskId = assignment.taskId; assigned = claim(assignment, identity); }
    if (taskId !== assignment.taskId) { denied(); throw new Error(`${NATIVE_REFUSED.authority} This native assignment belongs to an earlier task.`); }
    const admitted = assigned.ok ? assigned.value.check() : assigned;
    if (!admitted.ok) { denied(); throw new Error(`${NATIVE_REFUSED.authority} ${admitted.error}`); }
  };
  admit(ref());
  const check = (): Result<void, string> => {
    if (claim === undefined) return policy.sessionAuthority?.() ?? err('Native authority is unavailable.');
    assigned ??= claim(ref(), identity);
    const allowed = assigned.ok ? assigned.value.check() : assigned;
    return allowed.ok ? policy.sessionAuthority?.() ?? err('Native authority is unavailable.') : err(`${NATIVE_REFUSED.authority} ${allowed.error}`);
  };
  const retirement = async (work: () => Promise<void>): Promise<void> => {
    const proof = assigned?.ok === true ? assigned.value : { closing: () => undefined, retired: () => undefined, failed: () => undefined };
    proof.closing();
    const closingWork: { pending: Promise<void> | null } = { pending: null };
    const close = (): Promise<void> => closingWork.pending ??= tryCatch(work).then((result) => { if (!result.ok) throw result.error; });
    const ended = await tryCatch(() => cleanup(close));
    if (closingWork.pending === null) { await tryCatch(close); proof.failed(); throw new Error('Native cleanup did not capture and close its worker.'); }
    const completed = closingWork.pending;
    const result = await tryCatch(() => completed);
    if (!result.ok) { proof.failed(); throw result.error; }
    if (!ended.ok) { proof.failed(); throw ended.error; }
    if (!ended.value.ok) { proof.failed(); throw new Error(ended.value.error); }
    const saved = attempt(proof.retired); if (!saved.ok) { proof.failed(); throw new Error(`${NATIVE_REFUSED.authority} ${saved.error.message}`); }
  };
  let closing: Promise<void> | null = null;
  const closeWorker = (worker: Worker): Promise<void> => closing ??= retirement(() => worker.close());
  const wrap = (worker: Worker): Worker => claim === undefined ? worker : {
    ...worker, closesLeg: true,
    async *send(...args) {
      const allowed = check();
      if (!allowed.ok) { yield { type: 'error', message: allowed.error }; return; }
      for await (const event of worker.send(...args)) {
        // Accounting remains observable even when predecessor progress is refused.
        const current = event.type === 'usage' ? allowed : check();
        if (!current.ok) { yield { type: 'error', message: current.error }; return; }
        yield event;
      }
    },
    close: () => closeWorker(worker),
    // Not closed first where no session is open to park on: the worker says so, and nothing was cut (`Worker.park`).
    ...(worker.park === undefined ? {} : { park: async () => { const stopped = closing === null && worker.kept?.() === null ? ok(undefined) : await tryCatch(() => closeWorker(worker)); return stopped.ok ? await worker.park?.() ?? err('Native parking is unavailable.') : err(stopped.error.message); } }),
  };
  const valid = (): Result<void, string> => claim === undefined ? { ok: true, value: undefined } : assigned?.ok === true ? assigned.value.check() : assigned ?? err('Native assignment has no owner.');
  const owns = (): Result<void, string> => claim === undefined ? ok(undefined) : assigned?.ok === true ? assigned.value.owns() : assigned ?? err('Native assignment has no owner.');
  const bus = (source: EventBus): EventBus => claim === undefined ? source : {
    ...source,
    emit: (event, options) => valid().ok ? source.emit(event, options) : null,
    inject: (event) => { if (valid().ok) source.inject(event); },
    forRepo: (repo) => bus(source.forRepo(repo)),
  };
  return { settings: claim === undefined ? policy : { sessionAuthority: check, nativeAssignment: { begin: (request) => assigned?.ok === true && assigned.value.evidence !== undefined ? assigned.value.evidence.begin(request) : err('Native assignment evidence is unavailable.'), observed: (attempt, observation) => assigned?.ok === true && assigned.value.evidence !== undefined ? assigned.value.evidence.observed(attempt, observation) : err('Native assignment evidence is unavailable.') } }, wrap, valid, owns, bus, admit };
};
