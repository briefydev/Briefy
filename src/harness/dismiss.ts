// Disagreeing with a finding (§12 phase 4), in one place.
//
// Two callers: the typed command, for the chat, `briefy say` and an MCP host, and `task.dismiss`, which `x` in the
// review pane calls.
//
// A dismissal is **feedback**, not a delete: the reason goes to the curator, so the next review reads it and the same
// objection does not come back. That is why a reason is required.
//
// **And the finding is kept as superseded** (S146): the owner overruled it, so it blocks nothing and no later verdict
// or re-check raises it again (`findings.ts supersededKept`). The curator's lesson alone did not hold a re-check back.
import type { Curator } from '../memory/curator.js';
import { DISMISS } from '../memory/kinds.js';
import { asItIs, type Heard } from '../memory/work-origin.js';
import type { RowReview } from '../core/board-row.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { err, mapErr, ok, orError, type Result } from '../core/result.js'; import { placeOf, type Finding } from '../core/hunks.js';
import { findingsOf } from './findings.js';
import { blockingIn, reviewFact, reviewFailed, saysStanding, standingRow } from './severity.js';

/** `heard`: the reason goes on the task's row, so it is said to the task by whoever dismissed. */
export type DismissDeps = { readonly store: Store; readonly curator: Curator; readonly heard?: Heard | undefined };

const afterDismissal = (next: Parameters<typeof reviewFact>[0], had: RowReview | undefined): RowReview => {
  const fact = reviewFact(next, { confidence: had?.confidence ?? null, upTo: had?.upTo ?? '' });
  return had?.state === 'failed' ? reviewFailed(fact) : fact;
};

/** The row's line where it says must-fix stand, once a dismissal leaves fewer: how many still do, or that none does. */
const lineAfter = (row: TaskRow | undefined, [found, next]: readonly [readonly Finding[], readonly Finding[]]): { readonly lastAction?: string } => {
  const left = blockingIn(next).length;
  if (row === undefined || row.review?.state === 'failed' || left === blockingIn(found).length || !saysStanding(row.lastAction)) return {};
  return left === 0 ? { lastAction: 'its must-fix were set aside' } : standingRow({ taskId: row.id, blocking: left, blockers: left, fixTaskId: '', room: false });
};

/** The `n` of `/dismiss <task> <n> <why>`, one-based — the place a finding has in the task's own list, which is
 *  the order the review pane walks and the order `/report` prints. A refusal is an `err`, and it changes nothing. */
const dismissal =(d: DismissDeps, id: string, at: number, why: string): Result<string, string> => {
  if (why.trim() === '') return err('a finding dismissed without a reason comes straight back on the next review — say why');
  const found = findingsOf(d.store, id);
  const finding = found[at - 1];
  if (finding === undefined) return err(`task #${id} has ${String(found.length)} findings; there is no ${String(at)}`);
  const next = found.map((f, i) => (i === at - 1 ? { ...f, superseded: why.trim() } : f));
  const row = taskIn(d.store, id);
  const saved = (d.heard ?? asItIs)(id, () => mapErr(d.store.updateTask(id, { reviewFindings: JSON.stringify(next), review: afterDismissal(next, row?.review), ...lineAfter(row, [found, next]) }), (e) => e.message));
  if (!saved.ok) return saved;
  // For this repo alone: it names the repo's own file and code, and every project's briefs read it (2026-11-24).
  // It quotes the reviewer, so it is not kept as the person's own words, whoever dismissed.
  const kept = d.curator.propose({ text: `Reviewing ${placeOf({ ...finding, line: 0 })}: "${finding.claim}" was dismissed — ${why}`, kind: 'feedback', tags: [], source: `${DISMISS}${id}`, here: true });
  return kept.ok ? ok(`dismissed: ${finding.claim} — kept as feedback so it stops coming back`) : err(kept.error);
};

/** `task.dismiss`'s answer, refusals as words: what the review pane has always been handed. */
export const dismissFinding = (d: DismissDeps, id: string, at: number, why: string): string => orError(dismissal(d, id, at, why));

/** `/dismiss <task> <n> <why>` typed (S155): the words after the name, the task already a number (`front-commands.ts
 *  byNumber`). An `n` that is no finding's place is the usage, refused; the rest is `dismissal`'s to rule on. */
export const dismissSaid = (d: DismissDeps, words: readonly string[]): Result<string, string> => {
  const [task = '', n = '', ...why] = words;
  const at = Number(n);
  if (!Number.isInteger(at) || at < 1) return err(`usage: /dismiss <task> <n> <why> — n is the finding's place, from 1, as /report ${task} lists them`);
  return dismissal(d, task.replace(/^#/u, ''), at, why.join(' '));
};
