// **A standing notice is said once** — once for as long as what it is about stands as it does, whichever daemon reads
// it. A watch reads the same pull request, issue or tracker at every look; what it said was remembered in the daemon's
// memory alone, so each restart said every standing notice again. Kept here by what the notice is about and the state
// that thing stood in: a new state forgets what was said of the old one, and the notice may be said of it again.
//
// Made beside the schema, as `store-later.ts` is, not by a version step: an older Briefy still opens this store.
import type { EventBus } from '../core/events.js';
import { attempt, type Result } from '../core/result.js';
import { transact, type Db } from './db.js';

export type NoticeStore = {
  /** True the first time `detail` is said of `about` while it stands as `state`. A store that cannot keep it says true:
   *  a notice said twice is better than one lost. */
  readonly firstSaid: (about: string, state: string, detail: string) => boolean;
  /** Nothing stands of `about` now: what was said of it is forgotten, and is news again if it comes back. */
  readonly unsay: (about: string) => Result<void, Error>;
};

const SCHEMA = 'CREATE TABLE IF NOT EXISTS notices (about TEXT NOT NULL, detail TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (about, detail))';

export const noticeStore = (db: Db, o: { readonly writes: boolean }): NoticeStore => {
  if (o.writes) db.exec(SCHEMA);
  // Prepared on first use: a store opened read-only before any daemon made the table has nothing to prepare against.
  let made: { readonly moved: ReturnType<Db['prepare']>; readonly keep: ReturnType<Db['prepare']>; readonly drop: ReturnType<Db['prepare']> } | null = null;
  const st = (): NonNullable<typeof made> => {
    made ??= {
      moved: db.prepare('DELETE FROM notices WHERE about = ? AND state <> ?'),
      keep: db.prepare('INSERT OR IGNORE INTO notices (about, detail, state, at) VALUES (?, ?, ?, ?)'),
      drop: db.prepare('DELETE FROM notices WHERE about = ?'),
    };
    return made;
  };
  return {
    firstSaid: (about, state, detail) => {
      const first = attempt(() => transact(db, () => {
        st().moved.run(about, state);
        return Number(st().keep.run(about, detail, state, Date.now()).changes) > 0;
      }));
      return !first.ok || first.value;
    },
    unsay: (about) => attempt(() => { st().drop.run(about); }),
  };
};

/** A notice about no one task, said once while what it is about stands as it does: what a watch on a timer says. */
export const noteOnce = (d: { readonly store: Pick<NoticeStore, 'firstSaid'>; readonly bus: Pick<EventBus, 'emit'> }, about: string, state: string, detail: string): void => {
  if (d.store.firstSaid(about, state, detail)) d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail });
};
