// **Your "any site for this task", kept for as long as the task may use it**: a grant row names the task, so the answer
// is there after a restart, listed and revoked with the rest. It ends once the task's work lands or is given up, not when
// it is merely done, at the task's first read of a secret, or when you revoke it. A row found at a start is taken up only where the task's own log shows none of those since. A room's
// is kept in this process alone: what its CLI reads is not in that log.
import type { Taint } from '../tools/taint.js';
import { ANY_SITE_GRANT, NO_DATE, type Grant } from './grants.js';
import type { Store } from './store.js';
import { closedSince, isClosed } from './task-end.js';

type AnySite = {
  /** You said it on a card of this task's, raised by `workerId`. */
  readonly say: (taskId: string, workerId: string) => void;
  /** Whether it stands for this task now: no, where the store cannot say. */
  readonly stands: (taskId: string) => boolean;
  /** A site was first let through on it. */
  readonly used: (taskId: string) => void;
  readonly end: (taskId: string) => void;
  /** Whether the task is known to have read no secret: the answer is neither offered nor good for any other. */
  readonly clear: (taskId: string) => boolean;
  /** The wait until what the task read before this process is known, or nothing where it is. */
  readonly recall: (taskId: string) => Promise<void> | undefined;
  /** The tasks it was said to and has not ended for. */
  readonly tasks: () => readonly string[];
  readonly stop: () => void;
};

/** How long after a row could not be revoked before another try. */
const RETRY_MS = 60_000;
const targetOf = (taskId: string): string => `#${taskId}`;

export const anySiteAnswers = (o: { readonly store: Pick<Store, 'grant' | 'grants' | 'matchGrant' | 'revokeGrant' | 'task' | 'events' | 'onRow'>; readonly repo: string; readonly taint?: Pick<Taint, 'recall' | 'state' | 'watch'> | undefined }): AnySite => {
  const { store, repo, taint } = o;
  /** Each task's answer: its row (null: none, in this process alone), and whether it is held back while a read is in question. */
  const said = new Map<string, { readonly row: number | null; readonly held: boolean }>();
  /** Rows still to be revoked, a store that refuses the write asked again; and those this process did revoke. */
  const owed = new Set<number>(), revoked = new Set<number>();
  let again: ReturnType<typeof setTimeout> | undefined;
  const settle = (): void => {
    clearTimeout(again);
    for (const row of [...owed]) {
      const done = store.revokeGrant(row, Date.now());
      if (!done.ok) {
        again = setTimeout(settle, RETRY_MS);
        again.unref();
        return;
      }
      owed.delete(row);
      if (done.value) revoked.add(row);
    }
  };
  const headless = (taskId: string): boolean => {
    const row = store.task(taskId);
    return row.ok && row.value?.room === '';
  };
  /** The rows of this kind not revoked, of one task or of all. */
  const live = (taskId?: string): readonly Grant[] => {
    const rows = store.grants(repo);
    return rows.ok ? rows.value.filter((g) => g.repo === repo && g.tool === ANY_SITE_GRANT && g.revokedAt === null && (taskId === undefined || g.target === targetOf(taskId))) : [];
  };
  const say = (taskId: string, workerId: string): void => {
    // One row a task: an older one that a failed read left behind would outlive your revoking of this one.
    for (const { id } of live(taskId)) owed.add(id);
    settle();
    const kept = headless(taskId) ? store.grant({ repo, tool: ANY_SITE_GRANT, target: targetOf(taskId), createdAt: Date.now(), expiresAt: NO_DATE, source: `egress:${workerId}` }) : null;
    said.set(taskId, { row: kept?.ok === true ? kept.value : null, held: false });
  };
  const end = (taskId: string): void => {
    const row = said.get(taskId)?.row ?? null;
    said.delete(taskId);
    if (row !== null) owed.add(row);
    settle();
  };
  /** A read in question leaves no row for a start to find. Settled as none, the answer is written again — unless the row
   *  was revoked by you, not by this process. */
  const hold = (taskId: string, row: number | null): void => {
    said.set(taskId, { row, held: true });
    if (row !== null) owed.add(row);
    settle();
  };
  const unhold = (taskId: string, row: number | null): void => {
    if (row === null || owed.delete(row)) said.set(taskId, { row, held: false });
    else if (revoked.has(row)) say(taskId, '');
    else said.delete(taskId);
  };
  const unwatch = taint?.watch((taskId) => {
    const at = said.get(taskId), how = taint.state(taskId);
    if (at === undefined) return;
    if (how === 'read') end(taskId);
    else if (how === 'asked' && !at.held) hold(taskId, at.row);
    else if (how === 'clear' && at.held) unhold(taskId, at.row);
  });
  // Work can be closed by its row alone, with no event of its own: a goal's task when the goal lands, a fix when its task does.
  const offRow = store.onRow((taskId) => { if (said.has(taskId) && isClosed(store, taskId)) end(taskId); });
  for (const g of live()) {
    const taskId = g.target.slice(1);
    if (!said.has(taskId) && headless(taskId) && !isClosed(store, taskId) && !closedSince(store, taskId, g.createdAt)) said.set(taskId, { row: g.id, held: false });
    else owed.add(g.id);
  }
  settle();
  for (const taskId of [...said.keys()]) void taint?.recall(taskId);
  return {
    say,
    stands: (taskId) => {
      const at = said.get(taskId);
      if (at === undefined || at.held) return false;
      if (at.row === null) return true;
      // Read alone: a use is written once a site, never at every connection.
      const rows = store.grants(repo);
      return rows.ok && rows.value.some((g) => g.id === at.row && g.revokedAt === null);
    },
    used: (taskId) => { if ((said.get(taskId)?.row ?? null) !== null) store.matchGrant({ repo, tool: ANY_SITE_GRANT, target: targetOf(taskId), now: Date.now() }); },
    end,
    clear: (taskId) => taint?.state(taskId) === 'clear',
    recall: (taskId) => taint?.recall(taskId),
    tasks: () => [...said.keys()],
    stop: () => {
      unwatch?.();
      offRow();
      settle();
      clearTimeout(again);
    },
  };
};
