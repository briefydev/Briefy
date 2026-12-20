// **A goal merges itself** (T71): the unit you asked for is the unit that lands.
//
// Disposition (16.4) took a finished task and merged it. A task of a goal was held — *"part of goal g1, which
// merges as one"* — and nothing ever merged the one. So the biggest thing a developer can ask for was the only
// thing full-auto could not finish: a goal of six tasks ran, integrated, verified itself on the repo's own
// checks, and then sat on its branch waiting for a `/merge` the owner had switched full-auto on precisely so
// they would not have to type.
//
// **What it is taken on.** A goal's own gate is already the stronger of the two: `goals.ts report()` calls the
// goal `done` only when every task it planned is done, nothing is left unintegrated, and the **integrated
// branch** passes the repo's declared checks — three things no single task is asked for. What that gate does
// not know is whether each task was reviewed by a model that did not write it, which is the one thing the task
// policy exists to ask. So this asks both: the goal's own verdict, and every member task's.
//
// **Where the member verdicts come from.** The task policy already runs on every `task.reviewed`, including a
// goal's tasks — it just answers "part of goal g1" and stops. `disposition.ts` now asks the same pure function a
// second time with `goalId: null`, which is the verdict that task *would* have been taken on, and keeps it. One
// policy, read twice, so a goal and a task can never come to disagree about what an independent review is (R7).
//
// A daemon that restarted between a task's review and its goal's last task has no verdict for it and **holds**,
// naming the task: the alternative is merging a goal on the strength of a review nothing in this process saw.
import { attempt } from '../core/result.js';
import { goalIn, taskIn, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import { NOT_TAKEN } from '../memory/goal-completion.js';
import { DECLARATION, vouchingFor } from './checks.js';
import type { DispositionOptions, Verdict } from './disposition.js';
import type { Profile } from './modes.js';
import { FIX_MARKER } from './integrate.js';
import { markMerged } from './landed.js'; import { rowSaved } from './task-row.js';
import { dialStill } from './merge-wait.js';
import { onPublished, REPO_WAIT, withoutRepoWait } from './goal-publish.js';
import { heldInShadow } from './shadow.js';
import { reviewFinished } from './findings.js';
import { reviewable } from './review-session.js';
import { outOfCrew } from './crew.js';

export type GoalInput = {
  readonly profile: Profile;
  readonly goalId: string;
  /** The goal row's own state at the moment it reports: only `done` merges, and `done` already means its branch
   *  passed the repo's checks (`goals.ts report`). */
  readonly state: string;
  /** What the goal's own report counted: anything above zero is a task that failed, work that never reached the
   *  branch, or a branch that fails the repo's tests. */
  readonly failed: number;
  /** Null where the goal never got a branch — nothing was integrated, so there is nothing to land. */
  readonly branch: string | null;
  readonly declaredChecks: number;
  /** Every task this goal planned, with the verdict the task policy reached for it — `undefined` where this
   *  process never saw its review. */
  readonly tasks: readonly { readonly id: string; readonly verdict: Verdict | undefined; /** No finished review of it is on record: nothing read it, before this daemon or in it. */ readonly unread?: boolean }[];
};

/** The whole policy, pure: every branch returns the sentence the row will carry. */
export const disposeGoal = (i: GoalInput): Verdict => {
  if (i.failed > 0) return { take: false, why: `the goal reports ${String(i.failed)} that did not land — its report says which` };
  if (i.profile !== 'full-auto') return { take: false, why: `profile ${i.profile} — ready to take, /merge ${i.goalId} lands it` };
  if (i.state !== 'done') return { take: false, why: `it is ${i.state}, and only finished work merges` };
  if (i.branch === null || i.branch === '') return { take: false, why: 'this work never got a branch, so nothing was integrated' };
  // Each task's notes (`disposition.ts placed`): a review not independent or that did not read it, must-fix left standing.
  const notes = i.tasks.flatMap((t) => ((t.verdict?.note ?? '') === '' ? [] : [`task #${t.id}: ${t.verdict?.note ?? ''}`]));
  const how = `every task verified and reviewed · ${i.declaredChecks === 0 ? 'no checks declared' : `the goal branch passes ${DECLARATION}`}`;
  return heldBy(i.tasks, i.goalId) ?? takeNoted(how, notes);
};

/** A take whose notes are said on its merge line and kept on the verdict. */
export const takeNoted = (why: string, notes: readonly string[]): Verdict =>
  ({ take: true, why: `${why}${notes.map((n) => ` · note: ${n}`).join('')}`, ...(notes.length === 0 ? {} : { note: notes.join(' · ') }) });

/** The first of a goal's tasks that is not takeable on its own, said in that task's own words — or null when
 *  every one of them is. A task this process never saw reviewed is the same answer as a task that was held: not
 *  yet, and here is which one. */
const heldBy = (tasks: GoalInput['tasks'], goalId: string): Verdict | null => {
  const unseen = tasks.find((t) => t.verdict === undefined);
  if (unseen?.unread === true) return { take: false, why: `task #${unseen.id}: no finished review of it is on record — /review ${unseen.id} buys one, /merge ${goalId} lands it unread` };
  if (unseen !== undefined) return { take: false, why: `task #${unseen.id} was reviewed before this daemon started, so its review was not read here — /merge ${goalId} lands it` };
  const held = tasks.find((t) => t.verdict?.take === false);
  return held === undefined ? null : { take: false, why: `task #${held.id}: ${held.verdict?.why ?? ''}` };
};

/** Everything the task disposition needs, plus the one thing only a goal asks: what each of its tasks would have
 *  been taken on. One shape, because both halves merge through the same call and read the same contract (R7). */
export type GoalDeps = DispositionOptions & {
  /** The verdict the task policy reached for one task, as `disposition.ts` kept it or reads it back. */
  readonly taskVerdict: (taskId: string) => Verdict | undefined | Promise<Verdict | undefined>;
};

/** The goal rows this goal planned, in the order the board holds them. */
/** A goal's own tasks. A review's own task and the fix it asks for are the loop's, never work the developer asked
 *  for: the goal's report does not count them and neither does anything here (`goals.ts report`, `mine`). */
const ownTasks = (store: Store, goalId: string): readonly TaskRow[] => {
  const rows = store.goalTasks(goalId);
  return rows.ok ? rows.value.filter((r) => r.reviewOf === null) : [];
};

/** A verdict is asked only of the tasks a review reads (`reviewable`): a goal's merge plumbing, an investigation or a
 *  docs pass that changed nothing is never reviewed, so it never had one — g164 waited on "#2214 was reviewed before
 *  this daemon started" for a merge it resolved (2026-10-28), as every goal holding such a task did.
 *  Work removed from the crew or stopped by the owner asks none either (`outOfCrew`), as in the goal's report. */
const tasksOf = (store: Store, goalId: string, verdict: GoalDeps['taskVerdict']): Promise<GoalInput['tasks']> =>
  Promise.all(ownTasks(store, goalId).filter((r) => reviewable(store, r) && !outOfCrew(r)).map(async (r) => {
    const said = await verdict(r.id);
    return { id: r.id, verdict: said, unread: said === undefined && !reviewFinished(store, r.id) };
  }));

/** This goal's row, or nothing — the one read both the decision and the rejection handler make. */
const goalRow = (store: Store, goalId: string): GoalRow | undefined => goalIn(store, goalId);

/** A goal's hold, said in both places a hold has to be said (R29). Not the task's `lastAction`, which goals do
 *  not have: a goal's own summary **is** what it is worth, and "why it did not land" is part of that — so the
 *  line is appended to the report the goal just wrote rather than replacing it. The event carries the goal's id
 *  in the same field a task's does, which is how every client already keys a board row.
 *  A wait for its repo stays on the row through any other hold — a lower dial, shadow — and a newer one replaces it.
 *  `news: false` says it as `shadow-held`, for the row alone: shadow's hold is no news, since the goal's done line already offered its
 *  `/merge` (the sixth walk, 2026-11-29: "goal g1 done … /merge g1 lands it", then "not taken — …" for the same step). */
const holdGoal = (o: Pick<GoalDeps, 'store' | 'bus'>, row: { readonly id: string; readonly summary: string }, why: string, news = true): void => {
  const said = `${NOT_TAKEN}${why}`;
  if (row.summary.endsWith(said)) return; // a merge made again and held the same way is no news
  const reported = withoutRepoWait(row.summary);
  const base = reported ?? row.summary;
  if (reported === null || why.startsWith(REPO_WAIT)) o.store.updateGoal(row.id, { summary: base === '' ? said : `${base} · ${said}` });
  o.bus.emit({ type: 'task.alert', taskId: row.id, kind: news ? 'no-take' : 'shadow-held', detail: said });
};

/** **A goal whose tasks went out one PR each** (the owner, 2026-09-25: one PR per task, merged in order). Nothing is
 *  left for the goal to publish as one: it is merged when every one of its tasks' PRs is. Null where any of its own
 *  tasks has no PR — a repo that does not publish, or a dial that held them — and the goal merges as one, as before.
 *  A merge resolved into the goal branch is the goal's plumbing, never a piece of it, and has no PR of its own: counted,
 *  it kept proof run 17's goal from ever being merged after all five of its PRs were (2026-09-26). */
export const apart = (store: Store, goalId: string): { readonly merged: boolean; readonly numbers: readonly number[] } | null => {
  const prs = ownTasks(store, goalId).filter((r) => !r.brief.startsWith(FIX_MARKER)).map((r) => {
    const pr = store.prOf(r.id);
    return pr.ok ? pr.value : null;
  });
  if (prs.length === 0 || prs.some((pr) => pr === null)) return null;
  return { merged: prs.every((pr) => pr?.state === 'merged'), numbers: prs.map((pr) => pr?.number ?? 0) };
};

/** The branch the last of a goal's task PRs went into — what the goal merged into — or '' where none is kept. */
const apartInto = (store: Store, goalId: string): string => {
  const last = ownTasks(store, goalId).filter((r) => !r.brief.startsWith(FIX_MARKER)).at(-1);
  const pr = last === undefined ? null : store.prOf(last.id);
  return pr?.ok === true ? pr.value?.base ?? '' : '';
};

/** The goal's word once its tasks went out apart: merged with the last of them, or which PRs it waits on. */
const settleApart = (o: Pick<GoalDeps, 'store' | 'bus'>, row: GoalRow, out: NonNullable<ReturnType<typeof apart>>): void => {
  if (out.merged) {
    // GitHub merged every one, so the record is ours, as a goal PR's merge is (`landed.ts markMerged`).
    rowSaved(o.bus, row.id, markMerged(o, { id: row.id, kind: 'goal', branch: row.branch ?? '' }, { files: [], auto: false, sha: '', into: apartInto(o.store, row.id) }));
    return;
  }
  holdGoal(o, row, `its tasks went out as their own PRs (${out.numbers.map((n) => `#${String(n)}`).join(' ')}) — the goal is merged as they are`);
};

/** Where a finished goal not taken says so: its own why on full-auto, said as news; shadow's on the goal's row alone,
 *  where the dial reads full-auto and shadow holds it (`shadow.ts heldInShadow`); nothing on a dial that never promised a
 *  take. */
const heldGoal = (o: Pick<GoalDeps, 'store' | 'bus' | 'profile' | 'shadowed'>, row: { readonly id: string; readonly summary: string }, why: string): void => {
  if (o.profile() === 'full-auto') holdGoal(o, row, why);
  else if (o.shadowed?.() === true) holdGoal(o, row, heldInShadow(row.id), false);
};

/** A goal whose run is over, whatever its own branch made of it. */
const ENDED: ReadonlySet<string> = new Set(['done', 'failed']);

export const goalDisposition = (o: GoalDeps): { readonly stop: () => void; /** Judged again: a merge your unsaved changes held (`disposition.ts merge`). */ readonly again: (goalId: string) => void } => {
  const decide = async (e: { readonly goalId: string; readonly failed: number }): Promise<void> => {
    const row = goalRow(o.store, e.goalId);
    if (row === undefined) return;
    const out = e.failed === 0 ? apart(o.store, e.goalId) : null;
    if (out !== null) {
      settleApart(o, row, out);
      return;
    }
    const { declared: vouching } = await vouchingFor(o.cwd, row.branch);
    const verdict = disposeGoal({
      profile: o.profile(),
      goalId: e.goalId,
      state: row.state,
      failed: e.failed,
      branch: row.branch,
      declaredChecks: vouching,
      tasks: await tasksOf(o.store, e.goalId, o.taskVerdict),
    });
    // A goal that failed says so in its own report, and full-auto raised no expectation of a take there: the
    // line is only worth writing where the owner was told the goal was finished (R24).
    if (!verdict.take) {
      if (e.failed === 0) heldGoal(o, row, verdict.why);
      return;
    }
    const merged = await o.merge(e.goalId, { dial: dialStill(o.profile, e.goalId), ...(verdict.note === undefined ? {} : { note: verdict.note }) });
    // Read again: the landing takes a wait for the repo off the row once it is over.
    if (!merged.ok) holdGoal(o, goalRow(o.store, e.goalId) ?? row, merged.error);
  };
  /** The last of a finished goal's task PRs merging is the goal merging — one that failed on its own branch too:
   *  proof run 17's goal branch failed its checks on a merge it resolved, while every one of its five PRs merged into
   *  main, and the board said the goal had failed. */
  const taskMerged = (taskId: string): void => {
    const goalId = taskIn(o.store, taskId)?.goalId ?? null;
    const row = goalId === null ? undefined : goalRow(o.store, goalId);
    if (row === undefined || !ENDED.has(row.state)) return;
    const out = apart(o.store, row.id);
    if (out?.merged === true) settleApart(o, row, out);
  };
  const judged = (e: Parameters<typeof decide>[0]): void => {
    void decide(e).catch((error: unknown) => {
      if (e.failed !== 0) return;
      attempt(() => {
        const row = goalRow(o.store, e.goalId);
        if (row !== undefined) heldGoal(o, row, error instanceof Error ? error.message : String(error));
      });
    });
  };
  /** A finished goal held for its GitHub repo is judged again once the repo is made — and at a start, which may be the
   *  first after it was (`goal-publish.ts`). One that already has a PR is the PR watch's. */
  const repoMade = (): void => {
    const goals = o.store.goals();
    for (const g of goals.ok ? goals.value : []) {
      if (withoutRepoWait(g.summary) === null || g.state !== 'done' || g.repo !== (o.repo ?? o.cwd)) continue;
      const pr = o.store.prOf(g.id);
      if (pr.ok && pr.value === null) judged({ goalId: g.id, failed: 0 });
    }
  };
  const unheard = onPublished(o.cwd, repoMade);
  repoMade();
  const unsubscribe = o.bus.subscribe((e) => {
    if (e.type === 'task.merged') taskMerged(e.taskId);
    else if (e.type === 'goal.done') judged(e);
  });
  return {
    stop: () => { unheard(); unsubscribe(); },
    again: (goalId) => { judged({ goalId, failed: 0 }); },
  };
};
