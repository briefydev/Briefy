// The board a client reads (task row 115, g52): one repo's rows, each with what its agent last said it has left. Asked
// for a page it answers that page and where the next starts, so one call holds the daemon's loop for a page and never
// for every row the repo ever filed; asked for none it answers the whole board, as the relay, MCP and older clients ask.
import { factsOf } from '../core/board-row.js';
import { boardPageParams, boardReportParams, goalParams, type BoardRow } from '../core/rpc.js';
import { err, ok } from '../core/result.js';
import type { Meter } from '../core/meter.js';
import type { Store } from '../memory/store.js';
import type { TaskRow } from '../memory/store-tasks.js';
import { studyGet } from './delivery.js';
import { createClaims } from '../core/claims.js';
import { reviewsOut } from './review-out.js';
import { cardsOf, rowWait, type OpenCards } from './row-wait.js';
import { taking, type Handler } from './taking.js';
import { goalStatus } from './goal-report.js';
import type { Asker } from './ask.js'; import { listedAt } from '../providers/models.js';

/** A board row carries titles and facts, never the stored brief/report/checkpoint/review bodies. */
const TITLE_CHARS = 200;
const HASH_CHARS = 12;
type BoardWire = Omit<BoardRow, 'report'>;
const titleOf = (brief: string): string => {
  const line = brief.split('\n', 1)[0] ?? '';
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1)}…` : line;
};
/** How an executor ended, in the alert's words: its output tails stay on the kept row and in the daemon log. Read by
 *  key off the kept text, which `task-state.ts keep` may have cut short of whole JSON. */
const exitField = (evidence: string, key: string): string | undefined => new RegExp(`"${key}":("[^"]*"|-?\\d+|null)`).exec(evidence)?.[1]?.replace(/"/g, '');
const exitLine = (evidence: string): string => {
  const signal = exitField(evidence, 'signal');
  return `${exitField(evidence, 'closedBy') ?? 'unknown'} · code ${exitField(evidence, 'code') ?? 'null'} · signal ${signal === undefined || signal === 'null' ? 'none' : signal}`;
};
/** The finished tasks Briefy is busy with by itself: sizing the review, checking a fix round, deciding on the verdict,
 *  merging. The board asks nothing of a person for one. A review that is out holds nothing here: its own row says whether
 *  it reads or waits on a person (`review-out.ts`). */
export const hands = createClaims();
const handOf = (r: TaskRow): Pick<BoardRow, 'inHand'> => (r.state === 'done' && hands.has(r.id) ? { inHand: true } : {});
export const boardRowOf = (r: TaskRow, meter: Meter | undefined, cards?: OpenCards): BoardWire => ({
  id: r.id, at: r.at, updatedAt: r.updatedAt, brief: r.briefTitle ?? titleOf(r.brief), mode: r.mode, state: r.state,
  workerId: r.workerId, adapter: r.adapter, model: r.model, ...(r.modelUnnamed === true ? { modelUnnamed: true } : {}), contextTokens: r.contextTokens, costUsd: r.costUsd, ...listedAt(r.unbilled),
  lastAction: r.lastAction, checks: r.checks, ...(r.excerpt === undefined || r.excerpt === '' ? {} : { excerpt: r.excerpt.split('\n', 1)[0] }),
  ...(r.executorExit === undefined ? {} : { executorExit: exitLine(r.executorExit) }),
  rulesHash: r.rulesHash.slice(0, HASH_CHARS), cardHash: r.cardHash.slice(0, HASH_CHARS), summary: r.summary,
  // Keep the empty checkpoint marker readable by already-open older clients; its body never crosses.
  checkpoint: null, worktree: r.worktree, branch: r.branch, reported: r.reported ?? (r.report !== null && r.report !== ''),
  goalId: r.goalId, dependsOn: r.dependsOn, base: r.base, reviewOf: r.reviewOf, dismissedAt: r.dismissedAt,
  room: r.room, name: r.name, landsOn: r.landsOn, ...(meter === undefined ? {} : { meter }), ...(r.origin === undefined ? {} : { origin: r.origin }),
  // The board's facts as the kept row holds them (v46): no body parsed and no git asked, on a list of any length.
  ...factsOf(r), ...handOf(r),
  // What holds it while it waits, off the kept row (E4): the same after a restart as before one — and a card open on it,
  // where the reader has the asker's cards (`board.list`).
  ...((wait) => (wait === undefined ? {} : { wait }))(rowWait(r, cards)),
});

const NEEDS = "board.list needs {limit?: a whole number above 0, after?: the last page's next}";

/** A call is a page's when it names where to start or how many: `{}` is the whole board, as `e7r` asks for it. */
const asksPage = (params: unknown): boolean => typeof params === 'object' && params !== null && ('limit' in params || 'after' in params);

/** What this daemon holds that no row keeps: the cards up, and the reviews it is making (`review.ts reviewing`). */
type Held = Pick<Asker, 'pending'> & { readonly reviewing?: (taskId: string) => boolean; readonly tab?: ((taskId: string) => Pick<BoardRow, 'tab'>) | undefined };

const boardList = (store: Pick<Store, 'tasksIn'>, repo: string, meter: ((taskId: string) => Meter | undefined) | undefined, held: Held): Handler => (params) => {
  const metered = (rows: readonly TaskRow[]): readonly BoardWire[] => {
    const cards = cardsOf(held.pending());
    return rows.map((row) => ({ ...boardRowOf(row, meter?.(row.id), cards), ...held.tab?.(row.id) }));
  };
  if (!asksPage(params)) {
    const all = store.tasksIn(repo);
    if (!all.ok) return Promise.resolve(err(all.error.message));
    // Whose review is out is read off every row, so a page never says it.
    const out = reviewsOut(all.value.rows, held.reviewing ?? (() => false), cardsOf(held.pending()));
    return Promise.resolve(ok(metered(all.value.rows).map((row) => (out.has(row.id) ? { ...row, reviewing: true } : row))));
  }
  const asked = boardPageParams.safeParse(params);
  if (!asked.success) return Promise.resolve(err(NEEDS));
  const page = store.tasksIn(repo, asked.data);
  return Promise.resolve(page.ok ? ok({ rows: metered(page.value.rows), next: page.value.next }) : err(page.error.message));
};

/** One saved body, read by its indexed key in this attachment's store; never scan every report to find it. */
const boardReport = (store: Pick<Store, 'task'>): Handler => taking(boardReportParams, 'board.report needs {id}', ({ id }) => {
  const read = store.task(id);
  if (!read.ok) return err(read.error.message);
  return read.value === null ? err(`no task #${id}`) : ok(read.value.report === '' ? null : read.value.report);
});

/** Board routes use the same grouped handler registration as settings and rooms — and `/study`'s numbers off the board's
 *  history, as data (`delivery.ts studyGet`). */
export const boardHandlers = (store: Pick<Store, 'tasksIn' | 'task' | 'tasks' | 'recent' | 'goals' | 'goal' | 'goalTasks' | 'workRequest'>, repo: string, meter: ((taskId: string) => Meter | undefined) | undefined, held: Held = { pending: () => [] }): readonly (readonly [string, Handler])[] => [
  ['board.list', boardList(store, repo, meter, held)],
  ['board.report', boardReport(store)],
  ['goal.status', taking(goalParams, 'goal.status needs {goalId}', ({ goalId }) => goalStatus(store, repo, goalId, held.pending()))],
  ['study.get', studyGet(store, repo)],
];
