// What a restart says of the rows it found.
//
// Tasks the last daemon left running wait, resumable by id, never silently lost. The directory a task worked in outlives
// the daemon and still holds its branch, which git will not check out twice: so every checkout this repo's board still
// names goes back to the pool, whatever state its task is in — a row paused by an earlier restart is stranded the same way.
//
// A queued standalone row may only have waited for a slot — or a vendor's window, which a clock ends. Carry it back to
// the same runner queue, a window's wait once its kept time is due; a row that needs a person still says how it starts.
// Goals and reviews keep their own recovery paths.
import { namesWayBack, NOT_STARTED, startedByGoal, stranded } from '../core/board.js';
import { asMode } from '../core/intent.js';
import { unstartedFiled } from './fix-line.js';
import { unaskedHolds } from './merge-wait.js';
import { QUEUED } from '../core/limits.js';
import type { Rank } from '../core/semaphore.js';
import { BY_A_RESTART, daemonWent, FOR_AN_UPDATE, pausedLine, resumeLift } from '../core/words.js';
import type { EventBus, Stamped } from '../core/events.js';
import { lifecycleState, type Lifecycle } from '../core/lifecycle.js';
import { pinFromRepo } from '../workers/daemon-git.js';
import type { Pool } from '../workers/pool.js';
import { fenceIn, THIS_FENCE, type Fence } from '../workers/owned.js';
import { everyEvent } from '../memory/every-event.js';
import { goalRows, taskIn, taskRows, type Store, type TaskPatch, type TaskRow } from '../memory/store.js'; import { BY_YOU } from '../tools/types.js';
import { pausedOutcome } from './legs.js';
import { resumeTaskRow } from './task-stop.js';
import { keptStart, lostStart, notResumed, shutFor } from './goal-waits.js';
import type { Pause } from './park.js';
import { quotaWaiting, windowUntil } from './quota.js';
import { attempt, err, valuesOf, type Result } from '../core/result.js';
import { RESTARTED } from './ask.js';
import { decisionsLeft, leftWhy } from './cards-left.js';
import type { TaskRunner } from './tasks.js';
import { endLeftShortJobs } from './review-session.js';
import { leftReviews } from './review-left.js';
import { heldForUpdate, untaken } from './job-request.js';
import { answerAgain, failedAnswer, reviewSource, type AnswerDeps } from './worker-answer.js';
import { endLeftShellLines } from './shell.js';
import { startFiledReview } from './review-size.js';
import { claimPause, resumedUpdate } from './reopen.js';
import { moveTask, rowSaved } from './task-row.js';
import { filedReview, ownsWork, rowsAtBoot, taskOwnership } from './work-owner.js';

/** Boot repair is a durable fact, including metadata-only waits. Never resume after a refused repair. */
const repair = (o: { readonly store: Store; readonly bus: EventBus }, r: TaskRow, patch: TaskPatch, event: Parameters<typeof moveTask>[3]): boolean =>
  rowSaved(o.bus, r.id, moveTask(o, { id: r.id, expectedState: r.state }, patch, event));

/** A cut row's open cards, and how the last daemon went. */
type Cut = { readonly left: readonly string[]; readonly went?: string | undefined };

/** A task held for an update keeps that hold; any other task was only interrupted, as the last daemon `went`. */
const interrupted = (r: TaskRow, went: string | undefined): Pause => r.heldBy === 'user' ? { why: BY_YOU, lift: resumeLift(r.id) } : heldForUpdate(r) ? { why: FOR_AN_UPDATE, lift: resumeLift(r.id) } : (r.ownerToken ?? '') !== '' ? claimPause(r.id) : { why: went ?? BY_A_RESTART, lift: resumeLift(r.id) };

/** Filed by a line typed before the folder had a repo: what it forks from never existed, so the line is asked
 *  for again rather than resumed. */
const ASKED_BEFORE_REPO = 'this was asked before the folder was a git project — type it again and briefy will set the project up first';

const WAITING = (id: string): string => `waiting — briefy restarted before anyone picked this up; /resume ${id} starts it as you wrote it`;

/** Preserve an orphan's recorded state and work, assigning an existing resume or no-start blocker atomically. */
const reownMissing = (store: Store, bus: EventBus, row: TaskRow, onPerson: ReadonlySet<string | undefined>): void => {
  const status = taskOwnership(store, row, { onPerson }).status;
  if (status === 'unknown') {
    const detail = `invalid recorded task state ${JSON.stringify(row.state)} — kept as recorded; work cannot start until it is repaired`;
    bus.emit({ type: 'task.alert', taskId: row.id, kind: 'no-start', detail, why: detail }); return;
  }
  if (status !== 'ownerless') return;
  const shut = shutFor(store, row.goalId);
  const detail = shut === null ? `ownership repaired — ${WAITING(row.id)}` : `${NOT_STARTED}ownership repaired — ${notResumed(row.id, shut)}`;
  repair({ store, bus }, row, { lastAction: detail }, { type: 'task.alert', kind: 'no-start', detail, why: detail });
};

/** A row with a base it could not read **and** a park before any worker — the base is empty because HEAD
 *  was, and the line says the contract failed on it. An empty base alone is not that row: the front's `delegate`
 *  tool files with no base (the lease stamps it), so a task it filed and the WIP cap held would be failed here with a
 *  sentence about a folder that has always been a project, and the line be dead on the board. Such a row waits for
 *  `/resume` like any other. */
const askedBeforeRepo = (r: TaskRow): boolean => (r.base ?? '') === '' && r.lastAction.startsWith(NOT_STARTED);

/** A room the daemon stopped while it was opening: its row is filed before its checkout and its CLI, so a restart in
 *  between left it `queued` for ever, and `/resume` would have started it as a headless task — never a room
 *  (the review, 2026-10-01). It is over, and says how to open another. */
const roomNeverOpened = (r: TaskRow): string => `the CLI did not open — briefy stopped while it was opening; /drive ${r.adapter ?? ''} opens another`.replace(/ {2,}/gu, ' ');

const aged = (store: Store, bus: EventBus, r: TaskRow): void => {
  const over = r.room !== '' ? roomNeverOpened(r) : askedBeforeRepo(r) ? ASKED_BEFORE_REPO : null;
  if (over !== null) {
    repair({ store, bus }, r, { state: 'failed', fromStates: ['queued'], summary: over }, { type: 'task.failed', message: over });
    return;
  }
  // A row whose line already names a way back keeps its own reason: a park on a contract that does not parse is
  // not a restart's to reword (red-team).
  if (namesWayBack(r)) return;
  const lost = lostStart(store, r), held = r.reviewOf === null ? null : unaskedHolds(store, r.reviewOf);
  const why = lost !== null ? `${NOT_STARTED}${lost}` : held !== null ? `${NOT_STARTED}${notResumed(r.id, held)}` : WAITING(r.id);
  repair({ store, bus }, r, { lastAction: why }, { type: 'task.alert', kind: 'no-start', detail: why, why });
};

/** A row a worker had, and nothing runs now: running when the daemon stopped — or queued again under the worker that
 *  last ran it, by a resume taken (row 41) or a slot it waited on, before a new one came. Queued so, it was neither
 *  running nor stranded, and sat for good with nothing said and a `say --wait` on it waiting for ever. */
const wasRunning = (r: TaskRow): boolean => r.state === 'running' || r.state === 'verifying' || (r.state === 'queued' && r.workerId !== null);

/** A pause a restart made, said like any other ending: the row carries the sentence the event makes, so the board and the
 *  stream cannot disagree. A second restart finds the row `paused` and says nothing again. */
const paused = (store: Store, bus: EventBus, r: TaskRow, cut: Cut = { left: [] }): boolean => {
  const was = interrupted(r, cut.went);
  // …and the decisions its cards were waiting on, said where the pause is (front-door E4, `cards-left.ts`).
  const p = daemonWent(was.why) ? { ...was, why: leftWhy(was.why, r.id, cut.left) } : was;
  return repair({ store, bus }, r, { state: 'paused', fromStates: ['queued', 'running', 'verifying'], summary: heldForUpdate(r) && r.heldBy !== 'user' ? r.summary : pausedLine(p.why, p.lift) }, { type: 'task.paused', why: p.why, lift: p.lift });
};

/** **What a checkout the board handed back waits on** (front-door E4, D18): a resume into it starts its worker only once
 *  nothing an earlier life started still runs there — else the task pauses, saying what runs, and `/resume` takes it up
 *  once that has gone. A row the restart paused is no fence for a process still writing in its checkout. */
export const writerFence = async (checkout: string, m: Fence = THIS_FENCE): Promise<string | null> => {
  const held = await fenceIn(checkout, m);
  return held === null ? null : pausedOutcome(`while ${held}: a second worker there would write over it`);
};

const hasCheckout = (r: Pick<TaskRow, 'worktree'>): boolean => r.worktree !== null && r.worktree !== '';
const inheritCheckout = (pool: Pool | undefined, r: TaskRow, repo: string): void => {
  if (hasCheckout(r)) pool?.inherit(r.id, { path: r.worktree ?? '', branch: r.branch ?? '', repo, base: r.base ?? '' });
};

/** Positive evidence of a slot wait, or a freshly filed row with everything needed to start. Parks and user
 *  holds are never lifted here. A card closed by this boot still needs its person, not an automatic resume. */
const standalone = (store: Store, r: TaskRow): boolean => r.workerId === null && r.room === '' && !startedByGoal(r) && (r.reviewOf === null || keptFix(store, r));
/** A fix nothing else starts (not its goal, not the review loop) is carried back by itself only from the start it kept,
 *  and only while the work it fixes is not let go of: a start at boot is not the user's word, as `/resume` is. A review
 *  is its loop's, never carried back. */
const keptFix = (store: Store, r: TaskRow): boolean => r.reviewOf !== null && asMode(r.mode) !== 'review' && keptStart(r) !== undefined
  && unstartedFiled(() => taskRows(store), r) === null && unaskedHolds(store, r.reviewOf) === null;
const hasStart = (r: TaskRow): boolean => r.brief.trim() !== '' && (r.base ?? '').trim() !== '' && (r.summary === '' || heldForUpdate(r));
const slotWords = (r: TaskRow): boolean => !namesWayBack(r) && (r.lastAction === '' || quotaWaiting(r.lastAction) || (r.lastAction.startsWith(QUEUED) && !r.lastAction.startsWith(`${QUEUED}held:`)));
export const slotWaiter = (store: Store, r: TaskRow): boolean => standalone(store, r) && (r.state === 'queued' || heldForUpdate(r)) && hasStart(r) && slotWords(r);
const needsWaiting = (store: Store, r: TaskRow, onPerson: ReadonlySet<string | undefined>): boolean =>
  (stranded(r) && r.goalId === null && !heldForUpdate(r) && unstartedFiled(() => taskRows(store), r) === null) || (standalone(store, r) && heldForUpdate(r) && onPerson.has(r.id));

/** Read only the candidates' asks and resumes. Answers have no task id, so match their question ids afterward.
 *  An unreadable history keeps its candidates on their person hold instead of silently starting them. */
const cardAsks = (store: Store, id: string): ReadonlyMap<string, number> | null => {
  const read = store.events(id, Number.MAX_SAFE_INTEGER, ['question.asked', 'task.resumed']);
  if (!read.ok) return null;
  const own = new Map<string, number>();
  for (const e of read.value) {
    if (e.type === 'task.resumed') own.clear();
    else if (e.type === 'question.asked') own.set(e.questionId, e.seq);
  }
  return own;
};

/** Delete only ordinary answers. A restart answer leaves its card held until the task is resumed. */
const discardAnswers = (store: Store, asked: Map<string, string>, seq: number): boolean =>
  everyEvent(store, ['question.answered'], { from: { seq } }, (e) => { if (e.type === 'question.answered' && e.answer !== RESTARTED) asked.delete(e.questionId); }).ok;

const cardHolds = (store: Store, rows: readonly TaskRow[]): ReadonlySet<string> => {
  const onPerson = new Set<string>();
  const asked = new Map<string, string>();
  let earliest = Number.MAX_SAFE_INTEGER;
  for (const r of rows) {
    if (!standalone(store, r) || (r.state !== 'queued' && !heldForUpdate(r))) continue;
    const own = cardAsks(store, r.id);
    if (own === null) { onPerson.add(r.id); continue; }
    for (const [questionId, seq] of own) {
      asked.set(questionId, r.id);
      earliest = Math.min(earliest, seq);
    }
  }
  const candidates = [...asked.values()];
  if (asked.size > 0 && !discardAnswers(store, asked, earliest)) return new Set([...onPerson, ...candidates]);
  for (const id of asked.values()) onPerson.add(id);
  return onPerson;
};

/** The queue's saved place survives /first and an update pause. */
const placeOf = (r: TaskRow): number | null => {
  const place = /(?: · )(next|\d+(?:st|nd|rd|th)) for a slot · /u.exec(r.lastAction)?.[1];
  return place === undefined ? null : place === 'next' ? 1 : parseInt(place, 10);
};

const wasFirst = (r: Pick<TaskRow, 'lastAction'>): boolean => r.lastAction.startsWith(`${QUEUED}put first by you · `);
type QueueJoin = { readonly seq: number; readonly first: boolean };

const recordJoin = (joined: Map<string, QueueJoin>, e: Stamped): void => {
  if (e.type === 'task.resumed') { joined.delete(e.taskId); return; }
  if (e.type !== 'task.alert' || e.kind !== 'no-start' || !e.detail.startsWith(QUEUED)) return;
  const first = wasFirst({ lastAction: e.detail });
  const prior = joined.get(e.taskId);
  if (prior === undefined || (first && !prior.first)) joined.set(e.taskId, { seq: e.seq, first });
};

/** The repo cap omits the ordinal, so read its existing queue events from the oldest candidate, page by page.
 *  A resume begins a new wait; /first joins the back of its rank. This is boot-only; no carry-over reads no history. */
const queueJoins = (store: Store, rows: readonly TaskRow[]): ReadonlyMap<string, QueueJoin> => {
  const joined = new Map<string, QueueJoin>();
  const at = rows.reduce((oldest, r) => Math.min(oldest, r.at), Number.MAX_SAFE_INTEGER);
  // A failed page must not mix a partial history with the filing-order fallback.
  return everyEvent(store, ['task.alert', 'task.resumed'], { from: { at } }, (e) => { recordJoin(joined, e); }).ok ? joined : new Map();
};

const inQueueOrder = (store: Store, rows: TaskRow[]): readonly TaskRow[] => {
  if (rows.length === 0) return rows;
  const joined = rows.every((r) => placeOf(r) !== null) ? new Map<string, QueueJoin>() : queueJoins(store, rows);
  return rows.sort((a, b) => {
    if (wasFirst(a) !== wasFirst(b)) return wasFirst(a) ? -1 : 1;
    const x = placeOf(a), y = placeOf(b);
    if (x !== null && y !== null) return x - y;
    const ax = joined.get(a.id)?.seq, bx = joined.get(b.id)?.seq;
    return ax !== undefined && bx !== undefined ? ax - bx : a.at - b.at;
  });
};

/** `queued`: the slot waits, with every saved short job no worker took (`untaken`), in their old queue order.
 *  `reread`: the reviews the last daemon left unfinished, taken up again (`review-left.ts leftReviews`).
 *  `refiled`: the reviews filed and never started (`filedReview`). */
type Restarted = { readonly cut: readonly string[]; readonly queued: readonly TaskRow[]; readonly reread?: readonly string[]; readonly refiled?: readonly string[]; /** Waited for before any worker spawns (`pinCheckouts`). */ readonly laidOut: Promise<void> };
/** A task the restart cut short is paused and said so, and true where that pause was written — all but a room,
 *  which is not paused (`rooms.ts revive`). */
const cutShort = (store: Store, bus: EventBus, r: TaskRow, cut: Cut): boolean => {
  // Restore the handoff's pause before goals and reviews read it. It is update recovery on every dial,
  // retaining its exact summary, never an ordinary stranded row or a crash-only full-auto restart.
  if (heldForUpdate(r)) {
    if (r.state === 'queued') paused(store, bus, r);
    return false;
  }
  if (!wasRunning(r) || r.room !== '') return false;
  return paused(store, bus, r, cut);
};

const repairIdle = (o: { readonly store: Store; readonly bus: EventBus; readonly onPerson: ReadonlySet<string | undefined>; readonly cut: Cut }, row: TaskRow): boolean => {
  const waiting = needsWaiting(o.store, row, o.onPerson);
  if (waiting) aged(o.store, o.bus, row);
  // Update holds may write a pause even without a worker. Never follow that attempt with another repair.
  if (heldForUpdate(row)) return cutShort(o.store, o.bus, row, o.cut);
  const cut = cutShort(o.store, o.bus, row, o.cut);
  // Existing repair failures stay failures; never follow a refused pause/wait with a different repair.
  if (!waiting && !wasRunning(row)) reownMissing(o.store, o.bus, row, o.onPerson);
  return cut;
};

/** **Every checkout the board names, pinned again from the repo's side** (§1.51): each `.git` has been a worker's to
 *  rewrite since its pin died with the last process; a goal's is on its branch and keeps your store (`Pin.shared`). The
 *  repo's own checkout is never pinned. A git folder not laid out again is said on its row. Settles when every layout
 *  has: the boot waits for that before any jail is built (`gitWritableOf`). */
const pinCheckouts = async (store: Store, bus: EventBus, repo: string, rows: readonly TaskRow[]): Promise<void> => {
  const goals = store.goals(), task: { readonly shared?: true } = {}, goal: { readonly shared?: true } = { shared: true };
  await Promise.all([...rows.map((r) => ({ r, how: task })), ...(goals.ok ? goals.value : []).map((r) => ({ r, how: goal }))].filter(({ r }) => hasCheckout(r) && r.worktree !== repo).map(({ r, how }) => pinFromRepo(r.worktree ?? '', repo, how).then((laid) => { if (!laid.ok) bus.emit({ type: 'task.alert', taskId: r.id, kind: 'declared', detail: laid.error.message }); })));
};

/** Unknown persisted states stay untouched, but every boot exposes them through the existing non-waiting diagnostic. */
const reportUnknownStates = (store: Store, bus: EventBus, repo: string, rows: readonly TaskRow[]): void => {
  const report = (kind: Lifecycle, id: string, state: string): void => {
    if (!lifecycleState(kind, state)) rowSaved(bus, id, err(new Error(`invalid recorded ${kind} state: ${state}`)));
  };
  for (const row of rows) report('task', row.id, row.state);
  for (const row of goalRows(store)) report('goal', row.id, row.state);
  for (const row of valuesOf(store.prsOf(repo))) report('pr', row.workId, row.state);
}; const userStopped = (row: TaskRow | null | undefined): boolean => (row?.stopReason ?? '') !== '';
/** What the boot found, and the tasks a restart only interrupted, which are what may go on
 *  by themselves (`boot.ts`, on the one dial on which Briefy acts unasked). */
export const afterRestart = (store: Store, bus: EventBus, repo: string, { pool, went }: { readonly pool?: Pool | undefined; readonly went?: string | undefined }): Restarted => {
  const reread = leftReviews(store, bus);
  endLeftShortJobs(store, bus, reread);
  endLeftShellLines(store, bus);
  const rows = rowsAtBoot(store, bus);
  reportUnknownStates(store, bus, repo, rows);
  const laidOut = pinCheckouts(store, bus, repo, rows);
  const onPerson = cardHolds(store, rows), left = decisionsLeft(store);
  const cut: string[] = [], queued: TaskRow[] = [];
  for (const r of rows) {
    // A second recovery in the same process must never pause the first runner's live work.
    if (ownsWork(store, 'task', r.id) || userStopped(r)) { if (userStopped(r)) inheritCheckout(pool, r, repo); continue; }
    if (!onPerson.has(r.id) && (slotWaiter(store, r) || untaken(r))) queued.push(r);
    else if (repairIdle({ store, bus, onPerson, cut: { left: left.get(r.id) ?? [], went } }, r)) cut.push(r.id);
    inheritCheckout(pool, r, repo);
  }
  // A kept short job is started from its own saved request (`startKept`), never refiled from the reviewed task's branch.
  return { laidOut, cut, queued: inQueueOrder(store, queued), reread, refiled: rows.filter((r) => !userStopped(r) && filedReview(store, r, onPerson) && !untaken(r)).map((r) => r.id) };
};

/** **When a vendor's window the last daemon waited on reopens** (`quota.ts windowUntil`), so a restart neither starts
 *  the task into a shut window nor leaves it for a `/resume` once the window has reopened. 0 where none was kept, and
 *  the gate asks the vendor again. */
const quotaDue = (store: Store, r: TaskRow): number => (quotaWaiting(r.lastAction) ? windowUntil(store, r.id) : 0);

/** **Crash-only**: the work a restart only interrupted goes on by itself, once, on every dial, as an update's does, or
 *  a daemon updated or killed mid-goal leaves every task paused for a `/resume` nobody is there to type. */
type GoOn = { readonly store: Store; readonly bus: EventBus; readonly resume: (taskId: string) => Promise<unknown>; readonly queue?: (taskId: string, rank: Rank | undefined) => Promise<unknown>; readonly updated: readonly string[]; readonly review?: (taskId: string) => unknown; readonly refile?: (taskId: string) => unknown; readonly again?: () => void; readonly restoreHolds?: () => void };
/** What an update paused goes on by itself, and the reviews the last daemon left unsaid are asked again — a
 *  review is no merge: on any dial, read where one is already on record. So does a command the person had answered as
 *  taken, a `/merge`, that the last daemon never saw end (`front-actions.ts createLater`): they asked for it already. */
const wake = (found: Omit<Restarted, 'laidOut'>, o: GoOn, carried: ReadonlySet<string>): void => {
  for (const id of o.updated) if (!carried.has(id)) void o.resume(id);
  if (o.review !== undefined) found.reread?.forEach(o.review);
  // …and a review filed and never started starts from where it was filed, as `/resume` starts it (`review.ts resumeFiled`).
  for (const id of found.refiled ?? []) o.refile?.(id);
  o.again?.();
  o.restoreHolds?.();
};
const unchangedQueueRow = (before: TaskRow, now: TaskRow | null): boolean =>
  now !== null && now.state === before.state && now.summary === before.summary && now.lastAction === before.lastAction && (now.stopRevision ?? 0) === (before.stopRevision ?? 0);
export const goOn = (found: Omit<Restarted, 'laidOut'>, o: GoOn, now: number = Date.now()): { readonly stop: () => void } => {
  let stopped = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const carry = (r: TaskRow, queue: NonNullable<typeof o.queue>): void => {
    if (stopped || ownsWork(o.store, 'task', r.id)) return;
    const current = o.store.task(r.id);
    if (!current.ok) { rowSaved(o.bus, r.id, current); return; }
    // A person may have paused or steered this row while its quota timer waited.
    if (!unchangedQueueRow(r, current.value) || userStopped(current.value)) return;
    const rank = wasFirst(r) ? 'first' : undefined;
    // One whose resume is refused (`goal-waits.ts goalShut`) says why, never that it waits for a worker.
    const shut = shutFor(o.store, r.goalId);
    const detail = shut === null ? 'carried over the restart — waiting for a worker' : notResumed(r.id, shut);
    const off = resumedUpdate(o.bus, r);
    if (!repair(o, r, { summary: '', lastAction: detail }, { type: 'task.alert', kind: 'declared', detail })) { off(); return; }
    void queue(r.id, rank).finally(off);
  };
  for (const pending of found.queued) {
    const r = { ...pending };
    const queue = o.queue;
    if (queue === undefined) { aged(o.store, o.bus, r); continue; }
    const due = quotaDue(o.store, r) - now;
    // The row keeps its window's words until then; a daemon gone first finds it the same way at its own boot.
    if (due > 0) {
      const timer = setTimeout(() => { timers.delete(timer); carry(r, queue); }, due);
      timers.add(timer); timer.unref();
    }
    else carry(r, queue);
  }
  const carried = new Set(found.queued.map((r) => r.id));
  wake(found, o, carried);
  for (const id of found.cut) void o.resume(id);
  return { stop: () => { stopped = true; for (const timer of timers) clearTimeout(timer); timers.clear(); } };
};

type Kept = AnswerDeps & { readonly runner: Pick<TaskRunner, 'run'>; readonly repo?: string };
/** **A short job no worker took goes on as it was filed**: on its own row and id, at its place in the slot queue, from
 *  the start saved when it was filed — a resume starts a goal's job from the goal's branch (`startsFrom`) — and an
 *  answer job on its saved request (`answerAgain`). Its caller, asking again, awaits this row. */
const startKept = (o: Kept, row: TaskRow, rank: Rank | undefined): Promise<unknown> => {
  // A dropped goal's job is not carried on (`goal-waits.ts goalShut`): it ends, saying why.
  const shut = shutFor(o.store, row.goalId);
  if (shut !== null) return Promise.resolve(failedAnswer(o, row.id, shut));
  const queued = resumeTaskRow(o, row.id); if (!queued.ok) return Promise.resolve(err(queued.error.message));
  if (row.operation === 'answer') return answerAgain(o, row, rank);
  const start = attempt(() => reviewSource(o.store, row.id));
  if (!start.ok) return Promise.resolve(failedAnswer(o, row.id, start.error.message));
  const { from, against } = start.value ?? {};
  return startFiledReview({ ...o, repo: o.repo ?? row.repo ?? '' }, row, () => o.runner.run(row.id, row.brief, 'review', { ...(from === undefined ? {} : { from }), ...(against === undefined ? {} : { against }), ...(rank === undefined ? {} : { rank }) }));
};

/** Carry slot waits through the same runner as a resume, once the boot has installed its event readers. */
export const queueAfterRestart = (workers: (NonNullable<AnswerDeps['reviewer']> & { readonly runner: Pick<TaskRunner, 'resume' | 'run'> & Partial<Pick<TaskRunner, 'restoreHolds'>> }) | null, o: Pick<AnswerDeps, 'store' | 'bus'> & { readonly repo?: string }): Pick<Parameters<typeof goOn>[1], 'queue' | 'restoreHolds'> => workers === null ? {} : {
  restoreHolds: () => workers.runner.restoreHolds?.(),
  queue: (id, rank) => {
    const row = taskIn(o.store, id); if (userStopped(row)) return Promise.resolve(err('task is stopped; an explicit resume is required'));
    if (row?.shortRequest === undefined) return workers.runner.resume(id, undefined, rank);
    return startKept({ ...o, runner: workers.runner, reviewer: { assign: workers.assign, offers: workers.offers } }, row, rank);
  },
};

/** **An update that cut no agent**: the tasks the last daemon paused for it, each at its checkpoint, go on
 *  by themselves on any dial — nobody but Briefy stopped them. What a restart cut short (`goOn`) still waits for the
 *  user off full-auto. */
export const pausedForUpdate = (store: Store): readonly string[] => forUpdate(store).map((r) => r.id);

const forUpdate = (store: Store): readonly TaskRow[] => {
  const rows = taskRows(store);
  const onPerson = cardHolds(store, rows);
  return rows.filter((r) => heldForUpdate(r) && !(standalone(store, r) && onPerson.has(r.id)));
};

/** The repos an update paused work in, or a command answered as taken was left in (`front-actions.ts createLater`): each
 *  attaches so its own boot's `goOn` takes that work up — nobody need walk in for it. */
const updatedRepos = (store: Store): readonly string[] => {
  return [...new Set([...forUpdate(store).flatMap((r) => (r.repo === null || r.repo === '' ? [] : [r.repo])), ...valuesOf(store.laterRepos())])];
};

type Attaching = { readonly of: (repo: string) => unknown; readonly attach: (repo: string) => Promise<Result<unknown, string>> };

/** Attach each repo holding update-paused work that no attachment holds yet, and say which would not attach. */
export const goOnEverywhere = (store: Store, repos: Attaching, log: (line: string) => void): readonly string[] => {
  const waiting = updatedRepos(store).filter((repo) => repos.of(repo) === null);
  for (const repo of waiting) {
    void repos.attach(repo).then((a) => {
      if (!a.ok) log(`the work an update paused in ${repo} did not go on: ${a.error}`);
    }).catch((cause: unknown) => { log(`the work an update paused in ${repo} did not go on: ${String(cause)}`); });
  }
  return waiting;
};
