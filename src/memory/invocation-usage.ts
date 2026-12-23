// One durable identity per observable Provider.stream invocation. Hidden vendor retries are not separate calls here.
import { z } from 'zod';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Usage } from '../providers/types.js';
import { askedWriter } from './usage-asked.js';
import { modelsWriter, type PricedShare } from './usage-models.js';
import { transact, type Db } from './db.js';

export type RequestIdentity = { readonly repo: string; readonly ref: string; readonly at: number; readonly origin?: 'front' | 'legacy-work' };
export type InvocationStart = { readonly id: string; readonly parent: RequestIdentity; readonly dispatchId: string | null; readonly requestHash: string; readonly inputHash?: string; readonly taskId: string | null; readonly goalId: string | null; readonly workerId: string; readonly path: string; readonly role: string; readonly model: string };
export type InvocationObservation = { readonly usage: Usage | null; readonly completeness: 'partial' | 'complete' | 'unknown'; readonly terminal: boolean; readonly model?: string; /** What the call ran on by its path's own setting, where that says more than the request (`Reading.asked`). */ readonly askedModel?: string; readonly costUsd?: number; /** What of `usage` ran on other models (`usage-models.ts`). */ readonly others?: readonly PricedShare[]; readonly coverage?: 'single-observed-fetch'; readonly incompleteReason?: string };
type InvocationOutcome = 'success' | 'error' | 'cancelled' | 'closed' | 'abandoned';
export type InvocationRecord = InvocationStart & { readonly usageState: 'pending' | 'complete' | 'incomplete' | 'conflict'; readonly usage: Usage | null; readonly terminal: boolean; readonly ledgerId: number | null; readonly consumerOutcome: string | null; readonly issue: string; readonly coverage: 'single-observed-fetch' | null };
/** A call its request reserved before it was sent (v68): what it may spend, and what it has proven so far; a count whose
 *  call never reached its end settles nothing, and reads `incomplete`. `retries`: the tries after its first that were
 *  counted (v69). `usd`: the dollars its reservation may cost, null for a row from before v69 or one nobody priced.
 *  `cut`: a start closed it, and it had not reached its end (`abandonInvocations`). */
export type ReservedCall = Pick<InvocationStart, 'id' | 'role' | 'path' | 'workerId' | 'model'> & { readonly reserved: number; readonly usage: Usage | null; readonly usageState: InvocationRecord['usageState']; readonly retries: number; readonly usd: number | null; readonly cut: boolean };
export type InvocationStore = {
  /** `reserve`: asked in the same transaction, before the call is written — the tokens its day holds for
   *  it (`harness/spend-reservations.ts callsToday`). `usd`: the dollars those tokens may cost. */
  readonly beginInvocation: (start: InvocationStart, reserve?: () => number, usd?: number | null) => Result<{ readonly inserted: boolean; readonly invocation: InvocationRecord }, Error>;
  /** The calls a request reserved for, settled or not (`harness/spend-reservations.ts` counts what each still holds). */
  readonly reservedCalls: (request: RequestIdentity) => Result<readonly ReservedCall[], Error>;
  /** Every reserved call begun since, less those this process still runs: what a day holds for a missing report. */
  readonly lostCalls: (since: number) => Result<readonly ReservedCall[], Error>;
  /** A provider tried a call that reserved again, `times` more: it holds its reservation once for each (v69), and once
   *  ended holds no other work for it. Any other problem recorded on it stays the one it is held for. */
  readonly invocationRetried: (id: string, times: number) => Result<void, Error>;
  /** **Every reserved call a process that is gone left open is closed as `abandoned`**, each once: none of this process's
   *  running calls, and no call its leg's claim holds or that reserved nothing, which stay as they were. What it reserved
   *  stays counted (`reservedCalls`, `lostCalls`); the calls closed are returned for whoever says so. */
  readonly abandonInvocations: () => Result<readonly ReservedCall[], Error>;
  readonly observeInvocation: (id: string, observation: InvocationObservation) => Result<InvocationRecord, Error>;
  /** `most`: what a call ended here can have spent at most, read off what it sent and heard; its reservation is lowered
   *  to it, never raised. Unset, as after a crash, it holds everything it reserved. */
  readonly endInvocation: (id: string, outcome: { readonly outcome: InvocationOutcome; readonly most?: { readonly tokens: number; readonly usd: number | null } }) => Result<InvocationRecord, Error>;
  readonly markInvocationIncomplete: (id: string, reason: string) => Result<void, Error>;
  readonly invocation: (id: string) => Result<InvocationRecord | null, Error>;
  readonly invocationTools: (id: string, count: number) => Result<void, Error>;
  readonly invocationsForDispatch: (dispatchId: string) => Result<readonly InvocationRecord[], Error>;
  readonly invocationIssues: (filter: { readonly taskId?: string; readonly since?: number; readonly allowReservedPending?: true }) => Result<readonly string[], Error>;
};

/** v69: how often a call's provider tried it again, and the dollars its reservation may cost. One way: a build from before
 *  it cannot open the store afterwards. */
export const INVOCATIONS_V69: readonly string[] = ['ALTER TABLE invocations ADD COLUMN retries INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE invocations ADD COLUMN reserved_usd REAL'];
/** v68: the tokens a call's request reserved for it before it was sent; NULL for a call its leg's claim holds. */
export const INVOCATIONS_V68: readonly string[] = ['ALTER TABLE invocations ADD COLUMN reserved INTEGER CHECK (reserved IS NULL OR reserved > 0)'];
export const INVOCATIONS_V61: readonly string[] = [
  "CREATE TABLE invocations (id TEXT PRIMARY KEY, request_repo TEXT NOT NULL, request_ref TEXT NOT NULL, request_at INTEGER NOT NULL, dispatch_id TEXT, task_id TEXT, worker_id TEXT NOT NULL, at INTEGER NOT NULL, start TEXT NOT NULL, usage TEXT, observation TEXT, usage_state TEXT NOT NULL DEFAULT 'pending', terminal INTEGER NOT NULL DEFAULT 0, ledger_id INTEGER, consumer_outcome TEXT, coverage TEXT, issue TEXT NOT NULL DEFAULT '')",
  'CREATE INDEX invocations_dispatch ON invocations (dispatch_id)',
  'CREATE INDEX invocations_request ON invocations (request_repo, request_ref)',
  'ALTER TABLE usage ADD COLUMN invocation_id TEXT',
  'CREATE UNIQUE INDEX usage_invocation ON usage (invocation_id) WHERE invocation_id IS NOT NULL',
  ...['tasks', 'goals'].flatMap((table) => [
    `ALTER TABLE ${table} ADD COLUMN request_repo TEXT`, `ALTER TABLE ${table} ADD COLUMN request_ref TEXT`, `ALTER TABLE ${table} ADD COLUMN request_at INTEGER`, `ALTER TABLE ${table} ADD COLUMN request_origin TEXT`,
    `CREATE TRIGGER ${table}_request_immutable BEFORE UPDATE OF request_repo, request_ref, request_at, request_origin ON ${table} WHEN OLD.request_ref IS NOT NULL AND (NEW.request_repo IS NOT OLD.request_repo OR NEW.request_ref IS NOT OLD.request_ref OR NEW.request_at IS NOT OLD.request_at OR NEW.request_origin IS NOT OLD.request_origin) BEGIN SELECT RAISE(ABORT, 'work request parent is immutable'); END`,
  ]),
];
const count = z.number().nonnegative();
const USAGE_STATE = z.enum(['pending', 'complete', 'incomplete', 'conflict']);
const usageSchema = z.object({ input: count, output: count, cacheRead: count, cacheWrite: count, cacheKnown: z.literal(false).optional() });
const startSchema = z.object({ id: z.string().min(1), parent: z.object({ repo: z.string(), ref: z.string().min(1), at: z.number(), origin: z.enum(['front', 'legacy-work']).optional() }), dispatchId: z.string().nullable(), requestHash: z.string().min(1), inputHash: z.string().min(1).optional(), taskId: z.string().nullable(), goalId: z.string().nullable(), workerId: z.string(), path: z.string(), role: z.string(), model: z.string() });
const parsedStart = (value: unknown): InvocationStart => {
  const { inputHash, ...parsed } = startSchema.parse(value), { origin, ...parent } = parsed.parent;
  return { ...parsed, ...(inputHash === undefined ? {} : { inputHash }), parent: { ...parent, ...(origin === undefined ? {} : { origin }) } };
};
const normalized = (usage: unknown): Usage => {
  const { cacheKnown, ...tokens } = usageSchema.parse(usage);
  return { ...tokens, ...(cacheKnown === undefined ? {} : { cacheKnown }) };
};
const json = (value: unknown): unknown => JSON.parse(String(value));
const record = (row: Record<string, unknown>): InvocationRecord => {
  const start = parsedStart(json(row['start']));
  const indexed = [row['id'], row['request_repo'], row['request_ref'], row['request_at'], row['dispatch_id'], row['task_id'], row['worker_id']];
  const expected = [start.id, start.parent.repo, start.parent.ref, start.parent.at, start.dispatchId, start.taskId, start.workerId];
  if (JSON.stringify(indexed) !== JSON.stringify(expected)) throw new Error('invocation indexed identity conflicts with its intent');
  return { ...start, usage: row['usage'] === null ? null : normalized(json(row['usage'])),
    usageState: USAGE_STATE.parse(row['usage_state']), terminal: z.union([z.literal(0), z.literal(1)]).parse(row['terminal']) === 1,
    ledgerId: typeof row['ledger_id'] === 'number' ? row['ledger_id'] : null, coverage: row['coverage'] === 'single-observed-fetch' ? 'single-observed-fetch' : null,
    consumerOutcome: typeof row['consumer_outcome'] === 'string' ? row['consumer_outcome'] : null, issue: z.string().parse(row['issue']),
  };
};
const monotonic = (before: Usage, after: Usage): boolean => after.input >= before.input && after.output >= before.output && after.cacheRead >= before.cacheRead && after.cacheWrite >= before.cacheWrite;

const conflicts = (held: InvocationRecord, next: { readonly usage: Usage | null; readonly snapshot: string; readonly prior: unknown }): boolean => {
  if (held.usageState === 'conflict') return true;
  if (held.usageState === 'complete') return next.prior !== next.snapshot;
  return next.usage !== null && held.usage !== null && !monotonic(held.usage, next.usage);
};
const stateAfter = (held: InvocationRecord, observation: InvocationObservation): InvocationRecord['usageState'] => {
  if (held.usageState === 'complete') return 'complete';
  return observation.completeness === 'complete' && observation.usage !== null && held.issue === '' ? 'complete' : 'incomplete';
};
/** The one problem a call's own reservation answers: tries its provider made again, each counted (`invocationRetried`). */
const RETRIED = 'its provider tried again; each counted try is held at its reservation';
const reservedCall = (row: Record<string, unknown>): ReservedCall => {
  const start = parsedStart(json(row['start']));
  return { id: start.id, role: start.role, reserved: z.number().int().positive().parse(row['reserved']), usage: row['usage'] === null ? null : normalized(json(row['usage'])), usageState: USAGE_STATE.parse(row['usage_state']),
    retries: count.int().parse(row['retries']), usd: count.nullable().parse(row['reserved_usd']), cut: row['cut'] === 1, path: start.path, workerId: start.workerId, model: start.model };
};
const RESERVED = "SELECT i.start, i.reserved, i.usage, CASE WHEN i.usage_state = 'complete' AND i.terminal = 0 THEN 'incomplete' ELSE i.usage_state END AS usage_state, i.retries, i.reserved_usd, COALESCE(i.consumer_outcome = 'abandoned', 0) AND i.terminal = 0 AS cut FROM invocations i WHERE i.reserved IS NOT NULL AND";
/** An ended call that reserved, with nothing recorded against it but tries its request and its day each hold. */
const BOUNDED = `(i.reserved IS NOT NULL AND i.consumer_outcome IS NOT NULL AND i.usage_state <> 'conflict' AND (i.issue = '' OR (i.retries > 0 AND i.issue = '${RETRIED}')))`;
const requireDispatch = (db: Db, start: InvocationStart): void => {
  if (start.dispatchId === null) return;
  const row = db.prepare('SELECT * FROM spend_reservations WHERE dispatch_id = ?').get(start.dispatchId);
  if (row?.['producer'] !== 'raw-openai-invocation' || row['settled_at'] !== null || row['ended_at'] !== null || row['task_id'] !== start.taskId || row['worker_id'] !== start.workerId || row['request_hash'] !== start.requestHash) throw new Error('invocation dispatch reservation is absent, closed or mismatched');
};

/** What a call with no issue of its own is said to lack: its usage, or its end, never came back. */
export const USAGE_UNFINISHED = 'invocation usage or finalization is incomplete';

export const invocationStore = (db: Db, keep: <T>(work: () => T) => Result<T, Error>): InvocationStore => {
  const one = db.prepare('SELECT * FROM invocations WHERE id = ?');
  const byDispatch = db.prepare('SELECT * FROM invocations WHERE dispatch_id = ? ORDER BY at, id');
  const parent = db.prepare('SELECT at FROM requests WHERE repo = ? AND ref = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO invocations (id, request_repo, request_ref, request_at, dispatch_id, task_id, worker_id, at, start, reserved, reserved_usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const reservedOf = db.prepare(`${RESERVED} i.request_repo = ? AND i.request_ref = ? AND i.request_at = ?`);
  const reservedSince = db.prepare(`${RESERVED} i.at >= ?`);
  // One conditional write ends every reserved call left open but the ones named, and says which it ended and when each began.
  const closing = db.prepare("UPDATE invocations SET consumer_outcome = 'abandoned', usage_state = CASE WHEN usage_state = 'pending' THEN 'incomplete' ELSE usage_state END WHERE consumer_outcome IS NULL AND reserved IS NOT NULL AND id NOT IN (SELECT value FROM json_each(?)) RETURNING id, at");
  const save = db.prepare('UPDATE invocations SET usage = ?, usage_state = ?, terminal = ?, ledger_id = ?, issue = ?, observation = ?, coverage = ? WHERE id = ?');
  // One statement marks both kinds of problem: counted tries add to `retries` and keep any other problem already said;
  // a problem said with no count replaces what was there, as it always did.
  const issue = db.prepare("UPDATE invocations SET usage_state = 'incomplete', retries = retries + ?, issue = CASE WHEN ? > 0 AND issue <> '' THEN issue ELSE ? END WHERE id = ? AND usage_state <> 'conflict'");
  // Its reservation is lowered where its count is not whole; one that reserved nothing stays so: MIN over a NULL is NULL.
  const ended = db.prepare("UPDATE invocations SET consumer_outcome = ?, reserved = CASE WHEN usage_state = 'complete' THEN reserved ELSE MIN(reserved, ?) END, reserved_usd = CASE WHEN usage_state = 'complete' THEN reserved_usd ELSE MIN(reserved_usd, ?) END, usage_state = CASE WHEN usage_state = 'pending' THEN 'incomplete' ELSE usage_state END WHERE id = ?");
  const ledger = db.prepare('INSERT INTO usage (at, task_id, worker_id, path, role, input, output, cache_read, cache_write, cache_known, cost_usd, model, invocation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const updateLedger = db.prepare("UPDATE usage SET input = ?, output = ?, cache_read = ?, cache_write = ?, cache_known = ?, cost_usd = ?, model = COALESCE(NULLIF(?, ''), model) WHERE id = ? AND invocation_id = ?"), asked = askedWriter(db), split = modelsWriter(db);
  const tools = db.prepare('UPDATE usage SET tool_calls = ? WHERE invocation_id = ? AND (tool_calls IS NULL OR tool_calls <= ?)');
  // **A task's accounting holds that task's calls** (first-time walk, 2026-11-28): with `OR task_id IS NULL` here, one
  // chat turn cut off before its usage came back was charged to every task's report as theirs. Admission still holds
  // every untied call (the reserved query below), since such a call may still be spending.
  const unresolved = db.prepare("SELECT id, issue FROM invocations WHERE (usage_state <> 'complete' OR consumer_outcome IS NULL OR terminal = 0) AND (? IS NULL OR task_id = ?)");
  const read = (id: string): InvocationRecord => { const row = one.get(id); if (row === undefined) throw new Error('invocation intent is missing'); return record(row); };
  const mutate = <T>(work: () => T): Result<T, Error> => keep(() => transact(db, work));
  // Calls this process began and has not ended. Their usage is still arriving, which is different from usage that
  // can no longer be learned: after a crash this set is empty, so an orphaned call holds admission until a start closes it.
  const live = new Set<string>();
  const mark = (id: string, reason: string, tries: number): void => { read(id); issue.run(tries, tries, reason, id); };
  const since = (at: number): readonly ReservedCall[] => reservedSince.all(at).map(reservedCall);
  const abandon = (): readonly ReservedCall[] => {
    const closed = closing.all(JSON.stringify([...live])), ids = new Set(closed.map((row) => String(row['id'])));
    return ids.size === 0 ? [] : since(Math.min(...closed.map((row) => Number(row['at'])))).filter((call) => ids.has(call.id));
  };
  const book = (held: InvocationRecord, observation: InvocationObservation, usage: Usage): number => {
    const values = [usage.input, usage.output, usage.cacheRead, usage.cacheWrite, usage.cacheKnown === false ? 0 : 1, observation.costUsd ?? 0, observation.model ?? ''];
    const parts = (id: number): void => { split(id, { model: held.model, served: observation.model, usage, costUsd: observation.costUsd ?? 0 }, observation.others ?? []); };
    if (held.ledgerId !== null) {
      if (Number(updateLedger.run(...values, held.ledgerId, held.id).changes) !== 1) throw new Error('invocation ledger link disappeared');
      asked.keep(held.ledgerId, observation.askedModel); parts(held.ledgerId);
      return held.ledgerId;
    }
    const id = Number(ledger.run(Date.now(), held.taskId ?? held.goalId, held.workerId, held.path, held.role, ...values, held.id).lastInsertRowid);
    asked.keep(id, observation.askedModel ?? held.model); parts(id);
    return id;
  };
  const refuseConflict = (id: string, held: InvocationRecord, prior: unknown): InvocationRecord => {
    save.run(held.usage === null ? null : JSON.stringify(held.usage), 'conflict', held.terminal ? 1 : 0, held.ledgerId, 'invocation usage conflicts with its prior observation', typeof prior === 'string' ? prior : null, held.coverage, id);
    return read(id);
  };
  const apply = (id: string, held: InvocationRecord, next: { readonly observation: InvocationObservation; readonly usage: Usage | null; readonly snapshot: string }): InvocationRecord => {
    const { observation, usage, snapshot } = next, known = usage ?? held.usage;
    const ledgerId = usage === null ? held.ledgerId : book(held, observation, usage);
    save.run(known === null ? null : JSON.stringify(known), stateAfter(held, observation), held.terminal || observation.terminal ? 1 : 0, ledgerId, held.issue, snapshot, observation.coverage ?? held.coverage, id);
    return read(id);
  };
  const observe = (id: string, observation: InvocationObservation): InvocationRecord => {
    const held = read(id), usage = observation.usage === null ? null : normalized(observation.usage);
    const snapshot = JSON.stringify({ usage, completeness: observation.completeness, terminal: observation.terminal, model: observation.model ?? null, costUsd: observation.costUsd ?? null, coverage: observation.coverage ?? null, ...(observation.others === undefined ? {} : { others: observation.others }) });
    const prior = one.get(id)?.['observation'];
    if (prior === snapshot) return held;
    return conflicts(held, { usage, snapshot, prior }) ? refuseConflict(id, held, prior) : apply(id, held, { observation, usage, snapshot });
  };
  return {
    beginInvocation: (asked, reserve, usd) => {
      if (db.inTransaction()) return err(new Error('invocation admission must commit before provider dispatch'));
      const begun = mutate(() => {
        const start = parsedStart(asked);
        requireDispatch(db, start);
        const root = parent.get(start.parent.repo, start.parent.ref);
        if (root?.['at'] !== start.parent.at) throw new Error('invocation parent request is missing or replaced');
        const tokens = reserve?.() ?? null;
        const encoded = JSON.stringify(start);
        const inserted = Number(insert.run(start.id, start.parent.repo, start.parent.ref, start.parent.at, start.dispatchId, start.taskId, start.workerId, Date.now(), encoded, tokens === null ? null : Math.max(1, Math.ceil(tokens)), tokens === null ? null : usd ?? null).changes) === 1;
        const held = read(start.id);
        if (JSON.stringify(parsedStart(held)) !== encoded) throw new Error('invocation identity conflicts with its durable intent');
        return { inserted, invocation: held };
      });
      if (!begun.ok) return begun;
      if (begun.value.inserted) live.add(begun.value.invocation.id);
      return ok(begun.value);
    },
    observeInvocation: (id, observation) => { const saved = mutate(() => observe(id, observation)); return saved.ok && saved.value.usageState === 'conflict' ? err(new Error(saved.value.issue)) : saved; },
    endInvocation: (id, outcome) => { live.delete(id); return mutate(() => {
      const { tokens = Number.MAX_SAFE_INTEGER, usd = null } = outcome.most ?? {};
      ended.run(outcome.outcome, Math.max(1, Math.ceil(tokens)), usd ?? Number.MAX_VALUE, id);
      return read(id);
    }); },
    markInvocationIncomplete: (id, reason) => mutate(() => { mark(id, reason, 0); }),
    invocationRetried: (id, times) => mutate(() => {
      if (!Number.isSafeInteger(times) || times < 1) throw new Error('invocation retry count is invalid');
      mark(id, RETRIED, times);
    }),
    abandonInvocations: () => mutate(abandon),
    invocationTools: (id, count) => mutate(() => {
      if (!Number.isSafeInteger(count) || count < 0) throw new Error('invocation tool count is invalid');
      const held = read(id);
      if (held.ledgerId === null || Number(tools.run(count, id, count).changes) !== 1) throw new Error('invocation tool count cannot be reconciled');
    }),
    invocation: (id) => attempt(() => { const row = one.get(id); return row === undefined ? null : record(row); }),
    reservedCalls: ({ repo, ref, at }) => attempt(() => reservedOf.all(repo, ref, at).map(reservedCall)),
    lostCalls: (at) => attempt(() => since(at).filter((call) => !live.has(call.id))),
    invocationsForDispatch: (id) => attempt(() => byDispatch.all(id).map(record)),
    // Unresolved invocations cannot age out: an old call may still be spending in the current window.
    invocationIssues: (filter) => attempt(() => {
      const query = filter.allowReservedPending === true ? db.prepare(`SELECT id, issue FROM invocations i WHERE (usage_state <> 'complete' OR consumer_outcome IS NULL OR terminal = 0) AND (? IS NULL OR task_id = ? OR task_id IS NULL) AND NOT (usage_state = 'pending' AND EXISTS (SELECT 1 FROM spend_reservations r WHERE r.dispatch_id = i.dispatch_id AND r.request_hash = json_extract(i.start, '$.requestHash') AND r.task_id IS i.task_id AND r.worker_id = i.worker_id AND r.producer = 'raw-openai-invocation' AND r.ended_at IS NULL AND r.settled_at IS NULL)) AND NOT ${BOUNDED}`) : unresolved;
      // **An ended call that reserved its most holds no other work** (the owner's store, 2026-11-23: two chat turns the
      // vendor refused at its usage limit ended with no usage, and every new task paused on them for good). Its request's
      // room holds what it reserved, for good, and its day too where it bills a key — each once more for every counted
      // retry (`spend-reservations.ts callsHeld`, `callsToday`): the bound the plan asks for. A start ends one a gone
      // process left open (`abandonInvocations`, the owner, 2026-11-25), so it is held the same way.
      // One with any other recorded problem — a retry nobody counted, a conflict — still holds admission.
      // Admission does not pause on a call that is running here with no recorded problem: it books its usage when it ends.
      const running = (row: Record<string, unknown>): boolean => filter.allowReservedPending === true && row['issue'] === '' && live.has(String(row['id']));
      return query.all(filter.taskId ?? null, filter.taskId ?? null).filter((row) => !running(row)).map((row) => `${String(row['id'])}: ${String(row['issue']) || USAGE_UNFINISHED}`);
    }),
  };
};
