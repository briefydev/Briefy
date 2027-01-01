// **What unfinished work waits on, said where its merge is refused**. A goal reads `running` for the minutes its own
// checks take: were `/merge g1` refused with no word on why, or a failed goal to say `failed` and nothing else, the
// chat would guess a cause that is not the one.
//
// **And what a fix still out holds back**. A re-check's verdict, and the next round's fix, go on the task the fix
// answers to (`review.ts verdict`), so a merge that read only the row it is asked for would land over a must-fix. So
// the merge reads every task it carries — the task a fix fixes, the work a conflict's fix brings in, a goal's tasks —
// and reads it again before the branch moves.
import type { Finding } from '../core/hunks.js'; import type { Stamped } from '../core/events.js';
import { attempt, ok, type Result } from '../core/result.js';
import { taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import { completionEvidence } from '../memory/task-completion.js';
import { goalWork } from '../memory/short-jobs.js';
import { isFrom } from '../memory/work-origin.js';
import { label } from './landed.js';
import { clip, DONE_STATES, idsOf, TERMINAL } from './landing.js';
import { outOfCrew } from './crew.js';
import { paneOf, runningReview } from './findings.js';
import { fixesWhat, clearedBy, clearNewestAt } from './fix-line.js';
import { fixesOf } from './review.js';
import { readAtHead } from './decided-again.js';
import { awaitsGoalJudgment } from '../core/goal-recheck.js';
import { isGoalId } from '../core/goal.js';
import { goalUndone } from '../memory/reversal.js';
import { clearFindings, places, type Standing } from './merge-card.js';
import { blockingIn, mustFixLine } from './severity.js';
import { shortHash } from './identity.js';
import { unreadSaid } from './reviewed.js';
import type { Profile } from '../core/profile.js'; import type { Off } from '../core/cut-off.js';
import { cutHeld } from '../memory/phone-cut.js';
import { removedHolds } from '../memory/removed.js';

type Unfinished = { readonly id: string; readonly kind: 'task' | 'goal'; readonly state: string; readonly report: string | null };
type MergeRow = Unfinished & { readonly summary: string; readonly goalId?: string | null };
type Requested = { readonly auto?: boolean; /** A take's notes, said on its merge line (`disposition.ts`). */ readonly note?: string };
/** How a merge was asked for: `auto` by the disposition, unattended — with `dial`, its dial asked again before the branch
 *  moves (`dialStill`). */
export type MergeBy = Requested & { readonly dial?: () => string | null; /** Why it is not begun, asked as its turn on the repo comes. */ readonly off?: Off | undefined };
/** The disposition's merge (`pr-auto.ts`): publish or merge one row, the dial it was taken on read again by `by.dial`. */
export type AutoMerge = (id: string, by?: Pick<MergeBy, 'dial' | 'note'>) => Promise<Result<string, string>>;

const WHY_CHARS = 400;

const strings = (v: unknown): readonly string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** A failed goal's own words for why (`goals.ts report`): its notes — a red branch with each red check's last words,
 *  work that never reached it — else the tasks that did not finish. */
const whyFailed = (report: string | null): string => {
  const read = attempt((): unknown => JSON.parse(report ?? '{}'));
  const parsed: Record<string, unknown> = read.ok && typeof read.value === 'object' && read.value !== null ? Object.fromEntries(Object.entries(read.value)) : {};
  const notes = strings(parsed['notes']);
  const failed = strings(parsed['tasks']).filter((t) => /^#\S+ (?:failed|blocked)\b/u.test(t));
  const why = [...notes, ...failed].join(' · ');
  return why === '' ? 'its report names no cause' : clip(why, WHY_CHARS);
};

/** Why this row does not merge yet, in what it is waiting on. */
export const unfinishedWhy = (store: Pick<Store, 'tasks' | 'task'>, row: Unfinished): string => {
  if (row.kind === 'task') return `task #${row.id} is ${row.state}; only finished work merges (its report was verified)`;
  if (row.state === 'failed') return `goal ${row.id} failed — ${whyFailed(row.report)} · /report ${row.id} reads it all; /recheck ${row.id} checks its branch again, as work filed on it or a task of it landing does`;
  if (row.state !== 'running') return `goal ${row.id} is ${row.state}; only finished work merges`;
  const working = taskRows(store).filter((t) => goalWork(t, row.id) && !TERMINAL.has(t.state)).map((t) => `#${t.id}`);
  if (working.length > 0) return `goal ${row.id} is still working — ${working.join(', ')} not finished yet; /merge ${row.id} once it reports`;
  return `goal ${row.id} is landing its work and checking its own branch now — /merge ${row.id} once it reports`;
};

/** The user's request alone may settle a completion judgment. Other meanings of awaiting stay as they are. */
export const ownerMergeWord = (row: MergeRow, by: Requested): string =>
  by.auto !== true && row.kind === 'goal' && awaitsGoalJudgment(row)
    ? `Completion judge: ${row.summary.replace(/\s+/gu, ' ').trim()}\nMerging goal ${row.id} on the owner's word.\n`
    : '';

/** The existing row refusal and review hold, with one snapshot of what the branch carries. */
export const mergeWait = (store: Pick<Store, 'tasks' | 'task'>, row: MergeRow, by: Requested & { readonly reviewing?: (taskId: string) => boolean }): string | null => {
  const word = ownerMergeWord(row, by);
  if (row.state !== 'done' && word === '') return unfinishedWhy(store, row);
  // A goal's task brings its siblings too: the goal remains the unit the user merges.
  if (row.kind === 'task' && typeof row.goalId === 'string') return `task #${row.id} belongs to goal ${row.goalId}; its branch carries that goal's other work too — /merge ${row.goalId} (or /diff ${row.id} to read this task alone)`;
  const carried = carriedBy(store, row.id);
  // A task out of the crew is work the goal waits on no longer (`crew.ts outOfCrew`, as `goals.ts` judges it): a
  // removed fix must not refuse the user's `/merge` as "awaiting; only finished work merges".
  if (row.state !== 'done' && carried.some((r) => !DONE_STATES.has(r.state) && !outOfCrew(r))) return unfinishedWhy(store, row);
  return blockerOf(store, { id: row.id, label: label(row) }, { reviewing: by.reviewing, carried, owner: by.auto !== true });
};
/** What the user's /merge says of what was still open on the work it lands — a review running, a fix on its way, a
 *  request changed after its checks: the merge is the user's word, and goes on. */
export const reviewingNote = (store: Pick<Store, 'tasks' | 'task' | 'events' | 'findReceipt'>, id: string, reviewing?: (taskId: string) => boolean): string => {
  const all = taskRows(store), out = [id, ...carriedBy(store, id).map((c) => c.id)].filter((t) => reviewing?.(t) === true || runningReview(all, t) !== undefined);
  const fixes = fixWaits(store, { id, label: `#${id}` }, carriedBy(store, id)), row = taskIn(store, id), since = row === undefined ? null : steeredSince(store, { ...row, kind: 'task' });
  return [...(out.length === 0 ? [] : [`taken while the review of ${out.map((t) => `#${t}`).join(', ')} still ran — what it finds comes after`]), ...fixes.map((f) => `taken on your word: ${f}`), ...(since === null ? [] : [`taken on your word: #${id} was asked for more after its checks ran, and they have not run on that`])].join(' · ');
};

/** A task steered after it finished was verified against an earlier request: its merge waits for a resume, which runs
 *  its checks again. Only the request is asked — the commit is the merged tree's to vouch for (`merge-into.ts gated`),
 *  so a hunk you took back still lands. A goal, and a task with no completion evidence, are not held here. */
const steeredSince = (store: Pick<Store, 'task' | 'events' | 'findReceipt'>, row: MergeRow): string | null => {
  const task = row.kind === 'task' ? taskIn(store, row.id) : undefined;
  const read = attempt(() => task === undefined ? null : completionEvidence(store, task));
  if (!read.ok) return `task #${row.id} did not merge: ${read.error.message}`;
  return read.value?.current === false ? `task #${row.id} did not merge: its request changed after its completion evidence was recorded; nothing landed — /resume ${row.id} has it verified again, then /merge ${row.id}` : null;
};
/** Work whose merge you undid, its own or work its branch carries, with nothing finished or merged on it since: only your
 *  word lands or publishes it again. A history that cannot be read holds it as well. */
export const takenBack = (store: Pick<Store, 'tasks' | 'task' | 'events' | 'recent'>, id: string): string | null => {
  // A goal's events name no task: its own newest outcome says whether its merge was undone, with none of its parts carried.
  const own = isGoalId(id) ? goalUndone(store, id) : ok(false);
  if (!own.ok) return own.error.message;
  if (own.value) return 'its merge was undone';
  for (const of of [id, ...carriedBy(store, id).map((r) => r.id)]) {
    const last = store.events(of, 1, ['task.done', 'task.reverted', 'task.merged']);
    if (!last.ok) return last.error.message;
    if (last.value[0]?.type === 'task.reverted') return of === id ? 'its merge was undone' : `it carries task #${of}, whose merge was undone`;
  }
  return null;
};
/** Why work a cut-off phone started, or that carries some, is not landed or published unasked (`cutHeld`). */
export const cutHolds = (store: Parameters<typeof cutHeld>[0] & Pick<Store, 'tasks' | 'task'>, id: string): string | null => cutHeld(store, id, [taskIn(store, id)?.goalId ?? id, ...carriedBy(store, id).map((r) => r.id)]);
/** Why work is not landed, published or fixed unasked: its own removal, else a cut-off phone (`cutHolds`). */
export const unaskedHolds = (store: Parameters<typeof cutHolds>[0], id: string): string | null => removedHolds(store, id) ?? cutHolds(store, id);
/** Whether that holds `id` back, said where it does. */
export const cutHeldSaid = (store: Parameters<typeof cutHolds>[0], id: string, say: (id: string, why: string) => void): boolean => {
  const why = cutHolds(store, id);
  if (why !== null) say(id, why);
  return why !== null;
};
/** Everything on the board that refuses this merge before git is touched. */
export const mergeHeld = (store: Pick<Store, 'tasks' | 'task' | 'events' | 'findReceipt' | 'recent' | 'prOf'>, row: MergeRow, by: Parameters<typeof mergeWait>[2]): string | null => {
  const held = mergeWait(store, row, by);
  if (held !== null || by.auto !== true) return held;
  const undone = takenBack(store, row.id);
  const cut = unaskedHolds(store, row.id);
  if (undone === null && cut !== null) return `${label(row)} did not merge: ${cut}`;
  return undone === null ? steeredSince(store, row) : `${label(row)} did not merge: ${undone} — /merge ${row.id} lands it again`;
};

/** The rows one row's branch carries besides its own work: the task a review's fix answers to (`review.ts fixesWhat` —
 *  a fix is cut from that task's branch, a still-stands fix from the fix before it), the work a conflict's fix brings in
 *  (`land-fix.ts`, `integrate.ts`: its `dependsOn`), a goal's tasks — and what each of those carries in turn. */
const carriedBy = (store: Pick<Store, 'tasks' | 'task'>, id: string): readonly TaskRow[] => {
  const all = taskRows(store);
  const seen = new Map<string, TaskRow>();
  const under = (row: TaskRow): readonly TaskRow[] => {
    const fixed = fixesWhat(all, row);
    const brought = isFrom(row, 'land', 'merge-fix') ? idsOf(row.dependsOn).flatMap((d) => all.filter((r) => r.id === d)) : [];
    return [...(fixed === null ? [] : [fixed]), ...brought];
  };
  const walk = (rows: readonly TaskRow[]): void => {
    for (const row of rows.filter((r) => r.id !== id && !seen.has(r.id))) {
      seen.set(row.id, row);
      walk(under(row));
    }
  };
  const own = all.find((r) => r.id === id);
  walk(own === undefined ? all.filter((r) => goalWork(r, id)) : under(own));
  return [...seen.values()];
};

/** A fix still on its way: not finished, failed or dropped — what the merge waits on, and what a must-fix it took
 *  is still in the hands of (`review-size.ts standsUnchanged`). */
export const fixOpen = (fix: TaskRow): boolean => !TERMINAL.has(fix.state) && fix.state !== 'dropped';

/** The fix round a review filed is over, or never began: no fix task, or one that failed. One you dropped or stopped (its saved stop, `task-stop.ts`) is yours. */
export const roundOver = (rowOf: (id: string) => Pick<TaskRow, 'state' | 'stopReason'> | undefined, e: { readonly fixTaskId: string }): boolean => { const fix = rowOf(e.fixTaskId); return e.fixTaskId === '' || (fix?.state === 'failed' && (fix.stopReason ?? '') === ''); };
/** A verdict by where its round went: one whose own session took nothing went on to a fix task (`fix-line.ts
 *  continueReviewFeedback`), filed after the verdict was said, and is that task's from then on. */
export const roundOf = <E extends { readonly taskId: string; readonly fixTaskId: string; readonly inSession?: true | undefined }>(e: E, fixes: (taskId: string) => readonly TaskRow[]): E => {
  const late = e.inSession === true ? fixes(e.taskId).at(-1) : undefined;
  return late === undefined ? e : { ...e, fixTaskId: late.id, inSession: undefined };
};
/** Briefy's one retry is over: no session round, its fix round over (`roundOver`), no fix on its way, and the branch is
 *  the commit the review read — only reviewed commits land, and a fix that never reached the branch stays unlanded. */
export const retryOver = async (cwd: string, store: Store, row: TaskRow, e: { readonly fixTaskId: string; readonly inSession?: true | undefined }): Promise<boolean> =>
  e.inSession !== true && roundOver((id) => taskIn(store, id), e) && !fixesOf(store, row.id).some(fixOpen) && await readAtHead(cwd, row);

/** What the fixes against `of` say about merging `row` — null where none holds it back. One still on its way does. So
 *  does a later round, done, where the row is an earlier round of the same task's fixes: a still-stands fix is cut from
 *  the fix before it, so it lands both, and the row alone lands what its round left. A done fix of the row's
 *  own is no news: the round's end has already moved the row's branch to it (`round-check.ts takeFix`). */
const fixesSay = (row: { readonly id: string; readonly label: string }, of: TaskRow, fixes: readonly TaskRow[], what: string): string | null => {
  const mine = of.id === row.id;
  const round = fixes.some((f) => f.id === row.id);
  for (const fix of fixes.filter((f) => f.id !== row.id)) {
    if (fixOpen(fix)) return mine ? `${row.label} has must-fix fix #${fix.id} still ${fix.state} against ${what} — /merge ${fix.id} once it is done (it carries ${row.label} too)` : `${row.label} carries task #${of.id}, and must-fix fix #${fix.id} against ${what} is still ${fix.state} — /merge ${fix.id} once it is done (it carries both)`;
    if (round && fix.state === 'done' && Number(fix.id) > Number(row.id)) return `${row.label} carries task #${of.id}, and must-fix fix #${fix.id} against ${what} is done and not in this branch — /merge ${fix.id} instead (it carries both)`;
  }
  return null;
};

/** What a fix against `of` is fixing, as the redirect says it: `its 1 must-fix at src/a.ts:3` — the finding the merge
 *  waits on and where it is, so nobody has to open `/review` to learn why — else `it`, where the row keeps none. */
const fixedWhat = (store: Pick<Store, 'tasks' | 'task'>, of: TaskRow): string => {
  const found = blockingIn(paneOf(store, of.id).findings);
  return found.length === 0 ? 'it' : `its ${mustFixLine(found.length)} at ${places(found)}`;
};

/** **What holds this merge back**, read off the board as it is now: a review still out on the row or a task it carries,
 *  else a must-fix fix filed against either that is still on its way — named, with what it fixes and where, and the
 *  merge that lands it. */
const blockerOf = (store: Pick<Store, 'tasks' | 'task'>, row: { readonly id: string; readonly label: string }, { reviewing, carried = carriedBy(store, row.id), owner = false }: { readonly reviewing?: ((taskId: string) => boolean) | undefined; readonly carried?: readonly TaskRow[]; readonly owner?: boolean }): string | null => {
  const all = taskRows(store);
  // The user's own /merge goes ahead while a review runs, said on its line (`reviewingNote`); only an automatic merge waits.
  const active = (id: string): boolean => !owner && (reviewing?.(id) === true || runningReview(all, id) !== undefined);
  if (active(row.id)) return `${row.label} is still being reviewed — /merge ${row.id} once its verdict is in (seconds); a must-fix then asks you first`;
  const out = carried.find((c) => active(c.id));
  if (out !== undefined) return `${row.label} carries task #${out.id}, which is still being reviewed — /merge ${row.id} once its verdict is in (seconds); a must-fix then asks you first`;
  return owner ? null : fixWaits(store, row, carried)[0] ?? null;
};
/** Whether a review or a must-fix fix is still on its way for the task or a task it carries: what an automatic merge waits for. */
export const onItsWay = (store: Pick<Store, 'tasks' | 'task'>, id: string): boolean => blockerOf(store, { id, label: `#${id}` }, {}) !== null;
/** The fixes of its must-fix still on their way, on the row or on a task it carries. */
const fixWaits = (store: Pick<Store, 'tasks' | 'task'>, row: { readonly id: string; readonly label: string }, carried: readonly TaskRow[]): readonly string[] =>
  [...taskRows(store).filter((r) => r.id === row.id), ...carried].flatMap((of) => fixesSay(row, of, fixesOf(store, of.id), fixedWhat(store, of)) ?? []);

/** Whether a finished fix's branch is in the history of the branch being merged. */
type Lands = (branch: string) => Promise<boolean>;

/** **What still stands on a task when its merge is decided** (S215): its review's findings, less each must-fix whose own
 *  fix (`review.ts verdict` tags it) is finished and in the branch being merged. On g69 and g71 the re-check that clears
 *  the row could not move it, so `/merge` asked about four must-fix their fixes had already landed on the goal branch,
 *  and waited for ever. A rejected newest-tip clearance keeps all findings standing: ancestry alone cannot settle them.
 *  One no fix took, one a re-check proved anew, or one whose fix is not in this branch still asks. */
const standingAt = async (store: Pick<Store, 'tasks' | 'task'>, id: string, tip: { readonly lands: Lands; readonly staleClearance: boolean }): Promise<readonly Finding[]> => {
  const findings = paneOf(store, id).findings;
  if (tip.staleClearance) return findings;
  const tagged = new Set(findings.map((f) => f.fix));
  const landed = new Set<string>();
  for (const fix of fixesOf(store, id).filter((f) => tagged.has(f.id) && DONE_STATES.has(f.state))) {
    if (fix.branch !== null && fix.branch !== '' && (await tip.lands(fix.branch))) landed.add(fix.id);
  }
  return findings.filter((f) => f.fix === undefined || !landed.has(f.fix));
};

/** Review holds after `results.ts clearCarried` verifies the clear newest fix's exact tip and ancestry. */
export type CarriedReview = { readonly id: string; readonly label: string; readonly reads: string; readonly findings: readonly Finding[]; readonly unread: boolean; readonly why?: string | null };

type CarriedReads = {
  readonly head: (branch: string) => Promise<Result<string, string>>;
  readonly lands: Lands;
};
const carriedUnread = (row: TaskRow, at: { readonly staleClearance: boolean }): boolean => at.staleClearance || row.review?.state === 'failed';
/** Read the newest exact-tip clearance before deciding which historical findings still hold delivery. */
export const carriedReviewHolds = async (store: Store, row: { readonly id: string; readonly label: string }, reads: CarriedReads): Promise<readonly CarriedReview[]> => {
  const all = taskRows(store), holds: CarriedReview[] = [];
  for (const carried of [...all.filter((task) => task.id === row.id), ...carriedBy(store, row.id)]) {
    const newest = clearedBy(all, carried);
    // Keep the old review rows as history; only a current exact-tip fix settles their delivery hold.
    if (newest !== undefined && await clearNewestAt(newest, reads)) continue;
    // Rejected clearance keeps older findings standing, even where their fix commits are carried.
    const findings = await standingAt(store, carried.id, { lands: reads.lands, staleClearance: newest !== undefined });
    const unread = carriedUnread(carried, { staleClearance: newest !== undefined });
    holds.push({ id: carried.id, label: carried.id === row.id ? row.label : `task #${carried.id} (carried by ${row.label})`, reads: unread ? `/review ${carried.id} again buys another` : `/review ${carried.id} reads them`, findings, unread, why: unreadSaid(store, carried) });
  }
  return holds;
};

/** Ask only about holds the verified snapshot still carries; the final check compares fresh facts with these. */
export const askCarried = async (reviews: readonly CarriedReview[], asker: Standing['asker'], take?: { readonly auto: boolean; readonly weighed: (id: string) => boolean }): Promise<Result<string, string>> => {
  // An automatic merge is full-auto's take, which weighed its own rows' reviews and carries what stands as its note
  // (`disposition.ts disposeOf`); a row it carries unweighed still refuses on its must-fix, an unread review let through.
  for (const review of reviews.filter((r) => take?.auto !== true || !take.weighed(r.id))) {
    const standing = await clearFindings({ ...review, asker, unread: review.unread && take?.auto !== true });
    if (!standing.ok) return standing;
  }
  return ok('');
};

/** The blocking findings standing on unsettled carried rows, each said once as its own text. */
const blockingNow = (rows: readonly CarriedReview[]): ReadonlySet<string> =>
  new Set(rows.flatMap((r) => blockingIn(r.findings).map((f) => `${r.id} ${JSON.stringify(f)}`)));

/** Each row not reviewed now that was not among `was`, with why. */
const newlyUnread = (rows: readonly CarriedReview[], was: ReadonlySet<string>): readonly string[] => rows.filter((r) => r.unread && !was.has(r.id)).map((r) => `task #${r.id} is ${r.why ?? 'not reviewed'}`);

/** **The work this merge checked is still the work there is** (front-door D30/D20): resumed, stopped or dropped while its
 *  gate ran, the row says what holds now — a merge of the generation it replaced would land stale work. */
const movedOn = (store: Pick<Store, 'task'>, row: { readonly id: string; readonly label: string }, began: string | undefined): string | null => {
  const state = taskIn(store, row.id)?.state;
  return state === began ? null : `${row.label} is ${state ?? 'gone'} now, not the ${began ?? ''} work this merge checked — /merge ${row.id} once it is done again`;
};

/** The branch's tip as the merge began on it ('' where it named none), and a read of it now. */
type Tip = { readonly began: string; readonly now: () => Promise<string> };

const shaOf = (sha: string): string => (sha === '' ? 'nothing' : shortHash(sha));

/** **The commits this merge checked are still the work there is** (front-door D30/D20): a task resumed and done again
 *  while its gate ran reads `done` like the generation it replaced, and only its branch says it moved on. The tip it
 *  began on, else the merge's own commit (a rebase lands by replaying the branch itself, `merge-way.ts replay`). */
const tipMoved = async (row: { readonly id: string; readonly label: string }, tip: Tip | undefined, made: string | undefined): Promise<string | null> => {
  if (tip === undefined) return null;
  const now = await tip.now();
  return now === tip.began || now === made ? null : `${row.label}'s branch is at ${shaOf(now)} now, not the ${shaOf(tip.began)} this merge checked — /merge ${row.id} checks the work there now`;
};

/** **An automatic merge asks its dial again**, since silence is never consent: what the dial says now, as the
 *  refusal where it no longer says full-auto — the user turned it off while the checks ran, and `/merge` is theirs. */
export const dialStill = (profile: () => Profile, id: string) => (): string | null => {
  const now = profile();
  return now === 'full-auto' ? null : `the dial is ${now} now, not the full-auto this merge was taken on — /merge ${id} lands it`;
};

/** What the last read compares with what the merge began on: the reviews, the branch's tip, and an automatic merge's dial. */
type Reads = Pick<MergeBy, 'dial' | 'auto'> & { readonly before: readonly CarriedReview[]; readonly now: () => Promise<readonly CarriedReview[]>; readonly tip?: Tip };

/** **Read again just before the branch moves** (S117): the merge waits on cards and checks for minutes, and a verdict can
 *  land meanwhile. Taken before anything is asked, it answers then with what holds the merge back now — a fix filed, a
 *  review started, or a must-fix found that was not standing when the merge was cleared. One dismissed is no news.
 *  `made` is the commit the merge is about to move the branch to, where it has one. */
export const stillClear = (store: Parameters<typeof cutHolds>[0], row: { readonly id: string; readonly label: string }, reads: Reads, reviewing?: (taskId: string) => boolean): ((made?: string) => Promise<string | null>) => {
  const before = blockingNow(reads.before);
  const unread = new Set(reads.before.filter((r) => r.unread).map((r) => r.id));
  const began = taskIn(store, row.id)?.state;
  const held = async (made: string | undefined): Promise<string | null> => {
    const moved = reads.dial?.() ?? movedOn(store, row, began);
    if (moved !== null) return moved;
    const now = await reads.now(), [failed] = newlyUnread(now, unread);
    if (failed !== undefined) return `${failed}; that came while the merge was checked, and /merge ${row.id} asks again`;
    const on = [...blockingNow(now)].find((f) => !before.has(f))?.split(' ')[0];
    const whose = on === row.id ? 'it' : `task #${on ?? ''}, which it carries,`;
    return blockerOf(store, row, { reviewing, owner: reads.auto !== true }) ?? (on === undefined ? await tipMoved(row, reads.tip, made) : `a review of ${whose} found a must-fix while it was checked — /review ${on} reads it, and /merge ${row.id} asks again`);
  };
  return async (made) => (await held(made)) ?? (reads.auto === true ? unaskedHolds(store, row.id) : null);
};

/** What a review says of a task, as the disposition reads it. */
export type Reviewed = { readonly type: 'task.reviewed' | 'task.review-accepted'; readonly taskId: string; readonly adapter: string; readonly blockers: number; readonly blocking: number; readonly reviewTaskId: string; readonly fixTaskId: string; readonly inSession?: true | undefined; readonly seq?: number };
/** Acceptance authorizes disposition; it supplies no new reviewer evidence. */
export const dispositionReview = (e: Stamped): Reviewed | undefined => e.type === 'task.review-accepted' ? { ...e, blockers: 0, blocking: 0, fixTaskId: '' } : e.type === 'task.reviewed' ? e : undefined;
