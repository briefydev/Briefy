// The one state store (R3 §5): the runtime's SQLite (named once, in db.ts) in WAL mode. Memories are FTS5 so recall is a BM25 query, not a scan.
// Only the curator writes memories (R16); the board and the ledger are written by the harness; everything else reads.
import { commandStore, type CommandStore } from './store-commands.js'; import { laterStore, type LaterStore } from './store-later.js';
import { openDb, openDbReading, schemaChange, type Db } from './db.js'; import { outageKeep } from './outage.js'; import { LIVE_EVENTS, type Stamped } from '../core/events.js';
import { EVENTS_BY_REPO, EVENTS_V32, eventLog, parseRows, SCOPES, type EventLog, type Scope, type EventWindow as From } from './store-events.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { GOALS_HIGH_V70, GOALS_V10, GOALS_V14, GOALS_V15, GOALS_V28, GOALS_V36, GOALS_V39, GOALS_V9, goalStore, type GoalStore } from './store-goals.js';
import { MEMORIES_SCHEMA, MEMORY_HIGH_V40, MEMORY_SCOPE_V13, MEMORY_SCOPE_V55, MEMORY_SCOPE_V56, MEMORY_OWNER_SCHEMA, MEMORY_OWNER_V74, MEMORY_KEPT, memoryStore, type Memory, type MemoryContext, type MemoryStore } from './store-memories.js';
import { GRANTS_V18, grantStore, type GrantStore } from './grants.js';
import { MARKS_V21, markStore, type MarkStore } from './store-marks.js';
import { FLOWS_V23, FLOWS_V31, FLOWS_V71, FLOWS_V72, FLOWS_V73, FLOWS_OWN, flowStore, type FlowStore } from './store-flows.js'; import { HELD_V77, HELD_V78 } from './held.js';
import { LOOKS_V25, lookStore, type LookStore } from './store-looks.js';
import { SESSIONS_V24, sessionStore, type SessionStore } from './store-sessions.js';
import { dirname, join } from 'node:path';
import { DOORS_V33, SECRETS_V26, secretStore, type SecretStore } from './store-secrets.js';
import { PRS_V30, PRS_V48, prStore, type PrStore } from './store-prs.js';
import { forgetStore, type ForgetStore } from './store-forget.js';
import { EVENTS_BY_RECEIPT, RECEIPTS_V43, receiptStore, type ReceiptStore } from './store-receipts.js';
import { REQUESTS_V49, requestStore, type RequestStore } from './store-requests.js';
import { SHORT_JOBS_V50, TASKS_HIGH_V70 } from './short-jobs.js';
import { TASKS_SCHEMA, TASKS_V11, TASKS_V12, TASKS_V14, TASKS_V15, TASKS_V16, TASKS_V19, TASKS_V20, TASKS_V22, TASKS_V27, TASKS_V28, TASKS_V34, TASKS_V35, TASKS_V37, TASKS_V38, TASKS_V39, TASKS_V42, TASKS_V44, TASKS_V45, TASKS_V46, TASKS_V51, TASKS_V52, TASKS_V53, TASKS_V54, TASKS_V57, TASKS_V58, TASKS_V80, TASKS_V8, taskStore, taskTransactions, type TaskRow, type TaskStore } from './store-tasks.js';
import { rowEventStore, type CompletionPolicy, type RowEventStore } from './store-transitions.js'; import { taskCompletionPolicy } from './task-completion.js'; import { goalCompletionPolicy } from './goal-completion.js';

export type { Memory } from './store-memories.js';
import { TASKS_V47 } from './landings.js';
export { taskIn, type TaskPatch, type TaskRow } from './store-tasks.js';
export { goalIn, goalRows, rowsNamed, type GoalRow } from './store-goals.js';
export type { RepoMark } from './store-marks.js';
export type { PrRow } from './store-prs.js';
export type { IssueRef } from './store-issues.js';
export type { Origin } from './work-origin.js';
export type { SpendIdentity, SpendReservation, UsageRow } from './store-usage.js';
import { WORKER_USAGE_V64, WORKER_USAGE_V63, SPEND_RESERVATIONS_V60, SPEND_RESERVATIONS_V66, REQUEST_USAGE_V65, usageStore, usageSnapshots, type SpendReservationStore, type UsageAccess } from './store-usage.js';
import { INVOCATIONS_V61, INVOCATIONS_V68, INVOCATIONS_V69, invocationStore, type InvocationStore } from './invocation-usage.js'; import { CALLS_BY_CHAT, chatUsageStore, type ChatUsageStore } from './chat-usage.js'; import { REQUEST_ALLOWANCE_V67 } from './request-allowance.js';
import { GOALS_BY_REQUEST, workRequestStore, type WorkRequestStore } from './work-request.js';
import { TASK_RETRIES_V62, taskRetryStore, type TaskRetryStore } from './task-retries.js';
import { DECIDING_V79, decidingStore, type DecidingStore } from './deciding.js';
import { decisionCountStore, type DecisionCountStore } from './decision-count.js';
import { issueStore, type IssueStore } from './store-issues.js';
import { mustPassSchema } from './must-pass.js';
import { askedSchema } from './usage-asked.js';
import { modelsSchema } from './usage-models.js';
import { originSchema, originStore, type OriginStore } from './work-origin.js';
import { noticeStore, type NoticeStore } from './store-notices.js'; import { envNameStore, type EnvNameStore } from './store-env-names.js';
import { NATIVE_USAGE_V59, type NativeUsageStore } from './native-usage.js';

export type Store = ReturnType<typeof taskTransactions> & UsageAccess & TaskRetryStore & DecidingStore & DecisionCountStore & MemoryStore &
  TaskStore &
  GoalStore &
  GrantStore &
  MarkStore &
  FlowStore &
  SessionStore &
  LookStore &
  SecretStore &
  PrStore &
  ForgetStore &
  ReceiptStore &
  RequestStore &
  CommandStore &
  LaterStore & IssueStore & NoticeStore & EnvNameStore & OriginStore & RowEventStore &
  EventLog & NativeUsageStore & SpendReservationStore & InvocationStore & ChatUsageStore & WorkRequestStore & {
    /** Set on a view that reads only the work one turn is about (`store-repo.ts onlyWork`): it reads no conversation. */
    readonly workOnly?: true;
    appendEvent(event: Stamped): Result<void, Error>;
    /** The newest `limit` events of the given types, oldest first — what a client replays on connect. `repo`
     *  keeps another repo's conversation out of this one's transcript (A8). `from` asks by meaning rather than by
     *  count (2026-09-25): events at or after a seq, or a moment — "this week" is a week however busy it was. */
    recent(types: readonly string[], limit: number, repo?: string, from?: From): Result<readonly Stamped[], Error>;
    /** A field, not a method: it closes over the database handle and no receiver, so a caller may hold it on its
     *  own and every caller does — a wrapper around it is a wrapper around nothing (R7). */
    readonly close: () => void;
    /** Whether this connection checkpoints the WAL itself as its commits pass SQLite's mark (1,000 pages), or leaves it
     *  to a connection of the checkpoint thread (`harness/checkpoints.ts`, scale step 1: 6–36 ms each, fsync and all,
     *  on whichever commit crossed the mark — on the daemon's loop) and steps in only past ten times that. A checkpoint
     *  beside writes that never pause never catches up with them, so the WAL never starts over: 621 MB in 30,000
     *  commits without the backstop, 41 MB with it; at a busy daemon's pace the thread keeps it near 6 MB alone. */
    readonly checkpointHere: (yes: boolean) => void;
  };

/** The states work ends in: no worker moves a row in one of them again. */
export const WORK_OVER: ReadonlySet<string> = new Set(['done', 'merged', 'failed', 'dropped']);

/** Every task row, or none — the unwrap `store.tasks()` needs wherever a reader has no error to report and a
 *  database that will not answer is simply an empty board. Written here once because two callers four files
 *  apart had it identically and jscpd is a gate (R7). */
export const taskRows = (store: Pick<Store, 'tasks'>): readonly TaskRow[] => {
  const rows = store.tasks();
  return rows.ok ? rows.value : [];
};

/** Task membership is authoritative, and a task in another repository lends no goal context. */
export const taskMemoryContext = (store: Pick<Store, 'task'>, repo: string, taskId?: string): MemoryContext => {
  const task = taskId === undefined ? ok(null) : store.task(taskId);
  if (!task.ok) throw task.error;
  return { repo, goalId: task.value?.repo === repo ? task.value.goalId : null };
};

/** Applying memory always selects a goal or broad-only scope; failed reads must reach the caller. */
export const recallInContext = (store: Pick<Store, 'recall'>, query: string, limit: number, context: MemoryContext): readonly Memory[] => {
  const hits = store.recall(query, limit, context.repo, { goalId: context.goalId ?? null });
  if (!hits.ok) throw hits.error;
  return hits.value;
};

const BUSY_TIMEOUT_MS = 5000;
/** SQLite's own default: a connection that checkpoints itself does so once the WAL holds this many pages. */
const AUTO_CHECKPOINT_PAGES = 1000;
/** Where a connection that leaves its checkpoints to the thread steps in after all (`checkpointHere`): about 40 MB. */
const BACKSTOP_PAGES = 10_000;



/** Data put in a LIKE pattern, read as its characters: `\`, `%` and `_` escaped. */
const escaped = (text: string): string => text.replace(/[\\%_]/gu, (c) => `\\${c}`);

/** `from`'s bounds, in the order `selectRecent` binds them. A searched word is data too: `50%` asks for those three
 *  characters, not for "50 and anything". */
/** A bound the query reads twice: once to ask whether it was given, once to compare. */
const twice = (value: string | undefined): readonly string[] => [value ?? '', value ?? ''];
/** A list of ids as the JSON `json_each` reads, twice, or null for no list: an empty list is one that holds nothing. */
const idsOf = (ids: readonly string[] | undefined): readonly (string | null)[] => { const json = ids === undefined ? null : JSON.stringify(ids); return [json, json]; };
const boundsOf = (from: From = {}): readonly (number | string | null)[] => {
  const words = JSON.stringify((from.words ?? []).map((w) => `%${escaped(w)}%`));
  const turns = JSON.stringify(from.turns ?? []);
  return [from.seq ?? 0, from.before ?? Number.MAX_SAFE_INTEGER, from.at ?? 0, from.until ?? Number.MAX_SAFE_INTEGER, words, words, turns, turns, ...twice(from.goalId), ...twice(from.kind), ...twice(from.line), ...idsOf(from.about)];
};

/** The ledger and the event log, named once so a migration test can build the version this schema grew from. */
export const EVENTS_SCHEMA = 'CREATE TABLE events (id INTEGER PRIMARY KEY, seq INTEGER NOT NULL, at INTEGER NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL);';
export const USAGE_SCHEMA =
  'CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, task_id TEXT, worker_id TEXT NOT NULL, path TEXT NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, cost_usd REAL NOT NULL);';
/** Whose leg spent the row (row 6). A column, not an inference: every other reading of it — the rotation before
 *  `task.tested`, the worker id's place in an order — is a guess about what the runner already knew. */
export const USAGE_V29: readonly string[] = ["ALTER TABLE usage ADD COLUMN role TEXT NOT NULL DEFAULT ''"];
/** The model that served the row and the tool calls it made (`UsageRow.model`, `.toolCalls`): NULL tool calls on
 *  every row before this, because nothing counted them — not zero, which would be a measurement. */
export const USAGE_V41: readonly string[] = ["ALTER TABLE usage ADD COLUMN model TEXT NOT NULL DEFAULT ''", 'ALTER TABLE usage ADD COLUMN tool_calls INTEGER'];
export const BASE_VERSION = 7;
/** What this build knows how to read; a file stamped higher belongs to a newer Briefy. */
/** v17's table, created in order so an older store migrates step by step; nothing writes it now, and it is read once
 *  to say which rules held an act (`targetsBefore`). */
const RATCHET_V17: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS memory_ratchet (memory_id INTEGER PRIMARY KEY, target TEXT NOT NULL, fired INTEGER NOT NULL DEFAULT 0, last_fired_at INTEGER, overrides INTEGER NOT NULL DEFAULT 0, pending_override INTEGER NOT NULL DEFAULT 0, last_override TEXT NOT NULL DEFAULT \'\', corrections TEXT NOT NULL DEFAULT \'[]\')',
];

/** A store with no file: the tests' and the evals'. */
const MEMORY = ':memory:';
/** The login key's name beside the store's file (T43). */
const SECRETS_KEY = 'secrets.key';
const SCHEMA = `
  DROP TABLE IF EXISTS memories;
  DROP TABLE IF EXISTS events;
  DROP TABLE IF EXISTS tasks;
  ${MEMORIES_SCHEMA}
  ${TASKS_SCHEMA}
  ${TASKS_V8.join(';\n  ')};
  ${GOALS_V9.join(';\n  ')};
  ${GOALS_V10.join(';\n  ')};
  ${TASKS_V11.join(';\n  ')};
  ${TASKS_V12.join(';\n  ')};
  ${MEMORY_SCOPE_V13.join(';\n  ')};
  ${TASKS_V14.join(';\n  ')};
  ${GOALS_V14.join(';\n  ')};
  ${TASKS_V16.join(';\n  ')};
  ${RATCHET_V17.join(';\n  ')};
  ${GRANTS_V18.join(';\n  ')};
  ${TASKS_V19.join(';\n  ')};
  ${TASKS_V20.join(';\n  ')};
  ${MARKS_V21.join(';\n  ')};
  ${TASKS_V22.join(';\n  ')};
  ${FLOWS_V23.join(';\n  ')};
  ${SESSIONS_V24.join(';\n  ')};
  ${LOOKS_V25.join(';\n  ')};
  ${SECRETS_V26.join(';\n  ')};
  ${TASKS_V27.join(';\n  ')};
  ${TASKS_V28.join(';\n  ')};
  ${GOALS_V28.join(';\n  ')};
  ${TASKS_V34.join(';\n  ')};
  ${TASKS_V35.join(';\n  ')};
  ${GOALS_V36.join(';\n  ')};
  ${TASKS_V37.join(';\n  ')};
  ${TASKS_V38.join(';\n  ')};
  ${TASKS_V39.join(';\n  ')};
  ${TASKS_V42.join(';\n  ')};
  ${TASKS_V44.join(';\n  ')};
  ${TASKS_V45.join(';\n  ')};
  ${TASKS_V46.join(';\n  ')};
  ${GOALS_V39.join(';\n  ')};
  ${EVENTS_SCHEMA}
  ${[...EVENTS_V32, ...TASKS_V47].join(';\n  ')};
  ${USAGE_SCHEMA}
  ${USAGE_V29.join(';\n  ')};
  ${[...USAGE_V41, ...WORKER_USAGE_V63, ...WORKER_USAGE_V64].join(';\n  ')};
  ${NATIVE_USAGE_V59.join(';\n  ')};
  ${SPEND_RESERVATIONS_V60.join(';\n  ')};
  ${[...PRS_V30, ...PRS_V48].join(';\n  ')};
  ${DOORS_V33.join(';\n  ')};
  ${FLOWS_V31.join(';\n  ')};
  ${MEMORY_HIGH_V40.join(';\n  ')};
  ${RECEIPTS_V43.join(';\n  ')};
  ${REQUESTS_V49.join(';\n  ')};
  ${SHORT_JOBS_V50.join(';\n  ')};
  ${[...TASKS_V51, ...TASKS_V52, ...TASKS_V53, ...TASKS_V54, ...TASKS_V57, ...TASKS_V58, ...MEMORY_SCOPE_V55, ...MEMORY_SCOPE_V56].join(';\n  ')};
  ${INVOCATIONS_V61.join(';\n  ')};
  ${[...TASK_RETRIES_V62, ...REQUEST_USAGE_V65, ...SPEND_RESERVATIONS_V66, ...REQUEST_ALLOWANCE_V67, ...INVOCATIONS_V68, ...INVOCATIONS_V69].join(';\n  ')};
  ${[...TASKS_HIGH_V70, ...GOALS_HIGH_V70].join(';\n  ')};
  ${[...FLOWS_V71, ...FLOWS_OWN].join(';\n  ')};
  ${[MEMORY_OWNER_SCHEMA, ...MEMORY_KEPT, ...HELD_V77, ...HELD_V78, ...DECIDING_V79, ...TASKS_V80].join(';\n  ')};
`;


/** From v8 on every change is a step; nothing a developer keeps is dropped on an upgrade. Exported for the one
 *  reader that walks it backwards: the test fixture that rewinds a store to an older version (S104). */
export const STEPS: readonly { readonly version: number; readonly sql: readonly string[] }[] = [
  { version: 8, sql: TASKS_V8 },
  { version: 9, sql: GOALS_V9 },
  { version: 10, sql: GOALS_V10 },
  { version: 11, sql: TASKS_V11 },
  { version: 12, sql: TASKS_V12 },
  { version: 13, sql: MEMORY_SCOPE_V13 },
  { version: 14, sql: [...TASKS_V14, ...GOALS_V14] },
  { version: 15, sql: [...TASKS_V15, ...GOALS_V15] },
  { version: 16, sql: TASKS_V16 },
  { version: 17, sql: RATCHET_V17 },
  { version: 18, sql: GRANTS_V18 },
  { version: 19, sql: TASKS_V19 },
  { version: 20, sql: TASKS_V20 },
  { version: 21, sql: MARKS_V21 },
  { version: 22, sql: TASKS_V22 },
  { version: 23, sql: FLOWS_V23 },
  { version: 24, sql: SESSIONS_V24 },
  { version: 25, sql: LOOKS_V25 },
  { version: 26, sql: SECRETS_V26 },
  { version: 27, sql: TASKS_V27 },
  { version: 28, sql: [...TASKS_V28, ...GOALS_V28] },
  { version: 29, sql: USAGE_V29 },
  { version: 30, sql: PRS_V30 },
  { version: 31, sql: FLOWS_V31 },
  { version: 32, sql: EVENTS_V32 },
  { version: 33, sql: DOORS_V33 },
  { version: 34, sql: TASKS_V34 },
  { version: 35, sql: TASKS_V35 },
  { version: 36, sql: GOALS_V36 },
  { version: 37, sql: TASKS_V37 },
  { version: 38, sql: TASKS_V38 },
  { version: 39, sql: [...TASKS_V39, ...GOALS_V39] },
  { version: 40, sql: MEMORY_HIGH_V40 },
  { version: 41, sql: USAGE_V41 },
  { version: 42, sql: TASKS_V42 },
  { version: 43, sql: RECEIPTS_V43 },
  { version: 44, sql: TASKS_V44 },
  { version: 45, sql: TASKS_V45 },
  { version: 46, sql: TASKS_V46 },
  { version: 47, sql: TASKS_V47 },
  { version: 48, sql: PRS_V48 },
  { version: 49, sql: REQUESTS_V49 },
  { version: 50, sql: SHORT_JOBS_V50 },
  { version: 51, sql: TASKS_V51 },
  { version: 52, sql: TASKS_V52 },
  { version: 53, sql: TASKS_V53 },
  { version: 54, sql: TASKS_V54 },
  { version: 55, sql: MEMORY_SCOPE_V55 },
  { version: 56, sql: MEMORY_SCOPE_V56 }, { version: 57, sql: TASKS_V57 }, { version: 58, sql: TASKS_V58 },
  { version: 59, sql: NATIVE_USAGE_V59 },
  { version: 60, sql: SPEND_RESERVATIONS_V60 },
  { version: 61, sql: INVOCATIONS_V61 },
  { version: 62, sql: TASK_RETRIES_V62 }, { version: 63, sql: WORKER_USAGE_V63 }, { version: 64, sql: WORKER_USAGE_V64 }, { version: 65, sql: REQUEST_USAGE_V65 }, { version: 66, sql: SPEND_RESERVATIONS_V66 }, { version: 67, sql: REQUEST_ALLOWANCE_V67 }, { version: 68, sql: INVOCATIONS_V68 }, { version: 69, sql: INVOCATIONS_V69 },
  { version: 70, sql: [...TASKS_HIGH_V70, ...GOALS_HIGH_V70] },
  { version: 71, sql: FLOWS_V71 },
  { version: 72, sql: FLOWS_V72 },
  { version: 73, sql: FLOWS_V73 },
  { version: 74, sql: MEMORY_OWNER_V74 },
  { version: 75, sql: MEMORY_KEPT },
  { version: 76, sql: FLOWS_OWN },
  { version: 77, sql: HELD_V77 },
  { version: 78, sql: HELD_V78 },
  { version: 79, sql: DECIDING_V79 },
  { version: 80, sql: TASKS_V80 },
];
export const SCHEMA_VERSION = STEPS.at(-1)?.version ?? BASE_VERSION;

/** Each step is its own transaction and stamps its own version: a step that fails leaves the database at the
 *  version it had, so the next boot retries that step instead of replaying an ALTER that already applied and
 *  failing on "duplicate column" for ever (R20 review). */
const applyStep = (db: Db, step: { readonly version: number; readonly sql: readonly string[] }): void => {
  schemaChange(db, () => {
    for (const sql of step.sql) db.exec(sql);
    db.exec(`PRAGMA user_version = ${String(step.version)}`);
  });
};

/** Add the lookup indexes on writable opens, including for stores already at this schema version. */
const stamped = `PRAGMA user_version = ${String(SCHEMA_VERSION)}; ${EVENTS_BY_REPO}; ${GOALS_BY_REQUEST}; ${EVENTS_BY_RECEIPT}; ${CALLS_BY_CHAT}`;

const migrate = (db: Db): void => {
  const row = db.prepare('PRAGMA user_version').get();
  const version = Number(row?.['user_version'] ?? 0);
  // A file written by a newer Briefy is not ours to downgrade: say so instead of rewriting its header.
  if (version > SCHEMA_VERSION) throw new Error(`this store is version ${String(version)}; this Briefy knows ${String(SCHEMA_VERSION)} — upgrade Briefy or point BRIEFY_HOME elsewhere`);
  if (version < BASE_VERSION) {
    // Pre-v7 data was smoke data; a fresh database is created at the current version, steps apply to older ones.
    db.exec(SCHEMA);
    db.exec(stamped);
    return;
  }
  for (const step of STEPS.filter((s) => s.version > version)) applyStep(db, step);
  db.exec(stamped);
};

/** `onLost` hears, once, that a write nobody branches on was thrown away, and `onBack` that writes land again (`outage.ts`). Every other write here answers with a
 *  Result someone reads — a failed `insertMemory` reaches the developer as the curator's error — but the
 *  transcript listener voids `appendEvent`'s and the three `addUsage` call sites never take one at all, on
 *  purpose: a store that cannot write is not a reason to drop every running task. On a full disk that purpose
 *  became silence. Measured on a real 3 MB filesystem: 52 events emitted became 5 rows, and $50.25 of a task's
 *  cost became $3.25 in the ledger, with no card, no line and no log (bugs.md open 10, R8, 2026-09-05). */
/** `reading` (scale step 4, one writer): opened for reading alone — `doctor`, and `memory` beside a running daemon — so
 *  it never migrates, never stamps the header and never writes; a store this Briefy would migrate is refused instead. */
export const openStore = (path: string, onLost: (line: string) => void = () => undefined, o: { readonly reading?: true; readonly onBack?: (line: string) => void; readonly completionPolicy?: CompletionPolicy } = {}): Result<Store, Error> =>
  attempt(() => {
    const db = o.reading === true ? openDbReading(path, SCHEMA_VERSION) : openDb(path);
    db.exec(`PRAGMA busy_timeout = ${String(BUSY_TIMEOUT_MS)};`);
    if (o.reading !== true) { db.exec('PRAGMA journal_mode = WAL'); migrate(db); originSchema(db); mustPassSchema(db); askedSchema(db); modelsSchema(db); }
    const insertEvent = db.prepare('INSERT INTO events (seq, at, type, body) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM events WHERE seq = ? AND body = ?)');
    const persistEvent = (event: Stamped): void => {
      const body = JSON.stringify(event); insertEvent.run(event.seq, event.at, event.type, body, event.seq, body);
    };
    let closed = false;
    let freezeUsage: (() => void) | undefined;
    const close = (): void => { if (closed) return; freezeUsage?.(); closed = true; db.close(); };
    const events = eventLog(db, persistEvent, () => closed);
    // Three readings of `repo`: absent is the daemon's own — everything; a path is that attachment's stamp; ''
    // is the rows stamped with nothing — no key (the bus omits it outside a repo) or an empty one (v15's
    // legacy rows) — and **nothing else**. '' read as "no filter" would have a bare folder — whose store view is keyed
    // '' — replay every repo's transcript on open.
    // The stamp is read where the index on it reads it (`EVENTS_BY_REPO`), one statement a reading: a parameter OR'd
    // in beside it would keep the planner off the index, and a quiet repo's tail read back through every row of the
    // log — 200–460 ms on 80,227 rows, held on the loop at every switch to that repo.
    const recentIn = (order: 'ASC' | 'DESC', scope: Scope) => db.prepare(`SELECT body FROM (SELECT seq, body FROM events WHERE type IN (SELECT value FROM json_each(?)) AND ${SCOPES[scope]} AND seq >= ? AND seq < ? AND at >= ? AND at < ? AND (? = '[]' OR NOT EXISTS (SELECT 1 FROM json_each(?) w WHERE COALESCE(json_extract(body, '$.input'), json_extract(body, '$.text'), '') NOT LIKE w.value ESCAPE '\\')) AND (? = '[]' OR json_extract(body, '$.turnId') IN (SELECT value FROM json_each(?))) AND (? = '' OR json_extract(body, '$.goalId') = ?) AND (? = '' OR json_extract(body, '$.kind') = ?) AND (? = '' OR ? IN (json_extract(body, '$.line.id'), json_extract(body, '$.made.key'), json_extract(body, '$.setup.line'), json_extract(body, '$.line'))) AND (? IS NULL OR COALESCE(json_extract(body, '$.taskId'), json_extract(body, '$.goalId')) IN (SELECT value FROM json_each(?))) ORDER BY seq ${order} LIMIT ?) ORDER BY seq ASC`);
    const scoped = (order: 'ASC' | 'DESC'): Readonly<Record<Scope, ReturnType<typeof recentIn>>> => ({ all: recentIn(order, 'all'), repo: recentIn(order, 'repo'), unstamped: recentIn(order, 'unstamped') });
    const selectRecent = { newest: scoped('DESC'), oldest: scoped('ASC') };
    const memories = memoryStore(db);
    const { rekeyTasks, removeTask, refreshLanded, ...tasks } = taskStore(db, close); const goals = goalStore(db), prs = prStore(db), receipts = receiptStore(db);
    const keep = outageKeep(db, path, { onLost, onBack: o.onBack ?? (() => undefined) });
    const ledger = usageStore(db, keep), invocations = invocationStore(db, keep);
    const requests = requestStore(db), workRequests = workRequestStore(db);
    const usageSnapshot = usageSnapshots(db, { ...ledger, ...invocations }, (freeze) => { freezeUsage ??= freeze; });
    const recent: Store['recent'] = (types, limit, repo, from) => {
      // A repo path is compared as a value, never a pattern: a directory called `a_b` never reads `axb`'s (R20 review).
      const scope: Scope = repo === undefined ? 'all' : repo === '' ? 'unstamped' : 'repo', select = selectRecent[from?.order ?? 'newest'][scope];
      return attempt(() => parseRows(select.all(JSON.stringify(types), ...(scope === 'repo' ? [repo ?? ''] : []), ...boundsOf(from), limit)));
    };
    return {
      ...events, ...memories, ...tasks, ...goals,
      ...taskTransactions(db), ...taskRetryStore(db, { ...tasks, ...events, close }), ...decidingStore(db), ...decisionCountStore(db),
      ...rowEventStore(db, { ...tasks, ...goals, ...prs, ...events }, taskCompletionPolicy({ ...receipts, ...events }, goalCompletionPolicy({ ...receipts, ...events, ...tasks, ...requests, ...workRequests, recent }, o.completionPolicy))),
      // Completion may enter only through the evidence-checked row/event transaction, including deferred writes.
      updateTask: (id, patch) => patch.state === 'done' ? err(new Error('task completion requires writeRowEvent and a receipt')) : tasks.updateTask(id, patch),
      updateTaskDeferred: (id, patch) => patch.state === 'done' ? err(new Error('task completion requires writeRowEvent and a receipt')) : tasks.updateTaskDeferred(id, patch), updateGoal: (id, patch) => patch.state === 'done' ? err(new Error('goal completion requires writeRowEvent and a receipt')) : goals.updateGoal(id, patch),
      ...grantStore(db),
      ...markStore(db, rekeyTasks, () => { memories.factsMoved(); }),
      ...flowStore(db), ...commandStore(db, { writes: o.reading !== true }), ...laterStore(db, { writes: o.reading !== true }), ...issueStore(db, { writes: o.reading !== true }), ...noticeStore(db, { writes: o.reading !== true }), ...envNameStore(db, { writes: o.reading !== true }), ...originStore(db),
      ...sessionStore(db),
      ...lookStore(db),
      ...prs, ...forgetStore(db, removeTask),
      ...receipts, ...requests, ...invocations, ...chatUsageStore(db), ...workRequests,
      // The login key lives beside the store's file (T43); a store with no file keeps one for its own life.
      ...secretStore(db, path === MEMORY ? null : join(dirname(path), SECRETS_KEY)),
      nextSeq: (event, o) => {
        // Reserving a seq alone, or a live event's, is no proof that writes land again.
        const seq = keep(() => events.nextSeq(event, o), { proves: event !== undefined && o?.persist !== false && !LIVE_EVENTS.has(event.type) });
        if (!seq.ok) throw seq.error;
        if (event?.type === 'goal.landed') refreshLanded(event.taskId);
        return seq.value;
      },
      appendEvent: (event) => keep(() => { persistEvent(event); }, { proves: true }),
      ...ledger, usageSnapshot,
      recent,
      close,
      checkpointHere: (yes) => { if (!closed) db.exec(`PRAGMA wal_autocheckpoint = ${String(yes ? AUTO_CHECKPOINT_PAGES : BACKSTOP_PAGES)}`); },
    };
  });
