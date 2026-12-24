// **Where a piece of work came from, kept with it when it is filed.** What a task is for — a person's line, the chat's
// hand-over, a fix Briefy filed for a conflict — was read back off the words of its brief, which anyone can type; and the
// turn that filed it was known only to the daemon's memory. The door that files a row says both, once, and every reader
// asks the row.
//
// Made beside the schema, as `store-issues.ts` is, not by a version step: an older Briefy still opens this store. What it
// files there has no origin, and reads as unknown here, as every row filed before this table does.
import { atWindow, type Who } from '../core/hello.js';
import type { Door, Via } from '../core/relay.js';
import { isGoalId } from '../core/goal.js';
import { z } from 'zod';
import { attempt, err, type Result } from '../core/result.js';
import { schemaChange, type Db } from './db.js';
import type { RequestIdentity } from './invocation-usage.js';

/** Every door work is filed through. A line somebody sent is named by where it was sent from. */
const ORIGIN_KINDS = [
  'typed', 'say', 'mcp', 'phone', 'slack', 'telegram', 'program', 'delegated',
  'issue', 'schedule', 'command', 'tour',
  'goal', 'goal-gap', 'queue-fix', 'land', 'merge-fix', 'pr-fix', 'pr-review', 'review', 'answer', 'race', 'room', 'browse', 'probe',
] as const;
export type OriginKind = (typeof ORIGIN_KINDS)[number];

/** The door, and the id of what caused the filing there: the line's turn, the goal, the issue, the pull request, the task
 *  it answers — '' where the door has none. */
export type Origin = { readonly kind: OriginKind; readonly ref: string; readonly facts?: OriginFacts };

/** What the door knew as it filed the row and its readers ask again: the tip of the branch a land fix brings in, the
 *  paths a merge conflicted in, how many attempts a race has and which worker runs this one. `carries`: the task whose rest
 *  this one is, on rows an earlier version filed. `others`: somebody but the person at this machine said something to it
 *  since, which nothing takes back. */
const factsSchema = z.object({ carries: z.string(), others: z.boolean(), tip: z.string(), files: z.array(z.string()).readonly(), attempts: z.number().int().positive(), by: z.string() }).partial();
type OriginFacts = Readonly<z.infer<typeof factsSchema>>;

/** Who files a goal: the door and its turn, and the request it spends. */
export type PlanFrom = { readonly origin: Origin; readonly parent?: RequestIdentity };

/** The door a line came through, by what its client said of itself (`core/rpc.ts turnParams`): the relay's is the phone's
 *  unless the client there named itself; a line with neither is the composer's where it came from a window (`atWindow`),
 *  and a program's where it did not. */
export const lineSender = (p: { readonly door?: Door | undefined; readonly via?: Via | undefined }, who: Who | undefined): OriginKind =>
  p.door === 'remote' ? (p.via === 'slack' || p.via === 'telegram' ? p.via : 'phone') : p.via === 'say' || p.via === 'mcp' ? p.via : atWindow(who) ? 'typed' : 'program';

/** Whether a row was filed through one of these doors; a row with no origin kept came through none that is known. */
export const isFrom = (row: { readonly origin?: Origin | undefined }, ...kinds: readonly OriginKind[]): boolean => row.origin !== undefined && kinds.includes(row.origin.kind);

/** What a filed row is, as its `task.created` says it: its door, what for, and its mode. */
export const filedAs = (row: { readonly origin?: Origin | undefined; readonly mode: string } | undefined): { readonly origin?: Pick<Origin, 'kind' | 'ref'>; readonly mode?: string } =>
  row?.origin === undefined ? {} : { origin: { kind: row.origin.kind, ref: row.origin.ref }, mode: row.mode };

/** The doors a line comes through: their `ref` is the id of that line's turn. */
const LINE_KINDS: readonly OriginKind[] = ['typed', 'say', 'mcp', 'phone', 'slack', 'telegram', 'program', 'delegated'];

/** The doors whose `ref` is the work a row was filed for. */
const FOR_WORK: ReadonlySet<OriginKind> = new Set(['goal', 'goal-gap', 'queue-fix', 'land', 'merge-fix', 'pr-fix', 'review', 'answer']);
type Kept = { readonly origin?: Origin | undefined; readonly goalId?: string | null };
/** **Whose work it is, read to its root**: `add` keeps the turns that ran as the person, and `traced` says whether a task
 *  or a goal leads back to one of them, door by door. Work of any other root — an issue, a pull request's comment, a
 *  schedule, a line of another's — is not theirs, and neither is work whose origin is not known, work another sender said
 *  something to (`others`), or any part of a goal that holds such work. `tasks`: a goal's, null where they cannot be read. */
export const ownWork = (rows: { readonly row: (id: string) => Kept | undefined; readonly tasks: (goalId: string) => readonly string[] | null }): { readonly add: (turn: string) => void; readonly traced: (id: string) => boolean } => {
  const turns = new Set<string>();
  const root = (id: string, seen: ReadonlySet<string>): boolean => {
    const origin = id === '' || seen.has(id) ? undefined : rows.row(id)?.origin;
    if (origin === undefined || origin.facts?.others === true) return false;
    return FOR_WORK.has(origin.kind) ? root(origin.ref, new Set([...seen, id])) : (origin.kind === 'typed' || origin.kind === 'delegated') && turns.has(origin.ref);
  };
  /** The goal it is or is part of, and that goal's tasks. */
  const beside = (id: string): readonly string[] | null => {
    const goal = isGoalId(id) ? id : rows.row(id)?.goalId ?? '', tasks = goal === '' ? [] : rows.tasks(goal);
    return tasks === null || goal === '' ? tasks : [goal, ...tasks];
  };
  // A chain that has a root ends there, so the work each row was filed for is followed no further than it.
  const traced = (id: string): boolean => {
    const origin = rows.row(id)?.origin;
    return root(id, new Set()) && beside(id)?.every((each) => root(each, new Set())) === true && (origin === undefined || !FOR_WORK.has(origin.kind) || traced(origin.ref));
  };
  return { add: (turn) => { turns.add(turn); }, traced };
};

/** Each door in words, and whose words the done-when and limits of a brief filed there are: a line somebody sent is
 *  the task whole, so any in it are the sender's own; the chat's hand-over and a plan write theirs as fields. */
const DOORS: Readonly<Record<OriginKind, readonly [door: string, clauses: string]>> = {
  typed: ['your own line', 'yours'], say: ['a `briefy say` line', 'its sender’s'], mcp: ['an agent, over MCP', 'that agent’s'], phone: ['a line from your phone', 'yours'],
  program: ['a program, over the socket', 'that program’s'], slack: ['a line from Slack', 'its sender’s'], telegram: ['a line from Telegram', 'its sender’s'], delegated: ['the chat, from the line it answered', 'the chat’s, not yours'],
  issue: ['the issue intake', 'the issue’s'], schedule: ['a schedule', 'the schedule’s'], command: ['a command', 'Briefy’s'], tour: ['the dry run', 'Briefy’s'],
  goal: ['its goal’s plan', 'the plan’s'], 'goal-gap': ['Briefy, to close a goal’s gap', 'Briefy’s'], 'queue-fix': ['Briefy, for a red merge queue', 'Briefy’s'], land: ['Briefy, to bring your branch into the work', 'Briefy’s'], 'merge-fix': ['Briefy, to resolve a merge', 'Briefy’s'],
  'pr-fix': ['Briefy, for a pull request’s red check', 'Briefy’s'], 'pr-review': ['Briefy, for a pull request’s comment', 'Briefy’s'], review: ['the review loop', 'Briefy’s'],
  answer: ['Briefy, to answer a question', 'Briefy’s'], race: ['a race', 'yours'], room: ['a room', 'Briefy’s'], browse: ['the browser chat', 'yours'], probe: ['Briefy, to check its controls', 'Briefy’s'],
};
/** Whose words a brief's done-when and limits are, by the door it was filed through; unknown where none was kept. */
export const clausesBy = (origin: Origin | undefined): string => (origin === undefined ? 'unknown' : DOORS[origin.kind][1]);
/** The doors where a model writes the done-when and limits, and who wrote them. */
const WRITERS: Partial<Readonly<Record<OriginKind, string>>> = { delegated: 'Briefy’s chat', goal: 'The goal’s plan' };
/** Who wrote a brief's done-when and limits, said where they are read as the person's: a line for a worker and a reviewer,
 *  nothing where the brief has neither, the person wrote them, or the row keeps no origin. */
export const writtenBy = (origin: Origin | undefined, brief: { readonly doneWhen: readonly string[]; readonly constraints: readonly string[] }): readonly string[] => {
  const writer = origin === undefined ? undefined : WRITERS[origin.kind];
  const what = [...(brief.doneWhen.length === 0 ? [] : ['Done when']), ...(brief.constraints.length === 0 ? [] : ['constraints'])].join(' and ');
  return writer === undefined || what === '' ? [] : [`${writer} wrote the ${what} of this task, not the owner.`];
};
/** Where a piece of work came from, as a report says it. A row with no origin says so: nothing is read off its brief. */
export const originLine = (origin: Origin | undefined): string =>
  origin === undefined
    ? 'filed before Briefy kept where work comes from: its origin, and whose words its done-when and limits are, are unknown'
    : `filed by ${DOORS[origin.kind][0]}${origin.ref === '' ? '' : ` (${origin.ref})`} · its done-when and limits are ${clausesBy(origin)}`;

type Work = 'task' | 'goal';
const TABLES: Readonly<Record<Work, string>> = { task: 'tasks', goal: 'goals' };

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS work_origins (work TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, facts TEXT NOT NULL DEFAULT \'\', PRIMARY KEY (work, id))',
  'CREATE INDEX IF NOT EXISTS work_origins_ref ON work_origins (ref)',
];
/** The table, made on a writable open before any row is read through it. The first version of it held no facts: the
 *  column and what the rows before it say come together, under the write lock, so two openers never both add it. */
export const originSchema = (db: Db): void => {
  if (hasFacts(db)) return;
  schemaChange(db, () => {
    if (hasFacts(db)) return;
    db.exec(SCHEMA.join(';'));
    if (!hasFacts(db)) db.exec("ALTER TABLE work_origins ADD COLUMN facts TEXT NOT NULL DEFAULT ''");
    factsFromBriefs(db);
  });
};

/** The lines Briefy itself ended a brief with before facts were kept, each with the doors that wrote it. */
const OLD_LINES: readonly { readonly like: string; readonly line: RegExp; readonly from: (kind: unknown) => boolean; readonly facts: (m: RegExpExecArray) => OriginFacts }[] = [
  { like: '%Race r% · attempt %', line: /^Race r\d+ · attempt \d+ of (\d+) · (\S+)$/mu, from: (kind) => kind === 'race', facts: (m) => ({ attempts: Number(m[1]), by: m[2] ?? '' }) },
  { like: '%Conflicting paths: %', line: /^Conflicting paths: (.+)\.$/mu, from: (kind) => kind === 'merge-fix', facts: (m) => ({ files: (m[1] ?? '').split(', ') }) },
  { like: '%Carries on task #%', line: /^Carries on task #(\d+)\b/mu, from: (kind) => kind === 'goal' || kind === null, facts: (m) => ({ carries: m[1] ?? '' }) },
];
/** Read once, as the column is made: a race or a goal under way settles by its facts alone from then on. */
const factsFromBriefs = (db: Db): void => {
  const keep = db.prepare("INSERT INTO work_origins (work, id, at, kind, ref, facts) VALUES ('task', ?, ?, 'goal', ?, ?) ON CONFLICT (work, id) DO UPDATE SET facts = excluded.facts WHERE at = excluded.at");
  for (const { like, line, from, facts } of OLD_LINES) {
    const rows = db.prepare("SELECT t.id, t.at, t.goal_id, t.brief, o.kind FROM tasks t LEFT JOIN work_origins o ON o.work = 'task' AND o.id = t.id AND o.at = t.at WHERE t.brief LIKE ?").all(like);
    for (const r of rows) {
      const m = from(r['kind'] ?? null) ? line.exec(String(r['brief'])) : null;
      if (m !== null) keep.run(String(r['id']), Number(r['at']), typeof r['goal_id'] === 'string' ? r['goal_id'] : '', JSON.stringify(facts(m)));
    }
  }
};
const hasFacts = (db: Db): boolean => db.prepare('PRAGMA table_info(work_origins)').all().some((c) => c['name'] === 'facts');

/** A store only read, last written before the table was made, holds none: every row there reads as unknown. */
const kept = (db: Db): boolean => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'work_origins'").get() !== undefined;

/** One row and its origin's columns. The creation stamp is compared, so an id filed again never reads the origin
 *  of the row it replaced. `also`: one more column, read of `w`. */
export const selectWithOrigin = (db: Db, work: Work, also = ''): string =>
  kept(db)
    ? `SELECT w.rowid AS rid, w.*, o.kind AS origin_kind, o.ref AS origin_ref, ${hasFacts(db) ? 'o.facts' : "''"} AS origin_facts${also === '' ? '' : `, ${also}`} FROM ${TABLES[work]} w LEFT JOIN work_origins o ON o.work = '${work}' AND o.id = w.id AND o.at = w.at`
    : `SELECT w.rowid AS rid, w.*${also === '' ? '' : `, ${also}`} FROM ${TABLES[work]} w`;

/** The facts kept with an origin; absent where none were kept, or none this version can read. */
const factsIn = (kept: unknown): Pick<Origin, 'facts'> => {
  const read = typeof kept !== 'string' || kept === '' ? null : attempt(() => factsSchema.parse(JSON.parse(kept)));
  return read?.ok === true ? { facts: read.value } : {};
};

/** The origin a row was filed with; absent where none was kept, or where a later Briefy named a door this one does not know. */
export const originIn = (row: Record<string, unknown>): { readonly origin?: Origin } => {
  const kind = ORIGIN_KINDS.find((k) => k === row['origin_kind']);
  return kind === undefined ? {} : { origin: { kind, ref: typeof row['origin_ref'] === 'string' ? row['origin_ref'] : '', ...factsIn(row['origin_facts']) } };
};

export type OriginWriter = {
  /** Kept in the transaction that files the row, read off the row's own creation stamp; a row filed with none keeps none. */
  readonly keep: (work: Work, id: string, origin: Origin | undefined) => void;
  readonly forget: (work: Work, id: string) => void;
  readonly others: (id: string) => void;
  /** The ids of everything a line's turn filed: its tasks, then its goals. */
  readonly from: (ref: string) => readonly string[];
};

export const originWriter = (db: Db): OriginWriter => {
  const has = kept(db);
  // A store only read may hold a table from before its facts: nothing is written there.
  const st = has && hasFacts(db) ? {
    task: db.prepare("INSERT INTO work_origins (work, id, at, kind, ref, facts) SELECT 'task', id, at, ?, ?, ? FROM tasks WHERE id = ? ON CONFLICT (work, id) DO UPDATE SET at = excluded.at, kind = excluded.kind, ref = excluded.ref, facts = excluded.facts"),
    goal: db.prepare("INSERT INTO work_origins (work, id, at, kind, ref, facts) SELECT 'goal', id, at, ?, ?, ? FROM goals WHERE id = ? ON CONFLICT (work, id) DO UPDATE SET at = excluded.at, kind = excluded.kind, ref = excluded.ref, facts = excluded.facts"),
    forget: db.prepare('DELETE FROM work_origins WHERE work = ? AND id = ?'),
    others: db.prepare("UPDATE work_origins SET facts = json_set(CASE facts WHEN '' THEN '{}' ELSE facts END, '$.others', json('true')) WHERE id = ?"),
  } : null;
  const byRef = has ? db.prepare(`SELECT work, id FROM work_origins WHERE ref = ? AND kind IN (${LINE_KINDS.map((k) => `'${k}'`).join(', ')}) ORDER BY at`) : null;
  return {
    keep: (work, id, origin) => {
      if (origin === undefined) return;
      if (st === null) throw new Error('this store is open for reading: nothing is filed in it');
      if (Number(st[work].run(origin.kind, origin.ref, origin.facts === undefined ? '' : JSON.stringify(origin.facts), id).changes) !== 1) throw new Error(`the origin of ${work} ${id} was not kept`);
    },
    forget: (work, id) => { st?.forget.run(work, id); },
    // A row with no origin kept is nobody's already.
    others: (id) => { st?.others.run(id); },
    from: (ref) => {
      const rows = ref === '' || byRef === null ? [] : byRef.all(ref);
      const of = (work: Work): string[] => rows.filter((r) => r['work'] === work).map((r) => String(r['id']));
      return [...of('task'), ...of('goal')];
    },
  };
};

export type OriginStore = {
  /** The ids of the tasks and goals a line's turn filed, by that turn's id (`LINE_KINDS`). */
  readonly workFrom: (ref: string) => Result<readonly string[], Error>;
  /** A task or a goal somebody but the person at this machine said something to (`OriginFacts.others`). */
  readonly heardOthers: (id: string) => Result<void, Error>;
};
/** **Words for a task or a goal from anyone but the person at this machine**: kept with it first, and not passed on where
 *  that cannot be. */
export const fromOthers = <R>(store: Pick<OriginStore, 'heardOthers'>, id: string, then: () => R): R | Result<never, string> => {
  const kept = store.heardOthers(id.replace(/^#/u, ''));
  return kept.ok ? then() : err(`not passed on: ${kept.error.message}`);
};
/** What a caller said for the first of these that is work: the person's own words as they are, anyone else's `fromOthers`. */
export const saidBy = <R>(who: Who | undefined, store: Pick<OriginStore, 'heardOthers'>, ids: readonly (string | undefined)[], then: () => R): R | Result<never, string> => {
  const id = who === 'here' ? undefined : ids.find((each) => each !== undefined && each !== '');
  return id === undefined ? then() : fromOthers(store, id, then);
};
export const originStore = (db: Db): OriginStore => {
  const origins = originWriter(db);
  return { workFrom: (ref) => attempt(() => origins.from(ref)), heardOthers: (id) => attempt(() => { origins.others(id); }) };
};
