// R23: vendor facts are dated options. Code reads this table; evals assert it; nobody hard-codes it.
import { summarize } from '../core/stats.js';
import { priceOf, type Vendor } from './prices.js';
import { searchUsd } from './search.js';
import type { Effort, Provider } from './types.js';
import { RAW } from '../core/budgets.js';
export type ModelCapability = {
  readonly provider: Vendor;
  /** Prefixes shorter than this silently never cache — the counter, not this number, is the proof. */
  readonly cacheMinTokens: number;
  /** `cacheWrite`: a token written to the cache, where it is priced apart (row 79) — GPT-5.6 on at 1.25× input. */
  readonly usdPerMTok: { readonly input: number; readonly cachedInput: number; readonly output: number; readonly cacheWrite?: number };
  /** Fastest effort the API accepts for this model; null = the API rejects an effort parameter. */
  readonly fastestEffort: Effort | null;
  /** The most output one request may ask for, its thinking or reasoning counted in, as the model's own page says it
   *  (each read 2026-10-03, task row 53); null where no page says it. A cap past it is a 400 on the Messages API:
   *  "`max_tokens` exceeds model's limit" (its error list). */
  readonly maxOutput: number | null;
  readonly verified: string;
  readonly source: string;
};

const OPENAI_PRICING = 'https://developers.openai.com/api/docs/pricing';
const OPENAI_CACHING = 'https://developers.openai.com/api/docs/guides/prompt-caching';
const OPENAI_MODEL = 'https://developers.openai.com/api/docs/models';
const ANTHROPIC_CACHING = 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching';
const ANTHROPIC_PRICING = 'https://platform.claude.com/docs/en/about-claude/pricing';
const ANTHROPIC_MODEL = 'https://platform.claude.com/docs/en/models';

export const MODELS = {
  'gpt-5.6-luna': {
    provider: 'openai',
    cacheMinTokens: 1024,
    usdPerMTok: { input: 0.2, cachedInput: 0.02, output: 1.2, cacheWrite: 0.25 },
    fastestEffort: 'none',
    maxOutput: 128_000,
    verified: '2026-10-07',
    source: `${OPENAI_PRICING} · ${OPENAI_CACHING} · ${OPENAI_MODEL}/gpt-5.6-luna`,
  },
  'gpt-5-nano': {
    provider: 'openai',
    cacheMinTokens: 1024,
    usdPerMTok: { input: 0.05, cachedInput: 0.005, output: 0.4 },
    fastestEffort: 'minimal',
    maxOutput: 128_000,
    verified: '2026-08-26',
    source: `${OPENAI_PRICING} · ${OPENAI_CACHING} · ${OPENAI_MODEL}/gpt-5-nano`,
  },
  'claude-haiku-4-5': {
    provider: 'anthropic',
    cacheMinTokens: 4096,
    usdPerMTok: { input: 1, cachedInput: 0.1, output: 5 },
    fastestEffort: null,
    maxOutput: 64_000,
    verified: '2026-08-26',
    source: `${ANTHROPIC_CACHING} · ${ANTHROPIC_MODEL}/haiku-4-5/overview`,
  },
  'claude-sonnet-5': {
    provider: 'anthropic',
    cacheMinTokens: 1024,
    usdPerMTok: { input: 2, cachedInput: 0.2, output: 10 },
    fastestEffort: 'low',
    maxOutput: 128_000,
    verified: '2026-08-26',
    source: `${ANTHROPIC_CACHING} · ${ANTHROPIC_MODEL}/sonnet-5/overview`,
  },
  // Released 2026-09-22. A cache hit is 0.05× input here, not the usual 0.1×. The API refuses `thinking: disabled`
  // on it (400), so `low` is the fastest a raw request may ask for; the plan CLI maps "thinking off" itself
  // (measured 2026-09-25: a one-word turn in 3.6 s off, 5.1 s at low). Its page says it plainly: thinking "Adaptive
  // (always on)" (read 2026-10-03), and thinking counts toward a request's cap (`anthropic.ts` `room`).
  'claude-opus-5-5': {
    provider: 'anthropic',
    cacheMinTokens: 512,
    usdPerMTok: { input: 4, cachedInput: 0.2, output: 20 },
    fastestEffort: 'low',
    maxOutput: 128_000,
    verified: '2026-09-25',
    source: `${ANTHROPIC_PRICING} · ${ANTHROPIC_CACHING} · ${ANTHROPIC_MODEL}/opus-5-5/overview`,
  },
} as const satisfies Record<string, ModelCapability>;

export type ModelId = keyof typeof MODELS;

export const isModelId = (id: string): id is ModelId => Object.hasOwn(MODELS, id);

/** A vendor dates the id it serves (`…-5` answers as `…-5-20260501`) and one suffixes the window it opens with
 *  (`…-5[1m]`): one model under any of those names. Only a date or a window is dropped — `x-5` and `x-5-1` are
 *  two models (R20 review). Here rather than in the workers boundary because this is the name the price table
 *  knows a model by — the task budget weighs a cache read by it — and the discovered catalog (`catalog.ts`)
 *  folds onto the dated lists by it. A window is read from the first `[` since the last `]` (row 41): every later one
 *  reads to the same `]`, and tried from each of 20k they cost the square of them. */
const DATED = /-\d{4}(?:\d{4}|-\d{2}-\d{2})$/u;
const WINDOWED = /\[(?<=(?:^|\])[^\][]*\[)[^\]]+\]$/u;
export const bareModel = (id: string): string => id.replace(WINDOWED, '').replace(DATED, '');

/** The window of the model an API served: the API names none, the price list does. */
export const windowIn = (model: string | null): number | null => (model === null ? null : (priceOf(bareModel(model))?.context ?? null));

/** `claude-sonnet-5` → `sonnet-5`: the family is the mark's job, not the name's. */
export const shortOf = (model: string): string => model.replace(/^claude-/u, '');

/** What a row of the model list is named by, on either side of the wire. */
type Shown = { readonly id: string; readonly model: string; readonly short: string; readonly named?: true };

/** What a line or a card calls a row: its model — or, for an installed CLI on its own default, whose model is the word
 *  `default`, the CLI by its row's first words (`<CLI> · installed CLI`). A lapsed login's card read "default's login
 *  has expired", and a first pick "default answers you now" (2026-11-28). */
export const calledOf = (c: Pick<Shown, 'model' | 'short' | 'named'>): string => (c.model === 'default' ? (c.short.split(' · ')[0] ?? c.short) : c.named === true ? c.short : c.model);

/** The rows a typed word names: the one whose id it is, else every row shown by exactly that name — in the picker
 *  (`short`) or in an answer (`calledOf`). More than one is for the person to choose between: they are paid for apart. */
export const rowsCalled = <T extends Shown>(rows: readonly T[], word: string): readonly T[] => {
  const exact = rows.find((c) => c.id === word);
  if (exact !== undefined) return [exact];
  return word === '' ? [] : rows.filter((c) => c.short === word || calledOf(c) === word || (c.named === true && c.model === word));
};

/** Whether a row is the chat on the Codex you installed: its own, `codex-native-thread:cli`, or one of its models', whose
 *  name follows that. */
export const ownCodexChat = (candidate: string): boolean => `${candidate}:`.startsWith('codex-native-thread:cli:');

/** A candidate's or a worker's identity (`<path>:<model>`) by its model's short name — what a card names a reviewer by,
 *  never the id it was picked by (task row 107). */
export const shortOfIdentity = (id: string): string => shortOf(id.includes(':') ? id.slice(id.indexOf(':') + 1) : id);

/** A version's major part counts a hundred minors: `5-5` is 505, `5` is 500. */
const MINORS = 100;
/** The version in a name, wherever it stands, and what stands either side of it. */
const VERSIONED = /^(.*?)-(\d+)(?:[.-](\d+))?(?=-|$)(.*)$/u;

/** **A model's line and its version, read off its name** (task row 63; the room form's reading before it): the version
 *  is taken out wherever it stands, so `claude-opus-5-5` is the line `claude-opus` at 505 and `gpt-6.1-sol` the line
 *  `gpt-sol` at 601 — one vendor names its line before the version and the other after, and both lines stay apart.
 *  A name with no version is a line of its own at -1. Dated and windowed names read as the model they name. */
export const lineOf = (model: string): { readonly line: string; readonly version: number } => {
  const bare = bareModel(model);
  const m = VERSIONED.exec(bare);
  return m === null ? { line: bare, version: -1 } : { line: `${m[1] ?? ''}${m[4] ?? ''}`, version: Number(m[2]) * MINORS + Number(m[3] ?? 0) };
};

export const modelIds = (provider: ModelCapability['provider']): ModelId[] =>
  Object.keys(MODELS)
    .filter(isModelId)
    .filter((id) => MODELS[id].provider === provider);

/** What a price, a cap and an API's fastest effort are read from: the dated row, or the fetched list's. */
export type Known = Pick<ModelCapability, 'provider' | 'usdPerMTok' | 'maxOutput'> & {
  /** Null off the dated table: no list says where a model's cache begins, and a guess is a silent miss (R23). */
  readonly cacheMinTokens: number | null;
  /** As the table's; absent where the list does not say. */
  readonly fastestEffort?: Effort | null;
};

/** **The dated table's row, else what the fetched price list says** (task row 63): the table wins where it has a row —
 *  its numbers were read and dated by hand — and the list (`prices.ts`) speaks for every model the table has not met,
 *  which before it was "price unknown" on every model a vendor shipped since. Null where neither has met it. Read by the
 *  bare name: a served id carries a date or a window the table and the list do not. */
export const capabilityOf = (model: string): Known | null => {
  const bare = bareModel(model);
  if (isModelId(bare)) return MODELS[bare];
  const fetched = priceOf(bare);
  return fetched === null ? null : { ...fetched, cacheMinTokens: null };
};

export const PER_MILLION = 1_000_000;

/** USD per million output tokens — the one number that orders two priced models by cost without naming either of
 *  them (M17 E6, and R18 forbids naming them in a tracked file anyway). Null for a model nothing prices: unknown is
 *  not cheap, and the ladder puts it last rather than first. */
export const outputPrice = (model: string): number | null => capabilityOf(model)?.usdPerMTok.output ?? null;

const ratioOf = (m: Pick<Known, 'usdPerMTok'>): number => m.usdPerMTok.cachedInput / m.usdPerMTok.input;

/** The table's own middle discount, for a model it does not price. Read off the rows, never typed: a table that
 *  priced nothing would weigh a read at NaN and fail `harness/budget.test.ts`, not quietly at 1. */
const TYPICAL_CACHED_RATIO: number = summarize(Object.values(MODELS).map(ratioOf)).p50;

/** What a token read from the cache costs against one sent uncached, on this model — the weight the task budget
 *  puts on a cache read (`harness/spend.ts` `spentOf`; a tenth across this table on 2026-09-16, R23). A worker
 *  re-reads its whole context on every tool turn, so counted at full weight a healthy 50k-context worker "spent"
 *  3.5M tokens in seventy turns and was killed at the task budget for money it never paid (row 19). The served id
 *  may carry a date the table does not; an id the table has never priced — or none — gets the table's typical
 *  discount, which is the honest reading of "some vendor's cache", and never 1 by accident. */
export const cachedInputRatio = (model: string | null): number => {
  const known = model === null ? null : capabilityOf(model);
  return known === null ? TYPICAL_CACHED_RATIO : ratioOf(known);
};

/** The vendor's cap for agentic work: "Set it to 64,000 for agentic work ... up to the model's maximum output ... stream
 *  responses that large" (its cost guide, read 2026-10-03). Every path here streams. */
const AGENTIC_OUTPUT = 64_000;

/** The most one answer of a model may write, as its vendor's own list says it (`catalog.ts`), by bare name: for a model no
 *  price list describes yet. */
let outputsSaid: Readonly<Record<string, number>> = {};
export const setOutputsSaid = (outputs: Readonly<Record<string, number>>): void => { outputsSaid = outputs; };

/** **The room one request is given** (task row 53): the vendor's agentic cap, never past the model's own max — and
 *  null for a model neither the table nor its vendor's list names a max for, since an older model refuses a cap past its own and nobody here can
 *  say where that is. The model never sees the cap and is billed only for what it writes, and the cap costs no rate
 *  limit: "The `max_tokens` parameter does not factor into OTPM rate limit calculations" (rate limits, read the same
 *  day). The served id may carry a date or a window the table does not. */
export const outputRoom = (model: string): number | null => {
  const max = capabilityOf(model)?.maxOutput ?? outputsSaid[bareModel(model)] ?? null;
  return max === null ? null : Math.min(AGENTIC_OUTPUT, max);
};

/** **The room one round asks**: the table's (`outputRoom`), else the window the model's server says it runs it at, of
 *  which its path sends what the request leaves (`openai.ts roomIn`), else Briefy's own small cap. An answer that stops at
 *  its cap is said, and the model asked to go on (`workers/raw.ts`, `harness/turn.ts`). */
export const roundRoom = (model: string, path: Pick<Provider, 'windowSaid'>): number => outputRoom(model) ?? path.windowSaid?.(model) ?? RAW.maxOutputTokens;
/** **An answer that stopped at its round's cap**: what the model is told, once, so it goes on, and what the person is told. */
export const CAPPED = {
  told: 'Your answer stopped at the output cap of one reply; what it was still writing, a call included, was not sent. Go on from where it stopped, and write a long file in parts.',
  said: (cap: number): string => `the answer stopped at its ${cap.toLocaleString('en-US')}-token output cap; what it was still writing was not sent`,
} as const;

/** **A request that reasons keeps room to reason** (row 53): its cap, or the room the table gives its model where that is
 *  more. Both vendors count reasoning toward the cap — a judge's 8 tokens could end inside it — and a cap is a backstop
 *  the model never sees: the answer stays as short as its prompt asks. A model the table names no maximum for keeps the
 *  cap it asked. */
export const roomToReason = (model: string, asked: number): number => Math.max(asked, outputRoom(model) ?? asked);

/** A five-minute cache write against a token sent uncached, on the Messages API: the only lifetime Briefy asks for
 *  (prompt caching, verified 2026-10-03: $5 a million on Opus 5.5 against $4 sent). */
const CACHE_WRITE_RATIO = 1.25;

/** What a usage bills at the full input price, **by its vendor's own count** (task row 52): the Responses API's
 *  `input` already holds both cache halves, the Messages API's holds neither. Read the first way, a Messages call cost
 *  less than nothing as soon as its cache read outgrew the uncached rest (-$3.80 for a million read). */
const fullPriced = (m: Known, u: { readonly input: number; readonly cacheRead: number; readonly cacheWrite?: number }): number => (m.provider === 'openai' ? u.input - u.cacheRead - (u.cacheWrite ?? 0) : u.input);

/** A written token's price: the list's own where it names one — GPT-5.6 on, 1.25× input (OpenAI's prompt caching guide,
 *  row 79) — else the vendor's rule: a Messages API write at 1.25× input, a Responses API write before GPT-5.6 at input. */
const writePrice = (m: Known): number => m.usdPerMTok.cacheWrite ?? (m.provider === 'openai' ? m.usdPerMTok.input : m.usdPerMTok.input * CACHE_WRITE_RATIO);

/** A search has its price whatever the model: what a call on one nobody prices is known to have cost, or null. */
export const searchesOnly = (u: { readonly searches?: number }): number | null => ((u.searches ?? 0) === 0 ? null : searchUsd(u.searches));

/** USD for one call on a model the table or the fetched list prices, and **null** for one neither does (D18): a model
 *  served from an endpoint of the developer's own has a price nobody here knows — and it used to come back as 0, which
 *  read as free. A plan path costs 0 and never reaches here. */
export const costUsd = (model: string, u: { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite?: number; readonly searches?: number }): number | null => {
  const m = capabilityOf(model);
  if (m === null) return searchesOnly(u);
  return searchUsd(u.searches) + (fullPriced(m, u) * m.usdPerMTok.input + u.cacheRead * m.usdPerMTok.cachedInput + (u.cacheWrite ?? 0) * writePrice(m) + u.output * m.usdPerMTok.output) / PER_MILLION;
};

type ListedUse = Parameters<typeof costUsd>[1] & { readonly model: string; readonly whole: number };
/** What work that billed nothing would cost at its models' API prices: null where one has none, or left its cache unsaid;
 *  nothing said where nothing was read. */
export const listedAt = (use: readonly ListedUse[] | undefined): { readonly listUsd?: number | null } => {
  if (use === undefined) return {};
  const prices = use.map((u) => (u.whole === 0 ? null : costUsd(u.model, u)));
  return { listUsd: prices.reduce<number | null>((sum, usd) => (sum === null || usd === null ? null : sum + usd), 0) };
};
