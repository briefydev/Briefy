// What one read of a PR asks of Briefy (row 1, steps 4–8), pure: the read, the row, and nothing else in, one
// act out. Every rule the others taught lives here, where a test can hold it:
//   · results for a commit that is not the one Briefy pushed are ignored — a push makes the last results stale
//     (Parallel Code), and a head somebody else pushed is never merged (Agent Orchestrator's head guard);
//   · one notice per (commit, result): a key already `seen` is never acted on twice;
//   · one fix at a time, and the same failure after a fix is a loop — the watch stops and says so once;
//   · bots, forks and strangers are skipped — only the repo's own people ask for a fix; a comment is handled,
//     never awaited;
//   · green on the head Briefy pushed is ready to merge, unless the repo's own protection is waiting on a person;
//   · **nothing said is not green** (2026-11-24): while the repo has a CI, a head no check ran on yet is waited for, then
//     said to wait — 13 of the 69 merges of 7–9 November were of heads GitHub had listed no check on, two of them just
//     repaired from a red one. A merge GitHub refused is not asked for again until what it was refused at has changed.
import type { PrRow } from '../memory/store.js';
import type { PrCheck, PrSaid, PrView } from './pr-read.js';

export type PrAct =
  | { readonly kind: 'none' }
  | { readonly kind: 'merged' }
  | { readonly kind: 'closed' }
  /** Something to fix: red checks, new comments, a conflict with the base. `keys` are what it answers. */
  | { readonly kind: 'fix'; readonly checks: readonly PrCheck[]; readonly said: readonly PrSaid[]; readonly conflict: boolean; readonly keys: readonly string[] }
  /** The same failure came back after its fix: stop. */
  | { readonly kind: 'loop'; readonly what: string }
  /** `approval`: on a person's review or the repo's protection; else on GitHub, which has not said. */
  | { readonly kind: 'waiting'; readonly why: string; readonly approval: boolean }
  | { readonly kind: 'ready' };

const NONE: PrAct = { kind: 'none' };

/** What the watch knows besides the read: `ci`, this repo's PRs are checked by a CI; `waited`, GitHub has had its time to
 *  say something of this head, `attended`, a person can be asked to merge it on none. */
export type PrKnown = { readonly ci: boolean; readonly waited: boolean; readonly attended?: boolean };
const NO_CI: PrKnown = { ci: false, waited: false };

/** How many checks ran, or are running, on this head. */
export const ranOn = (v: Pick<PrView, 'ran' | 'checks'>): number => v.ran ?? v.checks.length;
/** Whether GitHub has said what it makes of this head: that it can merge or not, and a check at least listed. */
export const spoken = (v: PrView): boolean => v.mergeable !== '' && v.mergeable !== 'UNKNOWN' && ranOn(v) > 0;

/** What GitHub has not said of this head, or null where that is everything a merge asks. */
const unsaid = (v: PrView, known: PrKnown): string | null => {
  if (v.mergeable === '' || v.mergeable === 'UNKNOWN') return 'GitHub has not said whether it can merge';
  return known.ci && ranOn(v) === 0 ? 'no CI check has run on the commit Briefy pushed' : null;
};

const BASE_SHOWN = 12;
/** A merge of this head GitHub refused, by what it was refused at: its base, and what GitHub and its reviewers made of it. */
export const refusedMark = (v: Pick<PrView, 'head' | 'base' | 'mergeable' | 'review'>): string => `${v.head}:refused@${(v.base ?? '').slice(0, BASE_SHOWN)}:${v.mergeable}:${v.review}`;

/** The part of a key that survives a new commit: `ci:test`, `conflict`. A comment's key is already its own. */
export const failureOf = (key: string): string => key.replace(/^[0-9a-f]{7,40}:/u, '');

/** What the repo's own protection is waiting on, or null when nothing is. */
const heldBy = (v: PrView): string | null => {
  if (v.review === 'REVIEW_REQUIRED') return 'waiting on a required approval';
  if (v.review === 'CHANGES_REQUESTED') return 'a reviewer asked for changes';
  if (v.mergeable === 'DRAFT') return 'it is still a draft';
  if (v.mergeable === 'BLOCKED') return 'the branch protection is not satisfied yet';
  return null;
};

/** A person's word is keyed by itself; it never recurs, so it is never a loop. */
const SAID_KEY = /^(?:comment|thread|review):/u;

type Keyed = { readonly key: string; readonly what: string };

/** A conflict, by the base it is with (proof run 13): PR #5's fix resolved its conflict while another PR merged, and the
 *  conflict that followed was with a newer base — read as the fix failing, the PR was stopped as "yours". A conflict
 *  with the same base after a fix is still a loop, and stops. */
const CONFLICT = 'conflict';
const conflictOf = (v: PrView): string => `${v.head}:${CONFLICT}${v.base === undefined || v.base === '' ? '' : `@${v.base.slice(0, BASE_SHOWN)}`}`;

/** Every notice on this head not acted on yet: red checks, a conflict, and what people said. */
const newOn = (v: PrView, row: PrRow, red: readonly PrCheck[], said: readonly PrSaid[]): readonly Keyed[] =>
  [
    ...red.map((c) => ({ key: `${v.head}:ci:${c.name}`, what: `${c.name} failed` })),
    ...(v.mergeable === 'DIRTY' ? [{ key: conflictOf(v), what: 'a conflict with the base' }] : []),
    ...said.map((s) => ({ key: s.key, what: `a comment by ${s.author}` })),
  ].filter((k) => !row.seen.includes(k.key));

/** Red, running, in conflict, or refused as it stands. */
const unfit = (v: PrView, row: PrRow): boolean => v.mergeable === 'DIRTY' || v.checks.some((c) => c.state !== 'pass') || row.seen.includes(refusedMark(v));
const quietOn = (v: PrView, known: PrKnown): string | null => (known.waited && known.attended === true ? null : unsaid(v, known));
const WAITS = ':waits:';
/** A wait said of a head, by its reason: the next head's, and another reason on this one, is said too. */
export const waitsMark = (head: string, why: string): string => `${head}${WAITS}${why}`;
/** A row already waiting that keeps no such mark was told by a Briefy before it: its wait was said. */
const saidWaits = (v: PrView, row: PrRow, why: string): boolean =>
  row.seen.includes(waitsMark(v.head, why)) || (row.state === 'waiting' && !row.seen.some((mark) => mark.includes(WAITS)));
/** What the head asks for once nothing is new: nothing while anything is red or running, else ready or held. */
const settled = (v: PrView, row: PrRow, known: PrKnown): PrAct => {
  if (unfit(v, row)) return NONE;
  // A person's word is waited for whatever GitHub has yet to say, and is said at once.
  const held = heldBy(v), why = held ?? quietOn(v, known);
  if (why === null) return { kind: 'ready' };
  return saidWaits(v, row, why) || (held === null && !known.waited) ? NONE : { kind: 'waiting', why, approval: held !== null };
};

/** One fix at a time; nothing after a stop; and the head guard — results for any other commit are not about the work
 *  Briefy vouches for. */
const leftAlone = (v: PrView, row: PrRow): boolean => row.fixing !== '' || row.state === 'stopped' || v.head !== row.pushed;

export const decidePr = (v: PrView, row: PrRow, known: PrKnown = NO_CI): PrAct => {
  if (v.state === 'MERGED') return { kind: 'merged' };
  if (v.state === 'CLOSED') return { kind: 'closed' };
  if (leftAlone(v, row)) return NONE;
  const red = v.checks.filter((c) => c.state === 'fail');
  const said = v.fork ? [] : v.said.filter((s) => s.trusted && !s.bot);
  const keyed = newOn(v, row, red, said);
  const again = keyed.find((k) => !SAID_KEY.test(k.key) && (row.tries[failureOf(k.key)] ?? 0) > 0);
  if (again !== undefined) return { kind: 'loop', what: again.what };
  // A head already found ready is not found ready twice — but what comes after on it still counts: proof run 9's PR #3
  // was ready, lost its merge to one that landed first, and turned into a conflict nothing would ever look at again.
  if (keyed.length === 0) return row.seen.includes(`${v.head}:ready`) ? NONE : settled(v, row, known);
  const keys = keyed.map((k) => k.key);
  return { kind: 'fix', checks: red.filter((c) => keys.includes(`${v.head}:ci:${c.name}`)), said: said.filter((s) => keys.includes(s.key)), conflict: keys.includes(conflictOf(v)), keys };
};
