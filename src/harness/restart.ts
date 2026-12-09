// What a restart says of the rows it found (E11, and the owner's #64 and #67, 2026-09-15).
//
// Tasks the last daemon left running are not running now: they wait, resumable by id, never silently lost.
// Resumable is a promise about a checkout as much as about a row. The directory a task was working in outlives
// the daemon that made it and still holds `briefy/task-N`, while the pool's memory of it died with the process,
// so `/resume` asked a warm slot to check out a branch git already had checked out elsewhere and put git's own
// `fatal: … is already used by worktree at …` on the row — with the work sitting in a directory nothing pointed
// at any more (bugs ledger, reproduced across two processes 2026-09-05; R17, R29). Every checkout this repo's
// board still names goes back to the pool, whatever state its task is in: a row already paused by an earlier
// restart is stranded exactly the same way, and a rule keyed on `running` would walk past it.
//
// A queued standalone row may only have waited for a slot — or a vendor's window, which a clock ends. Carry it back to
// the same runner queue, a window's wait once its kept time is due; a row that needs a person still says how it starts.
// Goals and reviews keep their own recovery paths.
import { namesWayBack, NOT_STARTED, stranded } from '../core/board.js';
import { QUEUED } from '../core/limits.js';
import type { Rank } from '../core/semaphore.js';
import { BY_A_RESTART, FOR_AN_UPDATE, pausedLine, resumeLift } from '../core/words.js';
import type { EventBus, Stamped } from '../core/events.js';
import { lifecycleState, type Lifecycle } from '../core/lifecycle.js';
import { pinFromRepo } from '../workers/daemon-git.js';
import type { Pool } from '../workers/pool.js';
import { fenceIn, THIS_FENCE, type Fence } from '../workers/owned.js';
import { taskIn, taskRows, type Store, type TaskPatch, type TaskRow } from '../memory/store.js';
import { pausedOutcome, requeue } from './legs.js';
import { notResumed, shutFor } from './goal-waits.js';
import { pausedAtRestart, type Pause } from './park.js';
import { quotaWaiting, windowUntil } from './quota.js';
import type { Profile } from './modes.js';
import { attempt, err, type Result } from '../core/result.js';
import { RESTARTED } from './ask.js';
import { decisionsLeft, leftWhy } from './cards-left.js';
import type { TaskRunner } from './tasks.js';
import { leftReviews } from './review-owed.js';
import { heldForUpdate, untaken, type RecoveryRequest } from './job-request.js';
import { answerAgain, failedAnswer, reviewSource, type AnswerDeps } from './worker-answer.js';
import { endLeftShellLines } from './shell.js';
import { startFiledReview } from './review-size.js';
import { claimPause, resumedUpdate } from './reopen.js';
import { rowSaved } from './row-news.js';
import { reconcileReservations } from './spend.js';
import { filedReview, ownsWork, rowsAtBoot, taskOwnership } from './work-owner.js';

/** Boot repair is a durable fact, including metadata-only waits. Never resume after a refused repair. */
const repair = ({ store, bus }: { readonly store: Store; readonly bus: EventBus }, r: TaskRow, patch: TaskPatch, event: Parameters<EventBus['emit']>[0]): boolean =>
  rowSaved(bus, r.id, store.writeRowEvent({ kind: 'task', id: r.id, expectedState: r.state, patch }, { ...event, at: Date.now(), repo: r.repo ?? '' }, bus.inject));

/** A pause the leash had already taken lands as the leash's; any other task was only interrupted (p15-park residual d). */
const interrupted = (r: TaskRow): Pause => heldForUpdate(r) ? { why: FOR_AN_UPDATE, lift: resumeLift(r.id) } : pausedAtRestart(r) ?? ((r.ownerToken ?? '') !== '' ? claimPause(r.id) : { why: BY_A_RESTART, lift: resumeLift(r.id) });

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
  repair({ store, bus }, row, { lastAction: detail }, { type: 'task.alert', taskId: row.id, kind: 'no-start', detail, why: detail });
};

/** The owner's #67: a base it could not read **and** a park before any worker — the base is empty because HEAD
 *  was, and the line says the contract failed on it. An empty base alone is not that row: the front's `delegate`
 *  tool files with no base (the lease stamps it), so a task it filed and the WIP cap held was failed here with a
 *  sentence about a folder that had always been a project, and the line was dead on the board (R20 review of
 *  repo-identity, row 9). Such a row waits for `/resume` like any other. */
const askedBeforeRepo = (r: TaskRow): boolean => (r.base ?? '') === '' && r.lastAction.startsWith(NOT_STARTED);

/** A room the daemon stopped while it was opening: its row is filed before its checkout and its CLI, so a restart in
 *  between left it `queued` for ever, and `/resume` would have started it as a headless task — never a room
 *  (the review, 2026-10-01). It is over, and says how to open another. */
const roomNeverOpened = (r: TaskRow): string => `the CLI did not open — briefy stopped while it was opening; /drive ${r.adapter ?? ''} opens another`.replace(/ {2,}/gu, ' ');

const aged = (store: Store, bus: EventBus, r: TaskRow): void => {
  const over = r.room !== '' ? roomNeverOpened(r) : askedBeforeRepo(r) ? ASKED_BEFORE_REPO : null;
  if (over !== null) {
    repair({ store, bus }, r, { state: 'failed', fromStates: ['queued'], summary: over }, { type: 'task.failed', taskId: r.id, message: over });
    return;
  }
  // A row whose line already names a way back keeps its own reason: a park on a contract that does not parse is
  // not a restart's to reword (red-team).
  if (namesWayBack(r)) return;
  const why = WAITING(r.id);
  repair({ store, bus }, r, { lastAction: why }, { type: 'task.alert', taskId: r.id, kind: 'no-start', detail: why, why });
};

/** A row a worker had, and nothing runs now: running when the daemon stopped — or queued again under the worker that
 *  last ran it, by a resume taken (row 41) or a slot it waited on, before a new one came. Queued so, it was neither
 *  running nor stranded, and sat for good with nothing said and a `say --wait` on it waiting for ever. */
const wasRunning = (r: TaskRow): boolean => r.state === 'running' || r.state === 'verifying' || (r.state === 'queued' && r.workerId !== null);

/** **The row and the news, in one act** (R29, and the drive's row 3). The store was written and nothing was said,
 *  so a client that attached after the boot replayed the `task.started` of the worker that died and drew a live
 *  spinner over a row the store had already paused — `working` for ever, on every surface, with `/resume <id>`
 *  said nowhere. A pause is announced like any other ending (`legs.ts announce`), and the row carries the same
 *  sentence the event makes, so the board that seeds the next client and the stream that reaches the open one
 *  cannot disagree. A second restart finds the row `paused` and says nothing again. */
const paused = (store: Store, bus: EventBus, r: TaskRow, left: readonly string[] = []): boolean => {
  const was = interrupted(r);
  // …and the decisions its cards were waiting on, said where the pause is (front-door E4, `cards-left.ts`).
  const p = was.why === BY_A_RESTART ? { ...was, why: leftWhy(was.why, r.id, left) } : was;
  return repair({ store, bus }, r, { state: 'paused', fromStates: ['queued', 'running', 'verifying'], summary: heldForUpdate(r) ? r.summary : pausedLine(p.why, p.lift) }, { type: 'task.paused', taskId: r.id, why: p.why, lift: p.lift });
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

/** Positive evidence of a slot wait, or a freshly filed row with everything needed to start. Parks and owner
 *  holds are never lifted here. A card closed by this boot still needs its person, not an automatic resume. */
const standalone = (r: TaskRow): boolean => r.workerId === null && r.goalId === null && r.reviewOf === null && r.room === '';
const hasStart = (r: TaskRow): boolean => r.brief.trim() !== '' && (r.base ?? '').trim() !== '' && (r.summary === '' || heldForUpdate(r));
const slotWords = (r: TaskRow): boolean => !namesWayBack(r) && (r.lastAction === '' || quotaWaiting(r.lastAction) || (r.lastAction.startsWith(QUEUED) && !r.lastAction.startsWith(`${QUEUED}held:`)));
const slotWaiter = (r: TaskRow): boolean => standalone(r) && (r.state === 'queued' || heldForUpdate(r)) && hasStart(r) && slotWords(r);
const needsWaiting = (r: TaskRow, onPerson: ReadonlySet<string | undefined>): boolean =>
  (stranded(r) && !heldForUpdate(r)) || (standalone(r) && heldForUpdate(r) && onPerson.has(r.id));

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
const discardAnswers = (store: Store, asked: Map<string, string>, earliest: number): boolean => {
  const readSize = 2000;
  let seq = earliest;
  for (;;) {
    const read = store.recent(['question.answered'], readSize, undefined, { seq, order: 'oldest' });
    if (!read.ok) return false;
    for (const e of read.value) if (e.type === 'question.answered' && e.answer !== RESTARTED) asked.delete(e.questionId);
    const last = read.value.at(-1);
    if (read.value.length < readSize || last === undefined) break;
    seq = last.seq + 1;
  }
  return true;
};

const cardHolds = (store: Store, rows: readonly TaskRow[]): ReadonlySet<string> => {
  const onPerson = new Set<string>();
  const asked = new Map<string, string>();
  let earliest = Number.MAX_SAFE_INTEGER;
  for (const r of rows) {
    if (!standalone(r) || (r.state !== 'queued' && !heldForUpdate(r))) continue;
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
const QUEUE_READ = 2000;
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
  let seq = 0;
  for (;;) {
    const read = store.recent(['task.alert', 'task.resumed'], QUEUE_READ, undefined, { at, seq, order: 'oldest' });
    // A failed page must not mix a partial history with the filing-order fallback.
    if (!read.ok) return new Map();
    for (const e of read.value) recordJoin(joined, e);
    const last = read.value.at(-1);
    if (read.value.length < QUEUE_READ || last === undefined) return joined;
    seq = last.seq + 1;
  }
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
 *  `reread`: the reviews the last daemon left unfinished, taken up again (`review-owed.ts leftReviews`).
 *  `refiled`: the reviews filed and never started (`filedReview`). */
type Restarted = { readonly cut: readonly string[]; readonly queued: readonly TaskRow[]; readonly reread?: readonly RecoveryRequest[]; readonly refiled?: readonly string[] };
/** A task the restart cut short is paused and said so, and true where only the restart paused it — all but a room,
 *  which is not paused (`rooms.ts revive`). A listed row is live: whose pause it was is read before the pause is written. */
const cutShort = (store: Store, bus: EventBus, r: TaskRow, left: readonly string[]): boolean => {
  // Restore the handoff's pause before goals and reviews read it. It is update recovery on every dial,
  // retaining its exact summary, never an ordinary stranded row or a crash-only full-auto restart.
  if (heldForUpdate(r)) {
    if (r.state === 'queued') paused(store, bus, r);
    return false;
  }
  if (!wasRunning(r) || r.room !== '') return false;
  const own = pausedAtRestart(r) === null; return paused(store, bus, r, left) && own;
};

const repairIdle = (o: { readonly store: Store; readonly bus: EventBus; readonly onPerson: ReadonlySet<string | undefined>; readonly left: readonly string[] }, row: TaskRow): boolean => {
  const waiting = needsWaiting(row, o.onPerson);
  if (waiting) aged(o.store, o.bus, row);
  // Update holds may write a pause even without a worker. Never follow that attempt with another repair.
  if (heldForUpdate(row)) return cutShort(o.store, o.bus, row, o.left);
  const cut = cutShort(o.store, o.bus, row, o.left);
  // Existing repair failures stay failures; never follow a refused pause/wait with a different repair.
  if (!waiting && !wasRunning(row)) reownMissing(o.store, o.bus, row, o.onPerson);
  return cut;
};

/** **Every checkout the board names, pinned again from the repo's side** (§1.51) — a task's and a goal's, whatever
 *  its state, before anything reads one: the boot's reclaim, a `/diff`, a resume. The pins died with the process
 *  that cut them, and each `.git` has been a worker's to rewrite since; without this, the daemon's git there fell
 *  back to following it (`daemonGit`), and a respawn built its jail from it. The repo's own checkout is the
 *  developer's and is never a worker's to pin. */
const pinCheckouts = (store: Store, repo: string, rows: readonly TaskRow[]): void => {
  const goals = store.goals();
  const paths = [...rows, ...(goals.ok ? goals.value : [])].flatMap((r) => (hasCheckout(r) && r.worktree !== repo ? [r.worktree ?? ''] : []));
  for (const path of paths) pinFromRepo(path, repo);
};

/** Unknown persisted states stay untouched, but every boot exposes them through the existing non-waiting diagnostic. */
const reportUnknownStates = (store: Store, bus: EventBus, repo: string, rows: readonly TaskRow[]): void => {
  const report = (kind: Lifecycle, id: string, state: string): void => {
    if (!lifecycleState(kind, state)) rowSaved(bus, id, err(new Error(`invalid recorded ${kind} state: ${state}`)));
  };
  for (const row of rows) report('task', row.id, row.state);
  const goals = store.goals();
  if (goals.ok) for (const row of goals.value) report('goal', row.id, row.state);
  const prs = store.prsOf(repo);
  if (prs.ok) for (const row of prs.value) report('pr', row.workId, row.state);
}; const userStopped = (row: TaskRow | null | undefined): boolean => (row?.stopReason ?? '') !== '';
/** What the boot found, and the tasks a restart only interrupted — not the leash's pauses — which are what may go on
 *  by themselves (`boot.ts`, on the one dial on which Briefy acts unasked). */
export const afterRestart = (store: Store, bus: EventBus, repo: string, pool: Pool | undefined): Restarted => {
  const reread = leftReviews(store, bus);
  endLeftShellLines(store, bus);
  const rows = rowsAtBoot(store, bus);
  reportUnknownStates(store, bus, repo, rows);
  pinCheckouts(store, repo, rows);
  const onPerson = cardHolds(store, rows), left = decisionsLeft(store);
  const cut: string[] = [], queued: TaskRow[] = [];
  for (const r of rows) {
    // A second recovery in the same process must never pause the first runner's live work.
    if (ownsWork(store, 'task', r.id) || userStopped(r)) { if (userStopped(r)) inheritCheckout(pool, r, repo); continue; }
    if (!onPerson.has(r.id) && (slotWaiter(r) || untaken(r))) queued.push(r);
    else if (repairIdle({ store, bus, onPerson, left: left.get(r.id) ?? [] }, r)) cut.push(r.id);
    inheritCheckout(pool, r, repo);
  }
  reconcileReservations(store);
  // A kept short job is started from its own saved request (`startKept`), never refiled from the reviewed task's branch.
  return { cut, queued: inQueueOrder(store, queued), reread, refiled: rows.filter((r) => !userStopped(r) && filedReview(store, r, onPerson) && !untaken(r)).map((r) => r.id) };
};

/** **When a vendor's window the last daemon waited on reopens** (`quota.ts windowUntil`), so a restart neither starts
 *  the task into a shut window nor leaves it for a `/resume` once the window has reopened. 0 where none was kept, and
 *  the gate asks the vendor again. */
const quotaDue = (store: Store, r: TaskRow): number => (quotaWaiting(r.lastAction) ? windowUntil(store, r.id) : 0);

/** **Crash-only** (the owner, 2026-09-26: "dependable above all"): the work a restart only interrupted goes on by
 *  itself where the owner took full-auto — a daemon updated or killed mid-goal left every task paused for a `/resume`
 *  nobody was there to type. The leash's own pauses are not in `cut`, and every other dial waits for the owner. */
type GoOn = { readonly store: Store; readonly bus: EventBus; readonly dial: () => Profile; readonly resume: (taskId: string) => Promise<unknown>; readonly queue?: (taskId: string, rank: Rank | undefined) => Promise<unknown>; readonly updated: readonly string[]; review?(request: RecoveryRequest): unknown; readonly refile?: (taskId: string) => unknown; readonly again?: () => void; readonly restoreHolds?: () => void };
type LegacyGoOn = Omit<GoOn, 'review'> & { readonly review?: (taskId: string) => unknown };
const recoveryError = (value: unknown): string | null => {
  if (value === null || typeof value !== 'object' || !('ok' in value) || value.ok !== false || !('error' in value)) return null;
  return String(value.error);
};
const recoverReview = (o: GoOn, request: RecoveryRequest): void => {
  const taskId = typeof request === 'string' ? request : request.jobId;
  const alert = (detail: string): void => { o.bus.emit({ type: 'task.alert', taskId, kind: 'no-start', detail: `short job recovery: ${detail}` }); };
  try {
    const recovered = o.review?.(request);
    const failed = recoveryError(recovered);
    if (failed !== null) alert(failed);
  } catch (cause) { alert(cause instanceof Error ? cause.message : String(cause)); }
};
/** What an update paused goes on by itself, and the reviews whose short jobs the last daemon left are asked again — a
 *  review is no merge: on any dial, read where one is already on record. So does a command the person had answered as
 *  taken, a `/merge`, that the last daemon never saw end (`front-actions.ts createLater`): they asked for it already. */
const wake = (found: Restarted, o: GoOn, carried: ReadonlySet<string>): void => {
  for (const id of o.updated) if (!carried.has(id)) void o.resume(id);
  for (const request of found.reread ?? []) recoverReview(o, request);
  // …and a review filed and never started starts from where it was filed, as `/resume` starts it (`review.ts resumeFiled`).
  for (const id of found.refiled ?? []) o.refile?.(id);
  o.again?.();
  o.restoreHolds?.();
};
const unchangedQueueRow = (before: TaskRow, now: TaskRow | null): boolean =>
  now !== null && now.state === before.state && now.summary === before.summary && now.lastAction === before.lastAction && (now.stopRevision ?? 0) === (before.stopRevision ?? 0);
export function goOn(found: Restarted, o: LegacyGoOn, now?: number): { readonly stop: () => void };
export function goOn(found: Restarted, o: GoOn, now: number = Date.now()): { readonly stop: () => void } {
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
    if (!repair(o, r, { summary: '', lastAction: detail }, { type: 'task.alert', taskId: r.id, kind: 'declared', detail })) { off(); return; }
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
  if (o.dial() === 'full-auto') for (const id of found.cut) void o.resume(id);
  return { stop: () => { stopped = true; for (const timer of timers) clearTimeout(timer); timers.clear(); } };
}

type Kept = AnswerDeps & { readonly runner: Pick<TaskRunner, 'run'>; readonly repo?: string };
/** **A short job no worker took goes on as it was filed** (the owner, 2026-10-28 22:24): on its own row and id, at its
 *  place in the slot queue, from the start saved when it was filed — a resume starts a goal's job from the goal's branch
 *  (`startsFrom`) — and an answer job on its saved request (`answerAgain`). Its caller, asking again, awaits this row. */
const startKept = (o: Kept, row: TaskRow, rank: Rank | undefined): Promise<unknown> => {
  // A dropped goal's job is not carried on (`goal-waits.ts goalShut`): it ends, saying why.
  const shut = shutFor(o.store, row.goalId);
  if (shut !== null) return Promise.resolve(failedAnswer(o, row.id, shut));
  const queued = requeue(o, row.id); if (!queued.ok) return Promise.resolve(err(queued.error.message));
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

/** **An update that cut no agent** (task row 128): the tasks the last daemon paused for it, each at its checkpoint, go on
 *  by themselves on any dial — nobody but Briefy stopped them. What a restart cut short (`goOn`) still waits for the
 *  owner off full-auto. */
export const pausedForUpdate = (store: Store): readonly string[] => forUpdate(store).map((r) => r.id);

const forUpdate = (store: Store): readonly TaskRow[] => {
  const rows = taskRows(store);
  const onPerson = cardHolds(store, rows);
  return rows.filter((r) => heldForUpdate(r) && !(standalone(r) && onPerson.has(r.id)));
};

/** The repos an update paused work in, or a command answered as taken was left in (`front-actions.ts createLater`): each
 *  attaches so its own boot's `goOn` takes that work up — nobody need walk in for it. */
const updatedRepos = (store: Store): readonly string[] => {
  const kept = store.laterRepos();
  return [...new Set([...forUpdate(store).flatMap((r) => (r.repo === null || r.repo === '' ? [] : [r.repo])), ...(kept.ok ? kept.value : [])])];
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
