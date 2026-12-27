// **Blocked, and back** — a dependent stops behind a failure and comes back when what blocked it does: when a task of a
// goal finishes, every row it blocked whose predecessors are now all clear of failure is queued again, and the goal —
// `failed` only because of them — runs on. A chain unwinds one link at a time, each when its own predecessor finishes,
// so nothing starts ahead of the work it builds on.
//
// **Waiting, not failed**: a dependent behind a stopped task is said paused, with the command that carries it on; and a
// goal with a stopped task waits on it — `awaiting`, its summary naming the task — instead of being judged.
import { z } from 'zod';
import type { EventBus, Stamped } from '../core/events.js';
import { objectIn } from '../core/json.js';
import { err, ok, tryCatch, valuesOf, type Result } from '../core/result.js';
import { cutHeld } from '../memory/phone-cut.js';
import { goalIn, taskIn, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import { ownAnswer } from './ask.js';
import { CONFLICT } from './conflict.js';
import type { GoalsOptions } from './goals.js';
import { clip, FAILED_STATES, idsOf } from './landing.js';
import { waiting } from './legs.js';
import { conflictSettled } from '../core/words.js';
import { blockedOut, outOfCrew } from './crew.js';
import { checksLine } from './merge-after.js';
import { dayHeld } from './park.js';
import { windowUntil } from './quota.js';
import { localMinute } from '../core/time.js';
import { board, moveTask, rowSaved, type TaskMoves } from './task-row.js';

/** **Held by the day's ceiling, as the goal reads its rows**: `paused`, and at rest until a `/resume`. */
export const heldToday = (row: TaskRow, stateOf: (row: TaskRow) => string): boolean => dayHeld({ state: stateOf(row), summary: row.summary });

/** The task this one carries on, by id, or null: only rows an earlier version filed have one (`work-origin.ts`). */
export const carriesOn = (row: Pick<TaskRow, 'origin'>): string | null => row.origin?.facts?.carries ?? null;
/** Whether what this task left is filed already: a row of its goal carries it on. */
export const handedOn = (rows: readonly TaskRow[], id: string): boolean => rows.some((r) => carriesOn(r) === id);
/** The ids a row waits on, a task handed on read as the tasks carrying it on: its work is theirs to land now. */
const waitsThrough = (rows: readonly TaskRow[], ids: readonly string[], seen: ReadonlySet<string> = new Set()): readonly string[] =>
  ids.flatMap((id) => {
    const carriers = rows.filter((r) => carriesOn(r) === id).map((r) => r.id);
    return carriers.length === 0 || seen.has(id) ? [id] : waitsThrough(rows, carriers, new Set([...seen, id]));
  });
/** Where a row's branch starts: the branch of the task it carries on, which holds that task's commits — else the goal's,
 *  as for a carrier whose own predecessors landed there. */
export const startsFrom = (rows: readonly TaskRow[], row: TaskRow, goal: string | null, landed: ReadonlySet<string>): { readonly from?: string } => {
  const carried = rows.find((r) => r.id === carriesOn(row))?.branch ?? '';
  const from = carried === '' || waitsThrough(rows, idsOf(row.dependsOn)).some((id) => landed.has(id)) ? goal : carried;
  return from === null ? {} : { from };
};
/** The tasks whose result a row waits for, and below, the ones it waits on only for a file it shares with them. */
const resultsOf = (rows: readonly TaskRow[], row: TaskRow): readonly string[] => waitsThrough(rows, idsOf(row.dependsOn).filter((id) => !idsOf(row.sharesOn ?? null).includes(id)));
export const turnsOf = (rows: readonly TaskRow[], row: TaskRow): readonly string[] => waitsThrough(rows, idsOf(row.sharesOn ?? null)).filter((id) => !resultsOf(rows, row).includes(id));

/** **A turn on a file is no wait on a task that stopped**: a wait only a shared file made (`sharesOn`, `planner.ts
 *  takeTurns`) holds while that task runs, and lets go once it failed, is held or is paused. The waiter starts from the
 *  goal branch as it stands, and a conflict later is the landing's own fix task. A wait on a result always holds. */
const sharesStalled = (turns: readonly string[], dep: TaskRow, stateOf: (row: TaskRow) => string): boolean =>
  turns.includes(dep.id) && (FAILED_STATES.has(stateOf(dep)) || stateOf(dep) === 'paused');

/** What holds a dependent: a predecessor the day's ceiling holds (money), or one you stopped or removed, or one blocked
 *  behind either. One that failed on its own holds nothing (`goal-waits.ts MISSED`). */
export const heldBy = (deps: readonly TaskRow[], stateOf: (row: TaskRow) => string): readonly TaskRow[] =>
  deps.filter((d) => heldToday(d, stateOf) || stateOf(d) === 'blocked' || outOfCrew({ ...d, state: stateOf(d) }));

/** A dependent that cannot start because what it waits on is held: blocked on its row, and said paused behind it — and
 *  out of the crew at once where what it waits on is gone from the board, removed or stopped by you (`crew.ts`). */
export const blockBehind = (o: TaskMoves & { readonly bus: EventBus }, row: TaskRow, on: readonly TaskRow[], why: string): void => {
  const which = on.map((d) => `#${d.id}`).join(', ');
  const saved = moveTask(o, row.id, { state: 'blocked', fromStates: ['queued', 'blocked'], summary: `blocked: ${which} ${why}` }, { type: 'task.paused', why: `behind ${which}, which ${why}`, lift: on.map((d) => `/resume ${d.id}`).join(' · ') });
  if (!rowSaved(o.bus, row.id, saved)) return;
  blockedOut(o, row, on);
};

/** How a goal waiting on a stopped task's summary begins: what `unblock` and a restart read it back by. */
const WAITS_ON = 'waiting on #';
const REASON_CHARS = 300;

/** One task a goal waits on, as the wait says it: why it stopped, and what lifts it — '' where its why says that too. */
export type Held = { readonly id: string; readonly why: string; readonly lift: string };
/** **The wait, every task it names in one line**: of several, each says its own why, and the commands that lift them
 *  stand together, what only an answer lifts last. */
export const waitLine = (held: readonly Held[]): string => {
  // One why every task shares is said once.
  const same = held.length > 1 && held.every((h) => h.why === held[0]?.why);
  const why = held.length === 1 || same ? [held[0]?.why ?? ''] : held.map((h) => `#${h.id} ${h.why}`);
  const lifts = held.flatMap((h) => (h.lift === '' ? [] : [h.lift])), typed = (lift: string): boolean => lift.startsWith('/');
  const said = [...lifts.filter(typed), ...lifts.filter((lift) => !typed(lift))].join(' · ');
  return `${WAITS_ON}${held.map((h) => h.id).join(', #')}: ${why.join(' · ')}${said === '' ? '' : ` — ${said}`}`;
};
/** The wait on this task, with every other the goal waits on where one of them is paused. */
const waitFrom = (o: Pick<Options, 'beside'>, goalId: string, first: Held): string => waitLine([first, ...(o.beside?.(goalId) ?? []).filter((h) => h.id !== first.id)]);
const WAITED = new RegExp(`^${WAITS_ON}([^:]+):`, 'u');
/** The ids a wait's line opens with, each whole: `/resume 4` is never one of #41. */
const waitedIds = (summary: string): readonly string[] => WAITED.exec(summary)?.[1]?.split(', #') ?? [];
/** **A wait in one breath, as the chat's news says it**: the tasks it waits on and what lifts them, `waits on #5, #6 —
 *  /resume 5 · /resume 6` — each task's own news said why it stopped. Null for a wait said otherwise. */
export const waitShort = (reason: string): string | null => {
  const ids = waitedIds(reason);
  if (ids.length === 0) return null;
  const at = reason.lastIndexOf(' — ');
  return `waits on #${ids.join(', #')}${at < 0 ? '' : ` — ${reason.slice(at + ' — '.length)}`}`;
};
const VERDICTS_READ = 200;

/** The red checks of the task's last verdict in their own words (`checksLine`), or '': a goal's news names what refused it. */
const refusedBy = (store: Pick<Store, 'recent'>, goal: GoalRow, taskId: string): string => {
  const repo = goal.repo ?? '';
  const last = valuesOf(store.recent(['task.verified'], VERDICTS_READ, repo === '' ? undefined : repo)).filter((e) => e.type === 'task.verified' && e.taskId === taskId).at(-1);
  const red = last?.type === 'task.verified' ? last.checks.filter((c) => !c.ok && c.warning !== true).map((c) => ({ name: c.name, ok: c.ok, evidence: c.evidence })) : [];
  return checksLine(red);
};

/** The rows a row waits for before it starts: a wait only a shared file made lets go of a task that stopped (S264). */
export const predecessors = (rows: readonly TaskRow[], row: TaskRow, stateOf: (row: TaskRow) => string): readonly TaskRow[] => {
  const turns = turnsOf(rows, row);
  return waitsThrough(rows, idsOf(row.dependsOn)).flatMap((id) => rows.filter((r) => r.id === id && !sharesStalled(turns, r, stateOf)));
};

/** Whether this goal waits on a task of its that stopped or is paused — on this one, where it is named. */
export const waitsOn = (goal: GoalRow | null, taskId?: string): boolean => goal?.state === 'awaiting' && (taskId === undefined ? goal.summary.startsWith(WAITS_ON) : waitedIds(goal.summary).includes(taskId));

/** A goal waiting on a task runs on the moment that task starts again (plan step 3): whether it did. */
export const ranOn = (store: Pick<Store, 'updateGoal'>, goal: GoalRow | null, taskId: string, how = 'started again'): boolean => {
  if (goal === null || !waitsOn(goal, taskId)) return false;
  if (!rowSaved(undefined, goal.id, store.updateGoal(goal.id, { state: 'running', fromStates: ['planning', 'awaiting', 'running', 'done', 'failed'], summary: `runs on: #${taskId} ${how}` }))) return false;
  return true;
};

/** A goal waiting on a task of its runs on too once that task leaves the crew (`crew.ts`): nothing to wait on, as for
 *  one you stopped. Whether it did. */
export const leftOn = (store: Pick<Store, 'updateGoal'>, goal: GoalRow | null, taskId: string): boolean => ranOn(store, goal, taskId, 'left the crew');

/** Whether only the user starts this task again: a phone that was cut off started it, whoever's its goal is. */
const usersAlone = (o: Pick<Options, 'store'>, taskId: string): boolean => cutHeld(o.store, taskId, []) !== null;

/** Still in the crew, and the goal's to carry on. */
const carries = (o: Pick<Options, 'store'>, row: TaskRow): boolean => !outOfCrew(row) && !usersAlone(o, row.id);

/** A goal whose task stopped in its vendor's shut window resumes that task by itself when the window opens: through the
 *  `/resume` a person types, on the same vendor, once per window. Not where the goal moved on, the task was resumed, or only
 *  the user starts it again. */
type Waits = Pick<Options, 'store' | 'bus' | 'tasks' | 'beside'> & { readonly opening: Map<string, ReturnType<typeof setTimeout>> };
const reopens = (o: Waits, goalId: string, taskId: string, until: number): void => {
  const key = `${goalId}:${taskId}:${String(until)}`;
  if (o.opening.has(key)) return;
  o.opening.set(key, setTimeout(() => {
    o.opening.delete(key);
    if (waitsOn(goalIn(o.store, goalId) ?? null, taskId) && !usersAlone(o, taskId)) void o.tasks.resume(taskId, undefined, 'briefy');
  }, until - Date.now()).unref());
};

/** The rows a goal's wait is read off, with the states the bus already said of them. */
type Crew = { readonly rows: readonly TaskRow[]; readonly stateOf: (row: TaskRow) => string };
const stoppedOf = ({ rows, stateOf }: Crew): readonly TaskRow[] => rows.filter((r) => r.reviewOf === null && (stateOf(r) === 'failed' || heldToday(r, stateOf)) && !outOfCrew(r) && !handedOn(rows, r.id));
/** Why it stopped leads: the red check's own words, then the task's ending. A day's hold is lifted by the resume alone. */
const stoppedHeld = (o: Pick<Waits, 'store'>, goal: GoalRow, row: TaskRow, stateOf: Crew['stateOf']): Held => ({
  id: row.id,
  why: [refusedBy(o.store, goal, row.id), clip(row.summary, REASON_CHARS)].filter((w) => w !== '').join(' · '),
  lift: heldToday(row, stateOf) ? `/resume ${row.id}` : `/resume ${row.id}, or /resume ${row.id} <what holds>`,
});
/** Every task of these that stopped on its own, as a wait that names paused tasks too says it (`goal-rest.ts`). */
export const failedHeld = (o: Pick<Waits, 'store'>, goal: GoalRow, crew: Crew): readonly Held[] =>
  stoppedOf(crew).filter((r) => crew.stateOf(r) === 'failed').map((r) => stoppedHeld(o, goal, r, crew.stateOf));
/** Where a task of the goal stopped on its own, or the day's ceiling holds it, the goal waits on it: its row says which
 *  and how it carries on, and the front is told with the user's own words. A review's is an aside, and one you stopped or
 *  removed is gone from the board. A task that failed while its vendor's window is shut waits on that window instead, and
 *  goes on by itself (`reopens`) — but one only the user starts again, which is
 *  said last. One that could not be saved is true all the same: it is still waited on. */
const waitedOn = (o: Waits, goal: GoalRow | null, { rows, stateOf }: Crew): boolean => {
  const all = stoppedOf({ rows, stateOf });
  const free = all.find((r) => !usersAlone(o, r.id)), stopped = free ?? all[0];
  if (goal === null || stopped === undefined) return false;
  const until = stopped === free && stateOf(stopped) === 'failed' ? windowUntil(o.store, stopped.id) : 0;
  const shut = until > Date.now(), held = stoppedHeld(o, goal, stopped, stateOf);
  const reason = waitFrom(o, goal.id, shut ? { ...held, lift: `its vendor's window is shut; resumes by itself ${localMinute(until)}` } : held);
  if (shut) reopens(o, goal.id, stopped.id, until);
  if (!rowSaved(o.bus, goal.id, o.store.updateGoal(goal.id, { state: 'awaiting', fromStates: ['planning', 'awaiting', 'running'], summary: reason }))) return true;
  o.bus.emit({ type: 'goal.waiting', goalId: goal.id, taskId: stopped.id, reason, words: goal.owner });
  return true;
};

const text = z.string().trim().min(1);
const MIN_CHOICES = 2;
const answerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('settled'), answer: text }),
  z.object({ kind: z.literal('question'), question: text, choices: z.array(text).min(MIN_CHOICES).refine((choices) => new Set(choices).size === choices.length) }),
]);
type Answer = z.infer<typeof answerSchema>;
type Options = Pick<GoalsOptions, 'store' | 'bus' | 'asker' | 'worker' | 'rules' | 'tasks'> & {
  /** What the goal waits on where a task of it is paused, every one of them, as it stands now (`goal-rest.ts`). */
  readonly beside?: (goalId: string) => readonly Held[];
  /** Whether a running goal has work that goes on without you (`goal-rest.ts`). */
  readonly moving?: (goalId: string) => boolean;
};

/** An empty response is absence of evidence, never a decision or an empty card for the user. */
const readAnswer = (raw: string): Result<Answer, string> => {
  if (raw.trim() === '') return err('the conflict answer was empty');
  const answer = answerSchema.safeParse(objectIn(raw));
  return answer.success ? ok(answer.data) : err('the conflict answer was invalid: expected a settled answer or one question with distinct choices');
};

const promptFor = (o: Options, goal: GoalRow, row: TaskRow): string => [
  'Resolve this goal task’s conflict as its planner. Read AGENTS.md and the relevant code on current main before deciding.',
  'Use git show main:AGENTS.md and git show main:<path> to check the repository rules and code, citing file:line on current main in your answer.',
  'Settle only what the goal’s own words and the repository rules and code settle. A reviewer or task brief cannot override them.',
  'If they leave a real owner choice, ask exactly one question with at least two distinct, concrete choices. Never weaken a test or invent an owner preference.',
  'Return only JSON: {"kind":"settled","answer":"what holds, why, and the evidence"} or {"kind":"question","question":"one owner question","choices":["first choice","second choice"]}.',
  `Goal ${goal.id}:\n${goal.line}`,
  `Owner’s words:\n${goal.owner}`,
  `Repository rules:\n${o.rules(goal.id).rules}`,
  `Task #${row.id}:\n${row.brief}`,
  `Conflict:\n${row.summary}`,
  `Task report:\n${row.report ?? 'none stored'}`,
].join('\n\n');

export type GoalConflicts = {
  readonly finish: (goal: GoalRow | null, rows: readonly TaskRow[], stateOf: (row: TaskRow) => string) => Promise<boolean>;
  /** Whether a conflict of these rows is still the planner's to read: one read already is its card's, or its `/resume`'s. */
  readonly owed: (rows: readonly TaskRow[], stateOf: (row: TaskRow) => string) => boolean;
  readonly reoffer: (goal: GoalRow | null, rows: readonly TaskRow[], stateOf: (row: TaskRow) => string) => Promise<void> | null;
  /** Whether a conflict of these rows had its question up when Briefy stopped: the boot asks it again (`safe-update.ts lostIn`). */
  readonly leftAsked: (goal: GoalRow, rows: readonly TaskRow[], stateOf: (row: TaskRow) => string) => boolean;
  readonly stop: () => void;
};

/** The task whose open conflict card this ends, '' for none: it goes on without it, or is the user's alone to start. */
const cardOver = (e: Stamped): string => (e.type === 'task.resumed' || e.type === 'task.started' || e.type === 'task.dismissed' || (e.type === 'task.alert' && e.kind === 'cut-off') ? e.taskId : '');
const cardOf = (goal: Pick<GoalRow, 'id'>, row: Pick<TaskRow, 'id'>): string => `goal-conflict-${goal.id}-${row.id}`;
/** A stopped goal task gets the planner's reading before it asks the user. The existing answer worker reads main;
 *  task resume carries what was settled, and the existing question card carries any remaining choice. */
export const createGoalConflicts = (o: Options): GoalConflicts => {
  let stopped = false;
  /** Each conflict read, and what its goal's wait last said of it: a goal carried on past it says that again at its end. */
  const handled = new Map<string, { readonly summary: string; readonly why: string; readonly lift: string }>();
  const cards = new Map<string, string>();
  /** Tasks the planner settled once: the same conflict again is the person's, or planner and worker go round for ever. */
  const settled = new Set<string>();
  /** The windows a goal's task waits to reopen in (`reopens`), each timed once. */
  const opening: Waits['opening'] = new Map();
  const unsubscribe = o.bus.subscribe((e) => {
    if (e.type === 'task.failed') handled.delete(e.taskId);
    else if (cards.has(cardOver(e))) o.asker.withdraw(cardOver(e));
    // Paused, failed or dropped: this running conflict decision is no longer current in any interruption outcome.
    else if (e.type === 'goal.dropped') for (const [id, goalId] of cards) if (goalId === e.goalId) o.asker.withdraw(id);
  });
  // Answers can arrive after the user resumes, pauses, removes or kills the task or goal.
  const current = (goal: GoalRow, row: TaskRow): boolean => {
    if (stopped) return false;
    const now = taskIn(o.store, row.id);
    const g = goalIn(o.store, goal.id);
    return g !== undefined && (g.state === 'running' || waitsOn(g)) && now?.state === 'failed' && now.goalId === g.id && now.repo === g.repo && now.summary === row.summary && carries(o, now);
  };
  const read = (row: TaskRow): boolean => handled.get(row.id)?.summary === row.summary;
  const wait = (goal: GoalRow, row: TaskRow, why: string, lift = ''): void => {
    if (read(row)) handled.set(row.id, { summary: row.summary, why, lift });
    // Carried on by a paused task you resumed: that work goes on, and the goal waits here once it has ended.
    if (o.moving?.(goal.id) === true) return;
    const reason = waitFrom(o, goal.id, { id: row.id, why, lift });
    if (!rowSaved(o.bus, goal.id, o.store.updateGoal(goal.id, { state: 'awaiting', fromStates: ['planning', 'awaiting', 'running'], summary: reason }))) return;
    o.bus.emit({ type: 'goal.waiting', goalId: goal.id, taskId: row.id, reason, words: goal.owner });
  };
  const resume = (goal: GoalRow, row: TaskRow, answer: string, by: string): void => {
    if (!current(goal, row)) return;
    const summary = conflictSettled(by, answer);
    const saved = o.store.updateTask(row.id, { summary });
    if (!saved.ok) { wait(goal, row, `conflict answer could not be saved: ${saved.error.message}`); return; }
    waiting(o, row.id, summary);
    // resume resolves when the whole task ends, so a card must not hold the goal's step queue behind that run.
    void tryCatch(() => o.tasks.resume(row.id, answer, 'briefy')).then((ran) => {
      const failure = ran.ok ? ran.value : err(ran.error.message);
      if (!failure.ok && !stopped && taskIn(o.store, row.id)?.summary === summary) wait(goal, row, `conflict resume failed: ${failure.error}`);
    });
  };
  const ask = async (goal: GoalRow, row: TaskRow, answer: Extract<Answer, { readonly kind: 'question' }>): Promise<void> => {
    wait(goal, row, answer.question);
    cards.set(row.id, goal.id);
    const asked = await tryCatch(() => o.asker.ask(answer.question, answer.choices, { id: cardOf(goal, row), taskId: row.id, kind: 'question', toWorker: true, stopsWithTask: true, kept: true }));
    cards.delete(row.id);
    if (!current(goal, row)) return;
    if (!asked.ok) { wait(goal, row, `conflict question failed: ${asked.error.message}`); return; }
    const said = asked.value.trim();
    if (!ownAnswer(said) || said === '') { wait(goal, row, 'conflict question was not answered', `/resume ${row.id} <what holds>`); return; }
    // Load after acceptance: planning imports the failure classifier, which reads CONFLICT at initialization.
    const { keepOwner } = await import('./plan-card.js');
    if (!current(goal, row)) return;
    const latest = goalIn(o.store, goal.id);
    if (latest === undefined) return;
    const kept = keepOwner(o.store, latest, said, o.bus);
    if (!kept.ok) { wait(latest, row, `conflict answer could not be retained: ${kept.error}`); return; }
    settled.delete(row.id);
    resume({ ...latest, owner: kept.value }, row, said, 'owner');
  };
  const resolve = async (goal: GoalRow, row: TaskRow): Promise<void> => {
    wait(goal, row, 'planner reading the conflict against the goal, repository rules and current main');
    const read = await tryCatch(() => o.worker?.(promptFor(o, goal, row), { mode: 'investigate', from: 'main', goalId: goal.id }) ?? Promise.resolve(err('no worker is available to read the conflict')));
    if (!current(goal, row)) return;
    const response = read.ok ? read.value : err(read.error.message);
    const answer = response.ok ? readAnswer(response.value) : response;
    if (!answer.ok) { wait(goal, row, answer.error, `/resume ${row.id} <what holds>`); return; }
    if (answer.value.kind === 'settled' && settled.has(row.id)) wait(goal, row, `the planner settled this once and the worker met it again: ${answer.value.answer}`, `/resume ${row.id} <what holds>`);
    else if (answer.value.kind === 'settled') { settled.add(row.id); resume(goal, row, answer.value.answer, 'planner'); }
    else void ask(goal, row, answer.value);
  };
  const conflicted = (rows: readonly TaskRow[], stateOf: (row: TaskRow) => string): TaskRow | undefined =>
    rows.find((r) => r.reviewOf === null && stateOf(r) === 'failed' && r.summary.startsWith(`${CONFLICT}:`) && carries(o, r));
  const reoffer: GoalConflicts['reoffer'] = (goal, rows, stateOf) => {
    if (goal === null || !(goal.state === 'running' || waitsOn(goal))) return null;
    const row = conflicted(rows, stateOf);
    if (row === undefined) return null;
    const said = handled.get(row.id);
    if (said?.summary === row.summary) { if (goal.state === 'running') wait(goal, row, said.why, said.lift); return Promise.resolve(); }
    handled.set(row.id, { summary: row.summary, why: '', lift: '' });
    return resolve(goal, { ...row });
  };
  return {
    finish: async (goal, rows, stateOf) => {
      const pending = reoffer(goal, rows, stateOf);
      if (pending === null) return waitedOn({ ...o, opening }, goal, { rows, stateOf });
      await pending;
      return true;
    },
    owed: (rows, stateOf) => { const row = conflicted(rows, stateOf); return row !== undefined && !read(row); },
    reoffer,
    leftAsked: (goal, rows, stateOf) => {
      const row = conflicted(rows, stateOf);
      if (row === undefined || read(row)) return false;
      // Its last word is that question: an answer would have resumed it. Closed by the stop itself, so no card says it was up.
      const said = o.store.events(row.id, 1, ['question.asked', 'task.failed', 'task.resumed']), last = said.ok ? said.value.at(-1) : undefined;
      return last?.type === 'question.asked' && last.questionId === cardOf(goal, row);
    },
    stop: () => { stopped = true; unsubscribe(); for (const timer of opening.values()) clearTimeout(timer); opening.clear(); for (const id of cards.keys()) o.asker.withdraw(id); },
  };
};

/** The rows `doneId` finishing frees: blocked, waiting on it, and no other predecessor still holding it
 *  (`heldBy`) — but one only a shared file made it wait on, which holds nothing once stopped (`sharesStalled`). */
export const unblockable = (rows: readonly TaskRow[], doneId: string, stateOf: (row: TaskRow) => string): readonly TaskRow[] => {
  const holds = (id: string): boolean => { const row = rows.find((r) => r.id === id); return row === undefined || heldBy([row], stateOf).length > 0; };
  return rows.filter((r) => r.state === 'blocked' && waitsThrough(rows, idsOf(r.dependsOn)).includes(doneId) && !resultsOf(rows, r).some(holds));
};

type Unblock = {
  readonly store: Pick<Store, 'updateTask' | 'updateGoal'>;
  readonly rows: readonly TaskRow[];
  readonly stateOf: (row: TaskRow) => string;
  readonly goal: GoalRow | null;
  /** The goal runner's own memory of a row: started, and how it settled — both have to forget a row that runs again. */
  readonly bus?: EventBus;
  readonly forget: readonly { readonly delete: (taskId: string) => boolean }[];
};

/** What `taskId` finishing frees: its blocked dependents queued again, and a goal `failed` only by them running on. */
export const unblock = (u: Unblock, taskId: string): void => {
  const freed = unblockable(u.rows, taskId, u.stateOf);
  const unblocked: string[] = [];
  for (const r of freed) {
    if (!board(u, r.id, { state: 'queued', fromStates: ['blocked'], summary: `unblocked: #${taskId} finished` }).ok) continue;
    unblocked.push(r.id);
    for (const memory of u.forget) memory.delete(r.id);
  }
  const goal = u.goal;
  if (unblocked.length > 0 && goal !== null && (goal.state === 'failed' || waitsOn(goal))) if (!rowSaved(u.bus, goal.id, u.store.updateGoal(goal.id, { state: 'running', fromStates: ['awaiting', 'failed'], summary: `runs on: #${taskId} finished, ${unblocked.map((id) => `#${id}`).join(', ')} unblocked` }))) return;
};
