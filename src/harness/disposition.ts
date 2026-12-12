import { cachedCleanReviewHold } from './clean-review-record.js';
// Disposition (M16 16.4, plan.md 7.6): completion stops being an event to report and becomes a decision.
// Until now every exit from review landed on the developer — blockers filed a fix task, but clean work still
// waited for a typed /merge, and eleven branches stacked up in one afternoon (plan.md 25.11 A10). This module
// is the missing organ. It never weakens a gate: it merges only what every existing gate already passed, only
// under the one profile that means "act on my code without asking", and outward reach is untouched — a merge
// into your own checkout leaves the machine exactly as often as /merge did, which is never.
//
// The take policy degrades with the independence available (16.5): a review by the model that wrote the code
// cannot vouch for it, and a repo whose contract declares no checks has nothing mechanical vouching either —
// both hold, with the reason said on the row rather than a silent nothing.
import { crossPassed } from './race-cross.js';
import type { EventBus, Stamped } from '../core/events.js';
import { attempt, err, tryCatch, type Result } from '../core/result.js';
import { ADAPTER_IDS, collide, identityOf, splitIdentity } from '../workers/adapter.js';
import { taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import { vouchingFor } from './checks.js'; import { noChecks } from './no-checks.js';
import { goalDisposition } from './dispose-goal.js';
import { watchStuck } from './stuck.js';
import type { StartTask } from '../tools/types.js';
import { createRaces, raceOf } from './race.js';
import type { Profile } from './modes.js';
import { findingsOf } from './findings.js';
import { fixedIn, FIX_CAP, REVIEW_FEEDBACK } from './fix-line.js';
import { fixesOf } from './review.js';
import { notReviewed, NOTHING_TO_READ, type Unread } from './review-size.js';
import { blockingIn, blockingOf, mustFixLine } from './severity.js';
import { newestVerdict, onBaseOf, saysUngated, verdictGate } from './nothing-ran.js';
import { git } from '../core/git-output.js';
import { landingOf } from './lands-on.js';
import { heldWorkId, label, tipOf, workOf, type Work } from './landed.js';
import { LAND_MARKER } from './land-fix.js';
import { queueOf } from './merge-queue.js';
import { timedOutOnly } from './verify-scope.js';
import { claimsOf, createRootCause } from './root-cause.js';
import { watchPhases } from './phase-watch.js';
import { REVIEW_UNREAD } from './reviewed.js';
import { dialStill, roundOver, retryOver, type AutoMerge } from './merge-wait.js';
import { watchClean } from './merge-card.js';
import { heldInShadow } from './shadow.js';
import { isGoalId } from '../core/goal.js';
import type { Mode } from '../core/intent.js';
import { publishedAsAsked } from './pr-asked.js'; import { decidedAgain } from './proof-conflict.js';

export type DispositionInput = {
  readonly profile: Profile;
  /** The reviewed task's state at the moment the review lands: only `done` (verified) work is takeable. */
  readonly state: string;
  /** **Everything the review found that stands in the way** (`severity.ts`) — not the fix-task count. This gate
   *  read `blockers`, which counted `severity === 'blocker'` alone, so `full-auto` would take a diff with four
   *  `must-fix` against it and say `no blockers` on the row (T57 row 1). */
  readonly blocking: number;
  /** Every adapter that ran a leg of this task — not just the last one. A task that rotated at 60% of its
   *  window was written by two models, and the row only remembers the second (R20 review, blocker). */
  readonly wroteIt: readonly string[];
  /** The adapter the review ran on; '' when the row does not say. */
  readonly reviewedBy: string;
  /** The writers, named with their model, whose reviewer in the owner's roles is their own model: no other is set up
   *  (`soleModels`). Absent, none: every review by a writer's model holds, the old way. */
  readonly soleModel?: readonly string[];
  /** How many checks the repo's contract declares right now: zero is a note on the take, never a hold (owner, 2026-12-05). */
  readonly declaredChecks: number; /** What the take notes of its checks: none declared (`no-checks.ts`), or none ran; absent, the plain sentence where none are declared. */ readonly note?: string;
  readonly goalId: string | null; /** Briefy's one retry of the must-fix is over (`merge-wait.ts retryOver`): on full-auto a note on the take. */ readonly over?: boolean;
  /** Legacy publishing capability hint, retained for callers. A goal's members always wait for the goal. */
  readonly perTask?: boolean;
};

export type Verdict = { readonly take: boolean; readonly why: string; /** A take's notes, said on its merge line. */ readonly note?: string; /** A take's must-fix left standing: what a goal's take says of it. */ readonly standing?: string; /** Briefy's one retry of its must-fix was over (`retryOver`). */ readonly over?: boolean };

/** **A review on a model that wrote part of this** (decided 2026-11-16, on the plan's "a fresh session can use the same
 *  subscription. Another model is optional"). Where the owner's roles give that writer no other reviewer, a review in a
 *  fresh session on its model is the review there is, and the dial decides as for any task. Where another is set up and
 *  the review still ran on the writer's model, that is a placement fault, said as a note on the merge (`disposeOf`). */
const sameModelOf = (i: DispositionInput): { readonly shared: boolean; readonly who: string } => {
  const shared = i.wroteIt.filter((wrote) => collide(wrote, i.reviewedBy)), held = shared.some((wrote) => !(i.soleModel ?? []).includes(wrote));
  return { shared: shared.length > 0, who: i.reviewedBy === '' || i.wroteIt.length === 0 ? 'cannot tell which model wrote this or which reviewed it' : held ? `reviewed by ${i.reviewedBy}, which also wrote part of this — not independent` : '' };
};

/** The whole policy, pure: every branch returns the sentence the row will carry. */
export const disposeOf = (i: DispositionInput): Verdict => {
  if (i.blocking > 0 && !(i.profile === 'full-auto' && i.over === true)) return { take: false, why: `review found ${mustFixLine(i.blocking)} — they wait for you` };
  if (i.profile !== 'full-auto') return { take: false, why: `profile ${i.profile} — ready to take, /merge lands it` };
  if (i.goalId !== null) return { take: false, why: `part of goal ${i.goalId}, which merges as one` };
  if (i.state !== 'done') return { take: false, why: `the task is ${i.state}, and only verified work merges` };
  return placed(i);
};

/** **How the review was placed, and what checked it, said on the take**: `done` is verified work and only a red of the
 *  project's own declared check holds, so a review that is not independent, and a project with no checks or none that ran,
 *  are notes on the merge, never a hold (owner, 2026-12-05). Every model that touched the diff counts (R20 review). */
const placed = (i: DispositionInput): Verdict => {
  const same = sameModelOf(i), how = same.shared ? 'reviewed in a fresh session of the only model set up' : 'independently reviewed';
  const { who } = same, [said, left] = i.blocking === 0 ? ['no blockers', ''] : ['must-fix noted', `${mustFixLine(i.blocking)} stand unfixed`];
  const notes = [who, i.note ?? (i.declaredChecks === 0 ? noChecks(null) : ''), left].filter((n) => n !== '');
  return { take: true, why: `verified · ${who === '' ? how : 'reviewed'} · ${said} · ${i.declaredChecks === 0 ? 'no checks declared' : 'checks declared'}${notes.map((n) => ` · note: ${n}`).join('')}`, ...(notes.length === 0 ? {} : { note: notes.join(' · ') }), ...(left === '' ? {} : { standing: left }) };
};

/** The writers, known to their model, whose reviewer in the owner's roles collides with them: their own model is the
 *  only one set up. A writer whose model is unknown is never one: it cannot be told apart, so it holds (`collide`). */
const soleModels = (wroteIt: readonly string[], reviewerFor: ((against: string) => string) | undefined): readonly string[] =>
  reviewerFor === undefined ? [] : wroteIt.filter((wrote) => splitIdentity(wrote).model !== '' && collide(wrote, reviewerFor(wrote)));

export type Disposition = { readonly stop: () => void };

/** **A verdict where no check ran vouches for nothing** (row 41, 2026-10-01): a pytest that collected no tests is
 *  `ungated` on the task's row, and a take on the checks the contract *names* would have merged it as a pass — nor one
 *  where only the task's own checks ran (`saysUngated`). **Nor one the judge took over red checks** (step 4, #179:
 *  full-auto merged a task whose `test` read ✗). Held only where the policy would otherwise take it. */
const gateHold = (store: Store, taskId: string, o: { readonly queued: boolean }): string | null => {
  const verdict = newestVerdict(store, taskId);
  // **A check that only ran past its time vouches nothing either way, and where the merge queue takes the merge its
  // whole-suite run is the vouching**: main moves only on its green, and a red sends the work back with its red lines
  // (`queue-out.ts`). On 2026-10-27 58 tasks were accepted with their full test run timed out, and each waited for a
  // person's `/merge` (front-door E5). A check that failed still holds, and so does a merge that goes round the queue.
  if (o.queued && verdict !== undefined && timedOutOnly(verdict.checks)) return null;
  const onBase = onBaseOf(store, taskId), gate = verdictGate(verdict, onBase), work = heldWorkId(store, taskId);
  // A run that ran nothing is no red, nor one whose every red was red on the base first: a note on the take (`verdictOn`), never a hold (owner, 2026-12-05).
  if (gate === null || saysUngated(gate) || onBase !== undefined) return null;
  return `nothing mechanical vouches for this diff: ${gate}, and the judge took it anyway — yours to /merge ${work} or /drop ${work}`;
};
const heldOn = (v: Verdict, hold: string | null): Verdict => (v.take && hold !== null ? { take: false, why: hold } : v);
/** A review that did not read the change, or whose record no longer matches the work: a note on the take, never a hold. */
const unreadNote = async (o: { readonly store: Store; readonly cwd: string }, row: TaskRow, e: Reviewed): Promise<string | null> => row.review?.state === 'failed' ? REVIEW_UNREAD : e.type === 'task.reviewed' && blockingOf(e) === 0 ? cachedCleanReviewHold(o.store, o.cwd, row, { claimed: true }) : null;
const notesOf = (notes: readonly string[]): { readonly note?: string } => { const said = notes.filter((n) => n !== '').join(' · '); return said === '' ? {} : { note: said }; };

/** What a review says of a task, as the disposition reads it. */
type Reviewed = { readonly type: 'task.reviewed' | 'task.review-accepted'; readonly taskId: string; readonly adapter: string; readonly blockers: number; readonly blocking: number; readonly reviewTaskId: string; readonly fixTaskId: string; readonly inSession?: true | undefined };
/** Acceptance authorizes disposition; it supplies no new reviewer evidence. */
const dispositionReview = (e: Stamped): Reviewed | undefined => e.type === 'task.review-accepted' ? { ...e, blockers: 0, blocking: 0, fixTaskId: '' } : e.type === 'task.reviewed' ? e : undefined;
type Conflict = Extract<Stamped, { readonly type: 'merge.conflicted' }>;
/** How many of the newest reviews a restart reads back: a day's worth of tasks on a busy repo. */
const RESUME_READ = 200;

/** **What a lost run left where nothing will pick it up** (`resumeFinished`): each task's newest review, of work still done,
 *  clear of blockers, past its round (`merge-wait.ts roundOver`) or back from its session, with no PR (`hasPr` true where one is kept or the store cannot say). */
export const unfinishedOf = (reviews: readonly Stamped[], rows: readonly TaskRow[], hasPr: (taskId: string) => boolean): readonly Reviewed[] => {
  const newest = new Map<string, Reviewed>();
  for (const e of reviews) { const review = dispositionReview(e); if (review !== undefined) newest.set(review.taskId, review); }
  return [...newest.values()].filter((e) => rows.find((r) => r.id === e.taskId)?.state === 'done' && (blockingOf(e) === 0 || e.inSession === true || roundOver((id) => rows.find((r) => r.id === id), e)) && !hasPr(e.taskId));
};

export type DispositionOptions = {
  readonly store: Store;
  readonly bus: EventBus; /** The card a race of results to look at asks you on (`race.ts`). */ readonly pick?: import('./race.js').Pick;
  /** The repo checkout the merge lands in, and where the checks contract is read. */
  readonly cwd: string;
  readonly profile: () => Profile;
  /** The dial reads full-auto and shadow holds it (`shadow.ts inForce`): a take it would have made is said on its row, never silent. */
  readonly shadowed?: () => boolean;
  /** `mergeTask`, injected so the policy is testable without a git repo; it reads `by.dial` again before the branch moves. */
  readonly merge: AutoMerge;
  /** The reviewer the owner's roles give a writer, as the review loop asks it (`boot.ts`). Absent — a test — and a
   *  review by a writer's own model always holds. */
  readonly reviewerFor?: (against: string) => string;
  /** The front's filing door: a failure the second task fails on files one task for its cause (`root-cause.ts`).
   *  Absent — a test — and nothing is filed. */
  readonly file?: (line: string) => Promise<string>;
  /** The shared boot this repo is attached to: a root-cause mark filed in any of its repos is filed once (`root-cause.ts
   *  claimsOf`). Absent — a test — and this repo's filer holds its own. */
  readonly daemon?: object;
  /** Merge host failures carry their exact evidence through the normal task resume door. */
  readonly resume?: (taskId: string, evidence: string, by: 'briefy') => Promise<Result<string, string>>;
  /** One more task on a goal (`goal-stack.ts joinGoal`): what a goal the queue sent back goes back to work with. */
  readonly join?: (goalId: string, brief: string, mode: Mode) => Result<string, string>;
  /** Existing publishing capability callback, including repo creation where the goal asked for it.
   *  Retained for callers; publishing capability never releases a goal member on its own. */
  readonly perTask?: (goalId: string) => Promise<boolean>;
  /** The repo whose reviews a restart reads back (`resumeFinished`); absent — a test — and nothing is read. */
  readonly repo?: string;
  /** Where a large task's second attempt starts (`race.ts`, S3); absent — a test — and none is filed. */
  readonly start?: StartTask;
  /** `/pr` with nobody to ask: the pull request a request asked for, once its review passed (`pr-asked.ts`). */ readonly publish?: (taskId: string) => Promise<Result<string, string>>;
};

/** Which identities actually ran this task, from the usage the ledger already keeps: one row per leg, and a
 *  worker's id is `<adapter>-<n>`, so the set falls out of it without a schema change. `row.adapter` alone is
 *  "who ran it last" — rotation overwrites it (`tasks.ts:89`), which is how a self-review slipped through the
 *  first version of this gate.
 *
 *  **`row.model` is the same trap and was very nearly the second version's.** It is overwritten by every usage
 *  event, so it is the *last* leg's model; pairing it with each adapter that ran would stamp one leg's model
 *  onto another leg's adapter and invent an identity that never existed — and an invented identity does not
 *  collide, so full-auto would merge a genuine self-review (R20 review, and the same blocker twice).
 *
 *  So the model is only used where it is known to belong: the adapter that ran *last* is the one `row.model`
 *  describes. Every other adapter that touched this task is named without a model, which fails closed — a bare
 *  adapter collides with any identity of that adapter, which is exactly the old, safe behaviour. */
const ranOn = (store: Store, row: TaskRow): readonly string[] => {
  // A re-checked fix is taken into the task it fixes (`recheck.ts`), so whoever wrote the fix wrote this diff too.
  const fixes = fixesOf(store, row.id);
  const legs = [row, ...fixes].flatMap((r) => {
    const used = store.usage({ taskId: r.id });
    return used.ok ? used.value : [];
  });
  const named = [...legs.map((u) => u.workerId), ...[row, ...fixes].flatMap((r) => (r.adapter === null ? [] : [r.adapter]))];
  const adapters = ADAPTER_IDS.filter((id) => named.some((w) => w === id || w.startsWith(`${id}-`)));
  const last = row.adapter;
  const model = row.model ?? '';
  return [...new Set(adapters.map((id) => (id === last && model !== '' ? identityOf(id, model) : id)))];
};

/** The review's own identity, to the same precision as the worker's: the adapter from the event, and the model
 *  from the review task's row. Without the model this compares an adapter to an adapter and calls two different
 *  models the same thing (A11). */
const reviewerIdentity = (store: Store, reviewTaskId: string, adapter: string): string => identityOf(adapter, taskIn(store, reviewTaskId)?.model ?? '');

/** A hold is only worth a line when full-auto raised the expectation of a take; on every other dial the ⇡ row
 *  is already the promise, and narrating it would be noise (R24). */
const surprising = (profile: Profile, blocking: number): boolean => profile === 'full-auto' && blocking === 0;

/** **Where the work stands, once Briefy has done all it will do** (2026-09-22 drive, row 5): which task stopped, what
 *  stands against it, what its fix did, and the commands that finish it by hand — said, never a silent hold. On
 *  full-auto, must-fix past Briefy's one retry are a note on the take instead (`retryOver`). */
/** **The endings that produce no review at all** (row 5, second half): no change to read (`review-size.ts`), a review waived — a trivial task's, which
 *  nothing reads (`review-size.ts notReviewed`); the drive's own task #3, `review: none`, then never merged and never
 *  mentioned — and `/review off`.
 *  Said in the ending's own words, because the sentences the policy already had are false of both: who wrote the
 *  change is known exactly, and what is missing is that nothing *else* read it. */
const whyUnread = (of: TaskRow, unread: Unread): string =>
  unread === 'waived' ? notReviewed(of.brief) : unread === 'off' ? 'nothing read this change: the review dial is off' : NOTHING_TO_READ[unread];

/** The commands the ending leaves: work nobody read can still be read, and one command buys that — not where there is no
 *  change to read, nor a merge where its files are the landing branch's: a squash, a task's own way, has nothing to commit. */
const doorsLeft = (id: string, lands: string, unread: Unread | null): readonly string[] => {
  if (unread === 'unchanged') return [`/drop ${id} gives its checkout back`];
  const review = unread === null || unread === 'quiet' ? [] : [`/review ${id} buys one`];
  return [...review, `/merge ${lands} lands the work`];
};

const standsAt = (of: TaskRow, fix: TaskRow | null, blocking: number, unread: Unread | null): string => {
  const landed = fix !== null && fix.state === 'done';
  return [
    'handed back — nothing more will happen to this on its own',
    ...(unread === null ? [] : [whyUnread(of, unread)]),
    ...(blocking === 0 ? [] : [`${mustFixLine(blocking)} ${fix === null ? 'were found and the fix round is spent' : landed ? `still stand after fix #${fix.id} and its re-check` : `were found; fix #${fix.id} ${fix.state}`}`]),
    `/report ${of.id} has ${blocking === 0 ? 'the detail' : 'them'}`,
    ...doorsLeft(of.id, landed ? fix.id : of.id, unread),
  ].join(' · ');
};

/** A reviewed task this loop decides — not an attempt in a race, which is the race's to take or leave (`race.ts`: only
 *  the best of them goes out), and not a room, whose work is its driver's on its ready card, whatever the dial
 *  (`room-done.ts`). */
const ours = (row: TaskRow | undefined): row is TaskRow => row !== undefined && raceOf(row.brief) === null && row.room === '';

/** A fix that landed after the last conflict permits one new try, even where neither tip moved. */
const fixedSince = (store: Store, row: Work, conflict: Conflict): boolean =>
  taskRows(store).some((fix) => {
    if (fix.state !== 'merged' || !fix.brief.startsWith(`${LAND_MARKER} (${label(row)})`)) return false;
    const landed = store.events(fix.id, 1, ['task.merged']);
    return landed.ok && landed.value.some((e) => e.type === 'task.merged' && e.seq > conflict.seq && e.into === conflict.into);
  });

export const createDisposition = (o: DispositionOptions): Disposition => {
  // **What each of a goal's tasks would have been taken on** (T71). The task policy already answers for them —
  // it just answers "part of goal g1" — so it is asked a second time with `goalId: null`, and that answer is
  // what `dispose-goal.ts` reads when the goal reports. One pure function, two readings; never a second policy
  // that could come to disagree with this one about what an independent review is (R7).
  const wouldTake = new Map<string, Verdict>();
  // Conflicts are already durable, including both tips. Keep the newest per work, without a recency window that
  // would make an old unchanged conflict new again after enough other tasks landed.
  const history = o.store.recent(['merge.conflicted'], Number.MAX_SAFE_INTEGER, o.repo ?? o.cwd);
  const conflicts = new Map<string, Conflict>();
  for (const e of history.ok ? history.value : []) if (e.type === 'merge.conflicted') conflicts.set(e.workId, e);
  const unchangedConflict = async (taskId: string): Promise<boolean> => {
    const conflict = conflicts.get(taskId);
    const row = workOf(o.store, taskId);
    if (conflict === undefined || row === null || conflict.tip === '' || conflict.from === '') return false;
    const onto = await landingOf({ store: o.store, repo: o.cwd }, row);
    if (!onto.ok || onto.value !== conflict.into || fixedSince(o.store, row, conflict)) return false;
    const [tip, from] = await Promise.all([tipOf(o.cwd, onto.value), tipOf(o.cwd, row.branch)]);
    return tip === conflict.tip && from === conflict.from;
  };
  /** One string, both surfaces: an open client reads the event and a re-attaching one seeds from the row, and
   *  they said different things when the row wore a prefix the event did not (R20 review). */
  const say = (taskId: string, said: string, kind: 'no-take' | 'shadow-held' = 'no-take'): void => {
    o.store.updateTask(taskId, { lastAction: said });
    o.bus.emit({ type: 'task.alert', taskId, kind, detail: said });
  };
  const held = (taskId: string, why: string): void => { say(taskId, `not taken — ${why}`); };
  const heldOnce = (taskId: string, why: string): void => { if (taskIn(o.store, taskId)?.lastAction !== `not taken — ${why}`) held(taskId, why); };
  /** The closing word, said once, at the moment nothing more will happen to this task (row 5) — not again at a restart. */
  const stands = (of: TaskRow, fix: TaskRow | null, unread: Unread | null = null): void => {
    const line = standsAt(of, fix, blockingIn(findingsOf(o.store, of.id)).length, unread);
    if (!of.lastAction.includes(FIX_CAP) && of.lastAction !== line) say(of.id, line);
  };
  /** The legacy callback prepares the repo; publication policy never depends on its result. */
  const prepareGoal = async (row: TaskRow): Promise<void> => { if (row.goalId !== null) await o.perTask?.(row.goalId); };
  /** An empty fix identity can mean the findings went back into this task's own session (decision 22). Delivery may
   *  have waited, started or failed while the verdict read its gates: narrate from the current row. */
  const standReviewed = (row: TaskRow): void => {
    const current = taskIn(o.store, row.id) ?? row;
    const feedback = fixedIn(o.store, current) ?? current;
    // A goal's own task is the goal's to land and to say (`dispose-goal.ts`): never handed back with a /merge of its own.
    if (
      current.goalId !== null || ['queued', 'running', 'verifying'].includes(feedback.state) ||
      (feedback.state === 'done' && feedback.lastAction.startsWith(`${REVIEW_FEEDBACK} pending`)) ||
      feedback.lastAction.startsWith(`${REVIEW_FEEDBACK} could not continue`)
    ) return;
    stands(current, fixesOf(o.store, current.id).at(-1) ?? null); // the closing word names what its last fix did
  };
  /** The verdict on a reviewed task of this repo's, or null for one that is not the loop's (a room's, a race's). */
  const verdictFor = async (e: Reviewed): Promise<{ readonly row: TaskRow; readonly verdict: Verdict } | null> => {
    const row: TaskRow | undefined = taskIn(o.store, e.taskId);
    return ours(row) ? { row, verdict: await verdictOn(row, e) } : null;
  };
  /** The policy's verdict on `row` as `e` reviewed it, with the holds the policy's inputs do not carry. */
  const verdictOn = async (row: TaskRow, e: Reviewed): Promise<Verdict> => {
    const vouching = await vouchingFor(o.cwd, row.branch), ran = verdictGate(newestVerdict(o.store, row.id), onBaseOf(o.store, row.id));
    const hold = gateHold(o.store, row.id, { queued: await queueTakes(row.id) }), unread = await unreadNote(o, row, e), wroteIt = ranOn(o.store, row);
    const input = {
      profile: o.profile(),
      state: row.state,
      blocking: blockingOf(e), over: blockingOf(e) > 0 && await retryOver(o.cwd, o.store, row, e),
      wroteIt,
      reviewedBy: reviewerIdentity(o.store, e.reviewTaskId, e.adapter),
      soleModel: soleModels(wroteIt, o.reviewerFor),
      declaredChecks: vouching, ...notesOf([vouching === 0 ? noChecks(row.landsOn) : ran === null ? '' : saysUngated(ran) ? `${ran} on it` : ran, unread ?? '']),
    };
    if (row.goalId !== null) wouldTake.set(row.id, heldOn(disposeOf({ ...input, goalId: null }), hold));
    await prepareGoal(row);
    return { ...heldOn(disposeOf({ ...input, goalId: row.goalId }), hold), over: input.over };
  };
  /** Whether the merge queue takes this task's merge — asked as the merge itself asks it (`results.ts mergeTask`). */
  const queueTakes = async (id: string): Promise<boolean> => {
    const work = workOf(o.store, id);
    const landing = work === null ? null : await landingOf({ store: o.store, repo: o.cwd }, work);
    return work !== null && landing?.ok === true && (await queueOf({ git, store: o.store }, o.cwd, work, landing.value)).ref !== null;
  };
  /** The merge — or the PR, on a repo that publishes. It enforces its own mechanics — a dirty checkout, a conflict — and
   *  a refusal or a throw there is a hold with the mechanic's own words on the row, never a crash and never a silent nothing. */
  const taken = async (taskId: string, note?: string): Promise<void> => {
    if (await unchangedConflict(taskId) || taskIn(o.store, taskId)?.state === 'merged') return;
    const merged = await tryCatch(() => merge(taskId, { dial: dialStill(o.profile, taskId), ...(note === undefined ? {} : { note }) })), refused = merged.ok ? merged.value : err(merged.error.message);
    if (!refused.ok) held(taskId, refused.error);
  };
  /** Every unattended take your unsaved changes held — a task, a race's winner, a goal — is made again once they change. */
  const clean = watchClean(() => git(o.cwd, ['status', '--porcelain']));
  const merge: AutoMerge = async (id, by) => {
    const merged = await o.merge(id, by);
    if (!merged.ok) void clean.held(id, merged.error, () => { if (isGoalId(id)) goals.again(id); else void taken(id, by?.note); });
    return merged;
  };
  /** What a verdict that takes nothing leaves said — past its retry a must-fix is a note, so the hold it names is said. It
   *  tried nothing, so words the row carries already are not said again (430 stored repeats, 2026-12-08). */
  const notTaken = (row: TaskRow, verdict: Verdict, e: Reviewed): void => {
    if (surprising(o.profile(), verdict.over === true ? 0 : blockingOf(e))) heldOnce(e.taskId, verdict.why);
    // Shadow's hold goes on the row alone — `shadow-held`, which the live row takes and the chat never says: the done line
    // already offered `/merge N` (`shadow.ts heldInShadow`).
    else if (o.shadowed?.() === true && row.goalId === null && blockingOf(e) === 0) say(e.taskId, `not taken — ${heldInShadow(e.taskId)}`, 'shadow-held');
    else if (o.profile() === 'full-auto' && roundOver((id) => taskIn(o.store, id), e)) standReviewed(row);
  };
  const decideOnce = async (e: Reviewed): Promise<void> => {
    const decided = taskIn(o.store, e.taskId)?.state === 'merged' ? null : await verdictFor(e);
    if (decided === null) return;
    if (!decided.verdict.take) { if (!(await publishedAsAsked(o, decided.row, blockingOf(e)))) notTaken(decided.row, decided.verdict, e); } else await taken(e.taskId, decided.verdict.note);
  };
  /** One decision per task at a time, on the row the one before left; merged work has nothing left to decide (2026-12-10). */
  const deciding = new Map<string, Promise<void>>();
  const decide = (e: Reviewed): Promise<void> => {
    const next = (deciding.get(e.taskId) ?? Promise.resolve()).then(() => decideOnce(e));
    deciding.set(e.taskId, next.catch(() => undefined));
    return next;
  };
  /** A hold from a throw is still a hold: it obeys the same narration rule, and it cannot throw again from inside a
   *  rejection handler and take the daemon with it (R20 review). */
  const heldOnThrow = (e: Reviewed) => (error: unknown): void => {
    if (!surprising(o.profile(), blockingOf(e))) return;
    attempt(() => {
      held(e.taskId, error instanceof Error ? error.message : String(error));
    });
  };
  /** **A restart loses nothing finished** (proof run 18, 2026-09-30): a review is an event nothing reads twice, so at start
   *  the newest review of each task `unfinishedOf` picks decides it once more. An unchanged conflict waits on its first
   *  refusal's fix; a PR the lost run half made is adopted by its branch, not opened twice (`pr-open.ts`). */
  const resumeFinished = (): void => {
    if (o.repo === undefined || o.profile() !== 'full-auto') return;
    const read = o.store.recent(['task.reviewed', 'task.review-accepted'], RESUME_READ, o.repo);
    for (const e of unfinishedOf(read.ok ? read.value : [], taskRows(o.store), hasPr)) void (e.inSession === true ? again(e.taskId) : decide(e)).catch(heldOnThrow(e));
  };
  /** A PR kept for the task, or a store that cannot say: its watch lands the work and answers its fixes (`pr-fix.ts`). */
  const hasPr = (id: string): boolean => { const pr = o.store.prOf(id); return !pr.ok || pr.value !== null; };
  const again = (taskId: string): Promise<void> => decidedAgain({ store: o.store, cwd: o.cwd, ours, newest: newestReview, decide: (r) => decide(r).catch(heldOnThrow(r)) }, taskId);
  /** A task's newest stored review, in the window `resumeFinished` reads. */
  const newestReview = (taskId: string): Reviewed | undefined => {
    const read = o.store.recent(['task.reviewed', 'task.review-accepted'], RESUME_READ, o.repo);
    return (read.ok ? read.value : []).map(dispositionReview).findLast((e) => e?.taskId === taskId);
  };
  /** **A goal's task reviewed before this daemon started is read back, never held for it** (2026-10-28: take-main
   *  restarts the daemon after every landing, and g186, g164, g165 and g175 each finished on full-auto and waited for a
   *  person's /merge on "was reviewed before this daemon started"): its newest stored review decides it once more, in
   *  the window `resumeFinished` reads for a lone task. */
  const goalTaskVerdict = async (taskId: string): Promise<Verdict | undefined> => {
    const newest = wouldTake.has(taskId) ? undefined : newestReview(taskId);
    if (newest !== undefined) await verdictFor(newest);
    return wouldTake.get(taskId);
  };
  /** **A race's winner is taken as a lone task is** (2026-11-16): `race.ts` merged it on any dial, never asking the dial
   *  again and past every hold of `disposeOf` — on a repo that publishes, a PR opened with its must-fix standing. Now its
   *  newest review gets the same verdict, and the dial is read again before the branch moves (`taken`). */
  const wonRace = async (taskId: string): Promise<Result<string, string>> => {
    const [row, review] = [taskIn(o.store, taskId), newestReview(taskId)];
    if (row === undefined || review === undefined) return err(`nothing read this change — /review ${taskId} buys one, /merge ${taskId} lands it`);
    const verdict = await tryCatch(() => verdictOn(row, review));
    if (!verdict.ok || !verdict.value.take) return err(verdict.ok ? verdict.value.why : verdict.error.message);
    return merge(taskId, { dial: dialStill(o.profile, taskId) });
  };
  // The goal half of the same decision (T71), wired here because it reads this one's verdicts and says a hold in
  // the same two ways.
  const goals = goalDisposition({ ...o, merge, taskVerdict: goalTaskVerdict });
  // The roads nobody has found yet (`stuck.ts`): finished work this loop neither took nor spoke of is said anyway.
  const stuck = watchStuck({ store: o.store, bus: o.bus, profile: o.profile });
  // A failure that repeats files one task for its cause (`root-cause.ts`, front-door E5).
  // …and a phase over its budget on three landings files one task for its cause too (`phase-watch.ts`, speed principle 5).
  const roots = o.file === undefined || o.repo === undefined ? null : [createRootCause({ store: o.store, bus: o.bus, repo: o.repo, file: o.file, ...(o.daemon === undefined ? {} : { claimed: claimsOf(o.daemon) }) }), watchPhases({ store: o.store, bus: o.bus, repo: o.repo, file: o.file })];
  // Best of N (`race.ts`): each race decided once its attempts have settled, the winner taken as a lone task is.
  const races = createRaces({ store: o.store, bus: o.bus, merge: wonRace, cross: (done) => crossPassed(o.cwd, done), profile: o.profile, ...(o.start === undefined ? {} : { start: o.start }), ...(o.pick === undefined ? {} : { pick: o.pick }) });
  /** A fix that could not finish ends Briefy's one retry (`review.ts REVIEW.fixRounds`): its task is decided again on its
   *  newest review — on full-auto taken, its must-fix the note (owner, 2026-12-05). A fix that landed is re-checked. */
  const fixFailed = (taskId: string): void => {
    const fix = o.profile() === 'full-auto' ? taskIn(o.store, taskId) : undefined, of = fix === undefined ? null : fixedIn(o.store, fix);
    const newest = of === null || hasPr(of.id) ? undefined : newestReview(of.id);
    if (newest !== undefined) void decide(newest).catch(heldOnThrow(newest));
  };
  /** **The third moment** (row 5, second half): a task nothing will read. The two above are what a *review*
   *  produces, and a waived review or an off dial produces none — so the loop was over and said nothing, which
   *  is the drive's task #3 exactly. The review loop names which ending it was (`task.unreviewed`); this is the
   *  same closing word, with the reason nothing read the change in front of it. */
  const nobodyRead = (taskId: string, why: Unread): void => {
    // Work of a kind no review reads ends unread too, and stands no more for it than it did before it said so.
    if (o.profile() !== 'full-auto' || why === 'kind') return;
    const row = taskIn(o.store, taskId);
    // A goal's own task is the goal's to land and to say (`dispose-goal.ts`): it is not handed back, and no /merge is its.
    if (ours(row) && row.goalId === null) void unreadTaken(row, why).catch((error: unknown) => { held(taskId, error instanceof Error ? error.message : String(error)); });
  };
  /** **On full-auto, work nobody read is taken with why as a note** (owner, 2026-12-05: a trivial change was handed back with
   *  nobody asked): never where a declared check is red, a must-fix stands, shadow holds it, or there is no change to land. */
  const unreadTaken = async (row: TaskRow, why: Unread): Promise<void> => {
    const hold = staysUnread(row, why) ? '' : gateHold(o.store, row.id, { queued: await queueTakes(row.id) });
    if (hold === null) await taken(row.id, `${whyUnread(row, why)}${(await vouchingFor(o.cwd, row.branch)) === 0 ? ` · ${noChecks(row.landsOn)}` : ''}`); else stands(row, null, why);
  };
  const staysUnread = (row: TaskRow, why: Unread): boolean => why === 'unchanged' || row.state !== 'done' || o.shadowed?.() === true || blockingIn(findingsOf(o.store, row.id)).length > 0;
  /** Work the queue sent back with its red lines goes back to work on them: a task resumed with them, a goal given one
   *  more task that carries them — a goal is no task to resume, and g161, sent back at 00:58 and 03:26 (2026-10-28), sat
   *  done under "Briefy resumes it with the queue's red lines" with nothing resumed. */
  const sentBack = (id: string, why: string): void => {
    if (isGoalId(id)) o.join?.(id, `Fix what the merge queue found with goal ${id} on main, so the whole suite passes with it:\n${why}`, 'implement');
    else void o.resume?.(id, why, 'briefy');
  };
  const unsubscribe = o.bus.subscribe((e) => {
    if (e.type === 'merge.conflicted') {
      conflicts.set(e.workId, e);
      return;
    }
    if (e.type === 'task.alert' && e.kind === 'queue-out' && e.why !== undefined) {
      sentBack(e.taskId, e.why);
      return;
    }
    if (e.type === 'task.unreviewed') {
      nobodyRead(e.taskId, e.why);
      return;
    }
    if (e.type === 'task.failed') { fixFailed(e.taskId); return; }
    if (e.type === 'task.done') { void again(e.taskId); return; }
    const review = dispositionReview(e);
    if (review !== undefined) void decide(review).catch(heldOnThrow(review));
  });
  resumeFinished();
  return { stop: () => { unsubscribe(); clean.stop(); goals.stop(); stuck.stop(); for (const watch of roots ?? []) watch.stop(); races.stop(); } };
};
