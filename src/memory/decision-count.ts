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
  /** Every `supervisor.decided` of `repo`, read as `recent` reads it, on the stamp and type index. */
  readonly decidedCount: (repo?: string) => Result<DecidedCount, Error>;
  /** The parks of `repo` whose `until` is after `now`, oldest first: those still waiting on their lift, by the
   *  deadline each was written with and no setting read now. */
  readonly parksWaiting: (repo: string | undefined, now: number) => Result<readonly Stamped[], Error>;
};

const scopeOf = (repo: string | undefined): Scope => (repo === undefined ? 'all' : repo === '' ? 'unstamped' : 'repo');
const byScope = <T>(made: (scope: Scope) => T): Readonly<Record<Scope, T>> => ({ all: made('all'), repo: made('repo'), unstamped: made('unstamped') });
const repoArg = (repo: string | undefined): readonly string[] => (scopeOf(repo) === 'repo' ? [repo ?? ''] : []);

export const decisionCountStore = (db: Db): DecisionCountStore => {
  const counts = byScope((scope) => db.prepare(`SELECT COALESCE(SUM(json_extract(body, '$.outcome') = 'parked'), 0) AS parked, COUNT(*) AS n FROM events WHERE type = 'supervisor.decided' AND ${SCOPES[scope]}`));
  const waiting = byScope((scope) => db.prepare(`SELECT body FROM events WHERE type = 'supervisor.decided' AND ${SCOPES[scope]} AND json_extract(body, '$.outcome') = 'parked' AND json_extract(body, '$.until') > ? ORDER BY seq`));
  return {
    decidedCount: (repo) => attempt(() => {
      const row = counts[scopeOf(repo)].get(...repoArg(repo));
      const parked = Number(row?.['parked'] ?? 0);
      return { parked, other: Number(row?.['n'] ?? 0) - parked };
    }),
    parksWaiting: (repo, now) => attempt(() => parseRows(waiting[scopeOf(repo)].all(...repoArg(repo), now))),
  };
};
