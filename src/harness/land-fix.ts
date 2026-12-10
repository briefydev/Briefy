// **Work that conflicts on its way into your branch is resolved, never handed back** (task row 102). Two filmed demos:
// the take card said "taken into your branch" while Codex's work conflicted and never landed, and `/merge g3` stopped on a
// conflict the chat then settled by hand in one turn. Briefy resolved conflicts going into a goal's branch
// (`landing.ts`) and on a pull request (`pr-fix.ts`); the last step, into your branch, said "aborted" and stopped there.
//
// Every merge door goes through `mergeTask` — a typed `/merge`, the take card, full-auto, a race. Refused on a conflict,
// it names every path that conflicts and emits `merge.conflicted`, and this files the fix: a task that brings your
// branch into the work and keeps both sides — on a goal, a task of the goal; on a task's or an agent's work, a task cut
// from its tip. A new fix only where the last is spent and your branch has moved since, three at most, and never a fix of
// a fix: no loop. A fix that lands carries the work it was cut from, if that work has not moved since. A repo that lands
// by rebase is told the conflict is its own: a fix that merges your branch in cannot be rebased on it.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { EventBus, Stamped } from '../core/events.js';
import { parseBriefLine } from '../core/intent.js';
import { log } from '../core/log.js';
import { tryCatch } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { preferencesFor } from '../memory/preferences.js';
import { taskIn, taskRows, type Store } from '../memory/store.js';
import type { TaskControls } from '../tools/types.js';
import { fixBrief } from './integrate.js';
import { idsOf, TERMINAL } from './landing.js';
import { finishedForMerge, label, markMerged, sweptOnto, tipOf, whileMerging, workOf, type Landable, type Work } from './landed.js';
import { ABORTED } from './merge-into.js';
import { wayFor } from './merge-way.js';
import { rowSaved } from './row-news.js';
import { fileChild } from './accounting-parent.js';
import { saveFinal } from './kept-saved.js';

const run = promisify(execFile);
const SHOWN = 8;
/** Fixes for one work at most: past them, what still conflicts is yours. */
const FIX_LIMIT = 3;
const SHORT = 12;
type Of<K extends Stamped['type']> = Extract<Stamped, { readonly type: K }>;

/** **Every path `branch` conflicts in against `onto`**, read without touching a checkout (`git merge-tree`): the refusal
 *  kept git's last two lines, and named one file of the four that conflicted. Exit 1 is a conflict; its first line is
 *  the tree, the rest are the paths. */
export const conflictsIn = async (repo: string, onto: string, branch: string): Promise<readonly string[]> => {
  const r = await tryCatch(() => run('git', ['-C', repo, 'merge-tree', '--write-tree', '--name-only', '--no-messages', onto, branch]));
  if (r.ok) return [];
  const out: unknown = Object.fromEntries(Object.entries(r.error))['stdout'];
  return [...new Set((typeof out === 'string' ? out : '').split('\n').slice(1).map((l) => l.trim()).filter((l) => l !== ''))];
};

/** What makes a fix recognisable without a column of its own: the work it is for in its first words, and the tip of
 *  your branch it was filed against (`fixBrief` `at`). */
export const LAND_MARKER = 'Bring your branch into this work';
const markerOf = (row: Landable): string => `${LAND_MARKER} (${label(row)})`;
const AT = /` \(at ([0-9a-f]+)\) in this checkout conflicts/u;

/** A goal's fix that finished has landed on the goal's branch; a task's is the way its work lands until it is merged. */
const onItsWay = (row: Landable, state: string): boolean => (row.kind === 'goal' ? !TERMINAL.has(state) : state === 'done' || !TERMINAL.has(state));

type Next = { readonly kind: 'going'; readonly id: string } | { readonly kind: 'file' | 'yours' };

/** The fix that settles this landing now: one still on its way; else a new one, where the last was spent on another tip
 *  of your branch and fewer than `FIX_LIMIT` were filed; else yours. */
const nextFix = (store: Pick<Store, 'tasks'>, row: Work, tip: string): Next => {
  if (row.brief.includes(LAND_MARKER)) return { kind: 'yours' };
  // A fix's brief starts with its marker; a review of one quotes it further in, and is no fix (g162, 2026-10-28: two
  // reviews of its one fix counted, and its next conflict was left to you).
  const fixes = taskRows(store).filter((r) => r.brief.startsWith(markerOf(row)));
  const going = fixes.find((f) => onItsWay(row, f.state));
  if (going !== undefined) return { kind: 'going', id: going.id };
  const last = fixes.at(-1);
  return fixes.length < FIX_LIMIT && (last === undefined || AT.exec(last.brief)?.[1] !== tip.slice(0, SHORT)) ? { kind: 'file' } : { kind: 'yours' };
};

/** Who settles the conflict, in the words the refusal ends on. */
const settledBy = (row: Work, onto: string, next: Next): string => {
  if (next.kind !== 'going') return `it is yours: \`git merge ${row.branch}\` in your checkout and keep both sides — /diff ${row.id} reads it`;
  // The command closes the line, so the chat's chip is the fix's merge, never the refused one (the sixth walk, 2026-11-29).
  const lands = row.kind === 'goal' ? `; goal ${row.id} checks itself again, then /merge ${row.id}` : ` — /merge ${next.id} lands both once it is checked and reviewed`;
  return `task #${next.id} brings ${onto} into it and keeps both sides${lands}`;
};

const pathsSaid = (files: readonly string[]): string => `${files.slice(0, SHOWN).join(', ')}${files.length > SHOWN ? ` and ${String(files.length - SHOWN)} more` : ''}`;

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
  const yours = files.length === 0 || (await wayFor(repo, row, preferencesFor(deps.store, repo).way?.value ?? null)) === 'rebase';
  const [tip, from] = await Promise.all([tipOf(repo, onto), tipOf(repo, row.branch)]);
  // Kept on a rebase too: a boot with both tips unchanged waits on it, never merging and saying it again.
  deps.bus.emit({ type: 'merge.conflicted', workId: row.id, into: onto, files: [...files], tip, from, ...(yours ? { yours: true as const } : {}) });
  if (files.length === 0) return said;
  const head = `${label(row)} did not merge — it conflicts with ${onto} in ${pathsSaid(files)}`;
  if (yours) return `${head} · this repo lands work by rebase, so it is yours: \`git rebase ${onto}\` on ${row.branch}, then /merge ${row.id}`;
  return `${head} · ${settledBy(work, onto, nextFix(deps.store, work, tip))}`;
};

export type LandFixDeps = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly repo: string;
  readonly tasks: Pick<TaskControls, 'start' | 'join'>;
};

/** The fix for a conflict, where one is due: a task of the goal, or a task cut from the work's tip — that tip its base,
 *  which is how its landing knows the work it carried had not moved since. */
const fileFix = (d: LandFixDeps, e: Of<'merge.conflicted'>): void => {
  const row = workOf(d.store, e.workId);
  if (e.yours === true || row === null || nextFix(d.store, row, e.tip).kind !== 'file') return;
  const brief = fixBrief({ goalId: row.kind === 'goal' ? row.id : '', taskId: row.id, branch: e.into, files: e.files, intent: parseBriefLine(row.brief).task, was: row.kind === 'task' ? row.brief : '', marker: markerOf(row), whose: label(row), at: e.tip.slice(0, SHORT) });
  if (row.kind === 'goal') {
    d.tasks.join(row.id, brief, 'implement');
    return;
  }
  // It brings the branch the work was going into into it, and lands there (task row 123).
  // It spends the request of the work it brings in (`accounting-parent.ts fileChild`).
  const filed = fileChild(d.store, row, () => d.store.addTask(brief, 'implement'));
  if (!filed.ok) return;
  d.store.updateTask(filed.value, { dependsOn: JSON.stringify([row.id]), base: e.from, landsOn: e.into });
  d.bus.emit({ type: 'task.created', taskId: filed.value, brief, compiled: null });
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
  if (fix?.brief.includes(LAND_MARKER) !== true || cut === '') return;
  for (const row of idsOf(fix.dependsOn).flatMap((id) => workOf(d.store, id) ?? [])) {
    if (!(await finishedAt(d.repo, row, cut))) continue;
    if (!(await landedWith(d, row, e, fix.id))) return;
  }
};

/** Files the fix for every conflict a merge meets, lands what a fix carried, and — after each turn, where your landing
 *  branch moved — says merged what landed outside Briefy (`landed.ts`). */
export const createLandFix = (d: LandFixDeps): { readonly stop: () => void } => {
  // A bare folder has no branch for anything to land on.
  if (d.repo === '') return { stop: () => undefined };
  let seen = '';
  const sweep = (): Promise<void> =>
    oneAtATime(d.repo, async () => {
      const swept = await sweptOnto(d, seen);
      if (swept.ok) seen = swept.value;
      else log(`the sweep after a turn in ${d.repo} could not read a finished row, and reads it again after the next: ${swept.error.message}`);
    });
  return {
    stop: d.bus.subscribe((e) => {
      if (e.type === 'merge.conflicted') fileFix(d, e);
      else if (e.type === 'task.merged') void carried(d, e);
      else if (e.type === 'turn.done') void sweep();
    }),
  };
};
