// The public price lists as they answered on 2026-10-04 (cut to the fields read): what each says a model costs and can
// do, what is left out, which list answers, and the kept file.
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { fetchPrices, fromLitellm, fromModelsDev, keepPrices, loadPrices, NO_PRICES, priceOf, setPrices, SOURCES, type Prices } from './prices.js';

/** models.dev `api.json`, two vendors of its 226, four models of theirs, and two it does not price. */
const MODELS_DEV = {
  anthropic: { id: 'anthropic', models: {
    'claude-opus-5-5': { cost: { input: 4, output: 20, cache_read: 0.2, cache_write: 5 }, limit: { context: 1_000_000, output: 128_000 }, reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'] }], experimental: { modes: { fast: { cost: { input: 8, output: 40, cache_read: 0.4, cache_write: 10 } } } } },
    'claude-haiku-4-5': { cost: { input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 }, limit: { context: 200_000, output: 64_000 }, reasoning: true, reasoning_options: [{ type: 'budget_tokens', min: 1024 }] },
  } },
  openai: { models: {
    'gpt-6.1-sol': { cost: { input: 2, output: 10, cache_read: 0.1, cache_write: 2.5, context_over_200k: { input: 4, output: 15 } }, limit: { context: 1_050_000, input: 922_000, output: 128_000 }, reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'] }] },
    'gpt-5-nano': { cost: { input: 0.05, output: 0.4, cache_read: 0.005 }, limit: { context: 400_000, input: 272_000, output: 128_000 }, reasoning: true, reasoning_options: [{ type: 'effort', values: ['minimal', 'low', 'medium', 'high'] }] },
    'gpt-image-1': { cost: null },
  } },
  'some-reseller': { models: { 'claude-opus-5-5': { cost: { input: 9, output: 99 } } } },
};

/** LiteLLM's file: its spec row, a vendor's own ids, a reseller's copy, and an embedding model. */
const LITELLM = {
  sample_spec: { litellm_provider: 'one of https://docs.litellm.ai/docs/providers', mode: 'one of: chat, embedding', input_cost_per_token: 0, output_cost_per_token: 0 },
  'claude-opus-5-5': { litellm_provider: 'anthropic', mode: 'chat', input_cost_per_token: 0.000004, output_cost_per_token: 0.00002, cache_read_input_token_cost: 2e-7, max_input_tokens: 1_000_000, max_output_tokens: 128_000 },
  'gpt-6.1-sol': { litellm_provider: 'openai', mode: 'chat', input_cost_per_token: 0.000002, output_cost_per_token: 0.00001, cache_read_input_token_cost: null, max_input_tokens: 922_000, max_output_tokens: 128_000 },
  'bedrock/claude-opus-5-5': { litellm_provider: 'bedrock', mode: 'chat', input_cost_per_token: 0.000005, output_cost_per_token: 0.000025 },
  'text-embedding-3-large': { litellm_provider: 'openai', mode: 'embedding', input_cost_per_token: 1.3e-7, output_cost_per_token: 0, cache_read_input_token_cost: null, max_input_tokens: 8191, max_output_tokens: null },
};

afterEach(() => { setPrices(NO_PRICES); });

describe('models.dev', () => {
  it('prices each vendor’s own models, with their limits, fastest effort and fast mode', () => {
    const p = fromModelsDev(MODELS_DEV);
    expect(Object.keys(p).sort()).toEqual(['claude-haiku-4-5', 'claude-opus-5-5', 'gpt-5-nano', 'gpt-6.1-sol']);
    expect(p['claude-opus-5-5']).toEqual({ provider: 'anthropic', usdPerMTok: { input: 4, cachedInput: 0.2, output: 20, cacheWrite: 5 }, maxOutput: 128_000, context: 1_000_000, fastestEffort: 'low', fast: { input: 8, output: 40 } });
    expect(p['gpt-6.1-sol']?.usdPerMTok).toEqual({ input: 2, cachedInput: 0.1, output: 10, cacheWrite: 2.5 });
    // A model the list prices no write for has none of its own: before GPT-5.6, OpenAI charged nothing on top (row 79).
    expect(p['gpt-5-nano']?.usdPerMTok).toEqual({ input: 0.05, cachedInput: 0.005, output: 0.4 });
  });

  it('the fastest effort is the first of the model’s own levels — the very ones the dated table and the server keep', () => {
    // gpt-5-nano starts at `minimal` (the dated table), gpt-6.1-sol at `low` (the server refused `none`, 2026-10-04),
    // and a model with no effort levels takes none — the table's null for its Haiku.
    const p = fromModelsDev(MODELS_DEV);
    expect(p['gpt-5-nano']?.fastestEffort).toBe('minimal');
    expect(p['gpt-6.1-sol']?.fastestEffort).toBe('low');
    expect(p['claude-haiku-4-5']?.fastestEffort).toBeNull();
  });

  it('a list that is not one prices nothing', () => {
    expect(fromModelsDev(null)).toEqual({});
    expect(fromModelsDev({ anthropic: { models: 'x' } })).toEqual({});
  });
});

describe('LiteLLM', () => {
  it('prices a vendor’s own chat ids per million, never a reseller’s or an embedding model, and says no effort', () => {
    const p = fromLitellm(LITELLM);
    expect(Object.keys(p).sort()).toEqual(['claude-opus-5-5', 'gpt-6.1-sol']);
    expect(p['claude-opus-5-5']).toEqual({ provider: 'anthropic', usdPerMTok: { input: 4, cachedInput: 0.2, output: 20 }, maxOutput: 128_000, context: 1_000_000 });
    // No cache price is no discount, never free.
    expect(p['gpt-6.1-sol']?.usdPerMTok).toEqual({ input: 2, cachedInput: 2, output: 10 });
  });
});

describe('the fetch', () => {
  it('the first list that prices anything answers, dated now', async () => {
    const asked: string[] = [];
    const got = await fetchPrices((url) => { asked.push(url); return Promise.resolve(MODELS_DEV); });
    expect(asked).toEqual([SOURCES[0]?.url]);
    expect(got.ok && got.value.from).toBe('models.dev');
    expect(got.ok && Date.parse(got.value.at)).not.toBeNaN();
  });

  it('a list that does not answer, or prices nothing, gives way to the next; none answering says why each did not', async () => {
    const backup = await fetchPrices((url) => (url === SOURCES[0]?.url ? Promise.reject(new Error('offline')) : Promise.resolve(LITELLM)));
    expect(backup.ok && backup.value.from).toBe('LiteLLM');
    const none = await fetchPrices((url) => (url === SOURCES[0]?.url ? Promise.resolve({}) : Promise.reject(new Error('offline'))));
    expect(none).toEqual({ ok: false, error: 'models.dev: priced nothing; LiteLLM: offline' });
  });

  it('what landed is read by bare name', () => {
    setPrices({ at: 'today', from: 'models.dev', models: fromModelsDev(MODELS_DEV) });
    expect(priceOf('gpt-5-nano')?.usdPerMTok.output).toBe(0.4);
    expect(priceOf('gpt-7')).toBeNull();
  });
});

describe('the kept file', () => {
  it('what was kept is what is loaded; a row this build cannot read is left out, a broken file is no list', async () => {
    const dir = await tempDir();
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, 'prices.json');
    const kept: Prices = { at: '2026-10-04T05:00:00.000Z', from: 'models.dev', models: fromModelsDev(MODELS_DEV) };
    await keepPrices(file, kept);
    expect(await loadPrices(file)).toEqual(kept);
    await writeFile(file, JSON.stringify({ ...kept, models: { ...kept.models, odd: { provider: 'elsewhere' } } }));
    expect(Object.keys((await loadPrices(file)).models)).not.toContain('odd');
    await writeFile(file, '{not json');
    expect(await loadPrices(file)).toEqual(NO_PRICES);
  });
});
