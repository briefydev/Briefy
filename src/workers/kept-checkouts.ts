// The checkouts a task's next worker takes up. A finished worker's lease holds its session, its tools and its last
// output, so the pool lets it go once its close is confirmed and keeps only what is here.
import { access } from 'node:fs/promises';
import { tryCatch } from '../core/result.js';
import type { Leased } from './pool.js';
import type { Worktree } from './worktree.js';

type Ended = Pick<Leased, 'taskId' | 'worktree'> & { readonly worker: Pick<Leased['worker'], 'id'> };

export type KeptCheckouts = {
  /** Handed over by an earlier daemon, by task: each comes after this pool's own. */
  readonly inherited: Map<string, Worktree>;
  /** Called as a close starts, so that the order is the one the workers ended in, however long each close takes. */
  readonly add: (l: Ended) => void;
  readonly drop: (l: Ended) => void;
  /** The checkout's branch as `l` names it now, where it is still here. */
  readonly renamed: (l: Ended) => void;
  /** The earlier daemon's checkout of a task no worker of this pool has ended on. */
  readonly earlier: (taskId: string) => Worktree | undefined;
  /** Every checkout of the task, first choice first. They are the claim's from here on: a close that ends later adds none back. */
  readonly take: (taskId: string) => readonly Worktree[];
  /** The checkouts of this pool's workers, without those of `closing`. */
  readonly without: (closing: Iterable<Ended>) => readonly Worktree[];
  /** Forgets each checkout whose folder is gone: moved to a warm slot, given back or dropped. */
  readonly prune: () => Promise<void>;
};

export const keptCheckouts = (): KeptCheckouts => {
  const own = new Map<string, Pick<Ended, 'taskId' | 'worktree'>>(), inherited = new Map<string, Worktree>();
  const add = ({ worker, taskId, worktree }: Ended): void => { if (taskId !== null) own.set(worker.id, { taskId, worktree }); };
  const of = (taskId: string): [string, Worktree][] => [...own].flatMap(([id, kept]) => (kept.taskId === taskId ? [[id, kept.worktree]] : []));
  return {
    inherited, add,
    drop: (l) => void own.delete(l.worker.id),
    renamed: (l) => { if (own.has(l.worker.id)) add(l); },
    earlier: (taskId) => (of(taskId).length > 0 ? undefined : inherited.get(taskId)),
    take: (taskId) => {
      const mine = of(taskId), left = inherited.get(taskId);
      for (const [id] of mine) own.delete(id);
      inherited.delete(taskId);
      return [...mine.map(([, worktree]) => worktree), ...(left === undefined ? [] : [left])];
    },
    without: (closing) => {
      const ids = new Set([...closing].map((l) => l.worker.id));
      return [...own].flatMap(([id, kept]) => (ids.has(id) ? [] : [kept.worktree]));
    },
    prune: async () => {
      await Promise.all([...own].map(async ([id, kept]) => {
        const there = await tryCatch(() => access(kept.worktree.path));
        if (!there.ok && own.get(id) === kept) own.delete(id);
      }));
    },
  };
};
