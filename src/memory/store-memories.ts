// The memory half of the store (R16): FTS5 rows with provenance, confidence and an expiry; only the curator writes.
import { z } from 'zod';
import { transact, type Db } from './db.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { contentWords } from '../core/tokens.js';
import { keptWhen, memoryKind, provenance, SCOPED_KINDS, type MemoryKind, type Provenance } from './kinds.js';
import { memoryRef } from './rules.js';

export type Memory = {
  readonly id: number;
  readonly at: number;
  readonly kind: MemoryKind;
  readonly text: string;
  readonly tags: readonly string[];
  readonly source: string;
  readonly provenance: Provenance;
  readonly confidence: number;
  /** null: never expires (a person said it, or a scan that the next scan replaces). */
  readonly expiresAt: number | null;
  readonly why: string;
  /** How many times the same fact was proposed again; reconfirmation extends the expiry. */
  readonly confirmed: number;
  /** The repo this fact belongs to; null means every repo (A7). */
  readonly repo: string | null;
  /** The person kept it at this machine's own terminal, or it was here before that was asked: all the chat reads while it runs as
   *  them (`store-repo.ts keptHere`). Absent: anybody else did. */
  readonly owner?: true | undefined;
  /** An `owner` row kept before anybody was asked who keeps one, so nothing says it was them. */
  readonly before?: true | undefined;
  /** The repos whose own files say this fact, whoever else kept it: their declared rules and their scans. */
  readonly declaredIn?: readonly string[] | undefined;
};

/** Whether the person kept it since they were asked who keeps one: never so of a row from before, which nothing says was them. */
export const saidHere = (m: Pick<Memory, 'owner' | 'before'>): boolean => m.owner === true && m.before !== true;

export type MemoryScope =
  | { readonly kind: 'global' }
  | { readonly kind: 'repo'; readonly repo: string }
  | { readonly kind: 'goal'; readonly repo: string | null; readonly goalId: string };

/** Applicability is supplied by the caller's stored task relationship, never inferred from task prose. */
export type MemoryContext = {
  readonly repo: string;
  readonly goalId?: string | null;
  /** A goal reader excludes other goals' task decisions, including decisions saved before goal tags. */
  readonly taskGoalOf?: (taskId: string) => string | null;
};

/** Decode stored applicability, including legacy goal tags. A source like `task:27` is provenance, not scope.
 *  Invalid metadata is an error; wording about future tasks never broadens a goal into every project task. */
export const memoryScopeOf = (m: Pick<Memory, 'repo' | 'tags'>): Result<MemoryScope, string> => {
  const goals = [...new Set(m.tags.filter((tag) => tag.startsWith('goal:')))];
  if (goals.length > 1) return err(`conflicting goal scopes: ${goals.join(', ')}`);
  const tag = goals[0];
  if (tag === undefined) return ok(m.repo === null ? { kind: 'global' } : { kind: 'repo', repo: m.repo });
  const goalId = /^goal:(g[0-9]+)$/u.exec(tag)?.[1];
  return goalId === undefined ? err(`invalid goal scope: ${tag}`) : ok({ kind: 'goal', repo: m.repo, goalId });
};

type MemoryForScope = Pick<Memory, 'repo' | 'tags'> & Partial<Pick<Memory, 'kind' | 'source'>>;

/** Only other goals' task decisions are excluded; standalone decisions and goal-less readers remain broad. */
const taskDecisionApplies = (m: MemoryForScope, context: MemoryContext): boolean => {
  if (m.kind !== 'decision' || context.goalId === null || context.goalId === undefined || context.taskGoalOf === undefined) return true;
  const taskId = /^task:(\d+)$/u.exec(m.source ?? '')?.[1];
  if (taskId === undefined) return true;
  const goalId = context.taskGoalOf(taskId);
  return goalId === null || goalId === context.goalId;
};

/** A broad fact holds in its repository (or everywhere); a goal fact additionally needs that exact goal. */
export const memoryAppliesTo = (m: MemoryForScope, context: MemoryContext): Result<boolean, string> => {
  const decoded = memoryScopeOf(m);
  if (!decoded.ok) return decoded;
  if (!taskDecisionApplies(m, context)) return ok(false);
  const scope = decoded.value;
  if (scope.kind === 'global') return ok(true);
  return ok((scope.repo === null || scope.repo === context.repo) && (scope.kind !== 'goal' || scope.goalId === context.goalId));
};

/** Applying readers name the malformed stored fact in their caller-visible error. */
export const applicableMemory = (m: MemoryForScope & Pick<Memory, 'id'>, context: MemoryContext): boolean => {
  const applies = memoryAppliesTo(m, context);
  if (!applies.ok) throw new Error(`${memoryRef(m.id)}: ${applies.error}`);
  return applies.value;
};

/** Correction and duplicate checks use the same decoded goal; invalid metadata must stop correction. */
export const memoryGoalOf = (m: Pick<Memory, 'tags'>): string | null => {
  const decoded = memoryScopeOf({ repo: null, tags: m.tags });
  if (!decoded.ok) throw new Error(decoded.error);
  return decoded.value.kind === 'goal' ? decoded.value.goalId : null;
};

/** Whether a fact belongs to the repo asking about it. `null` is every repo (A7). Everything else is another
 *  repo's and is not this one's to read or to delete: `/why <id>` drew a private fact from a repo the client was
 *  not attached to, and `/forget <id>` then removed it, with no event to the repo that owned it (R27, 2026-09-04).
 *  A caller with no repo at all — a folder git has never seen — reaches only what belongs everywhere: it used to
 *  reach every repo's, so a bare folder's `/forget` could remove another repo's fact (2026-09-15). */
export const reachableFrom = (m: Pick<Memory, 'repo'>, repo: string): boolean => m.repo === null || m.repo === repo;

/** Whose facts a read may see. Absent: every fact — an export or an explicit search across repos. A
 *  repo's own view lists its own instead (`store-repo.ts`, row 53), so the judge reading through it no longer reads
 *  every repo's rules. `''`: a caller with no repo — a folder git has never seen — and it sees only what belongs
 *  everywhere. It used to see every repo's: the owner's empty folder greeted him with another project's card
 *  (2026-09-15). */
const scopeOf = (repo: string | undefined): string | null => repo ?? null;

type NewMemory = Omit<Memory, 'id' | 'at' | 'confirmed' | 'repo'>;
/** Which repo a fact belongs to; '' or absent means it is written unscoped and belongs everywhere (A7). `here`: it was
 *  taught for that repo, and belongs to it whatever its kind (row 53). */
type Scope = { readonly repo?: string; readonly here?: boolean };
/** Text and kind are the fact; the rest defaults to "a person said it, for good". `at`: the day it was first kept, for
 *  a row put back as it was (task row 76); now, for every other. */
type MemoryInput = Pick<NewMemory, 'text' | 'kind'> & Partial<NewMemory> & { readonly at?: number };
/** Application inherits broad facts; duplicate matching asks for the exact goal partition. */
type RecallScope = { readonly goalId?: string | null; readonly exact?: boolean; /** The person's own alone (`Memory.owner`). */ readonly owner?: true; /** What open work in that repo reads alone (`store-repo.ts keptHere`). */ readonly openIn?: string | undefined };

const DEFAULTS: Omit<NewMemory, 'text' | 'kind' | 'repo'> = { tags: [], source: 'unknown', provenance: 'user', confidence: 1, expiresAt: null, why: '' };

export type MemoryStore = {
  /** Curator only. */
  insertMemory(m: MemoryInput & Scope): Result<number, Error>;
  /** One fact by id, expired or not: what `/forget` shows you before it goes (A7). */
  memoryById(id: number): Result<Memory | null, Error>;
  /** Curator only: a corrected fact replaces the old row. */
  deleteMemory(id: number): Result<void, Error>;
  /** Curator only: the same fact came again — count it and move its expiry. `source`: whose word it is from now on; `why`: its reason; `text`: its spelling. */
  confirmMemory(id: number, expiresAt: number | null, from?: { readonly source?: string | undefined; readonly why?: string; readonly text?: string }): Result<void, Error>;
  /** Curator only: the person said the same themselves, so it is theirs from now on (`Memory.owner`). */
  ownMemory(id: number, kept?: z.infer<typeof keptWhen>): Result<void, Error>;
  /** Curator only: that repo's own files say this fact (`Memory.declaredIn`)… */
  declareMemory(id: number, repo: string): Result<void, Error>;
  /** …or no longer do, which changes nothing for another repo whose files say it. */
  undeclareMemory(id: number, repo: string): Result<void, Error>;
  /** Curator only: move a fact's expiry and count nothing — a fact a task found wrong is shortened (row 52). */
  setExpiry(id: number, expiresAt: number | null): Result<void, Error>;
  /** Curator only: a fact's tags anew — one a task found wrong loses the files that held it up (row 52). */
  setTags(id: number, tags: readonly string[]): Result<void, Error>;
  /** Curator only: drop what expired before `now`; returns what was dropped so the bus can say so. */
  expireMemories(now: number): Result<readonly Memory[], Error>;
  /** Without scope, search all live facts visible to repo. Explicit scope applies broad facts and that goal's
   *  facts before ranking/limiting; goalId: null selects only broad facts, and exact selects only that partition. */
  recall(query: string, limit: number, repo?: string, scope?: RecallScope): Result<readonly Memory[], Error>;
  /** Without goalId this is an inspection/export read; null explicitly selects only broad facts. */
  byKind(kind: MemoryKind, repo?: string, goalId?: string | null): Result<readonly Memory[], Error>;
  /** What the facts are now, as a word that changes whenever a fact is written here or another process writes the
   *  store: what a reading of them kept elsewhere is checked by (`compile.ts`). Expiry is the reader's own to watch. */
  factsMark(): string;
  /** The facts' repos moved under them (`store-marks.ts rekeyRepo`): every list kept of them is read again. */
  factsMoved(): void;
  /** What each rule compiled to while Briefy still enforced rules, by memory id: v17's `memory_ratchet`, written no
   *  more and read only to tell the owner which rules held an act (`dialog-rules.ts`). */
  targetsBefore(): Result<ReadonlyMap<number, string>, Error>;
};

/** Added after v12 (A7): FTS5 tables cannot be ALTERed, so a fact's repo lives beside it. */
export const MEMORY_SCOPE_V13: readonly string[] = ['CREATE TABLE IF NOT EXISTS memory_scope (memory_id INTEGER PRIMARY KEY, repo TEXT NOT NULL)'];

/** Goal tags remain the applicability metadata; this column indexes them in the existing scope table.
 *  An empty repo on a goal-only scope imposes no repository restriction. Never infer a repo from provenance.
 *  Invalid/conflicting legacy tags remain inspectable and the decoder reports them to applying readers. */
const INDEX_GOAL_SCOPE = `INSERT INTO memory_scope (memory_id, repo, goal_id)
   SELECT m.rowid, COALESCE(s.repo, ''), substr(t.value, 6)
   FROM memories m LEFT JOIN memory_scope s ON s.memory_id = m.rowid,
     json_each(replace(json_array(m.tags), ' ', '","')) t
   WHERE t.value GLOB 'goal:*'
   GROUP BY m.rowid
   HAVING COUNT(DISTINCT t.value) = 1 AND substr(t.value, 6) GLOB 'g[0-9]*'
     AND substr(t.value, 7) NOT GLOB '*[^0-9]*'
   ON CONFLICT (memory_id) DO UPDATE SET goal_id = excluded.goal_id`;

export const MEMORY_SCOPE_V55: readonly string[] = [
  'ALTER TABLE memory_scope ADD COLUMN goal_id TEXT',
  INDEX_GOAL_SCOPE,
];

/** Reports written before goal applicability omitted decision tags. Recover only an authoritative task link;
 *  retain explicit (including malformed) scope, repository restrictions, evidence and confirmation counts.
 *  This runs before readers open, including on stores already upgraded to v55. */
export const MEMORY_SCOPE_V56: readonly string[] = [
  `UPDATE memories AS m SET tags = trim(COALESCE(m.tags, '') || ' goal:' || t.goal_id)
   FROM tasks t
   WHERE m.kind = 'decision' AND m.provenance = 'worker' AND m.source = 'task:' || t.id
     AND t.repo IS NOT NULL AND t.repo <> ''
     AND t.goal_id GLOB 'g[0-9]*' AND substr(t.goal_id, 2) NOT GLOB '*[^0-9]*'
     AND NOT EXISTS (SELECT 1 FROM memory_scope s WHERE s.memory_id = m.rowid AND s.repo <> t.repo)
     AND NOT EXISTS (
       SELECT 1 FROM json_each(replace(json_array(COALESCE(m.tags, '')), ' ', '","')) tag
       WHERE tag.value GLOB 'goal:*'
     )`,
  INDEX_GOAL_SCOPE,
];

/** v74: whose each fact is. The store's upgrade says it once of every fact kept before anybody asked, all of them read as
 *  the person's until then; a fact written since is theirs only where its writer said so. */
export const MEMORY_OWNER_SCHEMA = 'CREATE TABLE IF NOT EXISTS memory_owner (memory_id INTEGER PRIMARY KEY)';
export const MEMORY_OWNER_V74: readonly string[] = [MEMORY_OWNER_SCHEMA, 'INSERT OR IGNORE INTO memory_owner (memory_id) SELECT rowid FROM memories'];
/** When the person kept each of theirs, 'here' or 'before' that was asked, and the repos whose own files say a fact, which
 *  may be several for a line that holds everywhere. */
export const MEMORY_KEPT: readonly string[] = ["ALTER TABLE memory_owner ADD COLUMN kept TEXT NOT NULL DEFAULT 'before'", 'CREATE TABLE IF NOT EXISTS memory_declared (memory_id INTEGER NOT NULL, repo TEXT NOT NULL, PRIMARY KEY (memory_id, repo))'];

export const MEMORIES_SCHEMA =
  "CREATE VIRTUAL TABLE memories USING fts5(text, tags, kind UNINDEXED, source UNINDEXED, at UNINDEXED, provenance UNINDEXED, confidence UNINDEXED, expires_at UNINDEXED, why UNINDEXED, confirmed UNINDEXED, tokenize = 'porter unicode61');";

/** The `upkeep` mark (store-events.ts, v32) holding the highest memory id ever handed out. FTS5 gives a new row
 *  max(rowid)+1, so a forgotten newest fact's id went to the next one: rule #621 was forgotten at 15:13 on 2026-10-15
 *  and a new memory was #621 at 16:33, and every note, card and `/forget` that said #621 then meant it (S48). */
const MEMORY_HIGH = 'memory_high';

/** Every place a memory id is kept: the rows, their scope and ratchet rows, and the ids the memory events carry. */
const KEPT_IDS = [
  'SELECT MAX(rowid) AS n FROM memories',
  'SELECT MAX(memory_id) FROM memory_scope',
  'SELECT MAX(memory_id) FROM memory_ratchet',
  "SELECT MAX(CAST(json_extract(body, '$.id') AS INTEGER)) FROM events WHERE type IN ('memory.written', 'memory.duplicate', 'memory.expired', 'memory.disputed', 'memory.forgotten', 'memory.why')",
  "SELECT MAX(CAST(json_extract(body, '$.supersedes') AS INTEGER)) FROM events WHERE type = 'memory.written'",
  "SELECT MAX(CAST(json_extract(r.value, '$.id') AS INTEGER)) FROM events e, json_each(e.body, '$.replaced') r WHERE e.type = 'memory.written'",
  `SELECT value FROM upkeep WHERE name = '${MEMORY_HIGH}'`,
].join(' UNION ALL ');

/** v40 (S48): the mark starts above every id the store already names, and a higher mark already there stands. */
export const MEMORY_HIGH_V40: readonly string[] = [
  `INSERT INTO upkeep (name, value) SELECT '${MEMORY_HIGH}', COALESCE(MAX(n), 0) FROM (${KEPT_IDS}) WHERE true ON CONFLICT (name) DO UPDATE SET value = MAX(value, excluded.value)`,
];

const COLUMNS = "m.rowid AS id, m.text, m.tags, m.kind, m.source, m.at, m.provenance, m.confidence, m.expires_at, m.why, m.confirmed, CASE WHEN s.goal_id IS NOT NULL THEN NULLIF(s.repo, '') ELSE s.repo END AS repo, o.kept, (SELECT json_group_array(d.repo) FROM memory_declared d WHERE d.memory_id = m.rowid) AS declared_in";
const LIVE = '(m.expires_at IS NULL OR m.expires_at > ?)';
/** Repository reachability and goal applicability are separate restrictions on the same scope row. */
const SCOPED = "(? IS NULL OR s.repo IS NULL OR (s.repo = '' AND s.goal_id IS NOT NULL) OR s.repo = ?)";
const GOAL_SCOPED = '(? = 1 OR s.goal_id IS NULL OR s.goal_id = ?)';
const FROM = 'FROM memories m LEFT JOIN memory_scope s ON s.memory_id = m.rowid LEFT JOIN memory_owner o ON o.memory_id = m.rowid';

/** Whose fact this is. A repo's own facts are its project notes and its decisions; rules, feedback and who the
 *  developer is are the developer's and stay global (`kinds.ts`) — except a line kept for this repo (`here`): one
 *  `/import` read off the repo's own files, or one the owner's `fresh` setting places here. The curator asks the same
 *  question before a write (`near.ts replaceableBy`), so what may be replaced and where a row lands are one reading. */
const belongsToRepo = (m: Pick<Memory, 'kind'> & Pick<Scope, 'here'>): boolean => m.here === true || SCOPED_KINDS.has(m.kind);

const keptBy = (row: Record<string, unknown>): Pick<Memory, 'owner' | 'before' | 'declaredIn'> => ({
  ...(row['kept'] === null ? {} : { owner: true }),
  // Only 'here' says it was the person, as `recall`'s own term on it reads.
  ...(row['kept'] === null || row['kept'] === 'here' ? {} : { before: true }),
  ...(row['declared_in'] === '[]' ? {} : { declaredIn: z.array(z.string()).parse(JSON.parse(String(row['declared_in']))) }),
});

/** What `recall`'s two terms on who keeps a fact are asked with. */
const keptFor = (s: RecallScope | undefined): readonly [number, string | null, string | null] => [Number(s?.owner === true), s?.openIn ?? null, s?.openIn ?? null];

const memoryRow = (row: Record<string, unknown>): Memory => ({
  id: Number(row['id']),
  at: Number(row['at']),
  kind: memoryKind.catch('feedback').parse(row['kind']),
  text: String(row['text']),
  tags: String(row['tags']).split(' ').filter((t) => t !== ''),
  source: String(row['source']),
  provenance: provenance.catch('user').parse(row['provenance']),
  confidence: Number(row['confidence']),
  expiresAt: row['expires_at'] === null ? null : Number(row['expires_at']),
  why: typeof row['why'] === 'string' ? row['why'] : '',
  confirmed: Number(row['confirmed']),
  repo: typeof row['repo'] === 'string' ? row['repo'] : null,
  ...keptBy(row),
});

/** How many OR-ed terms one MATCH may carry. FTS5's cost is quadratic in the term count — measured on this
 *  schema, 200 rows: 20k words 268 ms, 50k 1.2 s, 100k 4.3 s, 200k 16.6 s — and recall is synchronous inside
 *  the one daemon every client and every running task shares, so a `memory.restore` of a 1 MB text held all of
 *  them for 6 s and a 13 MB one never came back at all. At this cap the same MATCH is 0.9 ms (8 terms 0.06 ms,
 *  1024 terms 13.9 ms), which leaves the whole recall inside R1's 30 ms of overhead however long the text is
 *  (bugs.md open 3, R1, 2026-09-05). */
const MAX_TERMS = 128;

/** FTS5 treats punctuation as syntax; a recall query is words, quoted, OR-ed. Past `MAX_TERMS` it is narrowed
 *  to the words that decide the hits anyway — distinct, no stopwords, nothing under four letters — because
 *  nobody meant a 200,000-word MATCH: a proposal or a `/why` line that long is a paste, and the terms it shares
 *  with a stored fact are its rare ones. A query at or under the cap is left exactly as it was, so `ssh` and
 *  `R1` still ask for what they say, and where narrowing leaves nothing the plain words stand. Only the query
 *  is bounded — the text still goes into the index whole, so a memory longer than the cap is stored as it was
 *  written and stays findable by any distinctive word in it. */
const ftsQuery = (query: string): string => {
  const all = query.split(/[^\p{L}\p{N}_]+/u).filter((w) => w !== '');
  const selective = all.length <= MAX_TERMS ? all : contentWords(query);
  return (selective.length === 0 ? all : selective)
    .slice(0, MAX_TERMS)
    .map((w) => `"${w}"`)
    .join(' OR ');
};

/** One kind's live facts in one scope, kept: read under `mark`, and good until the first of them expires. */
type KindKept = { readonly mark: string; readonly until: number; readonly rows: readonly Memory[] };

/** SQL narrows before LIMIT; the shared decoder also refuses unusable legacy metadata at the boundary. */
const applicable = (rows: readonly Memory[], goalId: string | null): readonly Memory[] =>
  rows.filter((m) => applicableMemory(m, { repo: m.repo ?? '', goalId }));

const validateGoal = (goalId: string | null): void => {
  memoryGoalOf({ tags: goalId === null ? [] : [`goal:${goalId}`] });
};

export const memoryStore = (db: Db): MemoryStore => {
  // **What each kind holds, answered from memory** (scale step 1, design 4.1): `status` compiled the card out of five
  // kinds on every call, and the queue read the rules at each move and the settings at each open — each a scan of the
  // facts table. A kind's list is kept per scope until a fact is written here, another process writes the store
  // (SQLite's `data_version`), or one of its facts expires.
  let writes = 0;
  const dataVersion = db.prepare('PRAGMA data_version');
  // A store closed under a reader that is still going — a goal's compile after its test or its daemon stopped — gives a
  // mark nothing kept matches, never a throw: every other read here answers a closed store with an error.
  const factsMark = (): string => {
    const version = attempt(() => dataVersion.get()?.['data_version']);
    return `${String(writes)}:${version.ok ? String(version.value ?? '') : 'closed'}`;
  };
  const kinds = new Map<string, KindKept>();
  const wrote = <T>(r: Result<T, Error>): Result<T, Error> => {
    writes += 1;
    return r;
  };
  // The next id is past the mark and past every row, and the mark rises in the insert's own transaction: forgetting a
  // fact never lowers it, so a forgotten id is never handed out again (S48).
  const next = db.prepare(`SELECT MAX(COALESCE((SELECT value FROM upkeep WHERE name = '${MEMORY_HIGH}'), 0), COALESCE((SELECT MAX(rowid) FROM memories), 0)) + 1 AS id`);
  const raise = db.prepare(`INSERT INTO upkeep (name, value) VALUES ('${MEMORY_HIGH}', ?) ON CONFLICT (name) DO UPDATE SET value = MAX(value, excluded.value)`);
  const insert = db.prepare('INSERT INTO memories (rowid, text, tags, kind, source, at, provenance, confidence, expires_at, why, confirmed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)');
  const remove = db.prepare('DELETE FROM memories WHERE rowid = ?');
  // A scope row left by a store from before v40, when ids were reused, is replaced, never assumed absent.
  const scope = db.prepare('INSERT OR REPLACE INTO memory_scope (memory_id, repo, goal_id) VALUES (?, ?, ?)');
  const unscope = db.prepare('DELETE FROM memory_scope WHERE memory_id = ?');
  // …and so is whose it is: an id is the person's only where this fact's own writer said so.
  const owned = db.prepare('INSERT INTO memory_owner (memory_id, kept) SELECT rowid, ? FROM memories WHERE rowid = ? ON CONFLICT (memory_id) DO UPDATE SET kept = excluded.kept');
  const declared = db.prepare('INSERT OR IGNORE INTO memory_declared (repo, memory_id) SELECT ?, rowid FROM memories WHERE rowid = ?');
  const undeclared = db.prepare('DELETE FROM memory_declared WHERE memory_id = ? AND (? IS NULL OR repo = ?)');
  const unowned = db.prepare('DELETE FROM memory_owner WHERE memory_id = ?');
  const forgotten = (id: number): void => { remove.run(id); unscope.run(id); unowned.run(id); undeclared.run(id, null, null); };
  const confirm = db.prepare('UPDATE memories SET confirmed = confirmed + 1, expires_at = ?, source = COALESCE(?, source), why = COALESCE(?, why), text = COALESCE(?, text) WHERE rowid = ?');
  const expiry = db.prepare('UPDATE memories SET expires_at = ? WHERE rowid = ?');
  const retag = db.prepare('UPDATE memories SET tags = ? WHERE rowid = ?');
  const targets = db.prepare('SELECT memory_id, target FROM memory_ratchet');
  const expired = db.prepare(`SELECT ${COLUMNS} ${FROM} WHERE m.expires_at IS NOT NULL AND m.expires_at <= ?`);
  const search = db.prepare(`SELECT ${COLUMNS} ${FROM} WHERE memories MATCH ? AND ${LIVE} AND ${SCOPED} AND ${GOAL_SCOPED} AND (? = 0 OR s.goal_id IS ?) AND (? = 0 OR o.kept IS NOT NULL) AND (? IS NULL OR o.kept = 'here' OR EXISTS (SELECT 1 FROM memory_declared d WHERE d.memory_id = m.rowid AND d.repo = ?)) ORDER BY bm25(memories) LIMIT ?`);
  // Oldest first, and in the order written within one millisecond: a later rule is the newer word (task row 75).
  const listKind = db.prepare(`SELECT ${COLUMNS} ${FROM} WHERE m.kind = ? AND ${LIVE} AND ${SCOPED} AND ${GOAL_SCOPED} ORDER BY m.at ASC, m.rowid ASC`);
  const byId = db.prepare(`SELECT ${COLUMNS} ${FROM} WHERE m.rowid = ?`);
  const mark = (id: number, m: Pick<Memory, 'owner' | 'before' | 'declaredIn'>): void => {
    if (m.owner === true) owned.run(m.before === true ? 'before' : 'here', id);
    for (const repo of m.declaredIn ?? []) declared.run(repo, id);
  };
  return {
    insertMemory: (input) =>
      wrote(attempt(() => {
        const m: NewMemory = { ...DEFAULTS, ...input };
        const goalId = memoryGoalOf(m);
        return transact(db, () => {
          const id = Number(next.get()?.['id']);
          insert.run(id, m.text, m.tags.join(' '), m.kind, m.source, input.at ?? Date.now(), m.provenance, m.confidence, m.expiresAt, m.why);
          raise.run(id);
          const repo = input.repo !== undefined && (goalId !== null || belongsToRepo(input)) ? input.repo : '';
          if (repo !== '' || goalId !== null) scope.run(id, repo, goalId);
          else unscope.run(id);
          mark(id, m);
          return id;
        });
      })),
    memoryById: (id) =>
      attempt(() => {
        const row = byId.get(id);
        return row === undefined ? null : memoryRow(row);
      }),
    deleteMemory: (id) =>
      wrote(attempt(() => {
        forgotten(id);
      })),
    ownMemory: (id, kept = 'here') => wrote(attempt(() => { owned.run(kept, id); })),
    declareMemory: (id, repo) => wrote(attempt(() => { declared.run(repo, id); })),
    undeclareMemory: (id, repo) => wrote(attempt(() => { undeclared.run(id, repo, repo); })),
    confirmMemory: (id, expiresAt, from) =>
      wrote(attempt(() => {
        confirm.run(expiresAt, from?.source ?? null, from?.why ?? null, from?.text ?? null, id);
      })),
    setExpiry: (id, expiresAt) =>
      wrote(attempt(() => {
        expiry.run(expiresAt, id);
      })),
    setTags: (id, tags) =>
      wrote(attempt(() => {
        const goalId = memoryGoalOf({ tags });
        const row = byId.get(id);
        if (row === undefined) return;
        const m = memoryRow(row);
        if (memoryGoalOf(m) !== goalId) throw new Error(`${memoryRef(id)}: tags cannot change goal applicability; replace the memory explicitly`);
        retag.run(tags.join(' '), id);
      })),
    expireMemories: (now) =>
      wrote(attempt(() => {
        const rows = expired.all(now).map(memoryRow);
        for (const r of rows) forgotten(r.id);
        return rows;
      })),
    recall: (query, limit, repo, selection) => {
      const q = ftsQuery(query);
      const where = scopeOf(repo);
      return attempt(() => {
        const goalId = selection?.goalId;
        if (goalId !== undefined) validateGoal(goalId);
        const rows = q === '' ? [] : search.all(q, Date.now(), where, where, Number(goalId === undefined), goalId ?? null, Number(selection?.exact === true), goalId ?? null, ...keptFor(selection), limit).map(memoryRow);
        return goalId === undefined ? rows : applicable(rows, goalId);
      });
    },
    byKind: (kind, repo, goalId) => {
      const where = scopeOf(repo);
      const key = JSON.stringify([kind, where, goalId ?? null, goalId === undefined]);
      return attempt(() => {
        if (goalId !== undefined) validateGoal(goalId);
        const now = Date.now();
        const mark = factsMark();
        const hit = kinds.get(key);
        if (hit?.mark === mark && now < hit.until) return hit.rows;
        const listed = listKind.all(kind, now, where, where, Number(goalId === undefined), goalId ?? null).map(memoryRow);
        const rows = goalId === undefined ? listed : applicable(listed, goalId);
        kinds.set(key, { mark, until: Math.min(Infinity, ...rows.flatMap((m) => (m.expiresAt === null ? [] : [m.expiresAt]))), rows });
        return rows;
      });
    },
    factsMark,
    factsMoved: () => {
      writes += 1;
    },
    targetsBefore: () => attempt(() => new Map(targets.all().map((row) => [Number(row['memory_id']), String(row['target'])]))),
  };
};
