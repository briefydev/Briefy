// **The chat hears the end of the work it handed out.** Once everything its answers handed out is over, or stopped
// before its end, it takes one turn of its own to go on or say how it stands: on full-auto alone, never for news it has read.
import { onAbort } from '../core/abort.js';
import { FRONT } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { workLabel } from '../core/goal.js';
import { standing } from '../core/lifecycle.js';
import { ok } from '../core/result.js';
import { FRONT_ONLY, saidOnce } from '../core/words.js';
import { rowsNamed, type Store } from '../memory/store.js';
import { isFrom } from '../memory/work-origin.js';
import { EVENT_PREFIX } from './front-state.js';
import type { TaskControls } from '../tools/types.js';

/** The line that turn answers, the model's alone: the work's own news has told the person. */
const follows = (rows: ReturnType<typeof rowsNamed>, stood: string): string =>
  `${FRONT_ONLY}${EVENT_PREFIX}the work you handed out ${stood} — ${saidOnce(rows.map((row) => ({ of: workLabel(row.id), what: row.state }))).map(({ of, what }) => `${of.join(', ')}: ${what}`).join(' · ')} — go on with what the user asked for, or say in a few lines how it stands`;

export type Handed = { readonly add: (ids: readonly string[]) => void; /** A turn whose filings keep its id: its tasks and its goals, read off their rows, so a goal filed with no task yet is followed too. */ readonly by: (turn: string) => void; /** Whether a turn filed any work, asked as it ends: rows that cannot be read never say it filed none. */ readonly filed: (turn: string) => () => boolean; readonly any: () => boolean; /** All of it, by id; none where its rows cannot be read. */ readonly all: () => readonly string[]; /** The line its turn answers, once each time all of it comes to rest, on news the chat has not read, else null; work told and over is let go. */ readonly rested: (o: { readonly news: boolean }) => string | null; readonly drop: () => void; /** The bus let go, as the chat closes. */ readonly stop: () => void };
export const handedOut = (o: { readonly bus: Pick<EventBus, 'subscribe'>; readonly store: Pick<Store, 'task' | 'goal' | 'workFrom'> }): Handed => {
  const out = new Set<string>(), turns = new Set<string>();
  /** Work told and over, let go; and what of it a resume took up again, whose own row speaks for it: its goal's may still say how it ended. */
  const past = new Set<string>(), again = new Set<string>();
  const all = (): readonly string[] => [...new Set([...out, ...again, ...[...turns].flatMap((turn) => { const filed = o.store.workFrom(turn); return filed.ok ? filed.value : []; })])];
  /** The states its last rest was told in; null while it moves. */
  let told: string | null = null;
  const letGo = (): void => { for (const set of [out, turns, again]) set.clear(); told = null; };
  const rested = ({ news }: { readonly news: boolean }): string | null => {
    const ids = all(), rows = ids.map((id) => rowsNamed(o.store, id)), states = rows.map((named, i) => named.at(again.has(ids[i] ?? '') ? -1 : 0)?.state ?? ''), now = states.join(' ');
    const stands = states.map(standing), held = stands.includes('held');
    if (rows.length === 0 || stands.includes('moving')) { told = null; return null; }
    // Work told as done can merge under that very answer: unread, that is one more turn.
    if (news && now !== told) { told = now; return follows(rows.flat(), held ? 'has stopped before its end' : 'has ended'); }
    if (told !== null && !held) { for (const id of ids) past.add(id); letGo(); }
    return null;
  };
  /** Work a resume sets going, whichever door that came by, is followed by its own row: let go already, or told as over and about to be. */
  const stop = o.bus.subscribe((e) => {
    if (e.type !== 'task.resumed' && e.type !== 'goal.resumed') return;
    const id = e.type === 'task.resumed' ? e.taskId : e.goalId;
    // A goal's task is named with its goal: either may have been what was let go.
    const named = [id, ...rowsNamed(o.store, id).map((row) => row.id)];
    const ours = new Set([...past, ...all()]);
    if (named.some((one) => ours.has(one))) for (const one of named) { past.delete(one); again.add(one); }
  });
  return {
    add: (ids) => { for (const id of ids) out.add(id); },
    by: (turn) => { turns.add(turn); },
    filed: (turn) => () => { const work = o.store.workFrom(turn); return !work.ok || work.value.length > 0; },
    any: () => all().length > 0,
    all: () => ([...turns].every((turn) => o.store.workFrom(turn).ok) ? all() : []),
    rested, stop,
    drop: () => { past.clear(); letGo(); },
  };
};

/** A worker's question, as the chat is asked it. */
type WorkerQuestion = { readonly taskId: string; readonly question: string; readonly options: readonly string[] };
/** The chat's answer in its own words; null where it was asked and gave none, undefined where the work is none it filed. */
export type AskChat = (q: WorkerQuestion, signal?: AbortSignal) => Promise<string | null | undefined>;
const asked = (q: WorkerQuestion): string =>
  `${EVENT_PREFIX}the worker on task #${q.taskId} asks: “${q.question}”${q.options.length === 0 ? '' : ` · it offers: ${q.options.join(' | ')}`}\n${FRONT_ONLY}if what the user asked for settles it, /tell ${q.taskId} your answer. If it does not, tell the worker nothing and say you do not know: the question goes on without you.`;

type ChatAnswers = { readonly ask: AskChat; /** Whether the turn running is the one given to that task's question. */ readonly waits: (taskId: string) => boolean;
  /** The chat's own tells, one to a task whose question is open taken as its answer. */ readonly heard: <T extends { readonly tell: TaskControls['tell'] }>(tasks: T) => T };
/** **A worker's question goes first to the chat that filed its task.** It takes a turn of its own, and what it tells that
 *  task in that turn is the answer: handed to whoever asked, not sent to the worker as a message beside it. */
export const chatAnswers = (o: { readonly store: Pick<Store, 'task' | 'goal'>; readonly turn: (line: string, begun: () => boolean, taskId: string) => Promise<unknown> }): ChatAnswers => {
  const open = new Map<string, (answer: string | null) => void>();
  const ask: AskChat = async (q, signal) => {
    if (!rowsNamed(o.store, q.taskId).some((row) => isFrom(row, 'delegated'))) return undefined;
    const { promise, resolve } = Promise.withResolvers<string | null>(), nothing = (): void => { resolve(null); };
    const over = AbortSignal.any([AbortSignal.timeout(FRONT.answerMs), ...(signal === undefined ? [] : [signal])]), detach = onAbort(over, nothing);
    void o.turn(asked(q), () => { if (!over.aborted) open.set(q.taskId, resolve); return !over.aborted; }, q.taskId).then(nothing, nothing);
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
