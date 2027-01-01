// The event log at the size heavy work makes it: one worker writes 15–45 events a minute, and many run at once.
// Measured on a copy of a real store grown fifty-fold:
//
// - **A task is read by its id.** `task_id` is read out of the body by SQLite itself — a generated column, so no row is
//   rewritten and it can never disagree with the body — and indexed with `seq`: one task in 0.4 ms at any size, where
//   the LIKE over every body took 315 ms. Types and order are indexed too: the connect's replay 298 ms → 20 ms.
// - **Finished work is sealed.** A task's per-second stream moves into one zstd tape when the task ends — 9× smaller,
//   with the SHA-256 of what it holds — so the live table keeps work in progress and milestones, not history. A task
//   read is its tape and whatever came after it, so sealing is safe at any moment and again after a resume.
// - **Finished words are packed.** An answer streams as many `turn.delta` rows; on the replayed stream, neighbours of
//   one turn of one repo become one row. 362 of the connect's 400 replayed events were such pieces — eight turns of
//   conversation.
import { ACK, LIVE_EVENTS, LIVE_STEPS, stampedSchema, type PendingEvent, type Stamped } from '../core/events.js';
import { REPLAYED_EVENTS, TIMELINE_EVENTS } from '../core/rpc.js';
import { attempt, type Result } from '../core/result.js';
import { log } from '../core/log.js';
import { onRollback, transact, type Db } from './db.js';
import { decoded as decodedLines, linesOf, tapeOf, type Line, type TapeBytes } from './tape.js';

/** v32: the task id as a column, three indexes, the sealed tapes, and the upkeep's own marks. */
export const EVENTS_V32: readonly string[] = [
  "ALTER TABLE events ADD COLUMN task_id TEXT GENERATED ALWAYS AS (json_extract(body, '$.taskId')) VIRTUAL",
  'CREATE INDEX IF NOT EXISTS events_task ON events (task_id, seq)',
  'CREATE INDEX IF NOT EXISTS events_type ON events (type, seq)',
  'CREATE INDEX IF NOT EXISTS events_seq ON events (seq)',
  'CREATE TABLE IF NOT EXISTS tapes (task_id TEXT PRIMARY KEY, events INTEGER NOT NULL, last_seq INTEGER NOT NULL, bytes INTEGER NOT NULL, hash TEXT NOT NULL, body BLOB NOT NULL, sealed_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS upkeep (name TEXT PRIMARY KEY, value INTEGER NOT NULL)',
];

/** **A repo's rows found by their stamp and type**: the index the repo-scoped reads read (`store.ts
 *  recent`), on the stamp's own expression, so no column and no version: made where missing at every writer's open, and
 *  an older Briefy opens the store as it always did and leaves the index alone. The type is its second key: a read asks
 *  for a few types, and one keyed by stamp and seq alone walks the whole repo for a rare one (60,069 rows for 1,561
 *  `task.edited`, a hold of 274-542 ms). Its first shape (`events_repo`) is dropped where an earlier build made it. */
export const EVENTS_BY_REPO = "DROP INDEX IF EXISTS events_repo; CREATE INDEX IF NOT EXISTS events_repo_type ON events (json_extract(body, '$.repo'), type, seq)";

/** Which rows a read of the log keeps by their stamp, in the index's own words: every one (the daemon's own), one
 *  repo's, or those stamped with nothing — no key, or an empty one — which is a bare folder's and **nothing else**. */
export type Scope = 'all' | 'repo' | 'unstamped';
const STAMP = "json_extract(body, '$.repo')";
export const SCOPES: Readonly<Record<Scope, string>> = { all: '1', repo: `${STAMP} = ?`, unstamped: `(${STAMP} IS NULL OR ${STAMP} = '')` };

/** What a finished task's tape holds: the stream a worker writes by the second. Its milestones stay in the live
 *  table, where the connect's replay, the digest and the undo read them by type. */
const SEALED_EVENTS: readonly string[] = [...TIMELINE_EVENTS, 'worker.usage', 'browser.actionTime', 'worker.modelTime'];

/** A sealed tape as its readers see it: how many events, how many bytes on disk, and the fingerprint of what it holds. */
type Tape = { readonly events: number; readonly bytes: number; readonly hash: string };

/** What a seal moves, read by the daemon (scale step 1): the stream's rows in seq order, the newest seq among them, and
 *  the tape they join. The tape is made from it off the loop (`tape.ts tapeOf`, on the jobs thread) and written back
 *  by `sealWrite`, which moves nothing where the tape changed meanwhile. */
type SealRead = { readonly taskId: string; readonly moving: readonly string[]; readonly last: number; readonly had: (TapeBytes & { readonly lastSeq: number }) | null };

export type EventLog = {
  /** The trace of one task, oldest first, at most `limit` events (pain 10: click-through) — only of `types` where
   *  they are given, and only those older than the seq `before` where it is given (a pane paging back, 2026-10-22).
   *  Its tape and its live rows, as one list. A tape that no longer matches its fingerprint is an error, never a
   *  quietly different log. */
  events(taskId: string, limit: number, types?: readonly string[], before?: number): Result<readonly Stamped[], Error>;
  /** The newest goal outcome; goal events have no taskId and cannot use events(taskId). */
  goalDone(goalId: string): Result<Extract<Stamped, { readonly type: 'goal.done' }> | null, Error>;
  /** Every row of `type` about the pull request `number`, in any repo, oldest first: with no newest-so-many, since what
   *  is read there is whether a paid call was already made. */
  aboutPr(type: 'pr.reviewed' | 'pr.replied', number: number): Result<readonly Stamped[], Error>;
  /** Highest event seq ever written; the bus continues from it after a restart — past rows that were packed or
   *  sealed away too, or a seq would be handed out twice. */
  lastSeq(): number;
  /** The newest seq of a row packed or sealed away: none past it is gone from the live rows. */
  goneSeq(): number;
  /** The next seq, handed out once across every handle on this file: each stamps its own events, and the ledger keys
   *  on the seq. Starts past `lastSeq`.
   *  Given an event, persists it in the counter's transaction before returning. A live-only event (`LIVE_EVENTS`)
   *  is numbered from memory, with no write (scale step 1): a fraction past the seq this handle took last, so it
   *  sorts after that one and before the next, and meets no other handle's — each took a different seq last.
   *  With `persist: false`, the transcript listener writes instead; the event still names a closed-store drop.
   *  A failed insert rolls back the allocation too and throws to the emitter. Null after this store closes. */
  nextSeq(event?: PendingEvent, o?: { readonly persist?: boolean }): number | null;
  /** Moves a task's live stream into its tape (made or grown); null when there was nothing new to move. The tape is
   *  made here, on the caller's loop: `sealRead`, a tape made off it, and `sealWrite` are the daemon's way. */
  seal(taskId: string): Result<Tape | null, Error>;
  /** What sealing the task would move; null when there is nothing new. */
  sealRead(taskId: string): Result<SealRead | null, Error>;
  /** The tape made of `read` kept and its rows moved, in one transaction; null — nothing moved — where the tape was
   *  sealed again since it was read: the rows stay, and the next seal moves them. */
  sealWrite(read: SealRead, made: TapeBytes & { readonly events: number }): Result<Tape | null, Error>;
  /** A task's tape as kept, to be read off the loop; null for one never sealed. */
  tapeRead(taskId: string): Result<TapeBytes | null, Error>;
  /** The task's tape read off the loop (`tape.ts decoded`), kept as the one read last: given only while its
   *  fingerprint is still the tape's. */
  adoptDecoded(taskId: string, hash: string, lines: readonly Line[]): void;
  /** Whether the task's tape, as it is now, is the one kept read: a page of it then costs no decoding. */
  decodedNow(taskId: string): boolean;
  tapeOf(taskId: string): Result<Tape | null, Error>;
  /** Tasks in one of `states` (or removed from the crew) that still have stream rows outside a tape. */
  sealable(states: readonly string[]): Result<readonly string[], Error>;
  /** Packs one page of the replayed stream from where the last pass stopped; `more` while pages remain. */
  packWords(): Result<{ readonly packed: number; readonly more: boolean }, Error>;
};

/** Rows a packing pass reads at a time: a backfill of a big store yields between pages instead of holding the daemon. */
const PAGE = 5000;

type Row = { readonly id: number; readonly seq: number; readonly type: string; readonly body: string };

/** A run of one turn's words: neighbours on the replayed stream. The turn is one repo's: every chat numbers its turns
 *  from `t1`, so two repos answering at once share an id. `repo` is the rows' stamp, `''` for a bare folder's
 *  (`SCOPES.unstamped`). An ack never joins one — the client drops an ack whole where a task's block says it, and a
 *  joined ack would take the words beside it along (`core/events.ts ACK`). */
type Run = { readonly turnId: string; readonly repo: string; readonly rows: Row[]; readonly texts: string[] };

const wordsOf = (row: Row): (Pick<Run, 'turnId' | 'repo'> & { readonly text: string }) | null => {
  if (row.type !== 'turn.delta') return null;
  const e = stampedSchema.safeParse(JSON.parse(row.body));
  if (!e.success || e.data.type !== 'turn.delta' || e.data.text.startsWith(ACK)) return null;
  return { turnId: e.data.turnId, repo: e.data.repo ?? '', text: e.data.text };
};

const grow = (run: Run, row: Row, text: string): void => {
  run.rows.push(row);
  run.texts.push(text);
};

/** Every run in the page, and where the next pass starts: at the last run's head when the page ends inside one, so
 *  words still streaming join it next time rather than starting a second row. */
const runsOf = (rows: readonly Row[]): { readonly runs: readonly Run[]; readonly resume: number | null } => {
  const runs: Run[] = [];
  /** The run the row before this one belongs to — any other row between two pieces ends a run, another repo's piece
   *  of a turn with the same id among them. */
  const at: { open: Run | null } = { open: null };
  for (const row of rows) {
    const w = wordsOf(row);
    if (w === null) at.open = null;
    else if (at.open?.turnId === w.turnId && at.open.repo === w.repo) grow(at.open, row, w.text);
    else {
      at.open = { turnId: w.turnId, repo: w.repo, rows: [row], texts: [w.text] };
      runs.push(at.open);
    }
  }
  return { runs, resume: at.open?.rows[0]?.seq ?? null };
};

/** The rows of a run that may become one: a row may not *start* with an ack when none of its pieces did — an ack can
 *  stream as `→` then ` implement #84 · …`, neither an ack alone, their join one the client drops — so the
 *  head is kept on its own row until the rest does not. */
const packable = (run: Run): Run => {
  let from = 0;
  while (from < run.rows.length - 1 && run.texts.slice(from).join('').startsWith(ACK)) from += 1;
  return { ...run, rows: run.rows.slice(from), texts: run.texts.slice(from) };
};

/** A tape decoded once (a pane paging back, 2026-10-22): #543's tape is 26,468 events, and a page read that
 *  decompressed, fingerprinted and parsed all of it again would cost the whole tape per scroll step. Kept for the one
 *  task read last, keyed by the fingerprint a re-seal changes, so memory holds one tape. */
type Decoded = { readonly taskId: string; readonly hash: string; readonly lines: readonly Line[] };

/** Where the lines at or past `seq` start: the tape is in seq order (`seal` sorts it). */
const firstAt = (lines: readonly Line[], seq: number): number => {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((lines[mid]?.seq ?? seq) < seq) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/** The newest `limit` events of a decoded tape before `before`, of `types` where given: walked back from the seq, and
 *  only those lines parsed. A line that no longer parses is left out, as `parseRows` leaves one out. */
const pageOf = (lines: readonly Line[], limit: number, types: readonly string[] | undefined, before: number): Stamped[] => {
  const page: Stamped[] = [];
  for (let i = firstAt(lines, before) - 1; i >= 0 && page.length < limit; i -= 1) {
    const at = lines[i];
    if (at === undefined || (types !== undefined && !types.includes(at.type))) continue;
    const e = stampedSchema.safeParse(JSON.parse(at.line));
    if (e.success) page.push(e.data);
  }
  return page.reverse();
};

const asRow = (r: Record<string, unknown>): Row => ({ id: Number(r['id']), seq: Number(r['seq']), type: String(r['type']), body: String(r['body']) });

/** Rows read as events, a row that no longer parses left out (as the store has always read them). */
export const parseRows = (rows: readonly Record<string, unknown>[]): Stamped[] => rows.map((row) => stampedSchema.safeParse(JSON.parse(String(row['body'])))).flatMap((r) => (r.success ? [r.data] : []));

/** One list out of two, by seq: the tape's and the live rows', the newest `limit` of them. No event is in both — a
 *  seal deletes what it moved in the same transaction — so nothing is dropped as a duplicate, not even two events a
 *  fixture wrote with one seq (the sort is stable: each list's own order holds). */
const merged = (a: readonly Stamped[], b: readonly Stamped[], limit: number): Stamped[] => [...a, ...b].sort((x, y) => x.seq - y.seq).slice(-limit);

export const eventLog = (db: Db, persist: (event: Stamped) => void, closed: () => boolean): EventLog => {
  // Ties on seq (only a fixture writes them) keep the order they were written in, whichever index answers.
  const byTask = db.prepare('SELECT body FROM (SELECT id, seq, body FROM events WHERE task_id = ? AND seq < ? ORDER BY seq DESC, id DESC LIMIT ?) ORDER BY seq ASC, id ASC');
  const byTaskOf = db.prepare('SELECT body FROM (SELECT id, seq, body FROM events WHERE task_id = ? AND seq < ? AND type IN (SELECT value FROM json_each(?)) ORDER BY seq DESC, id DESC LIMIT ?) ORDER BY seq ASC, id ASC');
  const lastGoalDone = db.prepare("SELECT body FROM events WHERE type = 'goal.done' AND json_extract(body, '$.goalId') = ? ORDER BY seq DESC, id DESC LIMIT 1");
  const ofPr = db.prepare("SELECT body FROM events WHERE type = ? AND json_extract(body, '$.number') = ? ORDER BY seq ASC, id ASC");
  const streamOf = db.prepare('SELECT id, seq, type, body FROM events WHERE task_id = ? AND type IN (SELECT value FROM json_each(?)) ORDER BY seq ASC, id ASC');
  const dropStream = db.prepare('DELETE FROM events WHERE task_id = ? AND type IN (SELECT value FROM json_each(?)) AND seq <= ?');
  const tapeRow = db.prepare('SELECT events, last_seq, bytes, hash, body FROM tapes WHERE task_id = ?');
  const tapeHash = db.prepare('SELECT hash FROM tapes WHERE task_id = ?');
  const keepTape = db.prepare('INSERT OR REPLACE INTO tapes (task_id, events, last_seq, bytes, hash, body, sealed_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const unsealed = db.prepare("SELECT DISTINCT e.task_id AS id FROM events e JOIN tasks t ON t.id = e.task_id WHERE e.type IN (SELECT value FROM json_each(?)) AND (t.state IN (SELECT value FROM json_each(?)) OR t.dismissed_at > 0)");
  const replayedFrom = db.prepare('SELECT id, seq, type, body FROM events WHERE seq >= ? AND type IN (SELECT value FROM json_each(?)) ORDER BY seq ASC, id ASC LIMIT ?');
  const setBody = db.prepare('UPDATE events SET body = ? WHERE id = ?');
  const dropIds = db.prepare('DELETE FROM events WHERE id IN (SELECT value FROM json_each(?))');
  const mark = db.prepare('SELECT value FROM upkeep WHERE name = ?');
  const setMark = db.prepare('INSERT INTO upkeep (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value');
  const HIGHEST = "MAX(COALESCE((SELECT MAX(seq) FROM events), 0), COALESCE((SELECT MAX(last_seq) FROM tapes), 0), COALESCE((SELECT value FROM upkeep WHERE name = 'high'), 0), COALESCE((SELECT value FROM upkeep WHERE name = 'seq'), 0))";
  const maxSeq = db.prepare(`SELECT ${HIGHEST} AS seq`);
  // The first seq a process takes lifts the counter past every row, in case a bus counting on its own wrote any; each
  // one after is one atomic step, so two processes never take the same one.
  const firstSeq = db.prepare(`INSERT INTO upkeep (name, value) SELECT 'seq', ${HIGHEST} + 1 WHERE true ON CONFLICT (name) DO UPDATE SET value = MAX(value + 1, excluded.value) RETURNING value`);
  const stepSeq = db.prepare("UPDATE upkeep SET value = value + 1 WHERE name = 'seq' RETURNING value");
  let seeded = false;
  /** The seq this handle took from the counter last, and how many live events it has numbered after it. */
  let taken = 0;
  let lived = 0;
  let decoded: Decoded | null = null;
  const dropped = new Set<PendingEvent['type']>();
  const sealedJson = JSON.stringify(SEALED_EVENTS);
  const replayedJson = JSON.stringify(REPLAYED_EVENTS);

  /** A live event's seq from memory, or null where it takes one from the counter: before this handle took any, or
   *  once the step after the last is full. */
  const livedSeq = (event: PendingEvent | undefined): number | null => {
    if (!seeded || event === undefined || !LIVE_EVENTS.has(event.type) || lived >= LIVE_STEPS - 1) return null;
    lived += 1;
    return taken + lived / LIVE_STEPS;
  };
  const markOf = (name: string): number => Number(mark.get(name)?.['value'] ?? 0);
  /** A row about to be deleted may hold the newest seq there is: the mark keeps it counted for `lastSeq`. */
  const raiseHigh = (seq: number): void => {
    if (seq > markOf('high')) setMark.run('high', seq);
  };
  /** One transaction, or none of it (a seal that half-landed would lose the rows it had moved). */
  const atomically = <T>(f: () => T): T => transact(db, f);

  /** The task's tape as kept: its bytes, fingerprint and newest seq; null for a task never sealed. */
  const tapeBytes = (taskId: string): (TapeBytes & { readonly lastSeq: number }) | null => {
    const row = tapeRow.get(taskId);
    if (row === undefined) return null;
    const body = row['body'];
    if (!(body instanceof Uint8Array)) throw new Error(`#${taskId}'s sealed log is not readable`);
    return { body, hash: String(row['hash']), lastSeq: Number(row['last_seq']) };
  };

  /** The task's tape decoded, from the one kept while its fingerprint holds: only the hash is read to know. */
  const decodedOf = (taskId: string): Decoded | null => {
    const hash = tapeHash.get(taskId)?.['hash'];
    // Never sealed, or forgotten since: nothing of it stays kept.
    if (hash === undefined) {
      if (decoded?.taskId === taskId) decoded = null;
      return null;
    }
    if (decoded?.taskId === taskId && decoded.hash === String(hash)) return decoded;
    const tape = tapeBytes(taskId);
    decoded = tape === null ? null : { taskId, hash: tape.hash, lines: decodedLines(tape, taskId) };
    return decoded;
  };

  const sealReadOf = (taskId: string): SealRead | null => {
    const rows = streamOf.all(taskId, sealedJson).map(asRow);
    const last = rows.at(-1)?.seq;
    return last === undefined ? null : { taskId, moving: rows.map((r) => r.body), last, had: tapeBytes(taskId) };
  };

  const sealWriteOf = (read: SealRead, made: TapeBytes & { readonly events: number }): Tape | null =>
    atomically(() => {
      const now = tapeHash.get(read.taskId)?.['hash'];
      if ((now === undefined ? null : String(now)) !== (read.had?.hash ?? null)) return null;
      const tape: Tape = { events: made.events, bytes: made.body.length, hash: made.hash };
      keepTape.run(read.taskId, tape.events, Math.max(read.last, read.had?.lastSeq ?? 0), tape.bytes, tape.hash, made.body, Date.now());
      raiseHigh(read.last);
      dropStream.run(read.taskId, sealedJson, read.last);
      return tape;
    });

  const packPage = (): { readonly packed: number; readonly more: boolean } =>
    atomically(() => {
      const rows = replayedFrom.all(markOf('packed'), replayedJson, PAGE).map(asRow);
      const { runs, resume } = runsOf(rows);
      let packed = 0;
      for (const run of runs.map(packable).filter((r) => r.rows.length > 1)) {
        const [head, ...rest] = run.rows;
        if (head === undefined) continue;
        const body: unknown = JSON.parse(head.body);
        setBody.run(JSON.stringify({ ...(typeof body === 'object' && body !== null ? body : {}), text: run.texts.join('') }), head.id);
        raiseHigh(Math.max(...rest.map((r) => r.seq)));
        dropIds.run(JSON.stringify(rest.map((r) => r.id)));
        packed += rest.length;
      }
      const last = rows.at(-1)?.seq;
      if (last !== undefined) setMark.run('packed', resume ?? last + 1);
      return { packed, more: rows.length === PAGE };
    });

  return {
    events: (taskId, limit, types, before = Number.MAX_SAFE_INTEGER) =>
      attempt(() => {
        const live = parseRows(types === undefined ? byTask.all(taskId, before, limit) : byTaskOf.all(taskId, before, JSON.stringify(types), limit));
        const tape = types === undefined || types.some((t) => SEALED_EVENTS.includes(t)) ? decodedOf(taskId) : null;
        const sealed = tape === null ? [] : pageOf(tape.lines, limit, types, before);
        return sealed.length === 0 ? live : merged(sealed, live, limit);
      }),
    aboutPr: (type, number) => attempt(() => parseRows(ofPr.all(type, number))),
    goalDone: (goalId) => attempt(() => {
      const row = lastGoalDone.get(goalId), event = row === undefined ? undefined : parseRows([row])[0];
      return event?.type === 'goal.done' ? event : null;
    }),
    lastSeq: () => Number(maxSeq.get()?.['seq'] ?? 0),
    goneSeq: () => markOf('high'),
    nextSeq: (event, o = {}) => {
      if (closed()) {
        if (event !== undefined && !dropped.has(event.type)) {
          dropped.add(event.type);
          log(`store closed: ${event.type} dropped`);
        }
        return null;
      }
      const before = { seeded, taken, lived };
      const restore = (): void => { ({ seeded, taken, lived } = before); };
      // A screen tick, a status word: never kept, replayed or relayed, so numbered here — an UPDATE each before.
      const live = livedSeq(event);
      if (live !== null) { onRollback(db, restore); return live; }
      const writing = event !== undefined && o.persist !== false && !LIVE_EVENTS.has(event.type);
      return atomically(() => {
        onRollback(db, restore);
        const row = (seeded ? stepSeq : firstSeq).get();
        const seq = Number(row?.['value']);
        if (writing) persist({ ...event, seq });
        seeded = true;
        taken = seq;
        lived = 0;
        return seq;
      });
    },
    seal: (taskId) =>
      attempt(() => {
        const read = sealReadOf(taskId);
        return read === null ? null : sealWriteOf(read, tapeOf(read.had === null ? [] : linesOf(read.had, taskId), read.moving));
      }),
    sealRead: (taskId) => attempt(() => sealReadOf(taskId)),
    sealWrite: (read, made) => attempt(() => sealWriteOf(read, made)),
    tapeRead: (taskId) =>
      attempt(() => {
        const tape = tapeBytes(taskId);
        return tape === null ? null : { body: tape.body, hash: tape.hash };
      }),
    adoptDecoded: (taskId, hash, lines) => {
      if (String(tapeHash.get(taskId)?.['hash'] ?? '') === hash) decoded = { taskId, hash, lines };
    },
    decodedNow: (taskId) => decoded?.taskId === taskId && String(tapeHash.get(taskId)?.['hash'] ?? '') === decoded.hash,
    tapeOf: (taskId) =>
      attempt(() => {
        const row = tapeRow.get(taskId);
        return row === undefined ? null : { events: Number(row['events']), bytes: Number(row['bytes']), hash: String(row['hash']) };
      }),
    sealable: (states) => attempt(() => unsealed.all(sealedJson, JSON.stringify(states)).map((r) => String(r['id']))),
    packWords: () => attempt(packPage),
  };
};


/** Where a `recent` read starts: a seq, a millisecond, or both. `until`: only events stamped before this millisecond.
 *  `before`: only events before this seq.
 *  `words`: only events whose words — a line's `input`, an answer's `text` — hold every one of these, in any case:
 *  how the conversation is searched by words and by date (`tools/recall.ts`), in the one log it is already kept in.
 *  `turns`: only events of these turn ids. `order: 'oldest'` keeps the oldest `limit` rather than the newest, so a
 *  search past `limit` hits still reaches the first turn, and reads on from the seq after the last row it got. */
export type EventWindow = {
  /** Exact goal identity, applied before the window limit; task traces use events(taskId). */
  readonly goalId?: string;
  readonly seq?: number;
  readonly before?: number;
  readonly at?: number;
  readonly until?: number;
  readonly words?: readonly string[];
  readonly turns?: readonly string[];
  /** Only alerts of this kind, applied before the limit. It walks the stamp's alerts until `limit` match, so it is for a
   *  read a person asks for, never one that runs on every event or paint. */
  readonly kind?: Extract<Stamped, { readonly type: 'task.alert' }>['kind'];
  /** Only events of this line you sent, applied before the limit: its tasks (`task.created`) and copies (`line.id`), the
   *  project made or set up for it (`made.key`, `setup.line`), and its undo (`line`). Like `kind`, for a read a person
   *  asks for. */
  readonly line?: string;
  /** Only events about this work, applied before the limit: the task an event names, or its goal where it names no
   *  task. An empty list reads nothing. */
  readonly about?: readonly string[];
  readonly order?: 'oldest' | 'newest';
};
