// What the eye found, kept (T6, D4 "the look rare · early · once"): an element a page gives no name and no code
// name costs one model look, ever, per site — the name it came back with is kept under the site and the
// element's print (where it stands in the document, what role and kind it is), and every later visit reads it
// with no look and no token. A print that moved is a new row and one more look; the old row stays until its
// site is forgotten, which is what makes "once" true across a daemon restart. The rows are the eye's
// (`browser/eye.ts` writes and reads them); this file knows columns.
import { attempt, type Result } from '../core/result.js';
import type { Db } from './db.js';

type LookRow = {
  readonly id: number;
  readonly at: number;
  readonly origin: string;
  /** Where the element stands and what it is: `path|role|kind`, as `browser/eye.ts` prints it. */
  readonly print: string;
  readonly name: string;
  /** Where the look pointed, in the crop's own 0–1000 — the phone's eye needs a point where there is no box. */
  readonly x: number;
  readonly y: number;
  /** `cloud` or `local`: which eye answered. */
  readonly source: string;
};

type LookInput = Pick<LookRow, 'origin' | 'print' | 'name' | 'x' | 'y' | 'source'>;

export type LookStore = {
  /** What the eye already knows of this site's elements, newest per print. */
  readonly looksOf: (origin: string) => Result<readonly LookRow[], Error>;
  /** A look kept: the same print on the same site is replaced, so a site has one row per element. */
  readonly keepLook: (look: LookInput, at: number) => Result<void, Error>;
};

/** v25 (T6): what the eye found, per site and element print. */
export const LOOKS_V25: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS looks (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, origin TEXT NOT NULL, print TEXT NOT NULL, name TEXT NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, source TEXT NOT NULL)',
  'CREATE UNIQUE INDEX IF NOT EXISTS looks_key ON looks (origin, print)',
];

const lookRow = (row: Record<string, unknown>): LookRow => ({ id: Number(row['id']), at: Number(row['at']), origin: String(row['origin']), print: String(row['print']), name: String(row['name']), x: Number(row['x']), y: Number(row['y']), source: String(row['source']) });

export const lookStore = (db: Db): LookStore => {
  const list = db.prepare('SELECT * FROM looks WHERE origin = ? ORDER BY id ASC');
  const put = db.prepare('INSERT INTO looks (at, origin, print, name, x, y, source) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (origin, print) DO UPDATE SET at = excluded.at, name = excluded.name, x = excluded.x, y = excluded.y, source = excluded.source');
  return {
    looksOf: (origin) => attempt(() => list.all(origin).map(lookRow)),
    keepLook: (l, at) =>
      attempt(() => {
        put.run(at, l.origin, l.print, l.name, l.x, l.y, l.source);
      }),
  };
};
