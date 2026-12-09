// Parent identity is stored on the work row and compared with its creation stamp, never inferred from filed ids.
import { randomUUID } from 'node:crypto';
import { attempt, type Result } from '../core/result.js';
import { transact, type Db } from './db.js';
import type { RequestIdentity } from './invocation-usage.js';
type WorkIdentity = { readonly kind: 'task' | 'goal'; readonly id: string; readonly at: number };
export const GOALS_BY_REQUEST = 'CREATE INDEX IF NOT EXISTS goals_request ON goals (request_repo, request_ref, request_at, at)';
export type WorkRequestStore = {
  readonly workRequest: (work: WorkIdentity) => Result<RequestIdentity | null, Error>;
  readonly ensureWorkRequest: (work: WorkIdentity, input: { readonly repo: string; readonly input: string }) => Result<RequestIdentity, Error>;
  readonly bindWorkRequest: (work: WorkIdentity, parent: RequestIdentity) => Result<void, Error>;
  /** The ids of every task bound to this request: what a heal's allowance is shared with (`harness/heal-charge.ts`). */
  readonly requestTasks: (parent: RequestIdentity) => Result<readonly string[], Error>;
};
const parentOf = (row: Record<string, unknown>): RequestIdentity => {
  if (typeof row['request_repo'] !== 'string' || typeof row['request_ref'] !== 'string' || typeof row['request_at'] !== 'number') throw new Error('work request parent is unreadable');
  const origin = row['request_origin'];
  if (origin !== 'legacy-work' && origin !== 'front') throw new Error('work parent provenance is unreadable');
  return { repo: row['request_repo'], ref: row['request_ref'], at: row['request_at'], origin };
};
export const workRequestStore = (db: Db): WorkRequestStore => {
  const tables = { task: 'tasks', goal: 'goals' } as const;
  const readers = { task: db.prepare('SELECT at, request_repo, request_ref, request_at, request_origin FROM tasks WHERE id = ?'), goal: db.prepare('SELECT at, request_repo, request_ref, request_at, request_origin FROM goals WHERE id = ?') };
  const writers = { task: db.prepare('UPDATE tasks SET request_repo = ?, request_ref = ?, request_at = ?, request_origin = ? WHERE id = ? AND at = ? AND request_ref IS NULL'), goal: db.prepare('UPDATE goals SET request_repo = ?, request_ref = ?, request_at = ?, request_origin = ? WHERE id = ? AND at = ? AND request_ref IS NULL') };
  const legacy = db.prepare('INSERT INTO requests (repo, ref, input, at, answer) VALUES (?, ?, ?, ?, NULL)');
  const request = db.prepare('SELECT at FROM requests WHERE repo = ? AND ref = ?');
  const under = db.prepare('SELECT id FROM tasks WHERE request_repo = ? AND request_ref = ? AND request_at = ? ORDER BY at');
  const read = (work: WorkIdentity): RequestIdentity | null => {
    const row = readers[work.kind].get(work.id);
    if (row?.['at'] !== work.at) throw new Error(`${tables[work.kind]} accounting identity is missing or replaced`);
    if (row['request_ref'] === null && row['request_repo'] === null && row['request_at'] === null) return null;
    return parentOf(row);
  };
  return {
    ensureWorkRequest: (work, input) => attempt(() => transact(db, () => {
      const held = read(work);
      if (held !== null) {
        if (request.get(held.repo, held.ref)?.['at'] !== held.at) throw new Error('work parent request disappeared');
        return held;
      }
      const parent: RequestIdentity = { repo: input.repo, ref: `legacy-work:${randomUUID()}`, at: Date.now(), origin: 'legacy-work' };
      legacy.run(parent.repo, parent.ref, input.input, parent.at);
      if (Number(writers[work.kind].run(parent.repo, parent.ref, parent.at, parent.origin ?? 'legacy-work', work.id, work.at).changes) !== 1) throw new Error('legacy work parent could not be saved');
      return parent;
    })),
    workRequest: (work) => attempt(() => read(work)),
    requestTasks: (parent) => attempt(() => under.all(parent.repo, parent.ref, parent.at).map((row) => String(row['id']))),
    bindWorkRequest: (work, parent) => attempt(() => { transact(db, () => {
      if (request.get(parent.repo, parent.ref)?.['at'] !== parent.at) throw new Error('work parent request is missing or replaced');
      const held = read(work);
      if (held !== null) {
        if (held.repo !== parent.repo || held.ref !== parent.ref || held.at !== parent.at) throw new Error('work request parent cannot be changed');
        return;
      }
      if (Number(writers[work.kind].run(parent.repo, parent.ref, parent.at, parent.origin ?? 'front', work.id, work.at).changes) !== 1) throw new Error('work request parent could not be saved');
    }); }),
  };
};
