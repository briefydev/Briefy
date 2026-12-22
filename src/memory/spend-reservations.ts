// One captured dispatch owns a positive claim until its exact usage and terminal evidence settle it. A claim settled by
// the ledger (`proof: 'ledger'`: a CLI's own process books its usage, Briefy makes no call to observe) closes when its leg
// ends: settled by the rows booked under its dispatch, or closed as unknown when none came back, and still counted (the
// architecture plan: a lost worker or a missing usage report is not a refund).
import { z } from 'zod';
import { attempt, type Result } from '../core/result.js';
import { transact, type Db } from './db.js';

export type SpendIdentity = { readonly taskId: string; readonly workerId: string; readonly dispatchId: string; readonly requestHash: string };
export type SpendReservation = SpendIdentity & { readonly id: number; readonly at: number; readonly tokens: number; readonly endedAt: number | null; readonly producer: string | null; readonly proof: 'invocations' | 'ledger'; readonly unknown: boolean };
export const SPEND_RESERVATIONS_V60: readonly string[] = [
  'CREATE TABLE spend_reservations (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, worker_id TEXT NOT NULL, dispatch_id TEXT NOT NULL, request_hash TEXT NOT NULL, at INTEGER NOT NULL, tokens INTEGER NOT NULL CHECK (tokens > 0), producer TEXT, ended_at INTEGER, settled_at INTEGER)',
  'CREATE UNIQUE INDEX spend_reservations_open ON spend_reservations (task_id) WHERE settled_at IS NULL',
  'CREATE UNIQUE INDEX spend_reservations_dispatch ON spend_reservations (dispatch_id)',
];
/** v66: the dispatch each ledger row was booked under (`harness/legs-usage.ts`), what a claim settled by the ledger is
 *  settled against; which proof a claim waits for; and a claim closed as unknown (its usage never came back), which
 *  every balance still counts. */
export const SPEND_RESERVATIONS_V66: readonly string[] = [
  'ALTER TABLE usage ADD COLUMN dispatch_id TEXT',
  'CREATE INDEX usage_dispatch ON usage (dispatch_id) WHERE dispatch_id IS NOT NULL',
  "ALTER TABLE spend_reservations ADD COLUMN proof TEXT NOT NULL DEFAULT 'invocations' CHECK (proof IN ('invocations', 'ledger'))",
  'ALTER TABLE spend_reservations ADD COLUMN unknown INTEGER NOT NULL DEFAULT 0',
];
/** Why a task's next leg waits: its last dispatch, or a call under it, has not ended, so its usage may still come
 *  (`harness/spend-reservations.ts`). */
export const PRIOR_OPEN = 'its prior dispatch is still open — /resume once it has ended, or after Briefy restarts';
export type SpendReservationStore = {
  /** `lost`: the claims closed as unknown, which no proof will settle and every balance still counts. */
  readonly reserveSpend: (ask: SpendIdentity & { readonly proof?: 'ledger' }, grant: (open: readonly SpendReservation[], current: SpendReservation | undefined, lost: readonly SpendReservation[]) => number | string) => Result<SpendReservation | string, Error>;
  readonly beginSpendDispatch: (claim: SpendIdentity) => Result<void, Error>;
  readonly endSpendDispatch: (claim: SpendIdentity) => Result<void, Error>;
  readonly settleSpend: (claim: SpendReservation) => Result<number, Error>;
  readonly spendReservations: () => Result<readonly SpendReservation[], Error>;
  /** Close an open claim: settled by the ledger, or as unknown, whatever its proof. 1 where it closed, 0 where it was not open. */
  readonly closeSpend: (claim: SpendReservation, how: 'settled' | 'unknown') => Result<number, Error>;
  /** Raise an open claim whose leg is still running to what `grant` gives — asked as `reserveSpend` asks, in one
   *  transaction over every claim — for one call of a route that bounds each call (`harness/spend-reservations.ts
   *  callFit`). Never lowered. The claim as it then stands, or the refusal. */
  readonly growSpend: (ask: SpendIdentity, grant: (open: readonly SpendReservation[], current: SpendReservation, lost: readonly SpendReservation[]) => number | string) => Result<SpendReservation | string, Error>;
  readonly unknownReservations: () => Result<readonly SpendReservation[], Error>;
};
const shape = z.object({ id: z.number().int().positive(), taskId: z.string().min(1), workerId: z.string().min(1), dispatchId: z.string().min(1), requestHash: z.string().min(1), at: z.number(), tokens: z.number().int().positive(), endedAt: z.number().nullable(), producer: z.string().nullable(), proof: z.enum(['invocations', 'ledger']), unknown: z.boolean() });
const reservation = (row: Record<string, unknown>): SpendReservation => shape.parse({ id: row['id'], taskId: row['task_id'], workerId: row['worker_id'], dispatchId: row['dispatch_id'], requestHash: row['request_hash'], at: row['at'], tokens: row['tokens'], endedAt: row['ended_at'], producer: row['producer'], proof: row['proof'], unknown: row['unknown'] === 1 });
const matches = (row: SpendIdentity, ask: SpendIdentity): boolean => row.dispatchId === ask.dispatchId && row.requestHash === ask.requestHash && row.workerId === ask.workerId && row.taskId === ask.taskId;

export const reservationStore = (db: Db, keep: <T>(write: () => T) => Result<T, Error>): SpendReservationStore => {
  const open = db.prepare('SELECT * FROM spend_reservations WHERE settled_at IS NULL ORDER BY id ASC');
  const reserve = db.prepare('INSERT INTO spend_reservations (task_id, worker_id, dispatch_id, request_hash, at, tokens, proof) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const begin = db.prepare("UPDATE spend_reservations SET producer = 'raw-openai-invocation' WHERE task_id = ? AND worker_id = ? AND dispatch_id = ? AND request_hash = ? AND ended_at IS NULL AND settled_at IS NULL AND producer IS NULL");
  // Ended whether or not a call opened under it: no producer is installed on an ended dispatch (`begin`).
  const end = db.prepare('UPDATE spend_reservations SET ended_at = COALESCE(ended_at, ?) WHERE task_id = ? AND worker_id = ? AND dispatch_id = ? AND request_hash = ?');
  const settle = db.prepare('UPDATE spend_reservations SET settled_at = ? WHERE id = ? AND task_id = ? AND worker_id = ? AND dispatch_id = ? AND request_hash = ? AND ended_at IS NOT NULL AND settled_at IS NULL');
  const close = db.prepare("UPDATE spend_reservations SET ended_at = COALESCE(ended_at, ?), settled_at = ?, unknown = ? WHERE id = ? AND task_id = ? AND worker_id = ? AND dispatch_id = ? AND request_hash = ? AND (? = 1 OR (proof = 'ledger' AND producer IS NULL)) AND settled_at IS NULL");
  const lostAll = db.prepare('SELECT * FROM spend_reservations WHERE unknown = 1 ORDER BY id ASC');
  const grow = db.prepare('UPDATE spend_reservations SET tokens = ? WHERE id = ? AND tokens < ? AND ended_at IS NULL AND settled_at IS NULL');
  const lost = (): SpendReservation[] => lostAll.all().map(reservation);
  /** One admission over every open claim, in a durable commit of its own: a claim made (`reserveSpend`) or raised. */
  const admitted = <T>(work: (held: readonly SpendReservation[]) => T): Result<T, Error> => keep(() => {
    if (db.inTransaction()) throw new Error('spend admission requires its own durable commit');
    return transact(db, () => work(open.all().map(reservation)));
  });
  return {
    reserveSpend: (ask, grant) => admitted((held) => {
      if ([ask.taskId, ask.workerId, ask.dispatchId, ask.requestHash].some((part) => part === '')) throw new Error('spend admission has no immutable dispatch identity');
      const mine = held.find((row) => row.taskId === ask.taskId);
      if (mine !== undefined && (mine.endedAt !== null || !matches(mine, ask))) return PRIOR_OPEN;
      const granted = grant(held, mine, lost());
      if (typeof granted === 'string') return granted;
      if (!Number.isFinite(granted) || Math.floor(granted) <= 0) return 'no positive token allowance remains for this dispatch';
      if (mine !== undefined) return mine;
      const at = Date.now(), tokens = Math.floor(granted), proof = ask.proof ?? 'invocations';
      const { taskId, workerId, dispatchId, requestHash } = ask;
      return { id: Number(reserve.run(taskId, workerId, dispatchId, requestHash, at, tokens, proof).lastInsertRowid), taskId, workerId, dispatchId, requestHash, at, tokens, endedAt: null, producer: null, proof, unknown: false };
    }),
    beginSpendDispatch: (claim) => keep(() => { if (db.inTransaction()) throw new Error('spend producer installation requires its own durable commit'); if (Number(begin.run(claim.taskId, claim.workerId, claim.dispatchId, claim.requestHash).changes) === 0) throw new Error('spend dispatch identity is not current'); }),
    endSpendDispatch: (claim) => keep(() => { if (Number(end.run(Date.now(), claim.taskId, claim.workerId, claim.dispatchId, claim.requestHash).changes) === 0) throw new Error('spend dispatch identity changed before closure'); }),
    settleSpend: (claim) => keep(() => Number(settle.run(Date.now(), claim.id, claim.taskId, claim.workerId, claim.dispatchId, claim.requestHash).changes)),
    spendReservations: () => attempt(() => open.all().map(reservation)),
    closeSpend: (claim, how) => keep(() => { const at = Date.now(), unknown = how === 'unknown' ? 1 : 0; return Number(close.run(at, at, unknown, claim.id, claim.taskId, claim.workerId, claim.dispatchId, claim.requestHash, unknown).changes); }),
    unknownReservations: () => attempt(lost),
    growSpend: (ask, grant) => admitted((held) => {
      const mine = held.find((row) => matches(row, ask) && row.endedAt === null);
      if (mine === undefined) return 'the leg’s claim is not open';
      const granted = grant(held, mine, lost());
      if (typeof granted === 'string') return granted;
      const tokens = Math.max(mine.tokens, Math.ceil(granted));
      grow.run(tokens, mine.id, tokens);
      return { ...mine, tokens };
    }),
  };
};
