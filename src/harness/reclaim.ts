// Checkouts nobody will read again, given back (A14, P15). The branch always stays: it is the work, and
// `removeWorktree` advances it onto the checkout's last commit before the directory goes (1.40), so after a
// reclaim the branch names the tip the worker left — even a commit made on a detached HEAD nothing had moved it to.
// A checkout holding work nobody committed stays until its owner answers the keep/delete card.
import { WORKER } from '../core/budgets.js';
import { goalWasDropped, type EventBus } from '../core/events.js';
import { plural } from '../core/words.js';
import { uncommittedWork } from '../workers/worktree.js';
import { rulesEditedIn } from '../workers/rules-files.js';
import { ownAnswer, type Asker } from './ask.js';
import { taskRows, type Store, type TaskRow, type GoalRow } from '../memory/store.js';
import { git, reclaim, type Reclaimed } from './results.js';
import { setAsideSpent } from './set-aside.js';
import { createLandFix, type LandFixDeps } from './land-fix.js';
import { lineOf } from './landing.js';
import { SHORT_COLS } from './merge-way.js';
import type { Pool } from '../workers/pool.js';
import { dropGoalFiles, makeGoalFiles } from '../workers/scratch.js';
import { GOAL_OVER as GOAL_ENDED } from './goal-pause.js';
import { attempt } from '../core/result.js';
import { feedbackKept, feedbackOwed, SESSION_HOLD_MS } from './kept-session.js';

const DAY_MS = 86_400_000;
/** A task of such a goal that is itself finished. A task can be resumed after its goal was dropped, and the goal's
 *  row does not move when it is — so the task's own state and its own age decide, never the goal's alone (R20). */
const FINISHED: ReadonlySet<string> = new Set(['done', 'failed', 'merged']);

type Row = { readonly id: string; readonly state: string; readonly updatedAt: number; readonly goalId: string | null; readonly reviewOf: string | null; readonly room: string; readonly ownerToken?: string };
const unowned = (row: Pick<Row, 'ownerToken'>): boolean => (row.ownerToken ?? '') === '';

/** Done or failed work can give its checkout back; a room keeps its own (`rooms-api.ts reviveAll`), and a finished
 *  task keeps it while its review may send findings back (`awaitsFeedback`). Merged work is reclaimed by the sweep below. */
const ended = (store: Pick<Store, 'events'>, t: TaskRow, now: number): boolean =>
  unowned(t) && t.room === '' && (t.state === 'done' || t.state === 'failed') && !awaitsFeedback(store, t, now);

/** **A finished task keeps its checkout while its review may send the findings back into its session** (decision 22,
 *  2026-11-16): given back the moment it ended, no review's findings ever found the session they were for. Held from
 *  the finish until the review speaks — a verdict, or word that none comes — for at most `SESSION_HOLD_MS`, and
 *  while findings sent there wait to be taken up. The review loop gives it back once it has spoken (`fix-line.ts
 *  fixInSession`); every later give-back and sweep reads this again. */
const awaitsFeedback = (store: Pick<Store, 'events'>, t: TaskRow, now: number): boolean => {
  if (t.state !== 'done' || t.reviewOf !== null || t.mode !== 'implement') return false;
  // `reopen` is a row body read from the store (`task-state.ts keep`), not the listing's memory: a give-back still in
  // flight when the store closed could not read it, and threw (tell-queued.test.ts, 2026-11-16). A row it cannot read
  // is held, never removed on a guess; the next sweep reads it again.
  const kept = attempt(() => feedbackKept(t));
  if (!kept.ok) return true;
  return kept.value && (feedbackOwed(t) || reviewDue(store, t, now));
};
const reviewDue = (store: Pick<Store, 'events'>, t: TaskRow, now: number): boolean => {
  if (t.review?.state === 'failed') return false;
  const last = store.events(t.id, 1, ['task.done', 'task.reviewed', 'task.unreviewed']);
  const said = last.ok ? last.value[0] : undefined;
  return said?.type === 'task.done' && now - said.at < SESSION_HOLD_MS;
};

/** The task a review or a fix answers to — a fix filed after a session review points at the review's row, so that
 *  row is passed through (`review.ts fixesWhat`). */
const answersTo = (byId: ReadonlyMap<string, TaskRow>, t: Row): TaskRow | undefined => {
  const at = t.reviewOf === null ? undefined : byId.get(t.reviewOf);
  const next = at?.reviewOf ?? null;
  return next === null ? at : byId.get(next);
};

/** What a sweep did: checkouts given back, and checkouts kept because they hold uncommitted work. */
type KeptCheckout = { readonly id: string; readonly kind: 'task' | 'goal'; readonly path: string };
export type Swept = { readonly swept: number; readonly kept: number; readonly checkouts: readonly KeptCheckout[] };

const NOTHING: Swept = { swept: 0, kept: 0, checkouts: [] };

const counted = (so: Swept, r: Reclaimed, row: { readonly id: string; readonly kind: 'task' | 'goal'; readonly worktree: string | null }): Swept =>
  ({ swept: so.swept + (r === 'gone' ? 1 : 0), kept: so.kept + (r === 'kept' ? 1 : 0), checkouts: r === 'kept' && row.worktree !== null ? [...so.checkouts, { id: row.id, kind: row.kind, path: row.worktree }] : so.checkouts });

const sweeps = new Map<string, Promise<unknown>>();

/** Every checkout whose work is spent. A machine that already has the leak heals itself, and a reclaim that could
 *  not happen at the time (the directory busy, the repo moved) is retried rather than lost.
 *
 *  - A **merged task**, at any age: its commits are in the developer's history.
 *  - A **goal merged**, at once, **and every task of it** its row has not moved since: the goal's branch holds
 *    their work. It waited a week like a dropped goal, and a day of proof runs kept every checkout with its
 *    installed packages — 23 GB, and a full disk (2026-09-26).
 *  - A **goal dropped** `WORKER.reclaimAfterDays` ago, **and every task of it**: the window in which a dropped
 *    goal's work is still worth opening (P15).
 *
 *  - A task that **ended** — `done` or `failed`, a review, an investigation, a task of a goal that never merged — at
 *    once. It waited a week untouched, and on 2026-10-20 187 checkouts filled the owner's disk: 67 of reviews and
 *    investigations that commit nothing, 58 finished tasks, 25 of goals that never merged. Its branch still lands —
 *    a rebase merge replays in a throwaway cut from it (`merge-way.ts`) — and `/resume` cuts a checkout from it
 *    again (`pool.ts checkoutFor`); a hunk is taken back only while a checkout is there to edit.
 *
 *  - A task **paused** and untouched for `WORKER.reclaimAfterDays`, unless the runner holds a run of it (`running`):
 *    it kept its checkout however long it waited, and 28 paused tasks were most of 26 GB (2026-11-11). Its branch
 *    stays, and `/resume` cuts a checkout from it again, as for a task that ended.
 *
 *  Never, for any of them, a checkout with uncommitted work in it — a `failed` task of a killed goal is exactly
 *  where that work is (`reclaim`). One sweep at a time per repo: a watch pass that saw five PRs merged starts
 *  five, and each walks the same rows. */
export const reclaimSpent = (store: Store, repo: string, now: number = Date.now(), running: Running = NOT_RUNNING): Promise<Swept> => queued(repo, () => swept(store, repo, now, running));

/** Whether the runner holds a run of that task, from its slot queue on (`tasks.ts running`): the row says `running`
 *  only once a resumed run has its checkout, so the row alone cannot see a `/resume` typed meanwhile. */
type Running = (taskId: string) => boolean;
const NOT_RUNNING: Running = () => false;
/** The runs a repo's task runner holds, for `landings`: none where no worker can run there. */
export const heldRuns = (workers: { readonly runner: { readonly running: Running } } | null): { readonly running?: Running } =>
  workers === null ? {} : { running: workers.runner.running };

/** One give-back at a time per repo, in the order asked: a sweep, a task's own and a `/drop` never walk the same row together. */
export const queued = <T>(repo: string, work: () => Promise<T>): Promise<T> => {
  const next = (sweeps.get(repo) ?? Promise.resolve()).then(work);
  sweeps.set(repo, next.catch(() => NOTHING));
  return next;
};

/** **A task's checkout, given back the moment the task ends** (2026-10-20): made the next warm slot where the pool
 *  wants a spare (`pool.ts recycle`), removed otherwise — never one with uncommitted work. Null where the row did
 *  not end or has no checkout, or where `to.claim` refuses: the row says `running` only once a resumed run has its
 *  checkout (`tasks.ts begin`), so the row alone cannot see a `/resume` typed meanwhile — the runner can. */
export const givenBack = (store: Store, repo: string, to: Pick<Pool, 'recycle'> & { readonly claim?: () => boolean }, taskId: string): Promise<Reclaimed | null> =>
  queued(repo, async () => {
    const row = taskRows(store).find((r) => r.id === taskId);
    if (row === undefined || !ended(store, row, Date.now()) || !hasCheckout(row) || to.claim?.() === false) return null;
    return reclaim(store, repo, { id: row.id, kind: 'task', worktree: row.worktree, branch: row.branch }, to.recycle);
  });

/** A runner's give-backs, one as each run ends, never under a run (`tasks.ts run`). A give-back queues behind a sweep,
 *  so a `/resume` can start before it is reached: it then finds the task going and leaves the checkout to that run. A
 *  run that starts once a give-back has begun waits for it, then cuts its checkout from the branch (`pool.ts
 *  checkoutFor`) — it was handed a checkout that was being moved away under it (review of #933). `ended` settles once
 *  its give-back has, so the review loop's own (`fix-line.ts fixInSession`) is drained before the store closes. */
export const createGiveBacks = (o: { readonly store: Store; readonly repo: string; readonly pool: Pick<Pool, 'recycle'>; readonly going: (taskId: string) => boolean; readonly failed: (taskId: string, e: unknown) => void }): { readonly ended: (taskId: string) => Promise<void>; readonly settled: (taskId: string) => Promise<void> } => {
  const begun = new Map<string, Promise<void>>();
  return {
    ended: (taskId) => {
      let done = (): void => undefined;
      const mine = new Promise<void>((resolve) => { done = resolve; });
      const claim = (): boolean => {
        if (o.going(taskId)) return false;
        begun.set(taskId, mine);
        return true;
      };
      void givenBack(o.store, o.repo, { claim, ...(o.pool.recycle === undefined ? {} : { recycle: o.pool.recycle }) }, taskId).catch((e: unknown) => { o.failed(taskId, e); }).finally(() => {
        if (begun.get(taskId) === mine) begun.delete(taskId);
        done();
      });
      return mine;
    },
    settled: (taskId) => begun.get(taskId) ?? Promise.resolve(),
  };
};

const swept = async (store: Store, repo: string, now: number, running: Running): Promise<Swept> => {
  const goals = store.goals();
  if (!goals.ok) return NOTHING;
  const cutoff = now - WORKER.reclaimAfterDays * DAY_MS;
  const spent = goals.value.filter((g) => g.state === 'merged' || (g.state === 'dropped' && g.updatedAt <= cutoff));
  // A task of a merged goal goes with it unless it moved after the goal landed — a `/resume` since — and then waits.
  const since = new Map(spent.map((g) => [g.id, g.state === 'merged' ? Math.max(g.updatedAt, cutoff) : cutoff]));
  // A finished fix or review of a merged task is spent with it: its commits went out on that task's branch or PR.
  // Proof run 17 kept four fixes pushed to PRs that merged, and three merges resolved into a goal's branch — 875 MB.
  const byId = new Map(taskRows(store).map((r) => [r.id, r]));
  const idle = (t: Row): boolean => t.state === 'paused' && t.room === '' && t.updatedAt <= cutoff && !running(t.id);
  const isSpent = (t: TaskRow): boolean =>
    unowned(t) && (t.state === 'merged' || ended(store, t, now) || idle(t) || (FINISHED.has(t.state) && (answersTo(byId, t)?.state === 'merged' || t.updatedAt <= (since.get(t.goalId ?? '') ?? Number.NEGATIVE_INFINITY))));
  let so = await sweepTasks(store, repo, isSpent);
  // A goal's own checkout last: its tasks' branches are already in it.
  for (const g of spent.filter(hasCheckout)) {
    const row = { id: g.id, kind: 'goal' as const, worktree: g.worktree, branch: g.branch };
    so = counted(so, await reclaim(store, repo, row), row);
  }
  // …and every branch nothing can advance again leaves your list, its tip kept (`set-aside.ts setAsideSpent`): read
  // again now, after the checkouts above were given back.
  const after = store.goals();
  await setAsideSpent(git, repo, [...taskRows(store).map((t) => ({ id: t.id, kind: 'task' as const, state: t.state, mode: t.mode, branch: t.branch, worktree: t.worktree, landsOn: t.landsOn })), ...(after.ok ? after.value : []).map((g) => ({ id: g.id, kind: 'goal' as const, state: g.state, branch: g.branch, worktree: g.worktree }))]);
  return so;
};

const hasCheckout = (r: { readonly worktree: string | null }): boolean => r.worktree !== null && r.worktree !== '';

/** Every checkout a task or goal row names, which the pool's first prune never removes (`slots.ts pruneSlots`); null
 *  where either table cannot be read, so a prune that cannot tell removes nothing. */
export const namedCheckouts = (store: Pick<Store, 'tasks' | 'goals'>): readonly string[] | null => {
  const [tasks, goals] = [store.tasks(), store.goals()];
  return tasks.ok && goals.ok ? [...tasks.value, ...goals.value].filter(hasCheckout).map((r) => r.worktree ?? '') : null;
};

/** Every branch name a task or goal row holds (`worktree.ts heldNames`); none where the store cannot be read. */
export const rowBranches = (store: Pick<Store, 'tasks' | 'goals'>): readonly (string | null)[] => {
  const [tasks, goals] = [store.tasks(), store.goals()];
  return [...(tasks.ok ? tasks.value : []), ...(goals.ok ? goals.value : [])].map((r) => r.branch);
};

/** Each task `isSpent` names, **read again at the moment of removal**: a `/resume` typed while the sweep walks is a
 *  worker about to run in that checkout, and the row it wrote is what says so. */
const sweepTasks = async (store: Store, repo: string, isSpent: (t: TaskRow) => boolean): Promise<Swept> => {
  const read = (): readonly TaskRow[] => taskRows(store);
  let so = NOTHING;
  for (const { id } of read().filter((r) => isSpent(r) && hasCheckout(r))) {
    const row = read().find((r) => r.id === id);
    if (row === undefined || !isSpent(row)) continue;
    const at = { id, kind: 'task' as const, worktree: row.worktree, branch: row.branch };
    so = counted(so, await reclaim(store, repo, at), at);
  }
  return so;
};

/** **Given back the moment work lands** (1e): swept when the repo attaches, and again each time a merge is said on
 *  its bus — `/merge`, GitHub's (`pr-watch.ts`), a goal merged with its last PR. It ran only at attach, so a
 *  daemon that merged all day kept every checkout it merged. */
/** What lands, looked after: checkouts given back as work merges, and — task row 102 — a conflict on the way into your
 *  branch fixed once, and work that landed outside Briefy said merged (`land-fix.ts`). */
export const landings = (d: LandFixDeps & { readonly asker: Asker; readonly running?: Running }): { readonly stop: () => void } => {
  const back = reclaimOnMerge(d.store, d.bus, d.repo, { asker: d.asker, ...(d.running === undefined ? {} : { running: d.running }) });
  const fix = createLandFix(d);
  // …and a goal's files (`scratch.ts GOAL_FILES`): made when its plan is approved — and now, for a goal under way — and
  // given back once the goal merged or was dropped.
  const under = d.store.goals();
  for (const g of under.ok ? under.value : []) if (!GOAL_ENDED.has(g.state)) void makeGoalFiles(g.id).catch(() => undefined);
  const files = d.bus.subscribe((e) => {
    if (e.type === 'goal.approved') void makeGoalFiles(e.goalId).catch(() => undefined);
    if (e.type === 'goal.merged' || goalWasDropped(e)) void dropGoalFiles(e.goalId).catch(() => undefined);
  });
  return {
    stop: () => {
      back.stop();
      fix.stop();
      files();
    },
  };
};

/** IDs carry the sorted row ids, so an answered card alone identifies every checkout it settled after restart. */
const cardPrefix = (repo: string): string => `reclaim:${encodeURIComponent(repo)}:`;
const idsIn = (prefix: string, id: string): readonly string[] => id.startsWith(prefix) ? id.slice(prefix.length).split(',').map(decodeURIComponent) : [];
/** The ids a card under `prefix` settled without deleting, or still shows: none is asked about again. A gone folder's
 *  card remembers its `keep` the same way (`gone-left.ts`). */
export const settledIds = (store: Pick<Store, 'recent'>, asker: Pick<Asker, 'pending'>, prefix: string): readonly string[] => {
  const history = store.recent(['question.answered'], Number.MAX_SAFE_INTEGER);
  if (!history.ok) throw history.error;
  return [...history.value.flatMap((e) => e.type === 'question.answered' && ownAnswer(e.answer) && e.answer !== 'delete' ? idsIn(prefix, e.questionId) : []), ...asker.pending().flatMap((q) => idsIn(prefix, q.questionId))];
};
/** Whether a keep/delete card's answer is your `delete`. `keep`, and a card closed with nobody's word, delete nothing;
 *  a word the card never offered is refused aloud. */
export const saidDelete = (answer: string): boolean => {
  if (!ownAnswer(answer) || answer === 'keep') return false;
  if (answer !== 'delete') throw new Error(`unsupported checkout answer: ${answer}; nothing deleted`);
  return true;
};
const NAMED_PATHS = 3;
const NAME_AT = 3;
const stillFinished = (row: TaskRow | GoalRow): boolean => 'room' in row
  ? unowned(row) && row.room === '' && FINISHED.has(row.state)
  : row.state === 'merged' || (row.state === 'dropped' && row.updatedAt <= Date.now() - WORKER.reclaimAfterDays * DAY_MS);

const checkoutLabel = (row: TaskRow | GoalRow): string => {
  const label = 'name' in row && row.name !== '' ? row.name : (('brief' in row ? row.brief : row.line).split('\n')[0] ?? '');
  return lineOf(label, SHORT_COLS);
};

/** Read again when showing and when deleting: a card may outlive a /resume or a checkout replaced meanwhile. */
const currentCheckout = (store: Store, kept: KeptCheckout): { readonly id: string; readonly kind: 'task' | 'goal'; readonly worktree: string; readonly branch: string; readonly line: string } | null => {
  const rows = kept.kind === 'task' ? store.tasks() : store.goals();
  if (!rows.ok) throw rows.error;
  const row = rows.value.find((r) => r.id === kept.id);
  if (row?.worktree !== kept.path) return null;
  if (!stillFinished(row)) return null;
  const branch = row.branch ?? '';
  if (kept.path === '') throw new Error(`checkout ${kept.id} has no usable path`);
  return { id: row.id, kind: kept.kind, worktree: kept.path, branch, line: checkoutLabel(row) };
};

const checkoutLine = async (store: Store, kept: KeptCheckout): Promise<string> => {
  const row = currentCheckout(store, kept);
  if (row === null) return '';
  const status = await uncommittedWork(kept.path);
  if (!status.ok) throw status.error;
  const files = [...new Set([...status.value.split('\n').filter((l) => l !== '').map((l) => l.slice(NAME_AT).split(' -> ').at(-1) ?? l), ...await rulesEditedIn(kept.path)])];
  const paths = files.slice(0, NAMED_PATHS).join(', ');
  return `${kept.kind} ${kept.kind === 'task' ? '#' : ''}${kept.id}: ${row.line} — ${plural(files.length, 'file')} uncommitted: ${paths}${files.length > NAMED_PATHS ? ` and ${String(files.length - NAMED_PATHS)} more` : ''} (${kept.path})`;
};

export const reclaimOnMerge = (store: Store, bus: EventBus, repo: string, { asker, running }: { readonly asker?: Asker; readonly running?: Running } = {}): { readonly stop: () => void } => {
  let stopped = false;
  const active = (): boolean => !stopped;
  const showing = new Set<string>();
  const failed = (e: unknown, ids: readonly string[]): void => {
    for (const taskId of ids.length === 0 ? [''] : ids) bus.emit({ type: 'task.alert', taskId, kind: 'reclaim', detail: `checkout cleanup failed: ${e instanceof Error ? e.message : String(e)}` });
  };
  const decide = async (listed: readonly KeptCheckout[], answer: string): Promise<void> => {
    if (!active() || !saidDelete(answer)) return;
    await queued(repo, async () => {
      const errors: { readonly id: string; readonly error: unknown }[] = [];
      for (const c of listed) {
        try {
          const row = currentCheckout(store, c);
          if (!active() || row === null) continue;
          if (await reclaim(store, repo, { ...row, uncommitted: 'discard' }) !== 'gone') throw new Error(`could not remove checkout ${c.id} at ${c.path}; its row stays`);
        } catch (error: unknown) {
          errors.push({ id: c.id, error });
        }
      }
      for (const { id, error } of errors) failed(error, [id]);
    });
  };
  const ask = async (all: readonly KeptCheckout[]): Promise<void> => {
    if (!active() || asker === undefined || all.length === 0) return;
    const prefix = cardPrefix(repo);
    const known = new Set([...settledIds(store, asker, prefix), ...showing]);
    const kept = all.filter((c) => !known.has(c.id) && currentCheckout(store, c) !== null).sort((a, b) => a.id.localeCompare(b.id));
    if (kept.length === 0) return;
    const ids = kept.map((c) => c.id);
    ids.forEach((id) => showing.add(id));
    try {
      const lines = await Promise.all(kept.map(async (c) => {
        try {
          return await checkoutLine(store, c);
        } catch (e: unknown) {
          failed(e, [c.id]);
          return '';
        }
      }));
      const listed = kept.filter((_c, i) => lines[i] !== '');
      if (!active() || listed.length === 0) return;
      const answer = await asker.ask(`${plural(listed.length, 'checkout')} from finished work held uncommitted files:\n${lines.filter((l) => l !== '').join('\n')}\nKeep or delete these checkouts?`, ['keep', 'delete'], {
        id: `${prefix}${listed.map((c) => encodeURIComponent(c.id)).join(',')}`,
        consequences: { keep: 'leaves these checkouts and uncommitted files unchanged; never asks about them again', delete: 'removes these checkouts and their uncommitted files; each branch stays at its last commit' },
        // Each boot's scan asks it again until it is answered.
        kept: true,
      });
      await decide(listed, answer);
    } catch (e: unknown) {
      failed(e, ids);
    } finally {
      for (const id of ids) showing.delete(id);
    }
  };
  const sweep = (): void => {
    void reclaimSpent(store, repo, Date.now(), running).then((r) => ask(r.checkouts)).catch((e: unknown) => { failed(e, [...showing]); });
  };
  sweep();
  const stop = bus.subscribe((e) => {
    if (e.type === 'task.merged' || e.type === 'goal.merged') sweep();
  });
  return { stop: () => { stopped = true; stop(); } };
};
