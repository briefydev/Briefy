// A server added with `/model add`, stood in on loopback answering each server's own door in that server's shape: vLLM's
// `/v1/models` model cards (vllm entrypoints/openai/models/serving.py), llama-server's `/props` (llama.cpp
// tools/server/README.md), LM Studio's `/api/v1/models` (lmstudio.ai/docs/developer/rest/list) and Ollama's `/api/ps`
// and `/api/show`.
import { afterEach, describe, expect, it } from 'vitest';
import { eventStream, standIn, type Heard, type Said } from '../workers/fixture.js';
import { NOTHING_SIGNED_IN, setEndpoints, type Endpoint } from './auth.js';
import { EMPTY_CATALOG, setCatalog } from './catalog.js';
import { candidates } from './index.js';
import { roleLogins } from './native-chat.js';
import { roundRoom } from './models.js';
import { NO_PRICES, setPrices } from './prices.js';
import { servedWindows } from './server-window.js';
import type { Provider, StreamEvent } from './types.js';

const MODEL = 'coder';
const json = (body: unknown): Said => ({ status: 200, type: 'application/json', body: JSON.stringify(body) });
const refused: Said = { status: 404, type: 'text/plain', body: 'not found' };

/** Each server answers its own door and refuses every other, as each does. */
const SERVERS: Readonly<Record<string, (h: Heard) => Said | null>> = {
  vllm: (h) => (h.url === '/v1/models' ? json({ object: 'list', data: [{ id: MODEL, object: 'model', owned_by: 'vllm', root: '/models/coder', max_model_len: 16_384 }] }) : null),
  llama: (h) => (h.url.startsWith('/props') ? json({ default_generation_settings: { id: 0, n_ctx: 65_536, params: {} }, total_slots: 1, model_path: 'coder.gguf' }) : null),
  lmstudio: (h) => (h.url === '/api/v1/models'
    ? json({ models: [{ type: 'llm', key: MODEL, display_name: 'Coder', loaded_instances: [{ id: MODEL, config: { context_length: 4096 } }], max_context_length: 262_144 }] })
    : null),
  ollama: (h) => (h.url === '/api/show' ? json({ serving_context_length: 40_960 }) : h.url === '/api/ps' ? json({ models: [] }) : null),
  bare: (h) => (h.url === '/v1/models' ? json({ object: 'list', data: [{ id: MODEL, object: 'model' }] }) : null),
};

/** Servers that load the model on its first chat request and only then say its window: LM Studio's JIT loading, and an
 *  Ollama whose window is fixed by neither the model nor `OLLAMA_CONTEXT_LENGTH` (`/api/show` then names none). */
const LOADED_ON_CHAT: Readonly<Record<string, (loaded: boolean, h: Heard) => Said | null>> = {
  lmstudio: (loaded, h) => (h.url === '/api/v1/models'
    ? json({ models: [{ type: 'llm', key: MODEL, display_name: 'Coder', loaded_instances: loaded ? [{ id: MODEL, config: { context_length: 4096 } }] : [], max_context_length: 262_144 }] })
    : null),
  ollama: (loaded, h) => (h.url === '/api/show' ? json({}) : h.url === '/api/ps' ? json({ models: loaded ? [{ name: `${MODEL}:latest`, context_length: 4096 }] : [] }) : null),
};

const answered = eventStream([
  { type: 'response.output_text.delta', item_id: 'm1', output_index: 0, content_index: 0, delta: 'hi' },
  { type: 'response.completed', response: { id: 'r1', model: MODEL, output: [], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
]);
const failed = eventStream([{ type: 'response.failed', response: { id: 'r1', model: MODEL, output: [], error: { code: 'server_error', message: 'too long' } } }]);

const stands: Awaited<ReturnType<typeof standIn>>[] = [];
const serve = async (name: string, chat: Said = answered): Promise<Endpoint> => {
  const own = SERVERS[name] ?? (() => null);
  const stand = await standIn((h) => (h.url === '/v1/responses' ? chat : own(h) ?? refused));
  stands.push(stand);
  return { name, url: `${stand.url}/v1`, key: 'none' };
};

afterEach(() => {
  for (const s of stands.splice(0)) s.close();
  setEndpoints([]);
  setCatalog(EMPTY_CATALOG);
  setPrices(NO_PRICES);
});

/** The server's row, opened the way the picker opens it. */
const opened = (e: Endpoint): Provider | undefined => {
  setEndpoints([e]);
  setCatalog({ at: '2026-12-22', families: { [`openai-compat:${e.name}`]: [MODEL] } });
  return candidates({ ...NOTHING_SIGNED_IN }, { prefix: '', cwd: '/tmp', tools: [], dispatch: () => Promise.reject(new Error('none')) }).find((c) => c.id === `openai-compat:${e.name}:${MODEL}`)?.open();
};
/** One chat turn on the server's row, asked `room` for its answer, and every event it said. */
const chatOn = async (e: Endpoint, prefix: string, room = 8): Promise<readonly StreamEvent[]> => {
  const said: StreamEvent[] = [];
  for await (const ev of opened(e)?.stream({ model: MODEL, prefix, messages: [{ role: 'user', content: 'hi' }], tools: [], toolChoice: 'auto', maxOutputTokens: room, effort: 'none' }) ?? []) said.push(ev);
  return said;
};

const rowOf = (e: Endpoint): { readonly id: string; readonly model: string } => ({ id: `openai-compat:${e.name}:${MODEL}`, model: MODEL });

describe('a model server of yours says the window it runs a model at', () => {
  it('reads it from whichever door the server answers, and says when the server names none', async () => {
    const endpoints = await Promise.all(Object.keys(SERVERS).map((name) => serve(name)));
    setEndpoints(endpoints);
    const windows = await servedWindows([...endpoints.map(rowOf), { id: 'anthropic-api:m', model: 'm' }]);
    expect(Object.fromEntries([...windows].map(([id, w]) => [id.split(':')[1], w]))).toEqual({ vllm: 16_384, llama: 65_536, lmstudio: 4096, ollama: 40_960, bare: null });
  });

  it('asks a server of many models each door once, and the doors it refused not again', async () => {
    const stand = await standIn((h) => SERVERS['bare']?.(h) ?? refused);
    stands.push(stand);
    const e = { name: 'many', url: `${stand.url}/v1`, key: 'none' };
    setEndpoints([e]);
    const windows = await servedWindows(['a', 'b', 'c'].map((model) => ({ id: `openai-compat:many:${model}`, model })));
    expect([...windows.values()]).toEqual([null, null, null]);
    expect(stand.heard.map((h) => h.url.replace(/\?.*$/u, '')).sort()).toEqual(['/api/ps', '/api/v1/models', '/props', '/v1/models']);
  });

  it('doctor names each window, the server’s own fix for one too small, and the fallback where it names none', async () => {
    const endpoints = await Promise.all(['vllm', 'llama', 'lmstudio', 'bare'].map((name) => serve(name)));
    const auth = { ...NOTHING_SIGNED_IN, endpoints };
    const rows = await roleLogins(endpoints.map((e) => ({ role: 'front', model: rowOf(e).id })), auth, { held: false, signedIn: false });
    expect(rows.map((r) => r.admits)).toEqual([true, true, true, true]);
    expect(rows.map((r) => [r.ready, r.line.replace(/^front: \S+ — configured endpoint · its own authentication · /u, '')])).toEqual([
      [false, '16,384-token window, too small for Briefy’s chat — start vLLM with --max-model-len 32,768 (or more)'],
      [true, '65,536-token window'],
      [false, '4,096-token window, too small for Briefy’s chat — load the model with lms load --context-length 32,768 (or more)'],
      [true, 'window unknown: the server names none, so Briefy uses the model’s window from the price list, or restarts the chat’s thread at 120,000 tokens where it lists none'],
    ]);
  });

  it('the chat on it reads that window after each answer, and keeps it through one answer the server did not give', async () => {
    let down = false;
    const stand = await standIn((h) => (h.url === '/v1/responses' ? answered : down ? { status: 503, type: 'text/plain', body: 'busy' } : SERVERS['lmstudio']?.(h) ?? refused));
    stands.push(stand);
    const done = async (): Promise<StreamEvent | undefined> => (await chatOn({ name: 'lmstudio', url: `${stand.url}/v1`, key: 'none' }, '')).find((e) => e.type === 'done');
    expect(await done()).toMatchObject({ reading: { window: 4096 } });
    down = true;
    const heard = stand.heard.length;
    expect(await done()).toMatchObject({ reading: { window: 4096 } });
    expect(stand.heard.slice(heard).map((h) => h.url)).toEqual(['/v1/responses', '/api/v1/models']);
  });

  it('a chat turn asks again only a door whose answer may change, and none the server lacks', async () => {
    const doorsHeard = async (name: string): Promise<readonly string[]> => {
      const stand = await standIn((h) => (h.url === '/v1/responses' ? answered : SERVERS[name]?.(h) ?? refused));
      stands.push(stand);
      for (let turn = 0; turn < 3; turn++) await chatOn({ name, url: `${stand.url}/v1`, key: 'none' }, '');
      return stand.heard.map((h) => h.url.replace(/\?.*$/u, '')).filter((u) => u !== '/v1/responses');
    };
    const once = ['/api/ps', '/api/v1/models', '/props', '/v1/models'];
    expect([...(await doorsHeard('vllm'))].sort()).toEqual(once);
    expect([...(await doorsHeard('bare'))].sort()).toEqual(once);
    expect([...(await doorsHeard('none'))].sort()).toEqual(once);
    expect([...(await doorsHeard('lmstudio'))].sort()).toEqual(['/api/ps', '/api/v1/models', '/api/v1/models', '/api/v1/models', '/props', '/v1/models']);
  });

  it('an Ollama that lacks one model still says the window of the others', async () => {
    const stand = await standIn((h) => {
      if (h.url === '/api/ps') return json({ models: [] });
      if (h.url !== '/api/show') return refused;
      return h.body['model'] === 'gone:latest' ? { status: 404, type: 'application/json', body: JSON.stringify({ error: "model 'gone:latest' not found" }) } : json({ serving_context_length: 8192 });
    });
    stands.push(stand);
    setEndpoints([{ name: 'lan', url: `${stand.url}/v1`, key: 'none' }]);
    const windows = await servedWindows(['gone', 'kept'].map((model) => ({ id: `openai-compat:lan:${model}`, model })));
    expect([...windows.values()]).toEqual([null, 8192]);
  });

  it('a llama-server router is not made to load a model to say its window, and says it once the chat has', async () => {
    let loaded = false;
    const stand = await standIn((h) => {
      if (h.url === '/v1/responses') {
        loaded = true;
        return answered;
      }
      if (!h.url.startsWith('/props?')) return refused;
      if (new URLSearchParams(h.url.slice('/props?'.length)).get('autoload') !== 'false') loaded = true;
      return loaded ? SERVERS['llama']?.(h) ?? refused : { status: 400, type: 'application/json', body: JSON.stringify({ error: { code: 400, message: 'model is not loaded', type: 'invalid_request_error' } }) };
    });
    stands.push(stand);
    const e = { name: 'router', url: `${stand.url}/v1`, key: 'none' };
    setEndpoints([e]);
    expect([[...(await servedWindows([rowOf(e)])).values()], loaded]).toEqual([[null], false]);
    expect((await chatOn(e, '')).find((ev) => ev.type === 'done')).toMatchObject({ reading: { window: 65_536 } });
  });

  it('a chat turn reads the window of a model the server loaded after the picker asked', async () => {
    const read = async (name: string): Promise<readonly unknown[]> => {
      let loaded = false;
      const stand = await standIn((h) => {
        if (h.url !== '/v1/responses') return LOADED_ON_CHAT[name]?.(loaded, h) ?? refused;
        loaded = true;
        return answered;
      });
      stands.push(stand);
      const e = { name, url: `${stand.url}/v1`, key: 'none' };
      setEndpoints([e]);
      const picker = [...(await servedWindows([rowOf(e)])).values()];
      const turn = (await chatOn(e, '')).find((ev) => ev.type === 'done');
      return [...picker, turn?.type === 'done' ? turn.reading?.window : 'no answer'];
    };
    expect(await read('lmstudio')).toEqual([null, 4096]);
    expect(await read('ollama')).toEqual([null, 4096]);
  });

  it('a chat turn asks again a door that failed when the picker asked', async () => {
    let failing = true;
    const stand = await standIn((h) => {
      if (h.url === '/v1/responses') return answered;
      if (h.url !== '/v1/models' || !failing) return SERVERS['vllm']?.(h) ?? refused;
      failing = false;
      return { status: 503, type: 'text/plain', body: 'loading model' };
    });
    stands.push(stand);
    const e = { name: 'vllm', url: `${stand.url}/v1`, key: 'none' };
    setEndpoints([e]);
    expect([...(await servedWindows([rowOf(e)])).values()]).toEqual([null]);
    expect((await chatOn(e, '')).find((ev) => ev.type === 'done')).toMatchObject({ reading: { window: 16_384 } });
  });

  it('the chat on a server that names no window goes by the price list’s window for the model', async () => {
    setPrices({ at: 'today', from: 'models.dev', models: { [MODEL]: { provider: 'openai', usdPerMTok: { input: 1, cachedInput: 0.1, output: 2 }, maxOutput: 8192, context: 128_000, fastestEffort: null } } });
    expect((await chatOn(await serve('bare'), '')).find((ev) => ev.type === 'done')).toMatchObject({ reading: { window: 128_000 } });
  });

  it('an answer there may write what its request leaves of the window the server said, once it said one', async () => {
    const e = await serve('vllm'), roomOf = (): number => roundRoom(MODEL, opened(e) ?? {});
    const before = roomOf();
    await chatOn(e, '', before);
    const after = roomOf();
    await chatOn(e, 'p'.repeat(4000), after);
    expect([before, after]).toEqual([4000, 16_384]);
    const caps = stands.at(-1)?.heard.flatMap((h) => (h.url === '/v1/responses' ? [Number(h.body['max_output_tokens'])] : [])) ?? [];
    expect(caps[0]).toBe(4000);
    expect(caps[1]).toBeGreaterThan(16_384 - 1100);
    expect(caps[1]).toBeLessThan(16_384 - 1000);
  });

  // The first answer was held to the small cap, as the window was only asked after one.
  it('the window is asked as the chat opens, so its first answer has that room too, and no request is sent for it', async () => {
    const e = await serve('vllm'), chat = opened(e);
    expect(roundRoom(MODEL, chat ?? {})).toBe(4000);
    chat?.warm?.();
    await expect.poll(() => roundRoom(MODEL, chat ?? {})).toBe(16_384);
    expect(stands.at(-1)?.heard.filter((h) => h.url === '/v1/responses')).toEqual([]);
  });

  // Its conversation would otherwise never be seen to fill, and never restart.
  it('an answer whose usage the server does not report is read at its estimated size, its usage still unknown', async () => {
    const uncounted = eventStream([
      { type: 'response.output_text.delta', item_id: 'm1', output_index: 0, content_index: 0, delta: 'w'.repeat(2000) },
      { type: 'response.completed', response: { id: 'r1', model: MODEL, output: [] } },
    ]);
    const end = (await chatOn(await serve('llama', uncounted), 'p'.repeat(4000))).find((ev) => ev.type === 'done');
    expect(end).toMatchObject({ usageKnown: false, reading: { window: 65_536, model: null } });
    expect(end?.type === 'done' && end.reading?.context).toBeGreaterThanOrEqual(1500);
    expect(end?.type === 'done' && end.reading?.context).toBeLessThan(1600);
  });

  it('a failure past that window names the server’s own fix', async () => {
    const said = await chatOn(await serve('vllm', failed), 'p'.repeat(80_000));
    expect(said.find((ev) => ev.type === 'error')).toMatchObject({ fault: { what: 'The chat does not fit in this model’s window', next: 'Start vLLM with --max-model-len 32,768 (or more), or choose a model with a bigger window with /use' } });
  });

  // vLLM fixes a model's window as it starts, so a turn does not ask its door again; a restart can still change it.
  it('a failure is judged by the window the server says now, though a turn does not ask that door again', async () => {
    let window = 65_536, chat = answered;
    const stand = await standIn((h) => (h.url === '/v1/responses' ? chat : h.url === '/v1/models' ? json({ object: 'list', data: [{ id: MODEL, object: 'model', max_model_len: window }] }) : refused));
    stands.push(stand);
    const e = { name: 'vllm', url: `${stand.url}/v1`, key: 'none' };
    expect((await chatOn(e, '')).find((ev) => ev.type === 'done')).toMatchObject({ reading: { window: 65_536 } });
    [window, chat] = [16_384, failed];
    const said = (await chatOn(e, 'p'.repeat(80_000))).find((ev) => ev.type === 'error');
    expect(said).toMatchObject({ fault: { what: 'The chat does not fit in this model’s window' } });
    expect(said?.type === 'error' && said.fault?.why).toMatch(/^coder runs with a 16,384-token window, and this chat needs about 20,0\d\d\.$/u);
  });
});
