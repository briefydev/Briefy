import { partWaiver } from '../memory/goal-parts-completion.js';
// The judge's answer, and its gaps closed by the goal itself where one task can (`goal-check.ts goalCompletion`).
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import type { Mode } from '../core/intent.js';
import type { Result } from '../core/result.js';
import type { GoalRow, Store, TaskRow } from '../memory/store.js';
import { rowSaved } from './row-news.js';

/** One unmet requirement, and the change that closes it ("" where none can). */
const gapAnswer = z.object({ gap: z.string().trim().min(1), task: z.string().trim().default('') }); type GoalGap = z.infer<typeof gapAnswer>;
/** A gap is owed only where the goal is not met (2026-10-28: g162 and g164 were judged `{"verdict":"met","gap":""}`, refused
 *  as no answer, and waited on a person's /recheck). **Every gap in one answer** (2026-10-30): the judge named one gap a
 *  run, so g165 spent a run on each of a lint nit, a test cause and open reviews and was carried over after hours. A
 *  judge that still answers one `gap` is read as a list of one. */
export const goalAnswer = z.union([
  z.object({ verdict: z.literal('met'), gap: z.string().trim(), waivedParts: z.array(partWaiver).optional() }),
  z.object({ verdict: z.literal('not met'), gaps: z.array(gapAnswer).min(1) }),
  gapAnswer.extend({ verdict: z.literal('not met') }).transform(({ verdict, ...gap }) => ({ verdict, gaps: [gap] })),
]);
export type GoalJudgment = z.infer<typeof goalAnswer>;

/** What an unmet goal reads and does: its tasks, one more on it, its row, and the news it is said in. */
export type GoalGapOptions = {
  readonly rows: readonly Pick<TaskRow, 'id' | 'brief'>[];
  readonly store: Pick<Store, 'updateGoal' | 'writeRowEvent' | 'goal'>;
  readonly bus: Pick<EventBus, 'emit' | 'inject'>;
  readonly join?: (goalId: string, brief: string, mode: Mode) => Result<string, string>;
};

const GAP_ROUNDS = 2;
const GAP_TASK = 'Close what the goal judge found unmet';
/** Every gap said at once: one stays its own sentence, more are numbered in the judge's order. */
const gapsSaid = (gaps: readonly GoalGap[]): string => (gaps.length === 1 ? (gaps[0]?.gap ?? '') : gaps.map((g, i) => `${String(i + 1)}. ${g.gap}`).join(' '));
const UNJUDGED = 'Goal completion could not be judged: ';
/** The gaps a judgment that waited said on the goal (`unmet`): still its summary when `/recheck` reopens it, which sets
 *  only its state (`goals.ts reopen`). "" for any other summary, and for a judgment that never came. */
const waitedGaps = (summary: string, retry: string): string => (summary.endsWith(retry) && !summary.startsWith(UNJUDGED) ? summary.slice(0, -retry.length) : '');
/** The gaps this goal's earlier judgments named — as the tasks filed to close them say them, and as the summary of one
 *  that waited on you says them — what a later judgment re-raises only where it is still open (`goal-check.ts
 *  GOAL_ASK`). None on a first judgment, so its input is unchanged. */
export const gapsPart = (rows: readonly Pick<TaskRow, 'brief'>[], summary: string, retry: string): readonly { name: string; head: string; text: string; stable: boolean }[] => {
  const previous = waitedGaps(summary, retry);
  const named = [...rows.flatMap((r) => (r.brief.startsWith(GAP_TASK) ? [r.brief] : [])), previous].filter((t) => t !== '');
  return named.length === 0 ? [] : [{ name: 'gaps', head: 'Gaps earlier judgments of this goal named:\n', text: named.join('\n'), stable: false }];
};
/** **The judge's gaps closed by the goal itself, where one task can** (the owner, 2026-10-28: "yes, when a task can"; g165
 *  waited on a person for a nit one task could split): one task from the whole list, filed on the goal, which runs it
 *  and is judged again — at most `GAP_ROUNDS` times, then it waits on you as before. A gap no code change can close (a
 *  way of working that is past, evidence no allowed run can make) names no task: it is said with the rest on the
 *  brief's first line, so the next judgment reads it too (`gapsPart`), and a list of only those waits at once. */
const closedBy = (o: GoalGapOptions, row: Pick<GoalRow, 'id'>, gaps: readonly GoalGap[]): boolean => {
  const closable = gaps.filter((g) => g.task !== '');
  const round = o.rows.filter((r) => r.brief.startsWith(GAP_TASK)).length + 1;
  if (closable.length === 0 || o.join === undefined || round > GAP_ROUNDS) return false;
  const filed = o.join(row.id, `${GAP_TASK} (round ${String(round)} of ${String(GAP_ROUNDS)}): ${gapsSaid(gaps)}\n${closable.map((g) => g.task).join('\n')}`, 'implement');
  if (filed.ok) o.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: `the judge found it not met — ${gapsSaid(gaps)} ${filed.value}` });
  return filed.ok;
};

/** **A running goal that waits: its row and its one event, in one write** — neither where the goal moved on meanwhile. */
export const saveWait = (o: { readonly store: Pick<Store, 'writeRowEvent'>; readonly bus: Pick<EventBus, 'emit' | 'inject'> }, goal: Pick<GoalRow, 'id' | 'owner' | 'repo'>, wait: { readonly taskId: string; readonly reason: string }): void => {
  rowSaved(o.bus, goal.id, o.store.writeRowEvent(
    { kind: 'goal', id: goal.id, expectedState: 'running', patch: { state: 'awaiting', fromStates: ['running'], summary: wait.reason } },
    { type: 'goal.waiting', goalId: goal.id, taskId: wait.taskId, reason: wait.reason, words: goal.owner, repo: goal.repo ?? '', at: Date.now() },
    o.bus.inject,
  ));
};
const waitForGaps = (o: GoalGapOptions, row: Pick<GoalRow, 'id' | 'owner'>, summary: string): void => {
  const current = o.store.goal(row.id);
  if (!rowSaved(o.bus, row.id, current) || current.value === null) return;
  saveWait(o, { id: row.id, owner: row.owner, repo: current.value.repo }, { taskId: '', reason: summary });
};

/** An unmet goal: one more task closes its gaps. A refusal waits with every gap said and `retry`, how to judge it again. */
export const unmet = (o: GoalGapOptions, row: Pick<GoalRow, 'id' | 'owner'>, answer: Result<GoalJudgment, string>, retry: string): void => {
  if (answer.ok && answer.value.verdict === 'not met' && closedBy(o, row, answer.value.gaps)) return;
  const said = !answer.ok ? `${UNJUDGED}${answer.error}` : answer.value.verdict === 'met' ? answer.value.gap : gapsSaid(answer.value.gaps);
  waitForGaps(o, row, `${said}${retry}`);
};
