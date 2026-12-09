// Completion, review, grading and availability are independent observations. Legacy rows can supply evidence,
// but an absent observation is never a clean verdict or a measured zero.
import type { Stamped } from '../../core/events.js';
import { isFixLine } from '../../harness/fix-line.js';
import { blockingIn } from '../../harness/severity.js';
import type { Happened } from './what-happened.js';
import { NO_SPLIT } from './usage-tokens.js';

type HiddenResult = 'pass' | 'fail' | 'unavailable';
type ReviewState = 'accepted' | 'refused' | 'pending';
type Review = { readonly state: string; readonly blocking: number };
type ReviewedTask = { readonly id: string; readonly state: string; readonly review?: Review | undefined };
const COMPLETED = new Set(['done', 'merged']);

/** The bench grades the completed fix chain's work. As merge-wait's standingAt does, remove parent findings
 *  assigned to a completed fix in that chain. A newer recorded verdict wins; a failed review never becomes clean. */
export const reviewOfChain = (root: ReviewedTask | undefined, fixes: readonly ReviewedTask[], findings: readonly { readonly severity: string; readonly fix?: string; readonly superseded?: string }[]): Review | undefined => {
  const latest = [root, ...fixes].findLast((r) => r !== undefined && COMPLETED.has(r.state) && r.review !== undefined && r.review.state !== 'none');
  const review = latest?.review ?? root?.review;
  if (review?.state !== 'reviewed' || latest?.id !== root?.id) return review;
  const completed = new Set(fixes.filter((r) => COMPLETED.has(r.state)).map((r) => r.id));
  const cleared = blockingIn(findings).filter((f) => f.fix !== undefined && completed.has(f.fix)).length;
  return { ...review, blocking: Math.max(0, review.blocking - cleared) };
};
export const routeUnavailable = (error: string | null | undefined): boolean | null =>
  (error === null || error === undefined) ? null : /\bEADDRNOTAVAIL\b/u.test(error);

/** Only recorded setup failures are unavailable. A test assertion (including a failed import) stays a failed check. */
export const hiddenFailure = (said: string | null): HiddenResult | null => {
  if (said === null) return null;
  if (said.startsWith('E162 cannot read history') || said.startsWith('no branch held work:')) return 'unavailable';
  return /⎯ Failed (?:Tests|Suites)|^ FAIL |^not ok |^✖ failing tests:/mu.test(said) ? 'fail' : null;
};

type Observation = { readonly ok: boolean; readonly metrics: {
  readonly verified: boolean; readonly error?: string | null; readonly limit?: boolean;
  readonly happened: Happened | null;
} };
export const hiddenResult = (s: Observation): HiddenResult | null =>
  s.metrics.happened?.hiddenResult ?? (s.ok ? 'pass' : hiddenFailure(s.metrics.happened?.hiddenCheck ?? null));
const routeOf = (s: Observation): boolean | null => s.metrics.happened?.routeUnavailable ?? routeUnavailable(s.metrics.error);
export const scored = (s: Observation): boolean =>
  !s.metrics.limit && routeOf(s) !== true && ['pass', 'fail'].includes(hiddenResult(s) ?? '');
export const passed = (s: Observation): boolean => scored(s) && hiddenResult(s) === 'pass';

/** Count a delivered review correction only when Briefy's feedback actually resumes that same task. */
export const sessionCorrections = (events: readonly Stamped[] | null, taskId?: string): number | null => {
  if (events === null) return null;
  const pending = new Set<string>();
  let count = 0;
  const own = events.filter((e) => 'taskId' in e && (taskId === undefined || e.taskId === taskId));
  for (const e of [...own].sort((a, b) => a.seq - b.seq)) {
    if (e.type === 'task.told') {
      pending.delete(e.taskId);
      if (e.by === 'briefy' && isFixLine(e.text)) pending.add(e.taskId);
    }
    if (e.type === 'task.resumed' && pending.delete(e.taskId)) count += 1;
  }
  return count;
};

/** The stored final verdict, not the worker's done state or an earlier task.reviewed event. */
export const finalReview = (review: { readonly state: string; readonly blocking: number } | undefined): ReviewState | null => {
  if (review === undefined) return null;
  if (review.state === 'failed' || review.blocking > 0) return 'refused';
  return review.state === 'reviewed' ? 'accepted' : 'pending';
};

type Account = Observation['metrics'] & {
  readonly tokens: number | null; readonly legacyTokens: number | null; readonly taskTokens: number | null;
  readonly knownTokens: number | null; readonly usd: number | null; readonly usage: typeof NO_SPLIT;
  readonly roleTokens: Readonly<Record<string, number>> | null; readonly routeUsage: Readonly<Record<string, typeof NO_SPLIT>> | null;
  readonly usageIssues: readonly string[] | null;
};
/** A route or grade that never became available cannot establish zero usage. Preserve positive observations. */
export const availableUsage = <T extends Account>(m: T): T => {
  const observation = { ok: false, metrics: m };
  const unavailable = routeOf(observation) === true || hiddenResult(observation) === 'unavailable';
  if (!unavailable || (m.tokens ?? m.knownTokens ?? 0) > 0) return m;
  return { ...m, tokens: null, legacyTokens: null, taskTokens: null, knownTokens: null, usd: null,
    usage: NO_SPLIT, roleTokens: null, routeUsage: null,
    usageIssues: [...(m.usageIssues ?? []), 'usage unconfirmed: route or grade unavailable'] };
};

const counts = (values: readonly (string | null)[], labels: readonly string[]): string =>
  [...labels, 'unknown'].map((label) => `${label} ${String(values.filter((v) => (v ?? 'unknown') === label).length)}`).join(', ');
const total = (values: readonly (number | null)[]): string => {
  const known = values.filter((n) => n !== null);
  const sum = known.reduce((n, x) => n + x, 0);
  return `${known.length === 0 ? 'unknown' : String(sum)} (${String(values.length - known.length)} unknown)`;
};
export const outcomeLines = (arm: string, all: readonly Observation[]): readonly string[] => {
  const reviews = all.map((s) => s.metrics.happened?.runner?.review ?? null);
  return [
    `${arm}: initial worker completion ${String(all.filter((s) => s.metrics.verified).length)}/${String(all.length)}`,
    `${arm}: final review ${counts(reviews.map((r) => r?.state ?? null), ['accepted', 'refused', 'pending'])}`,
    `${arm}: same-session corrections ${total(reviews.map((r) => r?.sameSessionCorrections ?? null))} · child fixes ${total(reviews.map((r) => r?.fixes ?? null))}`,
    `${arm}: hidden result ${counts(all.map(hiddenResult), ['pass', 'fail', 'unavailable'])} · route unavailable ${String(all.filter((s) => routeOf(s) === true).length)} · scored ${String(all.filter(scored).length)}/${String(all.length)}`,
  ];
};
