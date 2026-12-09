// Recordings on disk (T7, D13 "tests you never write"): the user's own browsing of their app, kept as the events
// the recorder emitted — compressed, since a document's snapshot and its mutations fold ten to one — under the
// app they are of: the origin, with the port struck off a loopback one (a run task's port is the kernel's and
// never the same twice, `workers/env.ts freePort`), and the repo whose app it is. The last twenty per app are
// kept and the oldest dropped; two recordings that test the same thing — the same steps, the same lines after
// each, by the hash `browser/session-read.ts` makes — are one row, the newer. The events are the recorder's
// shape and the daemon reads them (`browser/rrweb.ts`); this file knows columns.
import { gunzipSync, gzipSync } from 'node:zlib';
import { attempt, type Result } from '../core/result.js';
import { transact, type Db } from './db.js';

/** How many recordings of one app are kept: a suite, not an archive. */
export const SESSIONS_PER_APP = 20;

export type SessionRow = {
  readonly id: number;
  readonly at: number;
  readonly origin: string;
  readonly repo: string;
  readonly hash: string;
  /** Where the recording began. */
  readonly href: string;
  readonly steps: number;
  /** The compressed events' size: what the cockpit line adds up. */
  readonly bytes: number;
};

export type SessionInput = Pick<SessionRow, 'origin' | 'repo' | 'hash' | 'href' | 'steps'> & { readonly events: string };

export type SessionStore = {
  /** A recording kept: a row with the same hash goes, the app's oldest past `SESSIONS_PER_APP` go, and the new
   *  row's id comes back. */
  readonly keepSession: (s: SessionInput, at: number) => Result<number, Error>;
  /** An app's recordings, newest first, without their events. */
  readonly sessionsOf: (origin: string, repo: string) => Result<readonly SessionRow[], Error>;
  /** One recording's events, as JSON text — or null for an id nobody has. */
  readonly sessionEvents: (id: number) => Result<string | null, Error>;
  readonly dropSession: (id: number) => Result<void, Error>;
};

/** v24 (T7): the recordings of an app's use, kept across restarts. */
export const SESSIONS_V24: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, origin TEXT NOT NULL, repo TEXT NOT NULL, hash TEXT NOT NULL, href TEXT NOT NULL, steps INTEGER NOT NULL, bytes INTEGER NOT NULL, events BLOB NOT NULL)',
  'CREATE INDEX IF NOT EXISTS sessions_app ON sessions (origin, repo, at)',
];

const sessionRow = (row: Record<string, unknown>): SessionRow => ({ id: Number(row['id']), at: Number(row['at']), origin: String(row['origin']), repo: String(row['repo']), hash: String(row['hash']), href: String(row['href']), steps: Number(row['steps']), bytes: Number(row['bytes']) });

export const sessionStore = (db: Db): SessionStore => {
  const insert = db.prepare('INSERT INTO sessions (at, origin, repo, hash, href, steps, bytes, events) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const same = db.prepare('DELETE FROM sessions WHERE origin = ? AND repo = ? AND hash = ?');
  const trim = db.prepare('DELETE FROM sessions WHERE origin = ? AND repo = ? AND id NOT IN (SELECT id FROM sessions WHERE origin = ? AND repo = ? ORDER BY at DESC, id DESC LIMIT ?)');
  const list = db.prepare('SELECT id, at, origin, repo, hash, href, steps, bytes FROM sessions WHERE origin = ? AND repo = ? ORDER BY at DESC, id DESC');
  const events = db.prepare('SELECT events FROM sessions WHERE id = ?');
  const drop = db.prepare('DELETE FROM sessions WHERE id = ?');
  return {
    keepSession: (s, at) =>
      attempt(() =>
        transact(db, () => {
          const packed = gzipSync(Buffer.from(s.events, 'utf8'));
          same.run(s.origin, s.repo, s.hash);
          const id = Number(insert.run(at, s.origin, s.repo, s.hash, s.href, s.steps, packed.byteLength, packed).lastInsertRowid);
          trim.run(s.origin, s.repo, s.origin, s.repo, SESSIONS_PER_APP);
          return id;
        }),
      ),
    sessionsOf: (origin, repo) => attempt(() => list.all(origin, repo).map(sessionRow)),
    sessionEvents: (id) =>
      attempt(() => {
        const row = events.get(id);
        const blob: unknown = row?.['events'];
        return blob instanceof Uint8Array ? gunzipSync(blob).toString('utf8') : null;
      }),
    dropSession: (id) =>
      attempt(() => {
        drop.run(id);
      }),
  };
};
