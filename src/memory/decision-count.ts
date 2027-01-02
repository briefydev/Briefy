// How many times the supervisor decided with nobody asked, counted and never read: one is written for every act
// full-auto allows, so a project's whole log of them is only ever a number. The parks still waiting on their lift are
// the one part read, picked by their own deadline.
import type { Stamped } from '../core/events.js';
import { attempt, type Result } from '../core/result.js';
import type { Db } from './db.js';
import { parseRows, SCOPES, type Scope } from './store-events.js';

/** `supervisor.decided` of one reading of `repo`, parked or not. */
type DecidedCount = { readonly parked: number; readonly other: number };

export type DecisionCountStore = {
  /** Every `supervisor.decided` of `repo`, read as `recent` reads it, on the stamp and type index. With `mine`, only those
   *  of the tasks it says yes to, asked once for each task that has any. */
  readonly decidedCount: (repo?: string, mine?: (taskId: string) => boolean) => Result<DecidedCount, Error>;
  /** The parks of `repo` whose `until` is after `now`, oldest first: those still waiting on their lift, by the
   *  deadline each was written with and no setting read now. */
  readonly parksWaiting: (repo: string | undefined, now: number) => Result<readonly Stamped[], Error>;
};

const scopeOf = (repo: string | undefined): Scope => (repo === undefined ? 'all' : repo === '' ? 'unstamped' : 'repo');
const byScope = <T>(made: (scope: Scope) => T): Readonly<Record<Scope, T>> => ({ all: made('all'), repo: made('repo'), unstamped: made('unstamped') });
const repoArg = (repo: string | undefined): readonly string[] => (scopeOf(repo) === 'repo' ? [repo ?? ''] : []);

export const decisionCountStore = (db: Db): DecisionCountStore => {
  const counts = byScope((scope) => db.prepare(`SELECT COALESCE(SUM(json_extract(body, '$.outcome') = 'parked'), 0) AS parked, COUNT(*) AS n FROM events WHERE type = 'supervisor.decided' AND ${SCOPES[scope]}`));
  const perTask = byScope((scope) => db.prepare(`SELECT task_id, COALESCE(SUM(json_extract(body, '$.outcome') = 'parked'), 0) AS parked, COUNT(*) AS n FROM events WHERE type = 'supervisor.decided' AND ${SCOPES[scope]} GROUP BY task_id`));
  const waiting = byScope((scope) => db.prepare(`SELECT body FROM events WHERE type = 'supervisor.decided' AND ${SCOPES[scope]} AND json_extract(body, '$.outcome') = 'parked' AND json_extract(body, '$.until') > ? ORDER BY seq`));
  return {
    decidedCount: (repo, mine) => attempt(() => {
      const rows = mine === undefined ? [counts[scopeOf(repo)].get(...repoArg(repo))] : perTask[scopeOf(repo)].all(...repoArg(repo)).filter((r) => mine(String(r['task_id'])));
      const [parked, n] = rows.reduce<readonly [number, number]>(([p, all], r) => [p + Number(r?.['parked'] ?? 0), all + Number(r?.['n'] ?? 0)], [0, 0]);
      return { parked, other: n - parked };
    }),
    parksWaiting: (repo, now) => attempt(() => parseRows(waiting[scopeOf(repo)].all(...repoArg(repo), now))),
  };
};
