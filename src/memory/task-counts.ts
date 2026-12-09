// Counts change with their task, not when a repository summary happens to ask for them.
import type { Db } from './db.js';
import type { TaskRow } from './store-tasks.js';

/** `repo` is '' for a task that names none. `until` is the newest touch still in this group. */
export type TaskCount = { readonly repo: string; readonly state: string; readonly review: boolean; readonly n: number; readonly until: number };
type Group = Pick<TaskCount, 'repo' | 'state' | 'review'>;
type Counted = TaskCount & { readonly first: number };
type CountRow = Pick<TaskRow, 'repo' | 'state' | 'reviewOf'>;
const groupOf = (row: CountRow): Group => ({ repo: row.repo ?? '', state: row.state, review: row.reviewOf !== null });
const textOrder = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const order = (a: Counted, b: Counted): number =>
  a.first - b.first || textOrder(a.repo, b.repo) || textOrder(a.state, b.state) || Number(a.review) - Number(b.review);

/** The kept-key indexes answer each changed group's two boundaries with one row each, even when the task
 *  being moved was its earliest or latest member. A count request reads only the resulting groups. */
export const taskCounts = (db: Db): {
  readonly change: (before: CountRow | undefined, after: CountRow | undefined) => void;
  readonly read: (repo?: string) => readonly TaskCount[];
} => {
  const firstIn = db.prepare('SELECT at FROM task_keys WHERE scope = ? AND state = ? AND review = ? ORDER BY at, rid LIMIT 1');
  const lastIn = db.prepare('SELECT touched FROM task_keys WHERE scope = ? AND state = ? AND review = ? ORDER BY touched DESC LIMIT 1');
  const groups = new Map<string, Counted>();
  const byRepo = new Map<string, Map<string, Counted>>();
  const adjust = (group: Group, delta: number): void => {
    const key = JSON.stringify(group);
    const n = (groups.get(key)?.n ?? 0) + delta;
    const inRepo = byRepo.get(group.repo) ?? new Map<string, Counted>();
    if (n === 0) {
      groups.delete(key);
      inRepo.delete(key);
      if (inRepo.size === 0) byRepo.delete(group.repo);
      return;
    }
    const params = [group.repo, group.state, Number(group.review)];
    const first = firstIn.get(...params);
    const last = lastIn.get(...params);
    if (first === undefined || last === undefined) throw new Error(`no kept tasks for ${key}`);
    const counted = { ...group, n, first: Number(first['at']), until: Number(last['touched']) };
    groups.set(key, counted);
    inRepo.set(key, counted);
    byRepo.set(group.repo, inRepo);
  };
  return {
    change: (before, after) => {
      if (after === undefined) {
        if (before !== undefined) adjust(groupOf(before), -1);
        return;
      }
      const next = groupOf(after);
      if (before === undefined) adjust(next, 1);
      else {
        const previous = groupOf(before);
        if (JSON.stringify(previous) === JSON.stringify(next)) adjust(next, 0);
        else { adjust(previous, -1); adjust(next, 1); }
      }
    },
    read: (repo) => [...(repo === undefined ? groups.values() : byRepo.get(repo)?.values() ?? [])]
      .sort(order)
      .map((r) => ({ repo: r.repo, state: r.state, review: r.review, n: r.n, until: r.until })),
  };
};
