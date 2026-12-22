// **Where a piece of work came from, kept with it when it is filed.** What a task is for — a person's line, the chat's
// hand-over, a fix Briefy filed for a conflict — was read back off the words of its brief, which anyone can type; and the
// turn that filed it was known only to the daemon's memory. The door that files a row says both, once, and every reader
// asks the row.
//
// Made beside the schema, as `store-issues.ts` is, not by a version step: an older Briefy still opens this store. What it
// files there has no origin, and reads as unknown here, as every row filed before this table does.
import type { Door } from '../core/relay.js';
import { attempt, type Result } from '../core/result.js';
import type { Db } from './db.js';
import type { RequestIdentity } from './invocation-usage.js';

/** Every door work is filed through. A line somebody sent is named by where it was sent from. */
const ORIGIN_KINDS = [
  'typed', 'say', 'mcp', 'phone', 'slack', 'telegram', 'delegated',
  'issue', 'schedule', 'command', 'tour',
  'goal', 'land', 'merge-fix', 'pr-fix', 'pr-review', 'review', 'answer', 'race', 'room', 'browse', 'probe',
] as const;
export type OriginKind = (typeof ORIGIN_KINDS)[number];

/** The door, and the id of what caused the filing there: the line's turn, the goal, the issue, the pull request, the task
 *  it answers — '' where the door has none. */
export type Origin = { readonly kind: OriginKind; readonly ref: string };

/** Who files a goal: the door and its turn, and the request it spends. */
export type PlanFrom = { readonly origin: Origin; readonly parent?: RequestIdentity };

/** The door a line came through, by what its client said of itself (`core/rpc.ts turnParams`): the relay's is the phone's
 *  unless the client there named itself; a line with neither is the composer's. */
export const lineSender = (p: { readonly door?: Door | undefined; readonly via?: 'say' | 'mcp' | 'slack' | 'telegram' | undefined }): OriginKind =>
  p.door === 'remote' ? (p.via === 'slack' || p.via === 'telegram' ? p.via : 'phone') : p.via === 'say' || p.via === 'mcp' ? p.via : 'typed';

/** Whether a row was filed through one of these doors; a row with no origin kept came through none that is known. */
export const isFrom = (row: { readonly origin?: Origin | undefined }, ...kinds: readonly OriginKind[]): boolean => row.origin !== undefined && kinds.includes(row.origin.kind);

/** The doors a line comes through: their `ref` is the id of that line's turn. */
const LINE_KINDS: readonly OriginKind[] = ['typed', 'say', 'mcp', 'phone', 'slack', 'telegram', 'delegated'];

/** Each door in words, and whose words the done-when and limits of a brief filed there are: a line somebody sent is
 *  the task whole, so any in it are the sender's own; the chat's hand-over and a plan write theirs as fields. */
const DOORS: Readonly<Record<OriginKind, readonly [door: string, clauses: string]>> = {
  typed: ['your own line', 'yours'], say: ['a `briefy say` line', 'its sender’s'], mcp: ['an agent, over MCP', 'that agent’s'], phone: ['a line from your phone', 'yours'],
  slack: ['a line from Slack', 'its sender’s'], telegram: ['a line from Telegram', 'its sender’s'], delegated: ['the chat, from the line it answered', 'the chat’s, not yours'],
  issue: ['the issue intake', 'the issue’s'], schedule: ['a schedule', 'the schedule’s'], command: ['a command', 'Briefy’s'], tour: ['the dry run', 'Briefy’s'],
  goal: ['its goal’s plan', 'the plan’s'], land: ['Briefy, to bring your branch into the work', 'Briefy’s'], 'merge-fix': ['Briefy, to resolve a merge', 'Briefy’s'],
  'pr-fix': ['Briefy, for a pull request’s red check', 'Briefy’s'], 'pr-review': ['Briefy, for a pull request’s comment', 'Briefy’s'], review: ['the review loop', 'Briefy’s'],
  answer: ['Briefy, to answer a question', 'Briefy’s'], race: ['a race', 'yours'], room: ['a room', 'Briefy’s'], browse: ['the browser chat', 'yours'], probe: ['Briefy, to check its controls', 'Briefy’s'],
};
/** Whose words a brief's done-when and limits are, by the door it was filed through; unknown where none was kept. */
export const clausesBy = (origin: Origin | undefined): string => (origin === undefined ? 'unknown' : DOORS[origin.kind][1]);
/** Where a piece of work came from, as a report says it. A row with no origin says so: nothing is read off its brief. */
export const originLine = (origin: Origin | undefined): string =>
  origin === undefined
    ? 'filed before Briefy kept where work comes from: its origin, and whose words its done-when and limits are, are unknown'
    : `filed by ${DOORS[origin.kind][0]}${origin.ref === '' ? '' : ` (${origin.ref})`} · its done-when and limits are ${clausesBy(origin)}`;

type Work = 'task' | 'goal';
const TABLES: Readonly<Record<Work, string>> = { task: 'tasks', goal: 'goals' };

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS work_origins (work TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, PRIMARY KEY (work, id))',
  'CREATE INDEX IF NOT EXISTS work_origins_ref ON work_origins (ref)',
];
/** The table, made on a writable open before any row is read through it. */
export const originSchema = (db: Db): void => { db.exec(SCHEMA.join(';')); };

/** A store only read, last written before the table was made, holds none: every row there reads as unknown. */
const kept = (db: Db): boolean => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'work_origins'").get() !== undefined;

/** One row and its origin's two columns. The creation stamp is compared, so an id filed again never reads the origin
 *  of the row it replaced. */
export const selectWithOrigin = (db: Db, work: Work): string =>
  kept(db)
    ? `SELECT w.rowid AS rid, w.*, o.kind AS origin_kind, o.ref AS origin_ref FROM ${TABLES[work]} w LEFT JOIN work_origins o ON o.work = '${work}' AND o.id = w.id AND o.at = w.at`
    : `SELECT w.rowid AS rid, w.* FROM ${TABLES[work]} w`;

/** The origin a row was filed with; absent where none was kept, or where a later Briefy named a door this one does not know. */
export const originIn = (row: Record<string, unknown>): { readonly origin?: Origin } => {
  const kind = ORIGIN_KINDS.find((k) => k === row['origin_kind']);
  return kind === undefined ? {} : { origin: { kind, ref: typeof row['origin_ref'] === 'string' ? row['origin_ref'] : '' } };
};

export type OriginWriter = {
  /** Kept in the transaction that files the row, read off the row's own creation stamp; a row filed with none keeps none. */
  readonly keep: (work: Work, id: string, origin: Origin | undefined) => void;
  readonly forget: (work: Work, id: string) => void;
  /** The ids of everything a line's turn filed: its tasks, then its goals. */
  readonly from: (ref: string) => readonly string[];
};

export const originWriter = (db: Db): OriginWriter => {
  const has = kept(db);
  const st = has ? {
    task: db.prepare("INSERT INTO work_origins (work, id, at, kind, ref) SELECT 'task', id, at, ?, ? FROM tasks WHERE id = ? ON CONFLICT (work, id) DO UPDATE SET at = excluded.at, kind = excluded.kind, ref = excluded.ref"),
    goal: db.prepare("INSERT INTO work_origins (work, id, at, kind, ref) SELECT 'goal', id, at, ?, ? FROM goals WHERE id = ? ON CONFLICT (work, id) DO UPDATE SET at = excluded.at, kind = excluded.kind, ref = excluded.ref"),
    forget: db.prepare('DELETE FROM work_origins WHERE work = ? AND id = ?'),
    from: db.prepare(`SELECT work, id FROM work_origins WHERE ref = ? AND kind IN (${LINE_KINDS.map((k) => `'${k}'`).join(', ')}) ORDER BY at`),
  } : null;
  return {
    keep: (work, id, origin) => {
      if (origin === undefined) return;
      if (st === null) throw new Error('this store is open for reading: nothing is filed in it');
      if (Number(st[work].run(origin.kind, origin.ref, id).changes) !== 1) throw new Error(`the origin of ${work} ${id} was not kept`);
    },
    forget: (work, id) => { st?.forget.run(work, id); },
    from: (ref) => {
      const rows = ref === '' || st === null ? [] : st.from.all(ref);
      const of = (work: Work): string[] => rows.filter((r) => r['work'] === work).map((r) => String(r['id']));
      return [...of('task'), ...of('goal')];
    },
  };
};

export type OriginStore = {
  /** The ids of the tasks and goals a line's turn filed, by that turn's id (`LINE_KINDS`). */
  readonly workFrom: (ref: string) => Result<readonly string[], Error>;
};
export const originStore = (db: Db): OriginStore => {
  const origins = originWriter(db);
  return { workFrom: (ref) => attempt(() => origins.from(ref)) };
};
