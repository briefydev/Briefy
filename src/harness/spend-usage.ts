// **What the ledger's rows add up to, and the words that say it** (the 2026-10-16 usage accounting): the tokens by
// kind and by the model that served them, the tool calls, the cache reads — and the owner's dated baseline beside
// what was measured since. Pure, because two sides say it: the daemon sums a task's rows and a day's into one shape
// (`spend.ts usageOf`), a client parses that shape off `task.cost` (`ui/review-wire.ts`), and both say it in these
// words (R7). Nothing here reads the store; nothing here invents a number the rows do not hold.
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { percentOf } from '../core/stats.js';
import { plural } from '../core/words.js';
import type { UsageRow } from '../memory/store.js';
import { humanTokens } from './front-format.js';
import { shortOf } from '../providers/models.js';

/** The four kinds a vendor counts a call's tokens in, as the ledger keeps them. */
export type Tokens = { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number };

/** **The input side of one call, whichever way the vendor counts its cache** (`spend.ts spentOf`): one vendor's
 *  `input` is the uncached part with the cache read beside it, the other's already holds the read, so the larger
 *  of the two is taken, never their sum, and the tokens written to cache go on top. A cache rate's denominator. */
export const inputSide = (u: Tokens): number => Math.max(u.input, u.cacheRead) + u.cacheWrite;

const tokenCount = z.number().int().nonnegative();
const tokensWire = z.object({ input: tokenCount, output: tokenCount, cacheRead: tokenCount, cacheWrite: tokenCount });

/** A task's or a day's usage, as `task.cost` carries it and a client parses it (R25: numbers, never a sentence). */
export const usageWire = z.object({
  incomplete: z.string().optional(),
  /** Some row's cache was never reported: no cache line can be said of these rows (absent from an older daemon). */
  cacheUnknown: z.literal(true).optional(),
  /** A tab you drive: its calls are your own CLI's, and Briefy meters none of them (`spend.ts taskUsage`). */
  driven: z.literal(true).optional(),
  /** The ledger rows summed: one per model call a vendor billed. */
  turns: tokenCount,
  tokens: tokensWire,
  /** Per model that served the calls, by name; '' is the rows that named none. */
  byModel: z.array(tokensWire.extend({ model: z.string(), turns: tokenCount })),
  /** `count` tool calls over the `measured` of `rows` turns that counted them: the rest were never counted. */
  toolCalls: z.object({ count: tokenCount, measured: tokenCount, rows: tokenCount }),
  /** `read` tokens read from cache of `inputSide` input-side tokens, and the `hitTurns` turns that read any. */
  cache: z.object({ read: tokenCount, inputSide: tokenCount, hitTurns: tokenCount }),
});
export type UsageTotals = z.infer<typeof usageWire>;

/** What a writer's row must hold for the sum to be one: the kinds, the model that served it, its tool calls. */
type Booked = Pick<UsageRow, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'model' | 'toolCalls' | 'cacheKnown'>;

const NONE: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const plus = (a: Tokens, b: Tokens): Tokens => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite });
const KINDS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;

/** A row the sum cannot use, named: a count that is not a whole number of tokens is a writer's bug, and summing it
 *  would carry the bug into every total that holds it. */
const refusal = (r: Booked, at: number): string | null => {
  const bad = KINDS.find((k) => !Number.isSafeInteger(r[k]) || r[k] < 0);
  if (bad !== undefined) return `ledger row ${String(at + 1)} has ${bad} ${String(r[bad])}, not a count of tokens`;
  if (r.toolCalls !== null && (!Number.isSafeInteger(r.toolCalls) || r.toolCalls < 0)) return `ledger row ${String(at + 1)} has ${String(r.toolCalls)} tool calls, not a count`;
  return null;
};

/** **Every row once**, summed by kind and by the model that served it — never the task's configured model, which
 *  is what it asked for and not what billed it. The models are in name order, so the same rows say the same thing
 *  however the ledger happened to order them. Refused whole when one row is not a count: a total with a hole in
 *  it reads as a total. */
export const usageTotals = (rows: readonly Booked[]): Result<UsageTotals, Error> => {
  const bad = rows.map(refusal).find((r): r is string => r !== null);
  if (bad !== undefined) return err(new Error(bad));
  const by = new Map<string, Tokens & { readonly turns: number }>();
  for (const r of rows) {
    const was = by.get(r.model) ?? { ...NONE, turns: 0 };
    by.set(r.model, { ...plus(was, r), turns: was.turns + 1 });
  }
  const byModel = [...by.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([model, t]) => ({ model, ...t }));
  const counted = rows.filter((r) => r.toolCalls !== null);
  return ok({
    ...(rows.some((r) => r.cacheKnown === false) ? { incomplete: 'cache counts are unknown for some recorded usage', cacheUnknown: true as const } : {}),
    turns: rows.length,
    tokens: rows.reduce<Tokens>(plus, NONE),
    byModel,
    toolCalls: { count: counted.reduce((n, r) => n + (r.toolCalls ?? 0), 0), measured: counted.length, rows: rows.length },
    cache: { read: rows.reduce((n, r) => n + r.cacheRead, 0), inputSide: rows.reduce((n, r) => n + inputSide(r), 0), hitTurns: rows.filter((r) => r.cacheRead > 0).length },
  });
};

const PERCENT = 100;
const pct = percentOf;

/** Nothing on the ledger, said: for a tab you drive, why there is nothing to count. */
const nothingSaid = (u: UsageTotals): string => (u.driven === true ? 'not counted — Briefy does not meter a tab you drive' : 'no usage recorded');

const kindsSaid = (t: Tokens): string => `${humanTokens(t.input)} in · ${humanTokens(t.output)} out · ${humanTokens(t.cacheRead)} cache read · ${humanTokens(t.cacheWrite)} cache write`;

/** Tool calls, and whether anyone counted them: a turn nobody counted is said as that, never as a zero. */
const toolsSaid = (t: UsageTotals['toolCalls']): string => {
  if (t.measured === 0) return `tool calls not measured on any of ${plural(t.rows, 'turn')}`;
  const counted = plural(t.count, 'tool call');
  return t.measured === t.rows ? `${counted} over ${plural(t.rows, 'turn')}` : `${counted} over the ${String(t.measured)} of ${plural(t.rows, 'turn')} that counted them — ${String(t.rows - t.measured)} not measured`;
};

/** The cache hits, with their unit and denominator: tokens read from cache of the input-side tokens, and turns. */
const cacheSaid = (c: UsageTotals['cache'], turns: number): string =>
  c.inputSide === 0 ? `cache hits: no input-side tokens to read from cache over ${plural(turns, 'turn')}` : `cache hits: ${humanTokens(c.read)} of ${humanTokens(c.inputSide)} input-side tokens read from cache (${pct(c.read, c.inputSide)}) · ${String(c.hitTurns)} of ${plural(turns, 'turn')} read from cache`;

/** **The usage, said**: the kinds over every turn, the tool calls, the cache hits, then a line per model — by the short
 *  name the picker, `/model` and the doctor give it (walk 2, 2026-11-28: the report said `<vendor>-sonnet-5-5` where the
 *  picker said `sonnet-5-5`). Nothing recorded is a sentence that says so — an empty list on a screen reads as a fault. **What is unknown is said once,
 *  in plain words, and stays unknown** (first-time walk, 2026-11-28): a report carried both "cache counts are
 *  incomplete" and "usage incomplete — <a raw call id>: …; recorded totals are partial" for one call it did not make.
 *  The cache line is dropped only where some cache was not reported; the totals are never read as complete. */
export const usageLines = (u: UsageTotals): readonly string[] => {
  const warning = u.incomplete === undefined ? [] : [`some usage is unknown: ${u.incomplete} — the totals above may be low`];
  if (u.turns === 0) return [nothingSaid(u), ...warning];
  return [`${kindsSaid(u.tokens)} over ${plural(u.turns, 'turn')}`, toolsSaid(u.toolCalls), ...(u.cacheUnknown === true ? [] : [cacheSaid(u.cache, u.turns)]), ...u.byModel.map((m) => `${m.model === '' ? 'model not recorded' : shortOf(m.model)} · ${kindsSaid(m)} over ${plural(m.turns, 'turn')}`), ...warning];
};

/** Calls whose usage never came back whole (`invocation-usage.ts invocationIssues`), as a reader says them: how many,
 *  never their ids. */
export const callsUnreported = (n: number): string => `${plural(n, 'model call')} did not report ${n === 1 ? 'its' : 'their'} usage`;

/** A task's usage as `task.cost` carries it: the totals, or why the ledger could not be summed. */
export type UsageRead = UsageTotals | { readonly failed: string };

/** **A task's usage, said** — the one rendering the chat's `/report N` and the report screen both print (S158), so
 *  the two can never say the same task's usage two ways. A ledger that could not be read is that, said. */
export const taskUsageLines = (u: UsageRead): readonly string[] => ('failed' in u ? [`the ledger could not be read — ${u.failed}`] : usageLines(u));

/** **A task's usage in one short row** (walk 3, 2026-11-28, the owner on the report card: "we dont need to show history
 *  noone wants to read a lot"): the models that served it, its turns, and every token it was billed whole with the
 *  cache's share named — as `spend.ts tokensBilled` counts them — so the row is never a hundred times too small. The
 *  kinds, the tool calls and the cache hits are `taskUsageLines`, which the report's reading tab says. */
export const usageShort = (u: UsageRead): string => {
  if ('failed' in u) return `the ledger could not be read — ${u.failed}`;
  if (u.turns === 0) return nothingSaid(u);
  const models = u.byModel.map((m) => (m.model === '' ? 'model not recorded' : shortOf(m.model))).join(' · ');
  const cache = u.tokens.cacheRead + u.tokens.cacheWrite;
  const total = u.tokens.input + u.tokens.output + cache;
  const known = u.incomplete === undefined ? '' : ' · some usage is unknown';
  return `${models} · ${plural(u.turns, 'turn')} · ${humanTokens(total)} tokens${cache === 0 ? '' : `, ${humanTokens(cache)} of them from the cache`}${known}`;
};

/** The comparisons the owner asked to see against a dated baseline (g22): what a merged change costs, what a small
 *  fix costs, how often a task hands over, how much of Codex's input its cache served, and how often a red check
 *  that was not the change's own cost a round. Each says its unit and what it is divided by. */
export const SAMPLE_KEYS = ['mergedChange', 'smallFix', 'handover', 'codexCache', 'unrelatedRed'] as const;
export type SampleKey = (typeof SAMPLE_KEYS)[number];

type SampleSpec = { readonly label: string; readonly unit: string; readonly per: string; readonly pers: string; readonly rate: boolean };
const SPECS: Readonly<Record<SampleKey, SampleSpec>> = {
  mergedChange: { label: 'merged-change usage', unit: 'spent tokens', per: 'merged change', pers: 'merged changes', rate: false },
  smallFix: { label: 'small fixes', unit: 'spent tokens', per: 'small fix', pers: 'small fixes', rate: false },
  handover: { label: 'handovers', unit: 'handovers', per: 'task', pers: 'tasks', rate: false },
  codexCache: { label: 'Codex caching', unit: 'share read from cache', per: 'input-side token', pers: 'input-side tokens', rate: true },
  unrelatedRed: { label: 'unrelated-red rounds', unit: 'rounds', per: 'task', pers: 'tasks', rate: false },
};

/** One sample: `total` over `of` — the denominator kept, so a mean or a rate is never read without what it is of —
 *  or why there is none. Never a zero standing in for a sample nobody took. */
export type Sample = { readonly total: number; readonly of: number } | { readonly unavailable: string };

const measuredWire = z.strictObject({ total: z.number().nonnegative(), of: z.number().int().positive() });

/** **The owner's dated baseline**, as it must arrive to be used: the day it was taken, the period it was sampled
 *  over, and any of the samples — one it leaves out is unavailable, never zero. Anything else is refused, said. */
const baselineWire = z.strictObject({
  date: z.iso.date(),
  period: z.string().trim().min(1),
  samples: z.strictObject({ mergedChange: measuredWire.optional(), smallFix: measuredWire.optional(), handover: measuredWire.optional(), codexCache: measuredWire.optional(), unrelatedRed: measuredWire.optional() }),
});

const TENTHS = 2;
const valueSaid = (spec: SampleSpec, s: { readonly total: number; readonly of: number }): string =>
  spec.rate ? `${pct(s.total, s.of)} of ${humanTokens(s.of)} ${spec.pers}` : `${spec.unit === 'spent tokens' ? humanTokens(Math.round(s.total / s.of)) : (s.total / s.of).toFixed(TENTHS)} a ${spec.per}, over ${s.of === 1 ? `1 ${spec.per}` : `${String(s.of)} ${spec.pers}`}`;

/** The change from the baseline: percentage points for a rate, a relative change for a mean — and nothing at all
 *  where either side is missing, or the baseline is zero and no ratio of it means anything. */
const changeSaid = (spec: SampleSpec, now: Sample, then: Sample): string => {
  if ('unavailable' in now || 'unavailable' in then) return '';
  const [a, b] = [now.total / now.of, then.total / then.of];
  if (spec.rate) return ` · change ${(a - b) * PERCENT >= 0 ? '+' : ''}${String(Math.round((a - b) * PERCENT))} pts`;
  return b === 0 ? '' : ` · change ${a >= b ? '+' : ''}${String(Math.round(((a - b) / b) * PERCENT))}%`;
};

const sampleSaid = (spec: SampleSpec, s: Sample): string => ('unavailable' in s ? `unavailable — ${s.unavailable}` : valueSaid(spec, s));

/** **The baseline and the measured samples beside it**, a line each, every one with its unit, its period and what
 *  it is divided by. `baseline` is whatever the owner's record holds — null where there is none — and is checked
 *  here, so a record that cannot be read is said to be refused rather than read as nothing measured. */
export const comparisonLines = (baseline: unknown, measured: Readonly<Record<SampleKey, Sample>>, period: string): readonly string[] => {
  const read = baseline === null ? null : baselineWire.safeParse(baseline);
  const head =
    read === null ? "baseline: unavailable — the owner's dated baseline is not recorded" : read.success ? `baseline: the owner's of ${read.data.date}, sampled over ${read.data.period}` : `baseline: refused — ${z.prettifyError(read.error).replaceAll('\n', ' ')}`;
  const then = read?.success === true ? read.data.samples : null;
  return [
    head,
    ...SAMPLE_KEYS.map((k) => {
      const spec = SPECS[k];
      const base: Sample = then === null ? { unavailable: 'no baseline' } : (then[k] ?? { unavailable: 'not in the baseline' });
      return `${spec.label} (${spec.unit} per ${spec.per}) · ${period}: ${sampleSaid(spec, measured[k])} · baseline: ${sampleSaid(spec, base)}${changeSaid(spec, measured[k], base)}`;
    }),
  ];
};
