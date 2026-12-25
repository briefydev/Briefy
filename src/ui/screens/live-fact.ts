// What a running task is doing **right now**, as one fact (the ratified spec, 2026-09-14: C4, C5, W5, S1, S2).
// Three surfaces say it — the dock's ticking row, the pane's living row, the sidebar's crew row — and they read
// one derivation so they cannot disagree (R7). Two counters, never faked from each other (P4): how long the
// task has run, and how long since its worker last said anything, so "thinking" and "wedged" read apart.
//
// The verb is the **stage** the task is at (fix 5, gates on screen), and inside the worker's stage its last call:
// `worker · bash npm test` → `verify · test · lint` → `review`. The gates were invisible — the row wore the
// worker's last call through a verify that took a minute — and the stage rides the tree, off the daemon's own
// events (`tree.ts Stage`), so every surface names the same one.
import { UI } from '../../core/budgets.js';
import type { Cell } from '../paint/model.js';
import { ageDue } from '../paint/living.js';
import { clock, shortClock, shortClockNext, spanStart, spanWords, spendCells, stepNext } from '../paint/units.js';
import { lastWorkerOf, taskSpend, type TaskNode, type Tree } from '../tree.js';
import type { Seen, Watched } from './live-worker.js';
import type { WorkerCalling } from './worker-streamed.js';
import type { PlanningGoal, PlanningGoals } from './planning-goals.js';
import { called } from './worker-calls.js';
import { isReport } from '../../workers/describe.js';
import { deeperWords } from '../thinking.js';
import { workerDoing, workerWriting } from '../doing-words.js';
import { clipWords } from '../paint/lay.js';
import { isCall, waitedOn } from './worker-thinking.js';
import { landsElsewhere, reviewOut } from './board-waits.js';

export type LiveFact = {
  /** The stage, and inside the worker's the last call in the timeline's words — `worker · bash npm test`, or
   *  `worker` alone before there is one; `verify · test`; `review`. */
  readonly verb: string;
  /** How long the task has run. */
  readonly elapsed: string;
  /** Where that clock counts from while it runs — its drawer runs it between frames (`paint/moving.ts`) or asks for its
   *  next second; absent where it stands still. */
  readonly from?: number;
  /** The chat's own work in progress once its turn has ended — a goal its planner is on — whose line is the live edge
   *  the chat has then: its words under the sweeping light, as the turn's row wears it (the alive design, 2026-10-23;
   *  the owner: no "dynamic beautiful ui experience while briefy was planning"). */
  readonly lead?: true;
  /** What it has cost, styled (`spendCells`). */
  readonly spend: readonly Cell[];
  /** `45s since last event`, once the worker has been quiet past `UI.quietAfterMs`; null while it is talking. */
  readonly since: string | null;
  /** Which of the task's steps runs now, for the card's progress line (task row 62): the worker builds, the gate runs
   *  the checks, a reviewer reads — off the tree's own stage, the one every surface names. */
  readonly step?: LiveStep;
};

export type LiveStep = 'build' | 'checks' | 'review';

/** What a thing in progress is at: a chat turn; a task waiting for a slot, worked, checked, reviewed, in a room, or
 *  waiting in the merge queue; a goal its planner is on. */
export type Phase = 'turn' | 'queued' | 'working' | 'checks' | 'review' | 'room' | 'merging' | 'planning';

/** **Something in progress now** (the alive design, 2026-10-23; the owner: "Dont fix each senario fix root cause"). */
export type Activity = { readonly key: string; readonly phase: Phase };

/** A task's phase while it is in progress; null once it is not. */
const phaseOf = (t: TaskNode): Phase | null => {
  if (t.state === 'queued') return 'queued';
  if (t.state === 'running') return t.room ? 'room' : t.stage === 'verify' ? 'checks' : t.stage === 'review' ? 'review' : 'working';
  return t.state === 'done' && t.inQueue > 0 ? 'merging' : null;
};

/** **Everything in progress, in one list**: the chat's turn, every task in a phase that runs, every goal its planner is
 *  on. What everything that asks "is anything happening" reads — the loop's clock (`ui/derive.ts idleOf`,
 *  `engine/session.ts living`) and the guard that every such thing is drawn moving (`alive.test.ts`). Three private
 *  lists of "running" had each left a planning goal off, so the whole screen stood still while it planned. */
type ActivityInput = { readonly busy: boolean; readonly tree: Tree; readonly goals?: PlanningGoals | undefined };
function* activities(o: ActivityInput): Generator<Activity> {
  if (o.busy) yield { key: 'turn', phase: 'turn' };
  for (const id of o.tree.order) {
    const t = o.tree.tasks[id];
    const phase = t === undefined ? null : phaseOf(t);
    if (phase !== null) yield { key: `task:${id}`, phase };
  }
  for (const g of Object.values(o.goals ?? {})) yield { key: `goal:${g.goalId}`, phase: g.checking === true ? 'checks' : 'planning' };
}

/** Callers asking only whether any activity exists stop at the first, using the same phase derivation. */
export const activitiesOf = (o: ActivityInput, limit = Infinity): readonly Activity[] => {
  const rows: Activity[] = [];
  for (const activity of activities(o)) {
    rows.push(activity);
    if (rows.length >= limit) break;
  }
  return rows;
};
const stepOf = (stage: string | undefined): LiveStep => (stage === 'verify' ? 'checks' : stage === 'review' ? 'review' : 'build');

const WORKER = 'worker';
const MS_PER_MIN = 60_000;
const SECOND_MS = 1000;

/** The cards open right now, as the screen holds them: a task's own is the first thing its row says (A7). */
type Asked = readonly { readonly taskId?: string; readonly text: string }[];

type Input = { readonly tree: Tree; readonly watched: Watched; readonly now: number; readonly taskId: string; readonly questions?: Asked };

/** The line of the wait a task is in, which stands over its worker's last words until the wait ends. */
export const waitSaid = (t: Pick<TaskNode, 'wait' | 'lastAction'> | undefined): string | null => (t?.wait === undefined || t.lastAction === '' ? null : t.lastAction);

/** Latest worker speech, including replayed prose, then the last call before it has spoken. */
export const lastVerbOf = (watched: Pick<Watched, 'calls'>, taskId: string, spoken = ''): string | null => {
  if (spoken.trim() !== '') return spoken;
  const prose = watched.calls[taskId]?.findLast((s) => s.verb === '' && s.subject.trim() !== '')?.subject;
  if (prose !== undefined) return prose.replace(/\s+/gu, ' ').trim();
  const last = watched.calls[taskId]?.findLast(isCall);
  return last === undefined ? null : `${last.verb} ${last.subject}`.trim();
};

/** The words of a step, on a row that also carries the clock and the spend. */
const DOING = 60;

/** **The step a worker is on now** (the owner, 2026-10-21: the row said `running` and nothing more): `thinking` while a
 *  stretch of thought is open, else the call it waits on in its row's words — `reading near.mts`, `running tests` — never
 *  the row's own check, which runs beside it — or `writing`, whichever began last; between calls, the chat's own words for that wait
 *  (`betweenCalls`). One reading for the pane's live line and the sidebar's row (the owner, 2026-10-22, R7). */
const stepNow = (w: Watched, taskId: string, now: number): string => {
  const { step } = onNow(w, taskId, now);
  return typeof step === 'string' ? step : clipWords(workerDoing(step).replace(/\s+/gu, ' '), DOING);
};

/** The step itself — the call it waits on, or the words of a step no row of the timeline stands for — and when it
 *  began, null where the stream does not say. */
type Step = { readonly step: Seen | string; readonly since: number | null };
const onNow = (w: Watched, taskId: string, now: number): Step => {
  const thinking = w.thinking?.[taskId];
  if (thinking !== undefined) return { step: 'thinking', since: thinking.since };
  const writing = writingStep(w, taskId, now);
  if (writing !== null) return writing;
  const open = openCallOf(w, taskId);
  if (writingSince(w, taskId) >= (open?.at ?? 0)) return { step: 'writing', since: null };
  return open === undefined ? waitStep(w.calls[taskId]?.at(-1), now) : { step: open, since: open.at };
};

/** When the step `stepLine` says now began, for its own clock beside the task's; null for the gate's stages, whose
 *  start nothing here holds, and where the stream does not say. */
export const stepSince = (w: Watched, taskId: string, now: number, tree: Tree): number | null =>
  stageOf(tree, taskId) === null ? onNow(w, taskId, now).since : null;

/** The call whose words `stepLine` says now; null while it says anything else — the gate, a thought, the wait between
 *  calls. A pane that draws that call's row beside the line leaves the words to the row. */
export const stepCall = (w: Watched, taskId: string, now: number, tree: Tree): Seen | null => {
  if (stageOf(tree, taskId) !== null) return null;
  const { step } = onNow(w, taskId, now);
  return typeof step === 'string' ? null : step;
};

/** The call being written, in its words, once it has any worth saying (`named`); null before that, and where none is. */
const writingStep = (w: Watched, taskId: string, now: number): Step | null => {
  const writing = w.calling?.[taskId];
  return writing !== undefined && named(writing, now) ? { step: clipWords(callWords(writing, taskId).replace(/\s+/gu, ' '), DOING), since: writing.since } : null;
};

/** The wait between calls — or, once its report is in, the hand-over: nothing thinks then, and `Thinking…` flashed
 *  between the done card and the checks (2026-11-27). */
const waitStep = (last: Seen | undefined, now: number): Step => ({ step: last?.report !== undefined ? HANDED_IN : betweenCalls(last, now), since: last?.gave?.at ?? last?.at ?? null });
const HANDED_IN = 'handing in its work';

/** **Whether a call being written has words worth saying yet.** Its file or its command is written a moment after it
 *  opens, and until then its action alone stood on the line: `Reading the result…`, `Changing…`, `Changing soak.sh…`
 *  within one second — three texts, the middle one read by nobody (a live run, 2026-11-27: nine such flashes of 0.3 to
 *  0.9 s). The line keeps what it said for that moment; a call that stays nameless past it says its action, as before,
 *  and a report says itself at once. Asks for the frame the moment ends on (`living.ts ageDue`). */
const named = (c: WorkerCalling, now: number): boolean => {
  if (isReport(c.name) || Object.values(c.input).some((value) => value !== '') || now - c.since >= NAMED_WITHIN_MS) return true;
  ageDue(c.since + NAMED_WITHIN_MS);
  return false;
};
const NAMED_WITHIN_MS = 1000;

/** **A call being written, in the words of the call it becomes** (the owner, 2026-10-23): read by the same reader the
 *  call's row is (`worker-calls.ts called`), so `changing notes.md` from its first whole field is the row's own words
 *  when it lands, and nothing jumps; before that field is whole, its action alone (`doing-words.ts workerWriting`). */
const callWords = (c: WorkerCalling, taskId: string): string =>
  isReport(c.name) ? REPORTING : workerWriting(called({ type: 'worker.tool', taskId, workerId: '', name: c.name, input: c.input, parent: null, id: c.callId, seq: 0, at: c.since }));

/** **A worker writing its report** (`describe.ts isReport`): the call that hands its work back does nothing, so it
 *  has no row to borrow words from, and the line said `Running…` and no more for the 14 s a review wrote its verdict
 *  (2026-11-27). */
const REPORTING = 'writing the report';

/** The call a worker waits on now — never the row's own check, which runs beside it. */
const openCallOf = (w: Watched, taskId: string): Seen | undefined => w.calls[taskId]?.findLast((s) => waitedOn(s) && s.verb !== 'check');

/** When the words being written began; -1 where none are. */
const writingSince = (w: Watched, taskId: string): number => w.writing?.[taskId]?.at ?? -1;

/** **Between calls**, the chat's own words for the same wait (`front-row.ts`, task row 98): an answer just back is read in
 *  its words — `reading the result`, `reading the error` — and then the model is thinking, deeper the longer it goes
 *  (`thinking.ts deeper`), never a made-up verb. */
const betweenCalls = (last: Seen | undefined, now: number): string => {
  const back = last !== undefined && isCall(last) ? last.gave : undefined;
  const deep = deeperWords(back?.at ?? last?.at ?? now, now);
  if (deep !== null) return deep;
  return back === undefined ? 'thinking' : back.ok ? 'reading the result' : 'reading the error';
};

/** The step as a line says it: `Running rules-files.test.ts…`, `Thinking…` — and, given the tree, the gate's stage while
 *  it runs (`Verify · test · lint…`, `Review…`), which outranks the worker's last step on every surface (fix 5, R7): the
 *  pane's live line said `Reading the result…` while the checks ran (measured 2026-10-23). */
export const stepLine = (w: Watched, taskId: string, now: number, tree?: Tree): string => {
  const step = (tree === undefined ? null : stageOf(tree, taskId)) ?? stepNow(w, taskId, now);
  return `${step.charAt(0).toUpperCase()}${step.slice(1)}…`;
};

/** The stage a task is at, in the row's words (fix 5): `verify · test · lint` while the gate runs its checks,
 *  `review` while the change is read; **null while the worker is on it** — that stage is what the worker is doing,
 *  and each surface says it in its own room (the ticking row as `worker · <call>`, the crew row as the call). */
export const stageOf = (tree: { readonly tasks: Readonly<Record<string, Pick<TaskNode, 'stage' | 'checks'>>> }, taskId: string): string | null => {
  const task = tree.tasks[taskId];
  if (task?.stage === 'verify') return ['verify', ...task.checks].join(' · ');
  return task?.stage === 'review' ? 'review' : null;
};

/** When the task's worker last said anything — a call, a sentence, a usage line, and what streams between them: a call
 *  being written, a running call's output, a thought's estimate (the owner, 2026-10-23); 0 before it said anything. */
const heardAt = (i: Input): number => Math.max(lastWorkerOf(i.tree, i.taskId)?.lastAt ?? 0, i.watched.calls[i.taskId]?.at(-1)?.at ?? 0, streamedAt(i.watched, i.taskId));

/** When something last streamed on a task between its calls: a call being written, a running call's output, a thought's
 *  estimate; 0 where nothing has. */
const streamedAt = (w: Watched, taskId: string): number => Math.max(w.calling?.[taskId]?.at ?? 0, w.progress?.[taskId]?.at ?? 0, w.thinking?.[taskId]?.heard ?? 0);

/** **How long a worker has been silent, where silence means something** (the design, 2026-10-22; the reference CLI's
 *  stall drift): no call out, no words being written, nothing heard — 0 while a call runs, since then it waits on the
 *  call and not on itself. Asks for the frames its words and inks change in (`living.ts ageDue`). */
export const quietFor = (i: Input): number => {
  const heard = heardAt(i);
  if (heard === 0 || openCallOf(i.watched, i.taskId) !== undefined || writingSince(i.watched, i.taskId) >= 0) return 0;
  const ms = Math.max(0, i.now - heard);
  // The next frame its look changes in: amber at half a minute, then its words' own step — a minute's, past one.
  ageDue(i.now + (ms < QUIET_AMBER_MS ? QUIET_AMBER_MS - ms : Math.min(ms < QUIET_RED_MS ? QUIET_RED_MS - ms : Infinity, shortClockNext(ms))));
  return ms;
};
/** Silence turns the live line amber here, and red past `QUIET_RED_MS`. */
export const QUIET_AMBER_MS = 30_000;
const QUIET_RED_MS = 60_000;
/** **A front that says nothing while it writes** (the alive design, 2026-10-23): Codex's app-server sent nothing for 65–74 s
 *  while its model wrote a patch, in three runs (plain, `summary:"auto"`, patch streaming asked for; probes in
 *  `notes/alive-handoff-2026-10-23/probes/`). Its silence is amber as any other, and red only past three minutes — red at
 *  a minute said "stuck" of a worker doing what it always does. */
const QUIET_WRITES: ReadonlySet<string> = new Set(['codex', 'codex-native']);
const QUIET_WRITES_RED_MS = 180_000;
export const quietRedFor = (adapter: string): number => (QUIET_WRITES.has(adapter) ? QUIET_WRITES_RED_MS : QUIET_RED_MS);

/** The footer's and the dock's second counter, once it means something (P4). */
export const sinceOf = (quietMs: number): string | null => (quietMs > UI.quietAfterMs ? `${shortClock(quietMs)} since last event` : null);

/** The sidebar's honest word for a stream gone quiet: `quiet 2m`, in whole minutes past a minute, else seconds. */
export const quietWord = (quietMs: number): string | null =>
  quietMs <= UI.quietRowAfterMs ? null : quietMs < MS_PER_MIN ? `quiet ${shortClock(quietMs)}` : `quiet ${String(Math.floor(quietMs / MS_PER_MIN))}m`;

/** When each word next changes, `ms` into the quiet: the first words, then their own clock's step. */
const sinceNext = (ms: number): number => (ms <= UI.quietAfterMs ? UI.quietAfterMs - ms + 1 : shortClockNext(ms));
const quietNext = (ms: number): number => (ms <= UI.quietRowAfterMs ? UI.quietRowAfterMs - ms + 1 : ms < MS_PER_MIN ? shortClockNext(ms) : stepNext(ms, MS_PER_MIN));

/** **A quiet as drawn** (task 496): its words off the time the worker was last heard, and the frame they next change in
 *  asked for (`living.ts ageDue`) — a quiet runs with the clock until the worker speaks. Never heard is no quiet. */
const told = (at: number, now: number, words: (ms: number) => string | null, next: (ms: number) => number): string | null => {
  if (at === 0) return words(0);
  const ms = Math.max(0, now - at);
  ageDue(now + next(ms));
  return words(ms);
};
/** `sinceOf` for a quiet since `at`: the front's thought, whose estimates stopped coming. */
export const heardSince = (at: number, now: number): string | null => told(at, now, sinceOf, sinceNext);
/** `sinceOf` for a task's worker. */
const sinceSaid = (i: Input): string | null => told(heardAt(i), i.now, sinceOf, sinceNext);
/** `quietWord` for a task's worker. */
export const quietSaid = (i: Input): string | null => told(heardAt(i), i.now, quietWord, quietNext);

/** What moves a memoised transcript while nothing arrives: a row that ticks (C4). The key is the clock's
 *  second, the timeline the facts come off, and the stage each live row is at (fix 5 — a gate that starts
 *  between two ticks would otherwise wait a second for its word) — and **empty while no row is live**, so an
 *  idle transcript is never re-wrapped for a tick (`engine/session.ts`). */
export const liveKeyOf = (o: { readonly lines: readonly { readonly kind: string; readonly live?: { readonly taskId: string } }[]; readonly now: number; readonly watched: Watched; readonly tree: Tree }): string => {
  const live = o.lines.flatMap((l) => (l.kind === 'pair' && l.live !== undefined ? [l.live.taskId] : []));
  if (live.length === 0) return '';
  const calls = Object.values(o.watched.calls).reduce((n, list) => n + list.length, 0);
  return `${String(Math.floor(o.now / SECOND_MS))}:${String(calls)}:${live.map((id) => stageOf(o.tree, id) ?? o.watched.goals?.[id]?.step ?? '').join(',')}`;
};

/** A task's own reading of the tree a client holds, by its id: false for a task it does not hold. */
const heldAs = (is: (t: TaskNode) => boolean) => (tree: Tree): ((taskId: string) => boolean) => (taskId) => {
  const t = tree.tasks[taskId];
  return t !== undefined && is(t);
};
/** Whether a finished task waits on no merge of its own — a plan, a review, a goal's task (`board-waits.ts
 *  landsElsewhere`, the board's own rule): what a task's card in the transcript asks (`elsewhere`). */
export const elsewhereOf = heldAs(landsElsewhere);
/** Whether a finished task's review is still out (`board-waits.ts reviewOut`, the offer's own reading): its card says so. */
export const reviewingOf = heldAs(reviewOut);

/** The same, bound to the tree a client holds: what the transcript's rows ask for (`conversation.ts` `live`). */
export const liveRowsOf = (o: Omit<Input, 'taskId'>): ((taskId: string) => LiveFact | null) => (taskId) => liveFactOf({ tree: o.tree, watched: o.watched, now: o.now, taskId, ...(o.questions === undefined ? {} : { questions: o.questions }) });

/** The verb ladder (A7): what needs you, then the gate that is running, then the worker and what it is on. A real
 *  status always outranks decoration, and there is no whimsy to fall through to: before the first call the row
 *  says `worker`, which is the one thing known. */
const verbOf = (i: Input): string => {
  const card = i.questions?.find((q) => q.taskId === i.taskId);
  if (card !== undefined) return `waiting on you · ${card.text}`;
  const stage = stageOf(i.tree, i.taskId);
  if (stage !== null) return stage;
  const call = waitSaid(i.tree.tasks[i.taskId]) ?? lastVerbOf(i.watched, i.taskId, lastWorkerOf(i.tree, i.taskId)?.now);
  return call === null ? WORKER : `${WORKER} · ${call}`;
};

/** **A goal its planner is on** (the owner, 2026-10-23): no task yet, so its line's fact is the planner's step and how
 *  long it has planned, ticking each second; null once the planning is over. */
const planningFact = (goal: PlanningGoal | undefined, now: number): LiveFact | null => {
  if (goal === undefined) return null;
  return { verb: goal.step === '' ? 'planning' : goal.step, elapsed: clock(Math.max(0, now - goal.since)), from: goal.since, spend: [], since: null, lead: true };
};

/** The fact for a task that is running; null for one that is not — a settled row has nothing live to say. */
const liveFactOf = (i: Input): LiveFact | null => {
  const task = i.tree.tasks[i.taskId];
  if (task === undefined) return planningFact(i.watched.goals?.[i.taskId], i.now);
  if (task.state !== 'running') return null;
  const worker = lastWorkerOf(i.tree, i.taskId);
  const span = spanWords(task, i.now);
  const from = spanStart(task);
  // The task's spend, not the worker's (row 6): this row's clock is the task's span, and its money is the same span's.
  return { verb: verbOf(i), elapsed: span === '' ? clock(0) : span, ...(from === null ? {} : { from }), spend: worker === null ? [] : spendCells(taskSpend(i.tree, i.taskId)), since: sinceSaid(i), step: stepOf(task.stage) };
};
