// The race counts the vendor's tokens, with the former budget estimate beside them for dated comparisons.
import { adapterOfRow } from '../../harness/key-spend.js';
import type { Stamped } from '../../core/events.js';
import type { UsageRow } from '../../memory/store.js';
import type { CacheSide, Usage } from '../../providers/types.js';
import { familyOfAdapter, splitIdentity } from '../../workers/adapter.js';

export type TokenCounts = { readonly tokens: number; readonly legacyTokens: number };

/** Partial readings name their denominator; a missing run never contributes a measured zero. */
export const usageCoverage = (known: number, runs: number): string =>
  known === runs ? '' : ` known over ${String(known)} of ${String(runs)} runs (${String(runs - known)} unknown)`;
export const reportedTotal = (values: readonly (number | null)[], said: (n: number) => string): string => {
  const known = values.filter((v) => v !== null);
  return known.length === 0 ? 'not reported' : `${said(known.reduce((n, v) => n + v, 0))}${usageCoverage(known.length, values.length)}`;
};

/** Inclusive input already holds cache reads; separate input needs both cache halves added. */
export const countTokens = (u: Usage, side: CacheSide): TokenCounts => ({
  tokens: u.input + u.output + u.cacheWrite + (side === 'beside' ? u.cacheRead : 0),
  legacyTokens: Math.max(u.input, u.cacheRead) + u.cacheWrite + u.output,
});

export const countUsages = (usages: readonly Usage[], side: CacheSide): TokenCounts =>
  usages.reduce<TokenCounts>((sum, u) => {
    const n = countTokens(u, side);
    return { tokens: sum.tokens + n.tokens, legacyTokens: sum.legacyTokens + n.legacyTokens };
  }, { tokens: 0, legacyTokens: 0 });

/** The route a row was served on: a worker row's adapter's provider family (its adapter where it has none), and the
 *  family a front or aside names in its path. */
const rowRoute = (u: UsageRow): string => {
  const adapter = adapterOfRow(u);
  return u.path === 'worker' ? familyOfAdapter(adapter) ?? adapter : splitIdentity(u.path).adapter;
};
const INSIDE: ReadonlySet<string> = new Set(['codex-thread', 'codex-native-thread', 'openai-api']);
const sideOf = (route: string): CacheSide => (INSIDE.has(route) ? 'inside' : 'beside');
/** A worker row names its adapter in workerId; front/asides name their provider family in path. */
export const rowCacheSide = (u: UsageRow): CacheSide => sideOf(rowRoute(u));

export const rowRole = (u: UsageRow): string =>
  (u.role === 'builder' ? 'worker' : u.role === 'review' ? 'reviewer' : u.role) || (u.workerId === 'front' ? 'front' : '?');

/** One reading's tokens by what they were: input the vendor did not serve from cache, both cache halves, and output.
 *  **null is "not reported", never 0**: a tool that printed no usage, a vendor that sent no cache count (`cacheKnown`),
 *  and an inclusive input whose cached share is therefore unknown are all unknown — a sum over one is unknown too. */
export type UsageSplit = { readonly input: number | null; readonly cacheRead: number | null; readonly cacheWrite: number | null; readonly output: number | null };
export const NO_SPLIT: UsageSplit = { input: null, cacheRead: null, cacheWrite: null, output: null };

/** Both counts, or none where either reported none. */
export const plus = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);
export const addSplits = (a: UsageSplit, b: UsageSplit): UsageSplit =>
  ({ input: plus(a.input, b.input), cacheRead: plus(a.cacheRead, b.cacheRead), cacheWrite: plus(a.cacheWrite, b.cacheWrite), output: plus(a.output, b.output) });

/** Inclusive input (`inside`) holds the cache reads: the uncached part is what is left once they are taken out. */
const splitOf = (u: Usage, side: CacheSide): UsageSplit => {
  const known = u.cacheKnown !== false;
  return { input: side === 'beside' ? u.input : known ? Math.max(0, u.input - u.cacheRead) : null, cacheRead: known ? u.cacheRead : null, cacheWrite: known ? u.cacheWrite : null, output: u.output };
};

/** Every usage of one cache side, split; nothing reported is unknown, not four zeros. */
export const splitUsages = (usages: readonly Usage[], side: CacheSide): UsageSplit =>
  usages.length === 0 ? NO_SPLIT : usages.map((u) => splitOf(u, side)).reduce(addSplits);

/** What a sample says beside its totals: the split, the split on each route (`rowRoute`), each role's tokens, and how
 *  many times the work went round — a review that ran (`task.reviewed`) and a leg the work was sent back for
 *  (`what-happened.ts correctionCount`, off the store: until 2026-11-16 this counted refused verifications, and read 1
 *  on single-leg tasks whose refusal was accepted over). Only Briefy's ledger, bus and store can say the last four: a
 *  rival reports null for each. */
type Routes = Readonly<Record<string, UsageSplit>>;
export type Evidence = { readonly usage: UsageSplit; readonly routeUsage: Routes | null; readonly roleTokens: Readonly<Record<string, number>> | null; readonly reviewRounds: number | null; readonly correctionRounds: number | null };
export const NO_EVIDENCE: Evidence = { usage: NO_SPLIT, routeUsage: null, roleTokens: null, reviewRounds: null, correctionRounds: null };
/** What an arm said of these, and null for each it did not. */
export const evidenceOf = (o: Partial<Evidence>): Evidence =>
  ({ usage: o.usage ?? NO_SPLIT, routeUsage: o.routeUsage ?? null, roleTokens: o.roleTokens ?? null, reviewRounds: o.reviewRounds ?? null, correctionRounds: o.correctionRounds ?? null });

export const usageEvidence = (rows: readonly UsageRow[], seen: readonly Stamped[], corrections: number | null): Evidence => ({
  usage: [...Map.groupBy(rows, rowCacheSide)].map(([side, usages]) => splitUsages(usages, side)).reduce<UsageSplit | null>((sum, s) => (sum === null ? s : addSplits(sum, s)), null) ?? NO_SPLIT,
  routeUsage: Object.fromEntries([...Map.groupBy(rows, rowRoute)].map(([route, usages]) => [route, splitUsages(usages, sideOf(route))])),
  roleTokens: Object.fromEntries([...Map.groupBy(rows, rowRole)].map(([role, usages]) => [role, usages.reduce((n, u) => n + countTokens(u, rowCacheSide(u)).tokens, 0)])),
  reviewRounds: seen.filter((e) => e.type === 'task.reviewed').length,
  correctionRounds: corrections,
});

/** Each key's parts added, a key one side never had counted as that side's nothing; unknown where either is. */
export const joinKeys = <T>(a: Readonly<Record<string, T>> | null, b: Readonly<Record<string, T>> | null, add: (x: T, y: T) => T): Readonly<Record<string, T>> | null => {
  if (a === null || b === null) return null;
  return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => {
    const [x, y] = [a[k], b[k]];
    const v = x === undefined ? y : y === undefined ? x : add(x, y);
    return v === undefined ? [] : [[k, v] as const];
  }));
};

/** Two sessions of one sample (the ladder's L4): each part added, and unknown where either is. */
export const joinEvidence = (a: Evidence, b: Evidence): Evidence => ({
  usage: addSplits(a.usage, b.usage),
  routeUsage: joinKeys(a.routeUsage, b.routeUsage, addSplits),
  roleTokens: joinKeys(a.roleTokens, b.roleTokens, (x, y) => x + y),
  reviewRounds: plus(a.reviewRounds, b.reviewRounds),
  correctionRounds: plus(a.correctionRounds, b.correctionRounds),
});

/** A share as its two counts: null where either is unknown, and a whole of 0 is a share that is not computable. */
export type Parts = { readonly part: number; readonly whole: number };
export const addParts = (a: Parts | null, b: Parts | null): Parts | null => (a === null || b === null ? null : { part: a.part + b.part, whole: a.whole + b.whole });
export const share = (p: Parts | null): number | null => (p === null || p.whole === 0 ? null : p.part / p.whole);

/** **The cache-read share** of the input a reading sent: cache reads over uncached input and both cache halves. */
export const cacheParts = (u: UsageSplit): Parts | null =>
  u.input === null || u.cacheRead === null || u.cacheWrite === null ? null : { part: u.cacheRead, whole: u.input + u.cacheRead + u.cacheWrite };

/** The role the task's own builder leg is counted under (`rowRole`): every other role is Briefy's own spending. */
const WORK_ROLE = 'worker';
/** **Briefy's own share** of a sample's tokens: everything not the builder doing the task — chat, asides (the
 *  supervisor, spec, plan and judge calls, booked as `?` where no leg was named), tester and review — over the whole.
 *  Unknown where roles were not recorded, and where the line filed no task: the chat did the work itself, so its
 *  tokens are the work's and no count here can say which. */
export const ownParts = (m: { readonly roleTokens: Readonly<Record<string, number>> | null; readonly filed: number | null }): Parts | null => {
  if (m.roleTokens === null || m.filed === 0) return null;
  const whole = Object.values(m.roleTokens).reduce((n, t) => n + t, 0);
  return { part: whole - (m.roleTokens[WORK_ROLE] ?? 0), whole };
};
