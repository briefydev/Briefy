// The local path on the wire (task row 52): the real SDK against an Ollama stood in on loopback, answering in
// Ollama's own usage shape — `cached_tokens` inside `input_tokens`, and no `cache_write_tokens` at all (ollama 42e911b
// openai/responses.go:1199 and :1985; api/types.go `Summary` reads the uncached part as prompt_eval_count − cached) —
// and its `/api/ps` in its own: each loaded model as `name:tag`, with the window it runs at (api/types.go:857).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTHING_SIGNED_IN, ollamaLoaded, ollamaSaid, ollamaServing, ollamaWindow } from '../providers/auth.js';
import { servedWindows } from '../providers/server-window.js';
import { roleLogins } from '../providers/native-chat.js';
import { candidates } from '../providers/index.js';
import { openaiProvider } from '../providers/openai.js';
import { NO_PRICES, setPrices } from '../providers/prices.js';
import type { StreamEvent } from '../providers/types.js';
import type { WorkerEvent } from './adapter.js';
import { eventStream, legOf, rawSpawn, standIn, tempDir, type Heard, type Said } from './fixture.js';
import { adaptersFor } from './index.js';
import { rawAdapter } from './raw.js';

const MODEL = 'qwen2.5-coder:7b';
const REPORTED = { kind: 'report', summary: 'done', changes: [], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] };

/** One answer that calls `report`, with the usage block Ollama sends: 1,000 tokens in, 800 of them from its cache. */
const reportCall = eventStream([
  { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', id: 'fc_1', call_id: 'c1', name: 'report', arguments: JSON.stringify(REPORTED), status: 'completed' } },
  { type: 'response.completed', response: { id: 'resp_1', model: MODEL, output: [{ type: 'function_call', call_id: 'c1', name: 'report', arguments: '{}' }], usage: { input_tokens: 1000, output_tokens: 50, total_tokens: 1050, input_tokens_details: { cached_tokens: 800 }, output_tokens_details: { reasoning_tokens: 0 } } } },
]);

/** The local worker's one leg against the stand-in, and the usage event it said. */
const usageOfLeg = async (): Promise<Extract<WorkerEvent, { type: 'usage' }> | undefined> => {
  const stand = await standIn(() => reportCall);
  const events = await legOf(rawAdapter({ id: 'raw-ollama', model: MODEL, window: 200_000, quota: 'plan', open: () => openaiProvider('ollama', `${stand.url}/v1`) }).spawn(rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') })));
  stand.close();
  return events.find((e): e is Extract<WorkerEvent, { type: 'usage' }> => e.type === 'usage');
};

describe('a local worker counts its usage once, the way Ollama counts it', () => {
  it('reads the context Ollama measured: the cached part is already inside its input, never added to it again', async () => {
    // 1,000 in and 50 out: the next request carries 1,050 — not 1,800, which rotated at half the intended size.
    expect((await usageOfLeg())?.contextTokens).toBe(1050);
  });

  it('reads the cache write Ollama never sends as none, so no sum after it turns NaN', async () => {
    expect((await usageOfLeg())?.usage).toEqual({ input: 1000, output: 50, cacheRead: 800, cacheWrite: 0 });
  });
});

/** An Ollama with `loaded` running at `window`, as its `/api/ps` says it (null: it answers that door with an error),
 *  answering every turn with `report`. */
const ollamaAt =
  (window: number | null, loaded = MODEL) =>
  (h: Heard): Said => {
    if (h.url !== '/api/ps') return reportCall;
    return window === null ? { status: 500, type: 'text/plain', body: 'busy' } : { status: 200, type: 'application/json', body: JSON.stringify({ models: [{ name: loaded, model: loaded, size: 1, digest: 'd', context_length: window }] }) };
  };

/** The usage event of the local worker's one leg against an Ollama whose `/api/ps` says `window` (`ollamaAt`). */
const usageAt = async (window: number | null): Promise<WorkerEvent | undefined> => {
  const stand = await standIn(ollamaAt(window));
  vi.stubEnv('OLLAMA_HOST', stand.url);
  const [local] = adaptersFor({ ...NOTHING_SIGNED_IN, ollama: true, ollamaModels: [MODEL] });
  const cwd = await tempDir();
  const events = local === undefined ? [] : await legOf(local.spawn(rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') })));
  stand.close();
  return events.find((e) => e.type === 'usage');
};

afterEach(() => {
  vi.unstubAllEnvs();
  setPrices(NO_PRICES);
});

describe('a local worker reads the window Ollama runs its model at', () => {
  it('rotates on the window `/api/ps` says — 32k here — never on a guessed 200k Ollama would truncate under', async () => {
    expect(await usageAt(32_768)).toMatchObject({ window: 32_768 });
  });

  it('assumes, until Ollama says, the least it gives a machine: 4,096 under 24 GiB of GPU memory', () => {
    expect(adaptersFor({ ...NOTHING_SIGNED_IN, ollama: true, ollamaModels: [MODEL] })[0]?.capability.window).toBe(4096);
  });

  it('keeps that least where Ollama names no window, never the price list’s window for a model of the same name', async () => {
    setPrices({ at: 'today', from: 'models.dev', models: { [MODEL]: { provider: 'openai', usdPerMTok: { input: 1, cachedInput: 0.1, output: 2 }, maxOutput: 8192, context: 128_000, fastestEffort: null } } });
    expect(await usageAt(null)).toMatchObject({ window: 4096 });
  });

  it('names a model with no tag as Ollama lists it, and keeps the last window it said through one answer it did not', async () => {
    let window: number | null = 8192;
    const stand = await standIn((h) => ollamaAt(window, 'llama3:latest')(h));
    vi.stubEnv('OLLAMA_HOST', stand.url);
    expect(await ollamaWindow('llama3')).toBe(8192);
    window = null;
    expect(await ollamaWindow('llama3')).toBe(8192);
    expect(await ollamaWindow('not-loaded')).toBeNull();
    // An answer's room is read from that same kept window, without asking again.
    expect([ollamaSaid('llama3'), ollamaSaid('not-loaded')]).toEqual([8192, null]);
    stand.close();
  });

  it('says whether Ollama holds a model in memory, and nothing where it cannot know', async () => {
    const ollama = await standIn((h) => ({ status: 200, type: 'application/json', body: JSON.stringify({ models: h.url === '/api/ps' ? [{ name: 'warm:latest' }] : [{ name: 'warm:latest' }, { name: 'cold:latest' }, { name: 'far:cloud', remote_host: 'https://ollama.com:443' }] }) }));
    vi.stubEnv('OLLAMA_HOST', ollama.url);
    expect(await Promise.all(['warm', 'cold', 'far:cloud', 'gone'].map((m) => ollamaLoaded(m)))).toEqual([true, false, null, null]);
    ollama.close();
    expect(await ollamaLoaded('warm')).toBeNull();
  });

  // Restarted with a bigger window, Ollama has not loaded the model again yet: the kept window is no longer its own.
  it('takes the window Ollama fixes for a model it has not loaded over the one it kept', async () => {
    let loaded = true;
    const stand = await standIn((h) => {
      if (h.url === '/api/show') return { status: 200, type: 'application/json', body: JSON.stringify({ serving_context_length: 32_768 }) };
      return { status: 200, type: 'application/json', body: JSON.stringify({ models: loaded ? [{ name: 'fresh:latest', model: 'fresh:latest', size: 1, digest: 'd', context_length: 4096 }] : [] }) };
    });
    vi.stubEnv('OLLAMA_HOST', stand.url);
    expect(await ollamaWindow('fresh')).toBe(4096);
    loaded = false;
    expect([await ollamaWindow('fresh'), ollamaSaid('fresh')]).toEqual([32_768, 32_768]);
    stand.close();
  });

  // A stock Ollama: the doctor said every route ✓, then the first message did not fit (api/types.go `ServingContextLength`).
  it('says the window Ollama will serve a model at before it loads it, and fails a window Briefy’s chat does not fit', async () => {
    const fixed: Readonly<Record<string, number>> = { 'big:latest': 32_768, 'small:latest': 4096 };
    const stand = await standIn((h) => (h.url === '/api/show' ? { status: 200, type: 'application/json', body: JSON.stringify({ serving_context_length: fixed[String(h.body['model'])] }) } : { status: 500, type: 'text/plain', body: 'none loaded' }));
    vi.stubEnv('OLLAMA_HOST', stand.url);
    expect([await ollamaServing('big'), await ollamaServing('small'), await ollamaServing('stock')]).toEqual([32_768, 4096, null]);
    expect([...(await servedWindows([{ id: 'ollama:big', model: 'big' }, { id: 'anthropic-api:m', model: 'm' }])).entries()]).toEqual([['ollama:big', 32_768]]);
    const auth = { ...NOTHING_SIGNED_IN, ollama: true, ollamaModels: ['big', 'small', 'stock'] };
    const rows = await roleLogins(['big', 'small', 'stock'].map((m) => ({ role: 'front' as const, model: `ollama:${m}` })), auth, { held: false, signedIn: false });
    stand.close();
    expect(rows.map((r) => r.admits)).toEqual([true, true, true]);
    expect(rows.map((r) => [r.ready, r.line])).toEqual([
      [true, 'front: ollama:big — local model · 32,768-token window'],
      [false, 'front: ollama:small — local model · 4,096-token window, too small for Briefy’s chat — start Ollama with OLLAMA_CONTEXT_LENGTH=32768 (or more)'],
      [false, 'front: ollama:stock — local model · window unknown: Ollama picks it as it loads the model, 4,096 tokens with under 23 GiB of GPU memory — start Ollama with OLLAMA_CONTEXT_LENGTH=32768 (or more)'],
    ]);
  });

  it('shows the front on a local model the same window, on the bar', async () => {
    const stand = await standIn(ollamaAt(16_384));
    vi.stubEnv('OLLAMA_HOST', stand.url);
    const local = candidates({ ...NOTHING_SIGNED_IN, ollama: true, ollamaModels: [MODEL] }, { prefix: '', cwd: '/tmp', tools: [], dispatch: () => Promise.reject(new Error('none')) }).find((c) => c.id === `ollama:${MODEL}`);
    const said: StreamEvent[] = [];
    for await (const e of local?.open().stream({ model: MODEL, prefix: '', messages: [{ role: 'user', content: 'hi' }], tools: [], maxOutputTokens: 10, effort: 'none' }) ?? []) said.push(e);
    stand.close();
    expect(said.find((e) => e.type === 'done')).toMatchObject({ reading: { window: 16_384 } });
  });
});
