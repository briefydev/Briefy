import type { WorkerUsageLookup } from '../core/worker-usage.js';
// One row of the cost ledger as a reader gets it (`store.ts usage`), apart from the store for size (R6).
import { attempt, type Result } from '../core/result.js';
import { transact, type Db } from './db.js';
export { WORKER_USAGE_V64 } from './worker-usage.js';
import { settleWorkerUsage } from './worker-usage.js';
import type { WorkerUsageSettlement } from '../core/worker-usage.js';
import type { InvocationStore, RequestIdentity } from './invocation-usage.js';
import { askedWriter, selectUsage } from './usage-asked.js';
import { nativeUsageStore, type NativeUsageStore } from './native-usage.js';

/** One row per model call, front or worker (§3 "ledger after the stream"); E5 reads it. */
export type UsageRow = {
  readonly at: number;
  readonly taskId: string | null;
  readonly workerId: string;
  readonly path: string;
  /** **Which leg of the task spent this** (the 2026-09-22 drive, row 6): `tester`, `builder`, `review` — the word
   *  `/report` names a share by. A task's cost was the last worker's, about 4× under on a task with a tester, and
   *  nothing on the row could say whose the money was: the ledger held a `worker_id` and the roles were knowable
   *  only by reading the rotations around `task.tested`, which is a second reading of a fact nothing recorded.
   *  '' on a row written before the column existed, and on a call no role was named for. */
  readonly role: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheKnown?: false;
  readonly costUsd: number;
  /** **The model that served this call**, as the vendor named it (the 2026-10-16 usage accounting): a task that
   *  switched models mid-way is billed to each in turn, never to the model it was configured with. '' where no
   *  model was named — a row written before the column existed, or a path that does not say. */
  readonly model: string;
  /** The model the call was asked for, where its vendor named none that served it (`usage-asked.ts`). */
  readonly askedModel?: string;
  /** The tool calls the call made, counted off the worker's own events; **null where nobody counted** — a row
   *  written before the column existed, or a call outside a worker leg. Never 0 for "unknown": a measured zero and
   *  a reading nobody took are two different answers, and only one of them is a number. */
  readonly toolCalls: number | null;
  /** Its leg was admitted as work on a key, whatever its worker's name says: one worker can run on a plan or on a key. */
  readonly claimed?: true;
};

/** A ledger row as SQLite hands it back, in the reader's names. */
const usageRow = (row: Record<string, unknown>): UsageRow => ({
  at: Number(row['at']),
  taskId: typeof row['task_id'] === 'string' ? row['task_id'] : null,
  workerId: String(row['worker_id']),
  path: String(row['path']),
  role: typeof row['role'] === 'string' ? row['role'] : '',
  input: Number(row['input']),
  output: Number(row['output']),
  cacheRead: Number(row['cache_read']),
  cacheWrite: Number(row['cache_write']),
  ...(row['cache_known'] === 0 ? { cacheKnown: false } : {}),
  costUsd: Number(row['cost_usd']),
  model: typeof row['model'] === 'string' ? row['model'] : '',
  ...(typeof row['asked_model'] === 'string' ? { askedModel: row['asked_model'] } : {}),
  toolCalls: row['tool_calls'] === null || row['tool_calls'] === undefined ? null : Number(row['tool_calls']),
  ...(row['claimed'] === 1 ? { claimed: true } : {}),
});

export const WORKER_USAGE_V63: readonly string[] = ['CREATE TABLE worker_usage_receipts (source_key TEXT PRIMARY KEY)'];

/** `dispatchId`: the leg the row was booked in (`harness/legs-usage.ts`), what settles that leg's claim (v66). */
type UsageEntry = Omit<UsageRow, 'at' | 'model' | 'askedModel' | 'toolCalls' | 'claimed'> & { readonly model?: string; readonly askedModel?: string | null; readonly toolCalls?: number | null; readonly sourceKey?: string; readonly settlement?: WorkerUsageSettlement; readonly dispatchId?: string };
type UsageFilter = { readonly taskId?: string; readonly path?: string; readonly since?: number };
export { SPEND_RESERVATIONS_V60, SPEND_RESERVATIONS_V66, type SpendReservation, type SpendIdentity, type SpendReservationStore } from './spend-reservations.js';
import { reservationStore, type SpendReservationStore } from './spend-reservations.js';

type UsageLedgerRow = UsageRow & { readonly id: number };
/** **One request's own ledger** (the architecture plan, "Budget and context": one request has one total budget): every
 *  row its tasks wrote (their ids read by `work-request.ts requestTasks`, the one reader of them), and every row its own
 *  calls wrote (the chat's turns, Briefy's asides: `invocations`), each once; and its calls whose usage has not settled. */
type RequestLedger = { readonly rows: readonly UsageRow[]; readonly unsettled: readonly string[] };
/** v65: what a request's ledger is read by at each admission (`requestUsage`, `requestTasks`), so neither reads a whole
 *  table: the ledger was searched by task with no index at all, and a request's tasks by request with none. */
export const REQUEST_USAGE_V65: readonly string[] = ['CREATE INDEX usage_task ON usage (task_id)', 'CREATE INDEX tasks_request ON tasks (request_repo, request_ref, request_at)'];
type UsageSnapshot = { readonly rows: readonly UsageLedgerRow[]; readonly issues: readonly string[] };
/** Public ledger access, including the opt-in final snapshot retained after connection close. */
export type UsageAccess = {
  readonly workerUsageSeen: WorkerUsageLookup;
  usageSnapshot(): Result<UsageSnapshot, Error>;
  addUsage(row: UsageEntry): Result<void, Error>;
  /** Only rows stamped at or after `since`; existing ledger filters never invent a second total. */
  usage(filter: UsageFilter): Result<readonly UsageRow[], Error>;
  requestUsage(request: RequestIdentity, tasks: readonly string[]): Result<RequestLedger, Error>;
  /** The rows booked in one leg (v66), each once: what its claim is settled against. */
  dispatchUsage(dispatchId: string): Result<readonly UsageRow[], Error>;
};

type Ledger = { readonly workerUsageSeen: WorkerUsageLookup; readonly usageLedger: () => Result<readonly UsageLedgerRow[], Error> } & NativeUsageStore & SpendReservationStore & Pick<UsageAccess, 'requestUsage' | 'dispatchUsage'> & { readonly addUsage: (row: UsageEntry) => Result<void, Error>; readonly usage: (filter: UsageFilter) => Result<readonly UsageRow[], Error> };
/** The store enables this reader's final capture only when a caller first requests a snapshot. */
export const usageSnapshots = (db: Db, reads: Pick<Ledger, 'usageLedger' | 'nativeUsageIssues'> & Pick<InvocationStore, 'invocationIssues'>, enable: (freeze: () => void) => void): UsageAccess['usageSnapshot'] => {
  let finalUsage: Result<UsageSnapshot, Error> | undefined;
  const readUsage = (): Result<UsageSnapshot, Error> => attempt(() => transact(db, () => {
    const rows = reads.usageLedger(), native = reads.nativeUsageIssues({}), calls = reads.invocationIssues({});
    if (!rows.ok) throw rows.error;
    if (!native.ok) throw native.error;
    if (!calls.ok) throw calls.error;
    return { rows: rows.value, issues: [...native.value, ...calls.value] };
  }));
  const freeze = (): void => { finalUsage = readUsage(); };
  return () => { enable(freeze); return finalUsage ?? readUsage(); };
};

/** The existing outage wrapper observes every ledger mutation, including native atomic receipt writes. */
export const usageStore = (db: Db, keep: <T>(write: () => T) => Result<T, Error>): Ledger => {
  const native = nativeUsageStore(db), rows = selectUsage(db), asked = askedWriter(db);
  const insert = db.prepare('INSERT INTO usage (at, task_id, worker_id, path, role, input, output, cache_read, cache_write, cost_usd, model, tool_calls, cache_known, dispatch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const receipt = db.prepare('SELECT source_key FROM worker_usage_receipts WHERE source_key = ?');
  const link = db.prepare('INSERT INTO worker_usage_receipts (source_key) VALUES (?)');
  const select = db.prepare(`${rows} WHERE (? IS NULL OR u.task_id = ?) AND (? IS NULL OR u.path = ?) AND (? IS NULL OR u.at >= ?) ORDER BY u.at ASC, u.id ASC`);
  const write = (work: () => Result<void, Error>): Result<void, Error> => keep(() => { const saved = work(); if (!saved.ok) throw saved.error; });
  const bound = 'request_repo = ? AND request_ref = ? AND request_at = ?';
  // A goal's own calls are booked under the goal's id, the chat's under none: the invocation
  // names their request either way. One SELECT over the ledger, so a row matched twice is still one row.
  const underRows = db.prepare(`${rows} WHERE u.task_id IN (SELECT value FROM json_each(?)) OR u.invocation_id IN (SELECT id FROM invocations WHERE ${bound}) ORDER BY u.at ASC, u.id ASC`);
  const byDispatch = db.prepare(`${rows} WHERE u.dispatch_id = ? ORDER BY u.at ASC, u.id ASC`);
  const underCalls = db.prepare(`SELECT id FROM invocations WHERE ${bound} AND (usage_state <> 'complete' OR consumer_outcome IS NULL OR terminal = 0) ORDER BY at ASC`);
  return {
    ...native,
    workerUsageSeen: (sourceKey, turnKeys) => attempt(() => {
      if (receipt.get(sourceKey) !== undefined) return true;
      const final = db.prepare('SELECT source_turn FROM worker_usage_turns WHERE source_turn = ? AND final = 1');
      return turnKeys.some((key) => final.get(key) !== undefined);
    }),
    usageLedger: () => attempt(() => select.all(null, null, null, null, null, null).map((row) => ({ ...usageRow(row), id: Number(row['id']) }))),
    recordNativeUsage: (entry) => write(() => native.recordNativeUsage(entry)),
    nativeUsageTools: (source, attribution, count) => write(() => native.nativeUsageTools(source, attribution, count)),
    ...reservationStore(db, keep),
    addUsage: (r) => keep(() => { transact(db, () => {
      // The receipt and ledger row commit together. A reopened session or another connection sees the same key;
      // worker, task and role changes cannot turn a replay into another charge. Unkeyed callers keep appending.
      if (r.sourceKey !== undefined && receipt.get(r.sourceKey) !== undefined) return;
      const settled = r.settlement === undefined ? r : settleWorkerUsage(db, r.settlement);
      if (settled !== null) asked.keep(insert.run(Date.now(), r.taskId, r.workerId, r.path, r.role, settled.input, settled.output, settled.cacheRead, settled.cacheWrite, settled.costUsd, r.model ?? '', r.toolCalls ?? null, settled.cacheKnown === false ? 0 : 1, r.dispatchId ?? null).lastInsertRowid, r.askedModel);
      if (r.sourceKey !== undefined) link.run(r.sourceKey);
    }); }),
    usage: (f) => attempt(() => select.all(f.taskId ?? null, f.taskId ?? null, f.path ?? null, f.path ?? null, f.since ?? null, f.since ?? null).map(usageRow)),
    requestUsage: ({ repo, ref, at }, tasks) => attempt(() => transact(db, () => ({
      rows: underRows.all(JSON.stringify(tasks), repo, ref, at).map(usageRow),
      unsettled: underCalls.all(repo, ref, at).map((row) => String(row['id'])),
    }))),
    dispatchUsage: (dispatchId) => attempt(() => byDispatch.all(dispatchId).map(usageRow)),
  };
};
