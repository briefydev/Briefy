// **Your "any site for this task", kept for as long as the task may use it**: a grant row names the task, so the answer
// is there after a restart, listed and revoked with the rest. It ends with the task, at its first read of a secret, or
// when you revoke it. What the task has read is known to this process alone, so the row goes the moment such a read may
// have happened, and is written again only once it turns out to have been none.
import { ANY_SITE_GRANT, NO_DATE, type GrantStore } from './grants.js';

export type AnySite = {
  /** You said it on a card of this task's, raised by `workerId`. */
  readonly say: (taskId: string, workerId: string) => void;
  /** Whether it stands for this task now. */
  readonly stands: (taskId: string) => boolean;
  /** The same for a site let through on it, counted on its row as a use. */
  readonly use: (taskId: string) => boolean;
  readonly end: (taskId: string) => void;
  /** The task may have read a secret, and is not yet known to have: nothing is left for a restart to find. */
  readonly hold: (taskId: string) => void;
  /** It had not: the answer is kept again. */
  readonly unhold: (taskId: string) => void;
  /** The tasks it was said to and has not ended for. */
  readonly tasks: () => readonly string[];
  readonly stop: () => void;
};

/** How long after a row could not be revoked before another try. */
const RETRY_MS = 60_000;

/** `lives`: whether a task is known to be unfinished — an answer kept for any other is ended, never taken up again. */
export const anySiteAnswers = (o: { readonly store: Pick<GrantStore, 'grant' | 'grants' | 'matchGrant' | 'revokeGrant'>; readonly repo: string; readonly lives: (taskId: string) => boolean }): AnySite => {
  const { store, repo } = o;
  /** Each task's answer: on its row; in this process alone, its row not written; or held back from its row. */
  const said = new Map<string, 'kept' | 'unkept' | 'held'>();
  /** The tasks whose row is still to be revoked: a store that refuses the write is asked again. */
  const owed = new Set<string>();
  let again: ReturnType<typeof setTimeout> | undefined;
  const rows = () => {
    const all = store.grants(repo);
    return all.ok ? all.value.filter((g) => g.repo === repo && g.tool === ANY_SITE_GRANT && g.revokedAt === null) : null;
  };
  const settle = (): void => {
    if (owed.size === 0) return;
    const open = rows();
    const left = open?.filter((g) => owed.has(g.target.slice(1)) && !store.revokeGrant(g.id, Date.now()).ok).map((g) => g.target.slice(1));
    if (left !== undefined) for (const taskId of [...owed]) if (!left.includes(taskId)) owed.delete(taskId);
    clearTimeout(again);
    if (owed.size === 0) return;
    again = setTimeout(settle, RETRY_MS);
    again.unref();
  };
  const revoke = (taskId: string): void => { owed.add(taskId); settle(); };
  const keep = (taskId: string, source: string): void => {
    owed.delete(taskId);
    said.set(taskId, store.grant({ repo, tool: ANY_SITE_GRANT, target: `#${taskId}`, createdAt: Date.now(), expiresAt: NO_DATE, source }).ok ? 'kept' : 'unkept');
  };
  const stands = (taskId: string): boolean => {
    const how = said.get(taskId);
    return how === 'kept' ? (rows()?.some((g) => g.target === `#${taskId}`) ?? true) : how !== undefined;
  };
  for (const taskId of (rows() ?? []).map((g) => g.target.slice(1))) {
    if (o.lives(taskId)) said.set(taskId, 'kept');
    else owed.add(taskId);
  }
  settle();
  return {
    say: (taskId, workerId) => { keep(taskId, `egress:${workerId}`); },
    stands,
    use: (taskId) => {
      if (said.get(taskId) !== 'kept') return said.has(taskId);
      const row = store.matchGrant({ repo, tool: ANY_SITE_GRANT, target: `#${taskId}`, now: Date.now() });
      return row.ok ? row.value !== null : stands(taskId);
    },
    end: (taskId) => { said.delete(taskId); revoke(taskId); },
    hold: (taskId) => {
      if (stands(taskId)) said.set(taskId, 'held');
      else said.delete(taskId);
      revoke(taskId);
    },
    unhold: (taskId) => { if (said.get(taskId) === 'held') keep(taskId, 'egress'); },
    tasks: () => [...said.keys()],
    stop: () => { clearTimeout(again); },
  };
};
