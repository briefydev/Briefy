// The board, as the front reads it (tasks 2026-09-17 row 1, **know**). The front guessed "#76 hasn't reported
// back" eighty seconds after #76 was done, because nothing it held could say otherwise: its seven tools read
// files and memory, and the board lived in the sidebar. This is the board as data — every task, its state, its
// stage, what it cost, which branch holds it, and every goal — read straight off the store the sidebar reads.
import { z } from 'zod';
import { MENU_COMMANDS } from '../core/commands.js';
import { taskWord } from '../core/words.js';
import type { GoalRow, Store, TaskRow } from '../memory/store.js';
import { DONE_STATES, TERMINAL } from '../harness/landing.js';
import { newestVerdict, onBaseOf, verdictGate } from '../harness/nothing-ran.js';
import { defineTool, toolOk } from './types.js';
import { paysFor } from '../providers/index.js';
import { lifecycleState } from '../core/lifecycle.js';
import { madeLine } from '../core/made.js';
import { madeOf } from '../harness/made-of.js';

const USD_DECIMALS = 2;
const BRIEF_CHARS = 90;
/** How many finished rows ride along unasked: the newest, so "what did 76 find" has its row in reach. */
const FINISHED_ROWS = 6;

const headline = (brief: string): string => {
  const first = brief.split('\n')[0] ?? '';
  return first.length <= BRIEF_CHARS ? first : `${first.slice(0, BRIEF_CHARS)}…`;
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
const lineOf = (r: TaskRow): string => (r.reviewOf === null ? headline(r.brief) : `the review of #${r.reviewOf}`);

/** **What it made, and where the person has it** (`core/made.ts`): the chat read "no kept file" off a film it had kept. */
const madeSaid = (made: string): readonly string[] => (made === '' ? [] : [`made: ${made}`]);

/** One task, one line: everything the front needs to speak about it without guessing. `gate`: it finished on a
 *  verdict that ran no check (row 41), or one the judge took over red checks — said beside its state, as its
 *  row says it, or the front read "done" as checked and said so when asked later. */
const taskLine = (r: TaskRow, o: { readonly gate: string | null; readonly made: string }): string =>
  [
    `#${r.id}`,
    taskWord(r),
    ...(o.gate === null ? [] : [o.gate]),
    r.mode,
    r.adapter ?? 'no worker yet',
    ...paidSaid(r.adapter),
    costSaid(r),
    r.branch === null || r.branch === '' ? 'no branch' : `branch ${r.branch}`,
    ...(r.goalId === null ? [] : [`goal ${r.goalId}`]),
    ...(r.checks === '' ? [] : [r.checks]),
    lineOf(r),
    ...(r.lastAction === '' ? [] : [`last: ${r.lastAction}`]),
    ...(TERMINAL.has(r.state) && r.summary !== '' ? [`summary: ${headline(r.summary)}`] : []),
    ...madeSaid(o.made),
  ].join(' · ');

const goalLine = (g: GoalRow): string => `${g.id} · ${lifecycleState('goal', g.state) ? g.state : `unknown (${g.state})`} · ${g.branch === null || g.branch === '' ? 'no branch' : `branch ${g.branch}`} · ${headline(g.line)}${g.summary === '' ? '' : ` · ${headline(g.summary)}`}`;

const inPlay = (g: GoalRow): boolean => !lifecycleState('goal', g.state) || g.state === 'running' || g.state === 'awaiting' || g.state === 'planning';

/** The rows a repo's board holds, newest last: every task still in play, and the newest finished ones. `all`
 *  lists every row there is. Read as the sidebar reads it — the same store, the same scope (A8). */
export const boardText = (store: Pick<Store, 'tasks' | 'goals' | 'events'>, o: { readonly all: boolean }): string => {
  const rows = store.tasks();
  if (!rows.ok) return rows.error.message;
  const goals = store.goals();
  const live = rows.value.filter((r) => !TERMINAL.has(r.state));
  const finished = rows.value.filter((r) => TERMINAL.has(r.state));
  const shown = o.all ? rows.value : [...finished.slice(-FINISHED_ROWS), ...live];
  const hidden = rows.value.length - shown.length;
  const goalLines = (goals.ok ? goals.value : []).filter((g) => o.all || inPlay(g)).map(goalLine);
  return [
    ...(shown.length === 0 ? ['no tasks on this board yet'] : shown.map((r) => taskLine(r, { gate: DONE_STATES.has(r.state) ? verdictGate(newestVerdict(store, r.id), onBaseOf(store, r.id)) : null, made: DONE_STATES.has(r.state) ? madeLine(madeOf(store, r.id)) : '' }))),
    ...(hidden > 0 ? [`… ${String(hidden)} older finished task${hidden === 1 ? '' : 's'} not listed (all: true lists them)`] : []),
    ...(goalLines.length === 0 ? [] : ['goals:', ...goalLines]),
  ].join('\n');
};

/** The tasks and goals in play alone, '' where none is: what rides on a typed line. */
export const liveText = (store: Pick<Store, 'tasks' | 'goals' | 'events'>): string => {
  const rows = store.tasks(), goals = store.goals();
  return [
    ...(rows.ok ? rows.value : []).filter((r) => !TERMINAL.has(r.state) && r.state !== 'dropped').map((r) => taskLine(r, { gate: null, made: '' })),
    ...(goals.ok ? goals.value : []).filter(inPlay).map(goalLine),
  ].join('\n');
};

/** Said so an answer to "what now?" names commands that exist. */
const TYPED = `every command the user can type: ${MENU_COMMANDS.map((c) => c.name).join(' ')}`;

export const board = defineTool({
  name: 'board',
  description:
    'The board of this repo, as data: every task still queued, running, verifying or paused, and the newest finished ones — id, state, mode, worker, cost, branch, goal, the line it was filed with, its last action, and its summary once it is over — plus every goal in play, and which model answers, the dial, the limits and what has been spent. Read this before saying anything about what is running, what finished, what a task cost or which branch holds it; never guess any of it. all: true lists every finished task too.',
  schema: z.object({ all: z.boolean().default(false) }),
  permission: 'read',
  cost: 'free',
  // The model, the dial, the limits and the spend are `/status details`' own words: said here when asked, not on every line.
  handler: async (input, ctx) => {
    const now = await ctx.command('/status details');
    return toolOk([boardText(ctx.store, { all: input.all }), now.ok ? now.value : now.error, TYPED].join('\n\n'));
  },
});
