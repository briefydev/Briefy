// The board, as the front reads it (tasks 2026-09-17 row 1, **know**). The front guessed "#76 hasn't reported
// back" eighty seconds after #76 was done, because nothing it held could say otherwise: its seven tools read
// files and memory, and the board lived in the sidebar. This is the board as data — every task, its state, its
// stage, what it cost, which branch holds it, and every goal — read straight off the store the sidebar reads.
import { stat } from 'node:fs/promises';
import { z } from 'zod';
import { filesNamed } from '../core/changes.js';
import { COMMANDS } from '../core/commands.js';
import { fit, shownOf } from '../core/fit.js';
import { plural, stopResumes, taskWord } from '../core/words.js';
import type { GoalRow, Store, TaskRow } from '../memory/store.js';
import { DONE_STATES, FAILED_STATES, TERMINAL } from '../harness/landing.js';
import { newestVerdict, onBaseOf, verdictGate } from '../harness/nothing-ran.js';
import { defineTool, toolOk, type TaskControls } from './types.js';
import { paysFor } from '../providers/index.js';
import { lifecycleState, standing } from '../core/lifecycle.js';
import { madeLine } from '../core/made.js';
import { madeOf } from '../harness/made-of.js';
import { uncommittedFiles } from '../workers/worktree.js';

const USD_DECIMALS = 2;
const BRIEF_CHARS = 90;
/** How many finished rows ride along unasked: the newest, so "what did 76 find" has its row in reach. */
const FINISHED_ROWS = 6;

/** What a row says of one of its texts: `whole`, or the start of its first line and, where that left anything out, how
 *  much is shown and the call that has the rest. */
type Row = { readonly id: string; readonly whole: boolean };
const partOf = (name: string, text: string, row: Row): string => {
  const all = text.trim();
  if (row.whole) return all;
  const { text: shown } = fit(all.split('\n')[0] ?? '', BRIEF_CHARS);
  return shown.length === all.length ? shown : `${shown} ${shownOf({ shown: shown.length, total: all.length, unit: `characters of the ${name}`, more: `board with id "${row.id}" has it whole` })}`;
};

/** Who pays for the task's worker, where Briefy knows it (step 4: the chat guessed "your plan" for a key worker). */
const paidSaid = (adapter: string | null): readonly string[] => {
  const pays = adapter === null ? '' : paysFor(adapter);
  return pays === '' ? [] : [`paid by ${pays}`];
};
/** Its cost — but a turn is billed when it ends, so `$0.00` on a task at work is not a price, and the chat read it as one. */
const costSaid = (r: TaskRow): string => (!TERMINAL.has(r.state) && r.costUsd === 0 ? 'no cost billed yet — a turn is billed when it ends' : `$${r.costUsd.toFixed(USD_DECIMALS)}`);

/** What a row was filed with — and a review's, whose line is the reviewer's prompt, as the review it is (walk 3,
 *  2026-11-28: the chat named such a row "Review Review · …"). */
const lineOf = (r: TaskRow, row: Row): string => (r.reviewOf === null ? partOf('brief', r.brief, row) : `the review of #${r.reviewOf}`);

/** Its goal, and whether its work is on the goal's branch yet: `done` alone does not say it landed. */
const goalSaid = (r: TaskRow): readonly string[] => (r.goalId === null ? [] : [`goal ${r.goalId}${r.goalLandedAt === undefined ? '' : ', landed on its branch'}`]);

/** **What it made, and where the person has it** (`core/made.ts`): the chat read "no kept file" off a film it had kept. */
const madeSaid = (made: string): readonly string[] => (made === '' ? [] : [`made: ${made}`]);

/** What the board reads of the runner, beside the rows. */
export type Runs = Pick<TaskControls, 'pausing'>;
/** **A task's state, with the stop or pause its worker was asked for and has not reached**: the row alone says `running`
 *  until then, and the chat said a task paused with its goal was still at work. */
export const stateSaid = (r: TaskRow, runs: Runs): string => {
  if (standing(r.state) !== 'moving') return taskWord(r);
  if ((r.stopReason ?? '') !== '') return `${r.state}, asked to stop`;
  return runs.pausing?.(r.id) === true ? `${r.state}, asked to pause at its next checkpoint` : r.state;
};

/** One task, one line: everything the front needs to speak about it without guessing. `gate`: it finished on a
 *  verdict that ran no check (row 41), or one the judge took over red checks — said beside its state, as its
 *  row says it, or the front read "done" as checked and said so when asked later. */
const taskLine = (r: TaskRow, o: { readonly gate: string | null; readonly made: string; readonly whole?: boolean; readonly runs: Runs }): string =>
  [
    `#${r.id}`,
    stateSaid(r, o.runs),
    ...(o.gate === null ? [] : [o.gate]),
    r.mode,
    r.adapter ?? 'no worker yet',
    ...paidSaid(r.adapter),
    costSaid(r),
    r.branch === null || r.branch === '' ? 'no branch' : `branch ${r.branch}`,
    ...goalSaid(r),
    ...(r.checks === '' ? [] : [r.checks]),
    lineOf(r, { id: r.id, whole: o.whole === true }),
    ...(r.lastAction === '' ? [] : [`last: ${r.lastAction}`]),
    ...(TERMINAL.has(r.state) && r.summary !== '' ? [`summary: ${partOf('summary', r.summary, { id: r.id, whole: o.whole === true })}`] : []),
    ...madeSaid(o.made),
  ].join(' · ');

const goalLine = (g: GoalRow, { whole }: { readonly whole: boolean }): string => `${g.id} · ${lifecycleState('goal', g.state) ? g.state : `unknown (${g.state})`} · ${g.branch === null || g.branch === '' ? 'no branch' : `branch ${g.branch}`} · ${partOf('line', g.line, { id: g.id, whole })}${g.summary === '' ? '' : ` · ${partOf('summary', g.summary, { id: g.id, whole })}`}`;

const inPlay = (g: GoalRow): boolean => !lifecycleState('goal', g.state) || g.state === 'running' || g.state === 'awaiting' || g.state === 'planning';

type Boards = Pick<Store, 'tasks' | 'goals' | 'events'>;
const finishedLine = (store: Boards, r: TaskRow, { whole, runs }: { readonly whole: boolean; readonly runs: Runs }): string =>
  taskLine(r, { gate: DONE_STATES.has(r.state) ? verdictGate(newestVerdict(store, r.id), onBaseOf(store, r.id)) : null, made: DONE_STATES.has(r.state) ? madeLine(madeOf(store, r.id)) : '', whole, runs });

/** One task or goal by its id, its texts whole: what a cut row's mark names. */
const rowText = (store: Boards, id: string, runs: Runs): string => {
  const rows = store.tasks(), goals = store.goals();
  if (!rows.ok) return rows.error.message;
  if (!goals.ok) return goals.error.message;
  const task = rows.value.find((r) => r.id === id), goal = goals.value.find((g) => g.id === id);
  return task !== undefined ? finishedLine(store, task, { whole: true, runs }) : goal !== undefined ? goalLine(goal, { whole: true }) : `no task or goal ${id} on this board`;
};

/** The rows a repo's board holds, newest last: every task still in play, and the newest finished ones. `all`
 *  lists every row there is. Read as the sidebar reads it — the same store, the same scope (A8). */
export const boardText = (store: Boards, o: { readonly all: boolean; readonly runs?: Runs }): string => {
  const rows = store.tasks();
  if (!rows.ok) return rows.error.message;
  const goals = store.goals();
  const live = rows.value.filter((r) => !TERMINAL.has(r.state));
  const finished = rows.value.filter((r) => TERMINAL.has(r.state));
  const shown = o.all ? rows.value : [...finished.slice(-FINISHED_ROWS), ...live];
  const hidden = rows.value.length - shown.length;
  const goalLines = (goals.ok ? goals.value : []).filter((g) => o.all || inPlay(g)).map((g) => goalLine(g, { whole: false }));
  return [
    ...(shown.length === 0 ? ['no tasks on this board yet'] : shown.map((r) => finishedLine(store, r, { whole: false, runs: o.runs ?? {} }))),
    ...(hidden > 0 ? [`… ${String(hidden)} older finished task${hidden === 1 ? '' : 's'} not listed (all: true lists them)`] : []),
    ...(goalLines.length === 0 ? [] : ['goals:', ...goalLines]),
  ].join('\n');
};

/** The tasks and goals in play alone, '' where none is: what rides on a typed line. `brief`: the line of one said in
 *  brief, null for one said in full. */
export const liveText = (store: Boards, runs: Runs = {}, brief: (id: string) => string | null = () => null): string => {
  const rows = store.tasks(), goals = store.goals();
  return [
    ...(rows.ok ? rows.value : []).filter((r) => !TERMINAL.has(r.state) && r.state !== 'dropped').map((r) => brief(r.id) ?? taskLine(r, { gate: null, made: '', runs })),
    ...(goals.ok ? goals.value : []).filter(inPlay).map((g) => brief(g.id) ?? goalLine(g, { whole: false })),
  ].join('\n');
};

/** What this task's checkout holds uncommitted now, or nothing: one that is gone holds none. */
export const leftIn = async ({ id, worktree: at }: Pick<TaskRow, 'id' | 'worktree'>): Promise<readonly string[]> => {
  if (at === null || at === '' || !(await stat(at).then(() => true, () => false))) return [];
  const left = await uncommittedFiles(at);
  if (!left.ok) return [`#${id}: whether ${at} holds uncommitted work could not be read: ${left.error.message}`];
  return left.value.length === 0 ? [] : [`#${id} left ${plural(left.value.length, 'changed file')} uncommitted, on no branch: ${filesNamed(left.value)} — kept in ${at} — ${stopResumes(id)} from there`];
};

/** **What a task that ended short left uncommitted**, read off its checkout now: its branch holds none of it, so a row
 *  that named only the branch read as nothing built. `id`: that task alone. */
const leftText = async (store: Boards, id?: string): Promise<readonly string[]> => {
  const rows = store.tasks();
  const ended = (rows.ok ? rows.value : []).filter((r) => FAILED_STATES.has(r.state) && (id === undefined || r.id === id));
  return (await Promise.all(ended.map(leftIn))).flat();
};

/** Said so an answer to "what now?" names commands that exist: every one the table holds, off the menu too. */
const TYPED = `every command the user can type: ${COMMANDS.map((c) => c.name).join(' ')} — act help <name> says what one does`;

export const board = defineTool({
  name: 'board',
  description:
    'The board of this repo, as data: every task still queued, running, verifying or paused, and the newest finished ones — id, state, mode, worker, cost, branch, goal, the line it was filed with, its last action, and its summary once it is over — plus every goal in play, and which model answers, the dial, the limits and what has been spent. Read this before saying what is running, what finished, what a task cost or which branch holds it; never guess it. all: true lists every finished task; id gives one whole.',
  schema: z.object({ all: z.boolean().default(false), id: z.string().optional() }),
  permission: 'read',
  cost: 'free',
  // The model, the dial, the limits and the spend are `/status details`' own words: said here when asked, not on every line.
  handler: async (input, ctx) => {
    const id = input.id?.replace(/^#/u, ''), left = await leftText(ctx.store, id);
    if (id !== undefined) return toolOk([rowText(ctx.store, id, ctx.tasks), ...left].join('\n'));
    const now = await ctx.command('/status details');
    return toolOk([[boardText(ctx.store, { all: input.all, runs: ctx.tasks }), ...left].join('\n'), now.ok ? now.value : now.error, TYPED].join('\n\n'));
  },
});
