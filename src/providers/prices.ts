// What a model costs and how much it may write, for every model the dated table has not met (task row 63; the owner,
// 2026-10-04: "whatever providers we are using they keep on changing or updating their models"). No vendor serves its
// prices to a program, so they come from the public lists that keep them: models.dev first, LiteLLM's file when that
// does not answer. Both carried all five rows of the dated table at its very numbers on 2026-10-04 — and the newest
// models the logins list, which the table had not met and the picker called "price unknown". The dated table still
// wins wherever it has a row (`models.ts capabilityOf`); this fills the rest. Fetched once a day behind the daemon's
// boot (`harness/pricing.ts`) and kept beside the model catalog, read synchronously like it: a price is asked inside
// a spawn and a candidate list, which cannot await. Never a fetch in a test or an eval.

import { z } from 'zod';
import { readChecked } from '../core/json-file.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { Effort } from './types.js';
import { writeOwnerOnly } from '../core/paths.js';

/** Whose API serves a model — what decides how a usage is billed (`models.ts fullPriced`). */
export type Vendor = 'openai' | 'anthropic';

export type Price = {
  readonly provider: Vendor;
  /** USD per million tokens: sent, read from the cache, written — the base rate; a vendor's dearer rate past a long
   *  context (gpt-6.1-sol's past 272k, 2026-10-04) is not kept, as the dated table keeps none. */
  readonly usdPerMTok: { readonly input: number; readonly cachedInput: number; readonly output: number; readonly cacheWrite?: number };
  /** The most one request may write, thinking counted in; null where the list does not say. */
  readonly maxOutput: number | null;
  /** The context window the API serves it at; null where the list does not say. */
  readonly context: number | null;
  /** The fastest effort its API takes — the first of the model's own effort list — null where it takes none, and
   *  absent where the list does not say (LiteLLM's file names no levels). */
  readonly fastestEffort?: Effort | null;
  /** Fast mode's price where the list names one: USD per million sent and written. */
  readonly fast?: { readonly input: number; readonly output: number };
};

export type Prices = {
  /** The day the list was fetched, ISO; '' before any. */
  readonly at: string;
  /** Which list answered. */
  readonly from: string;
  /** By bare model name. */
  readonly models: Readonly<Record<string, Price>>;
};

export const NO_PRICES: Prices = { at: '', from: '', models: {} };

const VENDORS: readonly Vendor[] = ['anthropic', 'openai'];
const isVendor = (name: string): name is Vendor => VENDORS.some((v) => v === name);
const EFFORTS: readonly Effort[] = ['none', 'minimal', 'low', 'medium', 'high'];
const asEffort = (word: string | undefined): Effort | undefined => EFFORTS.find((e) => e === word);

const usd = z.number().nonnegative();
const count = z.number().int().positive();

const devModel = z.object({
  cost: z.object({ input: usd, output: usd, cache_read: usd.optional(), cache_write: usd.optional() }),
  limit: z.object({ context: count.optional(), output: count.optional() }).optional(),
  reasoning: z.boolean().optional(),
  reasoning_options: z.array(z.object({ type: z.string(), values: z.array(z.string()).optional() })).optional(),
  experimental: z.object({ modes: z.object({ fast: z.object({ cost: z.object({ input: usd, output: usd }) }).optional() }).optional() }).optional(),
});
const devVendor = z.object({ models: z.record(z.string(), z.unknown()) });
const byId = z.record(z.string(), z.unknown());

/** The fastest level of a model's effort list, as the list orders it; null where the model has no effort list at all
 *  — one that takes no effort (the dated table's null) — and absent where the list says nothing of reasoning, or names
 *  an effort list with no level this build knows first. */
const fastestOf = (m: z.infer<typeof devModel>): Effort | null | undefined => {
  const levels = m.reasoning_options?.find((o) => o.type === 'effort')?.values;
  if (levels !== undefined) return asEffort(levels[0]) ?? undefined;
  return m.reasoning === undefined && m.reasoning_options === undefined ? undefined : null;
};

/** What only some models say: their fastest effort, and fast mode's price. */
const saidOf = (m: z.infer<typeof devModel>): Pick<Price, 'fastestEffort' | 'fast'> => {
  const fastest = fastestOf(m);
  const fast = m.experimental?.modes?.fast?.cost;
  return { ...(fastest === undefined ? {} : { fastestEffort: fastest }), ...(fast === undefined ? {} : { fast: { input: fast.input, output: fast.output } }) };
};

const fromDev = (provider: Vendor, m: z.infer<typeof devModel>): Price => ({
  provider,
  usdPerMTok: { input: m.cost.input, cachedInput: m.cost.cache_read ?? m.cost.input, output: m.cost.output, ...(m.cost.cache_write === undefined ? {} : { cacheWrite: m.cost.cache_write }) },
  maxOutput: m.limit?.output ?? null,
  context: m.limit?.context ?? null,
  ...saidOf(m),
});

/** models.dev's `api.json`: providers by id, each with its models by id. A model without a price is left out. */
export const fromModelsDev = (json: unknown): Record<string, Price> => {
  const out: Record<string, Price> = {};
  const root = byId.safeParse(json);
  for (const provider of VENDORS) {
    const vendor = devVendor.safeParse(root.success ? root.data[provider] : undefined);
    if (!vendor.success) continue;
    for (const [id, raw] of Object.entries(vendor.data.models)) {
      const m = devModel.safeParse(raw);
      if (m.success) out[id] = fromDev(provider, m.data);
    }
  }
  return out;
};

const PER_MILLION = 1_000_000;
/** Digits a per-token price keeps once scaled: all a price has, none of the float's tail (`0.19999999999999998`). */
const DIGITS = 12;
const perMillion = (perToken: number): number => Number((perToken * PER_MILLION).toPrecision(DIGITS));

const litellmRow = z.object({
  litellm_provider: z.string(),
  mode: z.enum(['chat', 'responses']),
  input_cost_per_token: usd,
  output_cost_per_token: usd,
  cache_read_input_token_cost: usd.nullish(),
  cache_creation_input_token_cost: usd.nullish(),
  max_input_tokens: count.nullish(),
  max_output_tokens: count.nullish(),
});

/** LiteLLM's `model_prices_and_context_window.json`: models by id, priced per token. Only a vendor's own ids — the file
 *  also carries every reseller's (`bedrock/…`, `azure/…`), whose price is not the vendor's. */
const fromLitellmRow = (provider: Vendor, m: z.infer<typeof litellmRow>): Price => {
  const input = perMillion(m.input_cost_per_token);
  const cached = m.cache_read_input_token_cost;
  const written = m.cache_creation_input_token_cost;
  return { provider, usdPerMTok: { input, cachedInput: cached === null || cached === undefined ? input : perMillion(cached), output: perMillion(m.output_cost_per_token), ...(written === null || written === undefined ? {} : { cacheWrite: perMillion(written) }) }, maxOutput: m.max_output_tokens ?? null, context: m.max_input_tokens ?? null };
};

export const fromLitellm = (json: unknown): Record<string, Price> => {
  const rows = byId.safeParse(json);
  return Object.fromEntries(
    Object.entries(rows.success ? rows.data : {}).flatMap(([id, raw]) => {
      const m = litellmRow.safeParse(raw);
      return id.includes('/') || !m.success || !isVendor(m.data.litellm_provider) ? [] : [[id, fromLitellmRow(m.data.litellm_provider, m.data)] as const];
    }),
  );
};

/** Each list, in the order asked: the first that prices anything is the answer. */
export const SOURCES: readonly { readonly name: string; readonly url: string; readonly read: (json: unknown) => Record<string, Price> }[] = [
  { name: 'models.dev', url: 'https://models.dev/api.json', read: fromModelsDev },
  { name: 'LiteLLM', url: 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json', read: fromLitellm },
];

/** A slow list, not a stuck one: both answered in under 1.3 s on 2026-10-04. */
const FETCH_MS = 20_000;
/** models.dev was 5.3 MB that day, LiteLLM 3 MB: room to grow, and a ceiling on what a wrong answer can cost. */
const MAX_BYTES = 33_554_432;

const getJson = async (url: string): Promise<unknown> => {
  const r = await fetch(url, { signal: AbortSignal.timeout(FETCH_MS) });
  if (!r.ok) throw new Error(`${url} answered ${String(r.status)}`);
  // A size the server states is refused before the body is read; one it does not is measured once it is.
  if (Number(r.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error(`${url} would send ${r.headers.get('content-length') ?? ''} bytes`);
  const text = await r.text();
  if (text.length > MAX_BYTES) throw new Error(`${url} sent ${String(text.length)} bytes`);
  return JSON.parse(text);
};

/** The first list that answers with a price, dated now — or why none did, one reason per list. */
export const fetchPrices = async (get: (url: string) => Promise<unknown> = getJson): Promise<Result<Prices, string>> => {
  const why: string[] = [];
  for (const source of SOURCES) {
    const got = await tryCatch(() => get(source.url));
    const models = got.ok ? source.read(got.value) : {};
    if (Object.keys(models).length > 0) return ok({ at: new Date().toISOString(), from: source.name, models });
    why.push(`${source.name}: ${got.ok ? 'priced nothing' : got.error.message}`);
  }
  return err(why.join('; '));
};

let current: Prices = NO_PRICES;

/** The list every price is read from now on — what a fetch landing sets, and a test's seam. */
export const setPrices = (p: Prices): void => {
  current = p;
};

export const prices = (): Prices => current;

/** What the fetched list says of a model, by its bare name; null where it has not met it. */
export const priceOf = (bare: string): Price | null => current.models[bare] ?? null;

const priceFile = z.object({ at: z.string(), from: z.string(), models: z.record(z.string(), z.unknown()) });
const keptPrice = z.object({
  provider: z.enum(['anthropic', 'openai']),
  usdPerMTok: z.object({ input: usd, cachedInput: usd, output: usd, cacheWrite: usd.optional() }),
  maxOutput: count.nullable(),
  context: count.nullable(),
  fastestEffort: z.enum(['none', 'minimal', 'low', 'medium', 'high']).nullable().optional(),
  fast: z.object({ input: usd, output: usd }).optional(),
});

const fromKept = (p: z.infer<typeof keptPrice>): Price => {
  const { fastestEffort, fast, usdPerMTok, ...rest } = p;
  const { cacheWrite, ...priced } = usdPerMTok;
  return { ...rest, usdPerMTok: { ...priced, ...(cacheWrite === undefined ? {} : { cacheWrite }) }, ...(fastestEffort === undefined ? {} : { fastestEffort }), ...(fast === undefined ? {} : { fast }) };
};

/** The kept list under the daemon's home; anything unreadable is no list — never a failed boot — and a row this build
 *  cannot read is left out rather than guessed at. */
export const loadPrices = async (file: string): Promise<Prices> => {
  const data = await readChecked(file, priceFile);
  if (data === null) return NO_PRICES;
  const models: Record<string, Price> = {};
  for (const [id, row] of Object.entries(data.models)) {
    const p = keptPrice.safeParse(row);
    if (p.success) models[id] = fromKept(p.data);
  }
  return { at: data.at, from: data.from, models };
};

export const keepPrices = (file: string, p: Prices): Promise<void> => writeOwnerOnly(file, `${JSON.stringify(p)}\n`);
