// **The effort dial** (the owner, 2026-09-25): "give effort so that user can select how fast he wants his task to be
// done and then Briefy's algorithm should follow all fast mechanics … effort for both front chat and workers". One
// word per repo — `low`, `medium`, `high`, `xhigh`, `max` — and this table is the only place that says what the word buys (R7): how
// hard each worker thinks, how deep a review runs, whether Opus types in fast mode. Whether a tester goes first is
// the owner's own word since task row 60 (`tests-mode.ts`, `/tests`), not the dial's.
//
// **Why a dial and not a better default.** The live drive of 2026-09-25 (an admin dashboard, goal g4) took 90 minutes
// for two PRs. Measured over every sealed tape: 90% of a worker's time is the model's, not the tools'; no worker was
// ever given an effort, so every one — builder, tester, reviewer — ran at the vendor's `high`; a tester wrote for
// fifteen minutes before a line of the feature existed. Those are the right calls for work you want read twice and
// the wrong ones for a dashboard you want in twenty minutes, and only the owner knows which one a repo is doing.
//
// `medium` is the default (the owner's pick): careful where a task is big, quick where it is not. `high` keeps the
// review as it stood before the dial — a review session — and thinks as hard as workers did then. `xhigh` and `max`
// are for long, hard work the owner wants measured in hours rather than minutes: the builder thinks past `high`, the
// review is a session read at `high`, and a model that does not offer the level is asked at the nearest it does.
import { REVIEW } from '../core/budgets.js';
import type { Size } from './arbiter.js';
import type { Mode } from '../core/intent.js';
import { factsOf } from '../providers/catalog.js';
import { parseSpec } from './spec.js';
import { TESTER_LEG } from './spend.js';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
export const DEFAULT_EFFORT: Effort = 'medium';

/** A word the dial knows, or null. A file written by a newer build reads as the default, never as an error. */
export const asEffort = (word: string): Effort | null => EFFORTS.find((e) => e === word.trim().toLowerCase()) ?? null;

/** Whether the dial is at `floor` or past it: what `high` buys, `xhigh` and `max` buy too. */
export const atLeast = (dial: Effort, floor: Effort): boolean => EFFORTS.indexOf(dial) >= EFFORTS.indexOf(floor);

/** The levels a vendor's model is asked at. `xhigh` and `max` are chosen only on the dial's own `xhigh` and `max`, and
 *  sent only to a model whose provider lists them (`levelFor`). */
export type ModelEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** The mind being set: the builder writes the code; the tester writes the acceptance tests before it (P10); the
 *  reviewer reads the diff. A task in another mode — a question, a browse — is its own builder here. */
export type Seat = 'builder' | 'tester' | 'reviewer';

/** How the builder thinks, by the dial and the task's size (the size judge's three words, `arbiter.ts`). A task with
 *  no compiled spec — a question, a browse — reads as small: the judge sizes code only. */
const BUILDER: Readonly<Record<Effort, Readonly<Record<Size, ModelEffort>>>> = {
  low: { trivial: 'low', small: 'low', large: 'medium' },
  medium: { trivial: 'low', small: 'medium', large: 'medium' },
  high: { trivial: 'medium', small: 'high', large: 'high' },
  xhigh: { trivial: 'high', small: 'xhigh', large: 'xhigh' },
  max: { trivial: 'high', small: 'max', large: 'max' },
};

const ONE_DOWN: Readonly<Record<ModelEffort, ModelEffort>> = { low: 'low', medium: 'low', high: 'medium', xhigh: 'high', max: 'xhigh' };

/** **Effort where it counts** (the owner's plan, 2026-10-14, step 5 S3; `BRIEFY_AUTO_EFFORT=1`, a bench arm until the
 *  ladder measures it): by the size alone, whatever the dial — quick on what is small, the most thought on what is large. */
const BY_SIZE: Readonly<Record<Size, ModelEffort>> = { trivial: 'low', small: 'low', large: 'high' };

export const workerEffort = (dial: Effort, seat: Seat, size: Size | null): ModelEffort => {
  const builder = process.env['BRIEFY_AUTO_EFFORT'] === '1' ? BY_SIZE[size ?? 'small'] : BUILDER[dial][size ?? 'small'];
  // A tester writes tests from the spec, never the feature: one step lighter than the builder it bounds.
  if (seat === 'tester') return ONE_DOWN[builder];
  // A reviewer only reads, and a shallow read is the review that misses: never under medium, and high from `high` up.
  if (seat === 'reviewer') return atLeast(dial, 'high') ? 'high' : 'medium';
  return builder;
};

const ORDER: readonly ModelEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** The highest level every model that takes an effort takes; `xhigh` and `max` are some models' only. */
const EVERY = 'high';

/** The level a model is actually asked at, from what its provider said it takes (`catalog.ts factsOf`): the wanted
 *  level where it is offered, else the nearest one under it, else the nearest above — and null where the model
 *  takes no effort at all (the plan's Haiku, 2026-09-25), so nothing is sent that it would refuse. A model the
 *  provider has not described yet is asked at the wanted level up to `high`: the vendor's own default is the only
 *  other choice, and `xhigh` or `max` is sent only where the provider listed it. */
export const levelFor = (wanted: ModelEffort, offered: readonly string[] | null): ModelEffort | null => {
  if (offered === null) return ORDER.indexOf(wanted) > ORDER.indexOf(EVERY) ? EVERY : wanted;
  const takes = ORDER.filter((l) => offered.includes(l));
  if (takes.length === 0) return null;
  const at = ORDER.indexOf(wanted);
  return takes.filter((l) => ORDER.indexOf(l) <= at).at(-1) ?? takes[0] ?? null;
};

/** The effort dial on one leg: its seat, task size and the model's offered levels, set before each turn. */
export const legEffort = (dial: Effort, p: { readonly role: string; readonly mode: Mode; readonly line: string; readonly model: string | null }): ModelEffort | null => {
  const seat: Seat = p.role === TESTER_LEG ? 'tester' : p.mode === 'review' ? 'reviewer' : 'builder';
  const facts = factsOf(p.model ?? '');
  return levelFor(workerEffort(dial, seat, parseSpec(p.line)?.size ?? null), facts === null ? null : facts.efforts);
};

/** The chat's level. Thinking stays off where the model allows it — the fastest the chat has ever run, and what it
 *  ran before the dial (measured 2026-09-25: effort moves a short answer by less than the noise with thinking off) —
 *  so the dial reaches the chat as the effort level alone: terser and fewer tool calls at `low`, today's at `high`. */
export const frontEffort = (dial: Effort): ModelEffort => dial;

/** How a review is bought: one read of the diff that blocks only on must-fix, the depth judge's call, or a session. */
export type ReviewWay = 'quick' | 'judged' | 'session';
export const reviewWay = (dial: Effort): ReviewWay => (dial === 'low' ? 'quick' : dial === 'medium' ? 'judged' : 'session');

/** **Verdicts a task gets before its must-fixes wait for the owner** (`review-rounds.ts`). By default the review and
 *  the read of its one fix (the owner's go, 2026-12-03; three before). In the final race the one task that went three
 *  rounds spent 980k tokens of fixes on a 475k build and still failed its hidden test, and published runs agree: one
 *  review-and-fix round took a strong builder from 72.2% to 75.2% passed, further rounds added 0.2 points (SWE-Review,
 *  arXiv 2607.06065). Where the owner turned the dial to the full review, a second fix runs unasked, as it always did.
 *  The card's "one more round" grants another at any setting. */
export const reviewRounds = (dial: Effort): number => (reviewWay(dial) === 'session' ? REVIEW.verdicts.fullReview : REVIEW.verdicts.byDefault);

/** Fast mode — Opus served at up to 2.5× the output speed, billed to usage credits and never to the plan — is a
 *  `low` thing only, and only after the owner has said yes to its card, which is asked once and remembered. */
export const FAST_YES = 'yes';
export const FAST_NO = 'no';
export const wantsFast = (dial: Effort, answer: string): boolean => dial === 'low' && answer === FAST_YES;

/** The fast-mode answer as a word you can type back (`/effort fast ask|yes|no`, the settings dialog): `ask` is the
 *  answer not given yet — the card asks the next time a folder goes to `low` — and it is kept as ''. */
export const FAST_ASK = 'ask';
export const FAST_WORDS = [FAST_ASK, FAST_YES, FAST_NO] as const;
export const fastWordOf = (kept: string): string => (kept === FAST_YES || kept === FAST_NO ? kept : FAST_ASK);

/** What each word buys, in the owner's own terms: `/effort` says them all, the settings dialog the one you are on. */
export const EFFORT_SAID: Readonly<Record<Effort, string>> = {
  low: 'fastest · lighter reasoning, quick review',
  medium: 'balances speed and depth · careful on big tasks',
  high: 'deeper reasoning, full review',
  xhigh: 'deeper still, for long work · full review',
  max: 'the deepest reasoning a model offers · uses tokens fastest',
};

/** What `/effort` says: the word in force and what each word buys. */
export const effortLine = (e: Effort): string => `effort ${e} · ${EFFORTS.map((w) => `${w} = ${EFFORT_SAID[w]}`).join(' · ')}`;
