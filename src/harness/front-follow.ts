// **The chat hears the end of the work it handed out.** Once everything its answers handed out is over, or stopped
// before its end, it takes one turn of its own to go on or say how it stands: on full-auto alone, never for news it has read.
import { onAbort } from '../core/abort.js';
import { FRONT } from '../core/budgets.js';
import type { Event, EventBus } from '../core/events.js';
import { workLabel } from '../core/goal.js';
import { standing } from '../core/lifecycle.js';
import { ok } from '../core/result.js';
import { FRONT_ONLY, saidOnce } from '../core/words.js';
import { everyEvent } from '../memory/every-event.js';
import { rowsNamed, taskRows, type Store } from '../memory/store.js';
import { isFrom } from '../memory/work-origin.js';
import { EVENT_PREFIX } from './front-state.js';
import { cutHolds } from './merge-wait.js';
import type { TaskControls } from '../tools/types.js';

/** The line that turn answers, the model's alone: the work's own news has told the person. */
const follows = (rows: ReturnType<typeof rowsNamed>, stood: string): string =>
  `${FRONT_ONLY}${EVENT_PREFIX}the work you handed out ${stood} — ${saidOnce(rows.map((row) => ({ of: workLabel(row.id), what: row.state }))).map(({ of, what }) => `${of.join(', ')}: ${what}`).join(' · ')} — go on with what the user asked for, or say in a few lines how it stands`;

export type Handed = { readonly add: (ids: readonly string[]) => void; /** A turn whose filings keep its id: its tasks and its goals, read off their rows, so a goal filed with no task yet is followed too. */ readonly by: (turn: string) => void; /** Whether a turn filed any work, asked as it ends: rows that cannot be read never say it filed none. */ readonly filed: (turn: string) => () => boolean; readonly any: () => boolean; /** All of it, by id; none where its rows cannot be read. */ readonly all: () => readonly string[]; /** The line its turn answers, once each time all of it comes to rest, on news the chat has not read, else null; work told and over is let go. */ readonly rested: (o: { readonly news: boolean; /** What `all` gave this moment, where the caller has it. */ readonly ids?: readonly string[] }) => string | null; readonly drop: () => void; /** The work as its last rest was told. */ readonly told: () => Stood; /** The bus let go, as the chat closes. */ readonly stop: () => void };
type Rows = Pick<Store, 'task' | 'goal' | 'tasks' | 'goals' | 'workFrom' | 'recent' | 'events' | 'prOf'>;
/** `store` for one pass over the followed work: the whole task list is read once, at the first question that needs it. */
const inOnePass = <S extends Pick<Store, 'tasks'>>(store: S): S => {
  let read: ReturnType<Store['tasks']> | undefined;
  return { ...store, tasks: () => (read ??= store.tasks()) };
};
/** Whether a piece of work is a cut-off phone's (`cutHolds`), asked over one pass. */
const cutIn = (store: Parameters<typeof cutHolds>[0]): ((id: string) => boolean) => {
  const pass = inOnePass(store);
  return (id) => cutHolds(pass, id) !== null;
};
type Stood = Extract<Event, { type: 'chat.followed' }>['work'];
const sameAs = (now: Stood, told: Stood): boolean => now.length > 0 && now.every((n) => told.some((t) => t.id === n.id && t.state === n.state));

/** The work a resume sets going, whichever door it came by; null for any other event. */
const resumedBy = (e: Event): string | null => (e.type === 'task.resumed' ? e.taskId : e.type === 'goal.resumed' ? e.goalId : null);

type Left = { readonly turns: readonly string[]; readonly past: readonly string[]; readonly again: readonly string[]; readonly told: Stood };
/** **What the chat still followed when Briefy last stopped**: all it filed since the person last cleared or stopped it,
 *  save what they dismissed; the turns with work of that not over; what a resume took up again; and how it stood when last told. */
const leftOpen = (store: Rows): Left => {
  const goals = store.goals(), rows = [...taskRows(store).filter((row) => row.dismissedAt === 0), ...(goals.ok ? goals.value : [])], filed = rows.filter((row) => isFrom(row, 'delegated'));
  let letGo = 0, told: Stood = [];
  const resumed = new Set<string>();
  if (filed.length > 0) everyEvent(store, ['chat.cleared', 'chat.restored', 'turn.error', 'chat.followed', 'task.resumed', 'goal.resumed'], { from: { at: Math.min(...filed.map((row) => row.at)) } }, (e) => {
    const id = resumedBy(e);
    if (id !== null) { resumed.add(id); told = told.filter((t) => t.id !== id); }
    else if (e.type === 'chat.followed') told = e.work;
    // Another chat gone back to lets the one left go, as a clear does: the work's own news tells the person its end.
    else if (e.type === 'chat.cleared' || (e.type === 'chat.restored' && e.apart === true) || (e.type === 'turn.error' && e.stopped === true)) { letGo = e.at; resumed.clear(); }
  });
  const ours = filed.filter((row) => row.at > letGo), past = ours.map((row) => row.id), open = (row: { readonly state: string }): boolean => standing(row.state) !== 'over';
  const again = rows.filter((row) => resumed.has(row.id) && open(row)).map((row) => rowsNamed(store, row.id).map(({ id }) => id)).filter((named) => named.some((id) => past.includes(id))).flat();
  return { turns: ours.filter(open).map((row) => row.origin?.ref ?? ''), past, again, told };
};

export const handedOut = (o: { readonly bus: Pick<EventBus, 'subscribe'>; readonly store: Rows }): Handed => {
  const left = leftOpen(o.store), out = new Set<string>(), turns = new Set(left.turns);
  /** Work let go, told and over; and what a resume took up again, whose own row speaks for it: its goal's may still say how it ended. */
  const past = new Set(left.past), again = new Set(left.again);
  const every = (): readonly string[] => [...new Set([...out, ...again, ...[...turns].flatMap((turn) => { const filed = o.store.workFrom(turn); return filed.ok ? filed.value : []; })])];
  /** …but what a cut-off phone started, which only the user goes on with. */
  const all = (): readonly string[] => { const cut = cutIn(o.store); return every().filter((id) => !cut(id)); };
  const stood = (ids: readonly string[] = []): Stood => (ids.length > 0 ? ids : all()).map((id) => ({ id, state: rowsNamed(o.store, id).at(again.has(id) ? -1 : 0)?.state ?? '' }));
  /** How the work stood when its last rest was told; null while it moves. */
  let told: Stood | null = sameAs(stood(), left.told) ? left.told : null;
  const letGo = (): void => { for (const set of [out, turns, again]) set.clear(); told = null; };
  const rested: Handed['rested'] = ({ news, ids }) => {
    const now = stood(ids), stands = now.map((w) => standing(w.state)), held = stands.includes('held');
    if (now.length === 0 || stands.includes('moving')) { told = null; return null; }
    // Work told as done can merge under that very answer: unread, that is one more turn.
    if (news && !sameAs(now, told ?? [])) { told = now; return follows(now.flatMap((w) => rowsNamed(o.store, w.id)), held ? 'has stopped before its end' : 'has ended'); }
    if (told !== null && !held) { for (const id of every()) past.add(id); letGo(); }
    return null;
  };
  const stop = o.bus.subscribe((e) => {
    const id = resumedBy(e);
    if (id === null) return;
    // A goal's task is named with its goal: either may have been what was let go.
    const named = [id, ...rowsNamed(o.store, id).map((row) => row.id)], ours = new Set([...past, ...every()]);
    if (named.some((one) => ours.has(one))) for (const one of named) { past.delete(one); again.add(one); }
  });
  return {
    add: (ids) => { for (const id of ids) out.add(id); },
    by: (turn) => { turns.add(turn); },
    filed: (turn) => () => { const work = o.store.workFrom(turn); return !work.ok || work.value.length > 0; },
    any: () => { const cut = cutIn(o.store); return every().some((id) => !cut(id)); },
    all: () => ([...turns].every((turn) => o.store.workFrom(turn).ok) ? all() : []),
    rested, stop, told: () => told ?? [],
    drop: () => { past.clear(); letGo(); },
  };
};

/** Whether any of this work is a cut-off phone's (`cutHolds`): the chat takes no turn of its own on it. */
export const cutAmong = (store: Parameters<typeof cutHolds>[0], ids: readonly string[]): boolean => ids.some(cutIn(store));

/** A worker's question, as the chat is asked it. */
type WorkerQuestion = { readonly taskId: string; readonly question: string; readonly options: readonly string[]; readonly several?: true | undefined };
/** The chat's answer in its own words; null where it was asked and gave none, undefined where the work is none it filed, or a cut-off phone's. */
export type AskChat = (q: WorkerQuestion, signal?: AbortSignal) => Promise<string | null | undefined>;
const asked = (q: WorkerQuestion): string =>
  `${EVENT_PREFIX}the worker on task #${q.taskId} asks: “${q.question}”${q.options.length === 0 ? '' : ` · it offers${q.several === true ? ', and takes several' : ''}: ${q.options.join(' | ')}`}\n${FRONT_ONLY}if what the user asked for settles it, /tell ${q.taskId} your answer. If it does not, tell the worker nothing and say you do not know: the question goes on without you.`;

type ChatAnswers = { readonly ask: AskChat; /** Whether the turn running is the one given to that task's question. */ readonly waits: (taskId: string) => boolean;
  /** The chat's own tells, one to a task whose question is open taken as its answer. */ readonly heard: <T extends { readonly tell: TaskControls['tell'] }>(tasks: T) => T };
/** **A worker's question goes first to the chat that filed its task.** It takes a turn of its own, and what it tells that
 *  task in that turn is the answer: handed to whoever asked, not sent to the worker as a message beside it. */
export const chatAnswers = (o: { readonly store: Pick<Store, 'task' | 'goal'>; readonly turn: (line: string, begun: () => boolean, taskId: string) => Promise<unknown> }): ChatAnswers => {
  const open = new Map<string, (answer: string | null) => void>();
  const ask: AskChat = async (q, signal) => {
    if (!rowsNamed(o.store, q.taskId).some((row) => isFrom(row, 'delegated'))) return undefined;
    const { promise, resolve } = Promise.withResolvers<string | null>();
    /** The question waits no longer, so what the chat tells the task from here on is a message to its worker. */
    const nothing = (): void => { if (open.get(q.taskId) === resolve) open.delete(q.taskId); resolve(null); };
    const over = AbortSignal.any([AbortSignal.timeout(FRONT.answerMs), ...(signal === undefined ? [] : [signal])]), detach = onAbort(over, nothing);
    void o.turn(asked(q), () => { if (!over.aborted) open.set(q.taskId, resolve); return !over.aborted; }, q.taskId).then(nothing, nothing);
    try { return await promise; } finally { detach(); nothing(); }
  };
  return {
    ask, waits: (taskId) => open.has(taskId),
    heard: (tasks) => ({ ...tasks, tell: (taskId: string, text: string, by?: Parameters<TaskControls['tell']>[2]) => {
      const answers = open.get(taskId); if (answers === undefined) return tasks.tell(taskId, text, by);
      answers(text); return ok(`task #${taskId} has your answer`);
    } }),
  };
};
