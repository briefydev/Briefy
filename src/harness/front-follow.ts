// **The chat hears the end of the work it handed out.** Once everything its answers handed out has come to rest, it takes
// one turn of its own to go on or to say how it ended: on full-auto alone, and never for news it has already read.
import { onAbort } from '../core/abort.js';
import { FRONT } from '../core/budgets.js';
import { isGoalId } from '../core/goal.js';
import { ok } from '../core/result.js';
import { goalIn, taskIn, type Store } from '../memory/store.js';
import { isFrom } from '../memory/work-origin.js';
import type { TaskControls } from '../tools/types.js';

const GOING: ReadonlySet<string> = new Set(['planning', 'queued', 'running', 'waiting', 'blocked']);

/** The line that turn answers: drawn as news until its answer stands in its place (`ui/screens/news-said.ts`). */
export const FOLLOWS = 'the work you handed out has ended: go on with what the user asked for, or say in a few lines how it ended';

export type Handed = { readonly add: (ids: readonly string[]) => void; /** A turn whose filings keep its id: its tasks and its goals, read off their rows, so a goal filed with no task yet is followed too. */ readonly by: (turn: string) => void; /** Whether a turn filed any work, asked as it ends: rows that cannot be read never say it filed none. */ readonly filed: (turn: string) => () => boolean; readonly any: () => boolean; /** True once, when all of it has come to rest. */ readonly rested: () => boolean; readonly drop: () => void };
export const handedOut = (o: { readonly store: Pick<Store, 'task' | 'goal' | 'workFrom'> }): Handed => {
  const out = new Set<string>(), turns = new Set<string>();
  const all = (): readonly string[] => [...out, ...[...turns].flatMap((turn) => { const filed = o.store.workFrom(turn); return filed.ok ? filed.value : []; })];
  const going = (id: string): boolean => {
    const row = isGoalId(id) ? undefined : taskIn(o.store, id), goal = isGoalId(id) ? id : row?.goalId ?? '';
    return GOING.has((goal === '' ? undefined : goalIn(o.store, goal))?.state ?? row?.state ?? '');
  };
  const dropped = (): true => { out.clear(); turns.clear(); return true; };
  return {
    add: (ids) => { for (const id of ids) out.add(id); },
    by: (turn) => { turns.add(turn); },
    filed: (turn) => () => { const work = o.store.workFrom(turn); return !work.ok || work.value.length > 0; },
    any: () => all().length > 0,
    rested: () => all().length > 0 && !all().some(going) && dropped(),
    drop: () => { dropped(); },
  };
};

/** A worker's question, as the chat is asked it. */
type WorkerQuestion = { readonly taskId: string; readonly question: string; readonly options: readonly string[] };
/** The chat's answer in its own words; null where it was asked and gave none, undefined where the work is none it filed. */
export type AskChat = (q: WorkerQuestion, signal?: AbortSignal) => Promise<string | null | undefined>;
/** Whether the chat filed this task, or the goal it is part of. */
const chatFiled = (store: Pick<Store, 'task' | 'goal'>, taskId: string): boolean => {
  const row = taskIn(store, taskId), goal = row?.goalId ?? '';
  return [row, goal === '' ? undefined : goalIn(store, goal)].some((filed) => filed !== undefined && isFrom(filed, 'delegated'));
};
const asked = (q: WorkerQuestion): string =>
  `the worker on task #${q.taskId} asks: “${q.question}”${q.options.length === 0 ? '' : ` · it offers: ${q.options.join(' | ')}`}\nIf what the user asked for settles it, /tell ${q.taskId} your answer. If it does not, tell the worker nothing and say you do not know: the question goes on without you.`;

type ChatAnswers = { readonly ask: AskChat; /** Whether the turn running is the one given to that task's question. */ readonly waits: (taskId: string) => boolean;
  /** The chat's own tells, one to a task whose question is open taken as its answer. */ readonly heard: <T extends { readonly tell: TaskControls['tell'] }>(tasks: T) => T };
/** **A worker's question goes first to the chat that filed its task.** It takes a turn of its own, and what it tells that
 *  task in that turn is the answer: handed to whoever asked, not sent to the worker as a message beside it. */
export const chatAnswers = (o: { readonly store: Pick<Store, 'task' | 'goal'>; readonly turn: (line: string, begun: () => boolean) => Promise<unknown> }): ChatAnswers => {
  const open = new Map<string, (answer: string | null) => void>();
  const ask: AskChat = async (q, signal) => {
    if (!chatFiled(o.store, q.taskId)) return undefined;
    const { promise, resolve } = Promise.withResolvers<string | null>(), nothing = (): void => { resolve(null); };
    const over = AbortSignal.any([AbortSignal.timeout(FRONT.answerMs), ...(signal === undefined ? [] : [signal])]), detach = onAbort(over, nothing);
    void o.turn(asked(q), () => { if (!over.aborted) open.set(q.taskId, resolve); return !over.aborted; }).then(nothing, nothing);
    try { return await promise; }
    finally { detach(); if (open.get(q.taskId) === resolve) open.delete(q.taskId); }
  };
  return {
    ask, waits: (taskId) => open.has(taskId),
    heard: (tasks) => ({ ...tasks, tell: (taskId: string, text: string, by?: Parameters<TaskControls['tell']>[2]) => {
      const answers = open.get(taskId); if (answers === undefined) return tasks.tell(taskId, text, by);
      answers(text); return ok(`task #${taskId} has your answer`);
    } }),
  };
};
