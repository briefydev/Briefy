// Flows on disk (T8, D3 "the browser is a compiler, not a runtime"): a goal that ran to done on a site is kept
// as its steps — by the hands, the origin and the goal's words — so the same goal runs again at zero model
// turns after a daemon restart, not only until one (T22 kept it in memory). Beside the steps, what D15's rule
// invalidates by: per step, the words the element was found under and its place in the document, so a step
// whose element moved is marked stale and re-fingerprinted while the flow stands — a mismatch is never the
// flow's end. A flow that is healed or planned again is superseded by the new row, never overwritten: the
// history of a site is how a module (`browser/sites.ts`) is fixed one goal at a time. The rows are JSON where
// the driver owns the shape (`drive/flows.ts` parses them with the step schema — the one door, B7); this
// file knows columns.
import { attempt, type Result } from '../core/result.js';
import { transact, type Db } from './db.js';

export type FlowRow = {
  readonly id: number;
  readonly at: number;
  readonly hands: string;
  readonly origin: string;
  readonly goalKey: string;
  readonly goal: string;
  /** Where the goal started: the URL, or the app. */
  readonly start: string;
  /** The steps, by their words, as JSON. */
  readonly steps: string;
  /** Per step, the element's words and its place in the document, as JSON — D15's invalidation unit. */
  readonly fingerprint: string;
  /** The requests the page made while the goal ran, as JSON: what rung B replays. */
  readonly requests: string;
  readonly okRuns: number;
  readonly lastOk: number | null;
  /** Null while this is the flow for its goal; the id of the row that replaced it; 0 when it was retired. */
  readonly supersededBy: number | null;
  /** The site module that carries this goal, once a worker wrote it. */
  readonly module: string | null;
  /** The URL the goal ended on (v31): where a routine's address is read from (`drive/routines.ts`); '' before v31. */
  readonly ended: string;
  /** Whether the goal's plan declared that reaching it pays; null for a row kept before that was recorded. */
  readonly pays: boolean | null;
  /** Work of the user's own alone ran it (`store-repo.ts keptHere`): not so of a row from before this was recorded. */
  readonly own: boolean;
};

/** What a caller keeps: everything the row records but what the store stamps. */
export type FlowInput = Pick<FlowRow, 'hands' | 'origin' | 'goalKey' | 'goal' | 'start' | 'steps' | 'fingerprint' | 'requests'> & { readonly ended?: string; readonly pays?: boolean; readonly own?: boolean };

export type FlowStore = {
  /** The flow for a goal on a site: the one row not superseded, or null. */
  readonly flowOf: (hands: string, origin: string, goalKey: string) => Result<FlowRow | null, Error>;
  /** A flow that ran to done, kept: the row before it for the same goal is superseded by this one and hands
   *  its module over, never whose it was; the new row counts the run that made it. */
  readonly keepFlow: (flow: FlowInput, at: number) => Result<number, Error>;
  /** One more run to done. */
  readonly flowRan: (id: number, at: number) => Result<void, Error>;
  /** A flow that stopped is retired: nothing replaces it, and the next run of its goal plans afresh. */
  readonly retireFlow: (id: number) => Result<void, Error>;
  readonly setFlowModule: (id: number, module: string) => Result<void, Error>;
  /** Every live flow of a site, oldest first: what its module carries. */
  readonly flowsOf: (hands: string, origin: string) => Result<readonly FlowRow[], Error>;
  /** The live flow of one goal on every site it ran to done, oldest first: what a workflow is learned from (T9). */
  readonly flowsOfGoal: (hands: string, goalKey: string) => Result<readonly FlowRow[], Error>;
  /** The sites with live flows, the most run first, `limit` at most: where the person's goals go (`browser/learn.ts`). */
  readonly flowSites: (hands: string, limit: number) => Result<readonly string[], Error>;
};

/** v23 (T8): the flows a site's goals ran as, kept across restarts. */
export const FLOWS_V23: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS flows (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, hands TEXT NOT NULL, origin TEXT NOT NULL, goal_key TEXT NOT NULL, goal TEXT NOT NULL, start TEXT NOT NULL, steps TEXT NOT NULL, fingerprint TEXT NOT NULL, requests TEXT NOT NULL DEFAULT '[]', ok_runs INTEGER NOT NULL DEFAULT 0, last_ok INTEGER, superseded_by INTEGER, module TEXT)",
  'CREATE INDEX IF NOT EXISTS flows_key ON flows (hands, origin, goal_key)',
];

/** v31 (2026-09-24): the URL a flow's goal ended on — a search's own address, where its words are its blanks. */
export const FLOWS_V31: readonly string[] = ["ALTER TABLE flows ADD COLUMN ended TEXT NOT NULL DEFAULT ''"];

/** v71: whether the goal's plan declared that it pays, with no default: a row from before says it does not know. */
export const FLOWS_V71: readonly string[] = ['ALTER TABLE flows ADD COLUMN pays INTEGER'];

/** v72: a flow planned before a goal could take a picture may be one that was asked for one and took none, so each
 *  is planned once more, as a row that does not know whether it pays is. */
export const FLOWS_V72: readonly string[] = ["UPDATE flows SET pays = NULL WHERE hands = 'browser'"];

/** v73: the same for a phone's flows, from before a phone goal could take one. */
export const FLOWS_V73: readonly string[] = ["UPDATE flows SET pays = NULL WHERE hands = 'device'"];

/** Whose work ran the flow, with no default: a row from before is nobody's own. */
export const FLOWS_OWN: readonly string[] = ['ALTER TABLE flows ADD COLUMN own INTEGER'];

/** A goal's key: its words, one case, one space between them, no punctuation at the end — "Add milk." and
 *  "add  milk" are one goal. The words themselves stay: what a site module's goal is called. The end's run is
 *  matched from its first mark only: tried from each, a goal of 20k stops cost the square of it (row 41). */
export const goalKey = (goal: string): string => goal.toLowerCase().replace(/\s+/gu, ' ').trim().replace(/(?<![.!?…])[.!?…]+$/u, '');

const RETIRED = 0;
/** The live flows one site keeps, at most: a site has tens of kinds of goal, not thousands. */
export const FLOWS_PER_SITE = 200;

const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

const flowRow = (row: Record<string, unknown>): FlowRow => ({
  id: Number(row['id']),
  at: Number(row['at']),
  hands: String(row['hands']),
  origin: String(row['origin']),
  goalKey: String(row['goal_key']),
  goal: String(row['goal']),
  start: String(row['start']),
  steps: String(row['steps']),
  fingerprint: String(row['fingerprint']),
  requests: String(row['requests']),
  okRuns: Number(row['ok_runs']),
  lastOk: num(row['last_ok']),
  supersededBy: num(row['superseded_by']),
  module: typeof row['module'] === 'string' ? row['module'] : null,
  ended: typeof row['ended'] === 'string' ? row['ended'] : '',
  pays: typeof row['pays'] === 'number' ? row['pays'] === 1 : null,
  own: row['own'] === 1,
});

export const flowStore = (db: Db): FlowStore => {
  const live = db.prepare('SELECT * FROM flows WHERE hands = ? AND origin = ? AND goal_key = ? AND superseded_by IS NULL ORDER BY id DESC LIMIT 1');
  const liveAll = db.prepare('SELECT * FROM flows WHERE hands = ? AND origin = ? AND superseded_by IS NULL ORDER BY id ASC');
  const liveGoal = db.prepare('SELECT * FROM flows WHERE hands = ? AND goal_key = ? AND superseded_by IS NULL ORDER BY id ASC');
  const insert = db.prepare('INSERT INTO flows (at, hands, origin, goal_key, goal, start, steps, fingerprint, requests, ok_runs, last_ok, module, ended, pays, own) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)');
  const supersede = db.prepare('UPDATE flows SET superseded_by = ? WHERE hands = ? AND origin = ? AND goal_key = ? AND superseded_by IS NULL AND id <> ?');
  const ran = db.prepare('UPDATE flows SET ok_runs = ok_runs + 1, last_ok = ? WHERE id = ?');
  const retire = db.prepare('UPDATE flows SET superseded_by = ? WHERE id = ?');
  const setModule = db.prepare('UPDATE flows SET module = ? WHERE id = ?');
  const sites = db.prepare('SELECT origin FROM flows WHERE hands = ? AND superseded_by IS NULL GROUP BY origin ORDER BY SUM(ok_runs) DESC LIMIT ?');
  // A site keeps `FLOWS_PER_SITE` live flows (2026-09-24, "it wont hurt the user on long run"): past it, the ones
  // run to done least lately are retired, as a flow that stopped is — the next run of their goal plans afresh.
  const trim = db.prepare('UPDATE flows SET superseded_by = 0 WHERE id IN (SELECT id FROM flows WHERE hands = ? AND origin = ? AND superseded_by IS NULL ORDER BY COALESCE(last_ok, at) DESC, id DESC LIMIT -1 OFFSET ?)');
  return {
    flowOf: (hands, origin, key) =>
      attempt(() => {
        const row = live.get(hands, origin, key);
        return row === undefined ? null : flowRow(row);
      }),
    keepFlow: (f, at) =>
      attempt(() =>
        transact(db, () => {
          const before = live.get(f.hands, f.origin, f.goalKey);
          const module = before === undefined ? null : flowRow(before).module;
          const id = Number(insert.run(at, f.hands, f.origin, f.goalKey, f.goal, f.start, f.steps, f.fingerprint, f.requests, at, module, f.ended ?? '', f.pays === undefined ? null : Number(f.pays), f.own === true ? 1 : null).lastInsertRowid);
          supersede.run(id, f.hands, f.origin, f.goalKey, id);
          trim.run(f.hands, f.origin, FLOWS_PER_SITE);
          return id;
        }),
      ),
    flowRan: (id, at) =>
      attempt(() => {
        ran.run(at, id);
      }),
    retireFlow: (id) =>
      attempt(() => {
        retire.run(RETIRED, id);
      }),
    setFlowModule: (id, module) =>
      attempt(() => {
        setModule.run(module, id);
      }),
    flowsOf: (hands, origin) => attempt(() => liveAll.all(hands, origin).map(flowRow)),
    flowsOfGoal: (hands, key) => attempt(() => liveGoal.all(hands, key).map(flowRow)),
    flowSites: (hands, limit) => attempt(() => sites.all(hands, limit).map((row) => String(row['origin']))),
  };
};
