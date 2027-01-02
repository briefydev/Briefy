// **Work that conflicts on its way into your branch is resolved, never handed back** (task row 102). Two filmed demos:
// the take card said "taken into your branch" while Codex's work conflicted and never landed, and `/merge g3` stopped on a
// conflict the chat then settled by hand in one turn. Briefy resolved conflicts going into a goal's branch
// (`landing.ts`) and on a pull request (`pr-fix.ts`); the last step, into your branch, said "aborted" and stopped there.
//
// Every merge door goes through `mergeTask` — a typed `/merge`, the take card, full-auto, a race. Refused on a conflict,
// it names every path that conflicts and emits `merge.conflicted`, and this files the fix: a task that brings your
// branch into the work and keeps both sides — on a goal, a task of the goal; on a task's or an agent's work, a task cut
// from its tip. A new fix only where the last is spent and your branch has moved since, three at most, and never a fix of
// a fix: no loop. A fix that lands carries the work it was cut from, if that work has not moved since; work that lands
// another way ends its open fixes. A repo that lands by rebase is told the conflict is its own: a fix that merges your
// branch in cannot be rebased on it.
import type { EventBus, Stamped } from '../core/events.js';
import { parseBriefLine } from '../core/intent.js';
import { log } from '../core/log.js'; import { redKnown } from '../memory/red-ahead.js'; import { valueOr } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { conflictPaths, settledBy, STOPPED_BY_BRIEFY, type NextFix } from '../core/words.js';
import { taskIn, taskRows, type Origin, type Store, type TaskRow } from '../memory/store.js';
import { filedAs, isFrom } from '../memory/work-origin.js';
import type { TaskControls } from '../tools/types.js';
import { fixBrief } from './integrate.js';
import { idsOf, TERMINAL } from './landing.js';
import { finishedForMerge, git, label, markMerged, stillMerging, sweptOnto, whileMerging, workOf, type Landable, type Work } from './landed.js';
import { tipOf } from '../workers/branch-history.js'; import { conflictsIn, type Preview } from '../workers/merge-preview.js';
import { ABORTED } from './merge-into.js'; import { askCarried, mergeHeld, type CarriedReview } from './merge-wait.js';
import { wayFor } from './merge-way.js'; import { viaQueue } from './merge-queue.js'; import { landingOf } from './lands-on.js';
import { WATCHED } from './pr-outside.js';
import { rowWait } from './row-wait.js';
import { moveTask, rowSaved } from './task-row.js';
import { endedForStop, taskStopRevision } from './task-stop.js';
import { fileChild } from './accounting-parent.js';
import { saveFinal } from './kept-saved.js';

/** Fixes for one work at most: past them, what still conflicts is yours. */
const FIX_LIMIT = 3;
const SHORT = 12;
type Of<K extends Stamped['type']> = Extract<Stamped, { readonly type: K }>;


/** A fix's first words, for its worker: what it is, and the work it is for, are its row's origin (`fileFix`). */
const markerOf = (row: Landable): string => `Bring your branch into this work (${label(row)})`;

/** A goal's fix that finished has landed on the goal's branch; a task's is the way its work lands until it is merged. */
const onItsWay = (row: Landable, state: string): boolean => (row.kind === 'goal' ? !TERMINAL.has(state) : state === 'done' || !TERMINAL.has(state));

/** The fix that settles this landing now: one still on its way; else a new one, where the last was spent on another tip
 *  of your branch and fewer than `FIX_LIMIT` were filed; else yours. */
const nextFix = (store: Pick<Store, 'tasks'>, row: Work, tip: string): NextFix => {
  if (isFrom(row, 'land')) return { kind: 'yours' };
  const fixes = taskRows(store).filter((r) => isFrom(r, 'land') && r.origin?.ref === row.id);
  const going = fixes.find((f) => (f.stopReason ?? '') === '' && onItsWay(row, f.state)); // one asked to stop settles nothing
  if (going !== undefined) return { kind: 'going', id: going.id };
  const last = fixes.at(-1);
  return fixes.length < FIX_LIMIT && (last === undefined || last.origin?.facts?.tip !== tip) ? { kind: 'file' } : { kind: 'yours' };
};

/** **A refusal the same two tips give again**, which a boot may wait on: a conflict, or a merge git aborted naming no
 *  path — yours too, as no fix can bring in what git did not say (g199 judge, 2026-10-29: it was merged and said again
 *  each boot). Any other refusal naming no path — a blocker filed meanwhile, a red gate, a hook, a dirty checkout — can
 *  clear with neither tip moving, so it is kept by nothing and the next boot tries again (review of #2934). */
const tipBound = (files: readonly string[], said: string): boolean => files.length > 0 || said.includes(` — ${ABORTED}: `);

/** Why a landing was refused: every path it conflicts in and who settles it — or git's own words where it is no conflict. */
export const refusedLanding = async (deps: { readonly store: Store; readonly bus: EventBus }, at: { readonly repo: string; readonly onto: string }, row: Landable, said: string): Promise<string> => {
  const { repo, onto } = at;
  const files = await conflictsIn(repo, onto, row.branch);
  const work = workOf(deps.store, row.id);
  if (work === null || !tipBound(files, said)) return said;
  // What is left naming no path is a merge git aborted: yours.
  const yours = files.length === 0 || (await wayFor(repo, row)) === 'rebase';
  const [tip, from] = await Promise.all([tipOf(repo, onto), tipOf(repo, row.branch)]);
  // Kept on a rebase too: a boot with both tips unchanged waits on it, never merging and saying it again.
  deps.bus.emit({ type: 'merge.conflicted', workId: row.id, into: onto, files: [...files], tip, from, ...(yours ? { yours: true as const } : {}) });
  return files.length === 0 ? said : `${label(row)} did not merge — ${await conflictSaid(deps.store, { repo, onto, tip, before: false }, work, files)}`;
};

/** **A conflict and what settles it, one way on the card and the refusal**: the repo's rebase, a fix on its way, one `/merge` would file (`before`), or yours. */
const conflictSaid = async (store: Store, at: { readonly repo: string; readonly onto: string; readonly tip: string; readonly before: boolean }, work: Work, files: readonly string[]): Promise<string> => {
  const head = `it conflicts with ${at.onto} in ${conflictPaths(files)}`, next = nextFix(store, work, at.tip);
  if ((await wayFor(at.repo, work)) === 'rebase') return `${head} · this repo lands work by rebase, so it is yours: \`git rebase ${at.onto}\` on ${work.branch}, then /merge ${work.id}`;
  return `${head} · ${at.before && next.kind === 'file' ? `/merge ${work.id} files a task that brings ${at.onto} into it and keeps both sides` : settledBy(work, at.onto, next)}`;
};

type Ahead = { readonly preview: (repo: string, into: string, branch: string) => Promise<Preview>; /** Absent on the merge card, which draws the review itself. */ readonly reviews?: (row: Work) => Promise<readonly CarriedReview[]> };
/** **What `/merge` would meet**, in its order: a hold, the reviews it asks about, then the merged tree: a red its gate
 *  met on these same two commits (so the trial merged), else a conflict (none through the queue); '' for a goal's task. */
export const conflictsAhead = async (store: Store, repo: string, id: string, reads: Ahead): Promise<string> => {
  const work = workOf(store, id);
  if (work === null || typeof taskIn(store, id)?.goalId === 'string') return '';
  const held = mergeHeld(store, heldRow(store, work), {}), landing = await landingOf({ store, repo }, work);
  if (held !== null || !landing.ok) return held ?? '';
  return (await asksNow(reads, work)) || (await redKnown(store, repo, { id, branch: work.branch, into: landing.value })) || clashNow(store, repo, work, { into: landing.value, preview: reads.preview });
};
/** The row as the hold reads it: a goal's own report says why it failed. */
const heldRow = (store: Store, work: Work): Work & { readonly report: string | null } => ({ ...work, report: work.kind === 'goal' ? (valueOr(store.goal(work.id), null)?.report ?? null) : null });
const clashNow = async (store: Store, repo: string, work: Work, at: { readonly into: string; readonly preview: Ahead['preview'] }): Promise<string> => {
  const seen = (await viaQueue(git, repo, at.into)) ? null : await at.preview(repo, at.into, work.branch);
  return seen?.kind === 'conflicts' ? conflictSaid(store, { repo, onto: at.into, tip: seen.onto, before: true }, work, seen.files) : '';
};
/** The reviews `/merge` asks about, in the words it refuses them in where nobody can answer. */
const asksNow = async (reads: Ahead, work: Work): Promise<string> => { const asks = reads.reviews === undefined ? null : await askCarried(await reads.reviews(work), undefined); return asks === null || asks.ok ? '' : asks.error; };

export type LandFixDeps = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly repo: string;
  readonly tasks: Pick<TaskControls, 'start' | 'join' | 'kill'>;
};

/** The fix for a conflict, where one is due: a task of the goal, or a task cut from the work's tip — that tip its base,
 *  which is how its landing knows the work it carried had not moved since. */
const fileFix = (d: LandFixDeps, e: Of<'merge.conflicted'>): void => {
  const row = workOf(d.store, e.workId);
  if (e.yours === true || row === null || nextFix(d.store, row, e.tip).kind !== 'file') return;
  const brief = fixBrief({ goalId: row.kind === 'goal' ? row.id : '', taskId: row.id, branch: e.into, files: e.files, intent: parseBriefLine(row.brief).task, was: row.kind === 'task' ? row.brief : '', marker: markerOf(row), whose: label(row), at: e.tip.slice(0, SHORT) });
  const origin: Origin = { kind: 'land', ref: row.id, facts: { tip: e.tip, files: e.files } };
  if (row.kind === 'goal') {
    d.tasks.join(row.id, brief, 'implement', { dependsOn: [], origin });
    return;
  }
  // It brings the branch the work was going into into it, and lands there (task row 123).
  // It spends the request of the work it brings in (`accounting-parent.ts fileChild`).
  const filed = fileChild(d.store, row, () => d.store.addTaskFrom(origin, brief, 'implement'));
  if (!filed.ok) return;
  d.store.updateTask(filed.value, { dependsOn: JSON.stringify([row.id]), base: e.from, landsOn: e.into });
  d.bus.emit({ type: 'task.created', taskId: filed.value, brief, compiled: null, ...filedAs(taskIn(d.store, filed.value)) });
  d.tasks.start(filed.value, brief, 'implement', { from: e.from });
};

/** **A fix landed: so did the work it was cut from**, if that work has not moved since — whichever way the fix landed: a
 *  squash, the default for a task, leaves no ancestry to read (the review of row 102). */
const finishedAt = async (repo: string, row: Work, cut: string): Promise<boolean> =>
  finishedForMerge(row) && (await tipOf(repo, row.branch, row.base)) === cut;

/** A work its fix carried, said merged — false where its row could not be saved. Taken with the fix: what landed is the
 *  fix's merge of your branch into the work, checked by the fix's own completion, so that version is the work's final
 *  too, the very file the fix's own take keeps, and never the work's draft from before the conflict (the second review of
 *  PR #513: two finals for one take, one never landed). A goal keeps nothing yet (`kept-saved.ts saveFinal`). */
const landedWith = async (d: LandFixDeps, row: Work, e: Of<'task.merged'>, fixId: string): Promise<boolean> => {
  const saved = markMerged(d, row, { files: [], auto: e.auto, sha: '', into: e.into ?? '' });
  if (!rowSaved(d.bus, row.id, saved)) return false;
  if (row.kind === 'task') await whileMerging(row.id, async () => saveFinal(d, d.repo, row, { tip: await tipOf(d.repo, e.branch), with: [fixId] }));
  return true;
};

const carried = async (d: LandFixDeps, e: Of<'task.merged'>): Promise<void> => {
  const fix = taskIn(d.store, e.taskId);
  const cut = fix?.base ?? '';
  if (fix === undefined || !isFrom(fix, 'land') || cut === '') return;
  for (const row of idsOf(fix.dependsOn).flatMap((id) => workOf(d.store, id) ?? [])) {
    if (!(await finishedAt(d.repo, row, cut))) continue;
    if (!(await landedWith(d, row, e, fix.id))) return;
  }
};

/** Whether the fix is landing itself: merging, in the merge queue or on an open pull request — or the store cannot say. */
const landing = (store: Store, fix: TaskRow): boolean => {
  const pr = store.prOf(fix.id);
  return stillMerging(fix.id) || rowWait(fix)?.kind === 'evidence' || !pr.ok || WATCHED.has(pr.value?.state ?? '') || pr.value?.state === 'stopped';
};

/** A work's own fix not over yet, and not asked to stop. A goal's fix is the goal's. */
const open = (fix: TaskRow): boolean =>
  isFrom(fix, 'land') && fix.goalId === null && (fix.stopReason ?? '') === '' && (fix.state === 'done' || !endedForStop(fix.state));

/** **The open fixes of work that has merged without them.** `just` is work whose merge was said this moment; any other is
 *  read back from its row, and there a fix you resumed after a stop is yours and goes on. */
const overtaken = (store: Store, just = ''): readonly { readonly fix: TaskRow; readonly work: string }[] =>
  taskRows(store).filter(open).flatMap((fix) => {
    const work = fix.origin?.ref ?? '';
    const resumed = work !== just && taskStopRevision(fix) > 0;
    return !resumed && taskIn(store, work)?.state === 'merged' && !landing(store, fix) ? [{ fix, work }] : [];
  });

/** A finished fix closed where it stands, any other stopped as `/kill` stops it: its report and its branch stay. */
const endFix = (d: LandFixDeps, { fix, work }: ReturnType<typeof overtaken>[number]): void => {
  const why = `${STOPPED_BY_BRIEFY}: its work landed without it: task #${work} is merged, so nothing is left to bring in${(fix.branch ?? '') === '' ? '' : `; its branch ${fix.branch ?? ''} is kept`}`;
  if (fix.state === 'done') {
    const revision = taskStopRevision(fix);
    rowSaved(d.bus, fix.id, moveTask(d, { id: fix.id, expectedState: 'done', expectedStopRevision: revision }, { state: 'failed', fromStates: ['done'], summary: why, lastAction: '', stopReason: why, stopRevision: revision + 1 }, { type: 'task.failed', message: why }));
    return;
  }
  const stopped = d.tasks.kill(fix.id, why);
  if (!stopped.ok) log(`fix #${fix.id} of merged task #${work} could not be stopped, and is asked again after the next turn: ${stopped.error}`);
};

/** Files the fix for every conflict a merge meets, lands what a fix carried, says merged what landed outside Briefy
 *  (`landed.ts`) — after each turn, where your landing branch moved — and ends the fixes of work that landed without them. */
export const createLandFix = (d: LandFixDeps): { readonly stop: () => void } => {
  // A bare folder has no branch for anything to land on.
  if (d.repo === '') return { stop: () => undefined };
  let seen = '';
  // Behind any merge under way, and after git is read: a fix you merged by hand is merged itself, never ended.
  const sweep = (just = ''): Promise<void> =>
    oneAtATime(d.repo, async () => {
      const swept = await sweptOnto(d, seen);
      if (!swept.ok) {
        log(`the sweep after a turn in ${d.repo} could not read a finished row, and reads it again after the next: ${swept.error.message}`);
        return;
      }
      seen = swept.value;
      for (const o of overtaken(d.store, just)) endFix(d, o);
    });
  // A merge said while no daemon listened.
  if (overtaken(d.store).length > 0) void sweep();
  return {
    stop: d.bus.subscribe((e) => {
      if (e.type === 'merge.conflicted') fileFix(d, e);
      else if (e.type === 'turn.done') void sweep();
      if (e.type !== 'task.merged') return;
      void carried(d, e);
      if (overtaken(d.store, e.taskId).length > 0) void sweep(e.taskId);
    }),
  };
};
