// **Which tracker issue a task was filed for** (the issue intake, `harness/issues.ts` and `harness/linear.ts`). Whether an
// issue is taken is this table's answer: a comment on the tracker can be edited or deleted by anyone who can write
// there, and an issue read as free again is paid work filed twice. The primary key holds one task to an issue, so two
// writers of one store never both take it, and the task's pull request closes the issue from the same row.
//
// Made beside the schema, as `store-later.ts` is, not by a version step: an older Briefy still opens this store.
import type { Db } from './db.js';
import { attempt, type Result } from '../core/result.js';

/** An issue as its tracker names it: the tracker's own lasting id for it, and the line a pull request closes it with. */
export type IssueRef = { readonly tracker: string; readonly id: string; readonly closes: string };

export type IssueStore = {
  /** Keeps the issue this task was filed for. An issue another task already holds stays that task's, and is refused. */
  readonly fileIssue: (taskId: string, issue: IssueRef) => Result<void, Error>;
  /** The task filed for this issue, or null where none was. */
  readonly issueTask: (issue: Pick<IssueRef, 'tracker' | 'id'>) => Result<string | null, Error>;
  /** The issue this task was filed for, or null for a task no intake filed. */
  readonly taskIssue: (taskId: string) => Result<IssueRef | null, Error>;
};

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS task_issues (tracker TEXT NOT NULL, issue TEXT NOT NULL, task_id TEXT NOT NULL, closes TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (tracker, issue))',
  'CREATE INDEX IF NOT EXISTS task_issues_task ON task_issues (task_id)',
];

export const issueStore = (db: Db, o: { readonly writes: boolean }): IssueStore => {
  if (o.writes) db.exec(SCHEMA.join(';'));
  // Prepared on first use: a store opened read-only before any daemon made the table has nothing to prepare against.
  let made: { readonly keep: ReturnType<Db['prepare']>; readonly holder: ReturnType<Db['prepare']>; readonly of: ReturnType<Db['prepare']> } | null = null;
  const st = (): NonNullable<typeof made> => {
    made ??= {
      keep: db.prepare('INSERT OR IGNORE INTO task_issues (tracker, issue, task_id, closes, at) VALUES (?, ?, ?, ?, ?)'),
      holder: db.prepare('SELECT task_id FROM task_issues WHERE tracker = ? AND issue = ?'),
      of: db.prepare('SELECT tracker, issue, closes FROM task_issues WHERE task_id = ?'),
    };
    return made;
  };
  const holderOf = (issue: Pick<IssueRef, 'tracker' | 'id'>): string | null => {
    const row = st().holder.get(issue.tracker, issue.id);
    return row === undefined ? null : String(row['task_id']);
  };
  return {
    fileIssue: (taskId, issue) => attempt(() => {
      st().keep.run(issue.tracker, issue.id, taskId, issue.closes, Date.now());
      const holder = holderOf(issue);
      if (holder !== taskId) throw new Error(`that issue is already task #${holder ?? ''}'s`);
    }),
    issueTask: (issue) => attempt(() => holderOf(issue)),
    taskIssue: (taskId) => attempt(() => {
      const row = st().of.get(taskId);
      return row === undefined ? null : { tracker: String(row['tracker']), id: String(row['issue']), closes: String(row['closes']) };
    }),
  };
};
