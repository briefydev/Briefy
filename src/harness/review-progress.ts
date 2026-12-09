// Whether the last repair moved anything: one verdict's must-fixes beside the verdict before it. Read by the decision
// point (`review-rounds.ts`) to ask the owner before a second repair, and for what its card says of the first.
import { REVIEW } from '../core/budgets.js';
import { contentWords } from '../core/tokens.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import { clip, fixableIn, fixesIn } from './fix-line.js';
import type { Decision, History, Round } from './review-history.js';
import { OWN_CHECK } from './severity.js';
import { tokensBilled } from './spend.js';

type Said = { readonly path: string; readonly line: number; readonly severity: string; readonly claim: string; readonly superseded?: string };
export type Standing = readonly Said[];

const MOST = { of: 5, shared: 3 }, MIN_SHARED = 2, BEFORE_LAST = -2;
/** The same fault in the reviewer's same words, whole — what a re-check is told to give ("as it was"). A claim its event
 *  had to cut is never known to be the same one past the cut.
 *  The review's own check is a new test each time under one fixed opening, so its words never say it is the same one. */
const sameWords = (was: Said, now: Said): boolean => was.path === now.path && was.claim === now.claim && was.claim.length <= REVIEW.claimChars && !was.claim.startsWith(OWN_CHECK);
const mostOf = (hit: number, words: readonly string[]): boolean => hit * MOST.of >= words.length * MOST.shared;
/** A fault that reads like one said before: its file, and most of both claims' own words (never fewer than two) — a fresh
 *  reviewer restates a fault in its own words, and a line moves with the repair. Alike, not known to be the same: at half
 *  of one claim's words, two stored verdicts called the opposite fault a repair had left the one it had settled. */
const saidAgain = (was: Said, now: Said): boolean => {
  if (was.path !== now.path || was.claim.startsWith(OWN_CHECK)) return false;
  const words = contentWords(was.claim), said = contentWords(clip(now.claim));
  // A claim of small words alone ("Off by one") shares none to count: only its own words again are the same fault.
  if (words.length === 0) return sameWords(was, now);
  const hit = words.filter((w) => said.includes(w)).length;
  return hit >= Math.min(MIN_SHARED, words.length) && mostOf(hit, words) && mostOf(hit, said);
};
/** Each of `now` is one of `had` said again, and no two of them the same one. */
const paired = (had: Standing, now: Standing, again: (was: Said, f: Said) => boolean): boolean =>
  had.length - now.reduce<Standing>((left, f) => { const was = left.find((w) => again(w, f)); return left.filter((w) => w !== was); }, had).length === now.length;
/** What a repair was sent to move: the reviewer's own list, as the verdict counts it (`blockers`). Briefy's undone
 *  decisions come after it on the event and are never fixed unasked, so they are no part of it, and a re-check, judged
 *  before they are read, and its verdict, after, come to one answer. */
const sentIn = (round: Round): Standing => fixableIn(round.findings).slice(0, round.blockers);
/** **A repair that moved nothing buys no second one unasked.** A measured run spent two repairs on one must-fix that
 *  stood in every round (1 · 1 · 1) before it asked. No progress: no fewer must-fixes than the round before, and each
 *  of them one that round already said — in the same words, or only alike. A new fault, or one fewer, is progress and
 *  the rounds go on as before. */
const repeats = (before: Round, found: Standing): 'same' | 'alike' | undefined => {
  const now = fixableIn(found), had = sentIn(before);
  if (now.length === 0 || now.length < before.blockers) return undefined;
  if (paired(had, now, sameWords)) return 'same';
  return paired(had, now, saidAgain) ? 'alike' : undefined;
};
/** A verdict beside the one before it: only where a leg of the work ran between them is there a repair to judge, and in
 *  a room Briefy sends none. `until`: where that verdict stands, if it is on record already. */
export const noProgress = (root: TaskRow, h: History, at: { readonly before: Round | undefined; readonly found: Standing; readonly until?: number }): ReturnType<typeof repeats> => {
  const { before, found, until = Number.MAX_SAFE_INTEGER } = at;
  if (before === undefined || root.room !== '' || !h.starts.some((seq) => seq > before.seq && seq < until)) return undefined;
  return repeats(before, found);
};
const STUCK = { same: 'The last repair made no progress: the same must-fixes still stand.', alike: 'The last repair may have made no progress: the must-fixes it left read like the ones before it.' } as const;
/** What the early card says of the repair before it; nothing where none ran. */
const stuckLine = (root: TaskRow, h: History): readonly string[] => {
  const last = h.rounds.at(-1);
  if (last === undefined) return [];
  const stuck = noProgress(root, h, { before: h.rounds.at(BEFORE_LAST), found: sentIn(last), until: last.seq });
  return stuck === undefined ? [] : [STUCK[stuck]];
};

/** What a waiting decision records of a granted round that changed nothing (`Snapshot.result`), and what its card says. */
export const UNCHANGED = 'unchanged';
export const UNCHANGED_LINE = 'The round you granted is spent: its repair changed nothing, so nothing was read again and the must-fixes still stand.';
export const spentUnchanged = (d: Decision | undefined): boolean => d?.choice === 'waiting' && d.result === UNCHANGED;
/** What the card says of the repair before it; nothing of a stuck one past the rounds (`cap`) a task gets unasked:
 *  those are the owner's own, granted knowing what stood. At the default the card comes with the one fix's verdict
 *  (`effort.ts reviewRounds`), and whether that fix moved anything is what its reader decides on. **Said only of a
 *  verdict that read the repair**: a re-check that could not be made files the old must-fixes again, word for word,
 *  and owes no decision (`review-rounds.ts reviewDecisionNotice`) — it read nothing to call stuck. */
export const repairLine = (row: TaskRow, h: History, cap: number): readonly string[] => {
  if (spentUnchanged(h.decision)) return [UNCHANGED_LINE];
  return h.rounds.length <= cap && h.rounds.at(-1)?.decisionRequired === true ? stuckLine(row, h) : [];
};
/** The work a granted round waits on: what the owner's answer, or an old timeout, sent, with no verdict since. */
export const grantedTo = (h: History): string | undefined => {
  const d = h.decision;
  if (d === undefined || h.rounds.length >= d.allow) return undefined;
  return d.choice === 'more' || d.choice === 'waiting' && d.timedOut ? d.result : undefined;
};

/** The chain's rows: the work, its fixes, and every review of either. */
export const chainOf = (store: Store, row: TaskRow): readonly string[] => {
  const ids = new Set([row.id, ...fixesIn(taskRows(store), row.id).map((r) => r.id)]);
  for (const r of taskRows(store)) if (r.reviewOf !== null && ids.has(r.reviewOf)) ids.add(r.id);
  return [...ids];
};
/** **Corrections spend at most half as much again as the build** (bench 2026-12-03). The rounds cap (one build, two
 *  corrections) let h-375b6056 spend 2.6M tokens of corrections on a 1.4M build before its third verdict (must-fixes
 *  5 · 2 · 2), and h-eabeea88 1.4M on 0.4M (3 · 1 · 2); both ended refused. Fewer must-fixes was no guide: the two
 *  chains a second correction carried to accepted went 1 · 1 · 0, at 1.1× and 0.7× their build when it was bought. So
 *  past this share of the build's own tokens no further correction runs unasked: the owner's card comes instead. */
const CORRECTION_SHARE = 1.5;
/** Why no further correction runs unasked: what the build spent before its first verdict against what its chain (the
 *  work, its fixes and their reviews) has spent since, past `CORRECTION_SHARE`. Nothing before a verdict, nor where the
 *  build booked no usage: missing is unknown, never zero. */
export const overSpent = (store: Store, root: TaskRow, h: History): readonly string[] => {
  const first = h.rounds[0];
  const own = first === undefined ? null : store.usage({ taskId: root.id });
  if (first === undefined || own?.ok !== true) return [];
  const build = own.value.filter((u) => u.at < first.at).reduce((n, u) => n + u.input + u.output + u.cacheRead + u.cacheWrite, 0);
  const since = tokensBilled(store, chainOf(store, root)) - build;
  return build === 0 || since <= build * CORRECTION_SHARE ? [] : [`The corrections have spent ${String(since)} tokens on a build of ${String(build)}: past ${String(CORRECTION_SHARE)}× the build, no further round runs unasked.`];
};
