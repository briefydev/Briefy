// The sealed codex config read off the CLI's own words: every feature on goes off but the wire's, and every MCP
// server the person names is turned off by name — or nothing is opened.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { codexBinary } from './cli-bins.js';
import { warmServer, type AppServer } from './codex-app.js';
import { catalogAlone } from './codex-alone.js';
import { codexDynamicSettings } from './codex-dynamic.js';
import { codeModeOff, featuresOff, frontFeaturesOff, onOwner, sealedConfig, serversOff } from './codex-sealed.js';
import { nativePolicy } from './native-policy.js';
import type { ManagedTool } from './types.js';
import { onHost } from '../workers/jail-fixture.js';

describe('a sealed codex thread turns off what the CLI has on', () => {
  it('turns off every feature listed on, keeps the wire’s two, and leaves the removed and the off alone', () => {
    const listing = ['apps  stable  true', 'shell_tool  stable  true', 'a_new_tool  under development  true', 'fast_mode  stable  true', 'enable_request_compression  stable  true', 'js_repl  removed  true', 'memories  stable  false', ''].join('\n');
    expect(featuresOff(listing)).toEqual({ apps: false, shell_tool: false, a_new_tool: false });
    expect(featuresOff(listing, { named: 'all' })).toEqual({ apps: false, shell_tool: false, a_new_tool: false, memories: false });
  });

  it('names each configured MCP server off, sub-tables once, quoted names bare', () => {
    const toml = '[projects."/x"]\ntrust_level = "trusted"\n[mcp_servers.fake]\ncommand = "echo"\n[mcp_servers.fake.env]\nA = "1"\n[mcp_servers."web-2"]\nurl = "http://x"\n';
    expect(serversOff(toml)).toEqual({ fake: { enabled: false }, 'web-2': { enabled: false } });
    expect(serversOff('')).toEqual({});
  });

  it('opens nothing when a server cannot be named on `-c`', () => {
    expect(serversOff('[mcp_servers."my.srv"]\nurl = "http://x"\n')).toBeNull();
    expect(serversOff('mcp_servers = { a = { command = "x" } }\n')).toBeNull();
  });

  // Found as a worker finds it (`codexBinary`): a bare `codex` under `npm test` is `node_modules/.bin`'s launcher
  // script, which fails wherever the install lost its native binary.
  it('reads the features off the codex binary itself, never the SDK’s launcher script', async () => {
    // An empty home: `debug models` lists the bundled catalog with no login, so no test asks anything of a plan.
    const home = mkdtempSync(join(tmpdir(), 'codex-home-'));
    vi.stubEnv('CODEX_HOME', home);
    onTestFinished(() => {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    });
    const bin = codexBinary();
    const c = await sealedConfig(bin.ok ? bin.value : 'codex');
    expect(c.ok ? (c.value.config['features'] as Record<string, boolean>)['shell_tool'] : c.error).toBe(false);
    // S147: its own catalog, with no model left in code mode — the CLI's own 0.160.0 put each gpt-6 and gpt-5.6 there.
    const read = c.ok ? catalogAt(c.value.server) : null;
    expect(read?.models.length).toBeGreaterThan(0);
    expect(read?.models.filter((m) => m['tool_mode'] !== null || m['multi_agent_version'] !== null)).toEqual([]);
  });
});

type Model = Readonly<Record<string, unknown>>;
const catalogAt = (server: Readonly<Record<string, unknown>>): { readonly models: readonly Model[] } => JSON.parse(readFileSync(String(server['model_catalog_json']), 'utf8')) as { readonly models: readonly Model[] };

/** `codex debug models` on 0.160.0, cut to the fields that hand out tools: gpt-5.6-sol in code mode, gpt-5.5 not. */
const CATALOG = {
  models: [
    { slug: 'gpt-5.6-sol', tool_mode: 'code_mode_only', multi_agent_version: 'v2', apply_patch_tool_type: 'freeform', web_search_tool_type: 'text_and_image', experimental_supported_tools: ['send_user_message_async', 'clock'], shell_type: 'shell_command' },
    { slug: 'gpt-5.5', tool_mode: null, multi_agent_version: null, apply_patch_tool_type: 'freeform', web_search_tool_type: 'text_and_image', experimental_supported_tools: [], shell_type: 'shell_command' },
  ],
};
const KEPT = { apply_patch_tool_type: 'freeform', web_search_tool_type: 'text_and_image', experimental_supported_tools: ['send_user_message_async', 'clock'], shell_type: 'shell_command' };

// S147: a sealed aside was still handed `exec`, `wait` and `collaboration.*` — the catalog gives them, not a feature.
describe('a sealed thread’s catalog takes back the code mode nobody asked for', () => {
  it('nulls each model’s code-mode fields and keeps every tool the catalog names outright', () => {
    const off = codeModeOff(CATALOG);
    expect(off?.models[0]).toEqual({ slug: 'gpt-5.6-sol', tool_mode: null, multi_agent_version: null, ...KEPT });
    expect(off?.models[1]).toEqual(CATALOG.models[1]);
  });

  it('keeps the code mode that was asked for, and the rest as it was', () => {
    expect(codeModeOff(CATALOG, new Set(['multi_agent_version']))?.models[0]).toEqual({ slug: 'gpt-5.6-sol', tool_mode: null, multi_agent_version: 'v2', ...KEPT });
  });

  it('is the same applied again, asked or not', () => {
    const once = codeModeOff(CATALOG);
    expect(codeModeOff(once)).toEqual(once);
    const asked = codeModeOff(CATALOG, new Set(['tool_mode']));
    expect(codeModeOff(asked, new Set(['tool_mode']))).toEqual(asked);
  });

  it('is no catalog where the CLI printed none', () => {
    expect(codeModeOff(null)).toBeNull();
    expect(codeModeOff({ nothing: true })).toBeNull();
  });

  it('on the sealed thread’s own process, takes back the tools it names outright too', () => {
    const alone = { tool_mode: null, multi_agent_version: null, apply_patch_tool_type: null, experimental_supported_tools: [] };
    expect(catalogAlone(CATALOG)?.models).toEqual(CATALOG.models.map((m) => ({ ...m, ...alone })));
  });
});

/** A stand-in for the model's server: every request body it is sent, in order, each given what `streams` holds for it, or
 *  turned away at once. */
const standIn = async (streams: readonly string[] = []): Promise<{ readonly url: string; readonly next: () => Promise<string> }> => {
  const bodies: string[] = [];
  const waiting: ((body: string) => void)[] = [], left = [...streams];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => { body += d.toString(); });
    req.on('end', () => {
      const waiter = waiting.shift();
      if (waiter === undefined) bodies.push(body);
      else waiter(body);
      const stream = left.shift();
      if (stream !== undefined) { res.writeHead(200, { 'content-type': 'text/event-stream' }).end(stream); return; }
      res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"stand-in","type":"invalid_request_error"}}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => { server.close(); });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}/v1`, next: () => new Promise((resolve) => { const kept = bodies.shift(); if (kept === undefined) waiting.push(resolve); else resolve(kept); }) };
};

const skillIn = (root: string, name: string): void => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: the ${name} skill\n---\n${name.toUpperCase()}-BODY\n`);
};

/** An empty codex home (no login, no config of yours) and a folder to open threads in, both gone after the test. */
const emptyHome = (): { readonly home: string; readonly cwd: string } => {
  const [home, cwd] = [mkdtempSync(join(tmpdir(), 'codex-home-')), mkdtempSync(join(tmpdir(), 'sealed-cwd-'))];
  vi.stubEnv('CODEX_HOME', home);
  vi.stubEnv('STAND_KEY', 'stand');
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  });
  return { home, cwd };
};

/** The codex a worker runs (`codexBinary`). */
const atHand = (): string => {
  const bin = codexBinary();
  return bin.ok ? bin.value : 'codex';
};

/** A process of that codex started with `server` and the model stood in, and the first request of a thread opened on it
 *  with `start` and given `text`. `ownLogin` speaks to it as the native owner is spoken to: with its experimental API. */
const standProcess = async (server: Readonly<Record<string, unknown>>, { streams, ...o }: { readonly ownLogin?: true; readonly streams?: readonly string[] } = {}): Promise<{ readonly app: AppServer; readonly next: () => Promise<string>; readonly sent: (start: Readonly<Record<string, unknown>>, text: string) => Promise<string> }> => {
  const stand = await standIn(streams);
  const provider = { model_provider: 'stand', model_providers: { stand: { name: 'stand', base_url: stand.url, env_key: 'STAND_KEY', wire_api: 'responses', supports_websockets: false, request_max_retries: 0, stream_max_retries: 0 } } };
  const app = await warmServer(atHand(), { ...provider, ...server }, o);
  if (!app.ok) throw new Error(app.error);
  return { app: app.value, next: stand.next, sent: async (start, text) => {
    const t = await app.value.call('thread/start', start);
    const thread = t.ok ? (t.value['thread'] as { readonly id: string }).id : t.error;
    void app.value.call('turn/start', { threadId: thread, input: [{ type: 'text', text }] });
    return stand.next();
  } };
};

/** A sealed thread's own process (`sealedConfig`) on that codex, and the thread's own config. */
const sealedProcess = async (o: { readonly ownLogin?: true } = {}): Promise<Awaited<ReturnType<typeof standProcess>> & { readonly config: Readonly<Record<string, unknown>> }> => {
  const sealed = await sealedConfig(atHand());
  if (!sealed.ok) throw new Error(sealed.error);
  return { config: sealed.value.config, ...(await standProcess(sealed.value.server, o)) };
};

// S147: a sealed aside still listed every skill — the CLI's bundled, yours, the repo's — with every feature off.
describe('a sealed thread is handed no skill it did not ask for', () => {
  onHost('lists none to the model, and still reads the one its turn names', async () => {
    const { home, cwd } = emptyHome();
    skillIn(join(home, 'skills'), 'sealed-mine');
    skillIn(join(cwd, '.agents', 'skills'), 'sealed-repo');
    const { config, sent } = await sealedProcess();
    const start = { model: 'gpt-5.5', cwd, ephemeral: true, config };
    const unasked = await sent(start, 'hi');
    // The CLI's own five, yours and the repo's: each was in the thread's instructions before.
    for (const name of ['skill-creator', 'imagegen', 'sealed-mine', 'sealed-repo']) expect(unasked).not.toContain(name);
    const asked = await sent(start, 'use $sealed-mine');
    expect(asked).toContain('SEALED-MINE-BODY');
    for (const name of ['skill-creator', 'imagegen', 'sealed-repo']) expect(asked).not.toContain(name);
  }, 60_000);
});

type Listed = { readonly name?: string; readonly type?: string; readonly tools?: readonly Listed[] };
/** Each tool a request lists, `namespace.name` where the CLI groups them; 0.160.0 sends them as an input item. */
const listed = (body: string): string[] => {
  const sent = JSON.parse(body) as { readonly tools?: readonly Listed[]; readonly input?: readonly Listed[] };
  const names = (t: Listed, at: string): string[] => (t.tools === undefined ? [`${at}${t.name ?? t.type ?? ''}`] : t.tools.flatMap((i) => names(i, `${t.name ?? ''}.`)));
  return [...(sent.tools ?? []), ...(sent.input ?? []).filter((i) => i.type === 'additional_tools').flatMap((i) => i.tools ?? [])].flatMap((t) => names(t, ''));
};

// 2026-11-16: with every feature off and code mode taken back, a sealed thread still listed the mode question twice,
// `apply_patch` and a clock: 4.0k characters on every planner's and answerer's call, on 0.160.0, 0.163.0 and 0.166.0.
describe('a sealed thread lists no tool of the CLI’s', () => {
  /** Its own catalog names the patch tool, the clock and the async question for it (0.160.0, bundled). */
  const MODEL = 'gpt-6.1-sol';

  onHost('none, on a process of its own', async () => {
    const { cwd } = emptyHome();
    const { config, sent } = await sealedProcess();
    expect(listed(await sent({ model: MODEL, cwd, ephemeral: true, config }, 'hi'))).toEqual([]);
  }, 60_000);

  onHost.each([{}, { ownLogin: true }] as const)('and the tools it is given alone, on that process (%o)', async (login) => {
    const { cwd } = emptyHome(), next: ManagedTool = { name: 'next', description: 'the next move', inputSchema: { type: 'object', properties: {} }, shape: {} };
    const { config, sent } = await sealedProcess(login);
    expect(listed(await sent({ ...codexDynamicSettings({ cwd, prefix: '', tools: [next], effort: 'low', config }), model: MODEL, ephemeral: true }, 'hi'))).toEqual(['functions.next']);
  }, 60_000);

  // The native owner's catalog is its workers' too, and no thread takes back what it names for them outright: its clock,
  // and its async question, which 0.160.0 still lists with the question switched off (the pinned 0.163.0 lists only the
  // clock, 2026-11-16). Anything else — its shell, its sleep, the question — is the thread's to turn off. Its patch tool
  // too, on the SDK's 0.177.1 (2026-12-12): a thread with no environment lists it there, as the catalog names it
  // (`spec_plan.rs`; 0.160.0 listed it only where the thread had an environment). The owner runs the pinned 0.163.0.
  const OWNERS = new Set(['clock.curr_time', 'functions.request_user_input_async', 'functions.apply_patch']);
  /** What a thread opened as Briefy opens one on the process the native owner starts (`nativePolicy`, `onOwner`,
   *  `codexDynamicSettings`), holding `tools`, lists beyond what the owner's catalog names for its workers. */
  const onOwnerLists = async (o: { readonly sealed: boolean; readonly tools: readonly ManagedTool[] }): Promise<string[]> => {
    const { home, cwd } = emptyHome();
    const policy = await nativePolicy(atHand(), home);
    if (!policy.ok) throw new Error(policy.error);
    const own = catalogAt(policy.value.config).models.find((m) => m['slug'] === MODEL);
    expect(own?.['apply_patch_tool_type']).toBe('freeform');
    expect(own?.['experimental_supported_tools']).toEqual(expect.arrayContaining(['clock', 'send_user_message_async']));
    const { app, sent } = await standProcess(policy.value.config, { ownLogin: true });
    const opened = await onOwner(app, { sealed: o.sealed });
    if (!opened.ok) throw new Error(opened.error);
    expect(opened.value.server).toEqual({});
    const start = codexDynamicSettings({ cwd, prefix: '', tools: o.tools, effort: 'low', config: opened.value.config });
    return listed(await sent({ ...start, model: MODEL, ephemeral: true }, 'hi')).filter((t) => !OWNERS.has(t));
  };
  onHost('nothing but what its catalog names for workers, on the process the native owner starts', async () => {
    expect(await onOwnerLists({ sealed: true, tools: [] })).toEqual([]);
  }, 60_000);

  // 2026-11-16: the chat on the native owner named the 19 features of a list typed for 0.149.1, which took the place of
  // the owner's whole table — `clock.sleep` was back beside Briefy's tools, and the question nobody answers there.
  onHost('and a chat there lists Briefy’s tools, and none of the CLI’s', async () => {
    const board: ManagedTool = { name: 'board', description: 'the board', inputSchema: { type: 'object', properties: {} }, shape: {} };
    expect(await onOwnerLists({ sealed: false, tools: [board] })).toEqual(['functions.board']);
  }, 60_000);
});

/** One answer of the model as its server streams it, with what it used. */
const answered = (id: string, item: Readonly<Record<string, unknown>>): string => [
  { type: 'response.created', response: { id } },
  { type: 'response.output_item.done', output_index: 0, item },
  { type: 'response.completed', response: { id, usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 2, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 12 } } },
].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const callsNext = (nth: number): string => answered(`r${String(nth)}`, { type: 'function_call', id: `fc${String(nth)}`, call_id: `call${String(nth)}`, name: 'next', arguments: JSON.stringify({ message: nth }) });

describe('a call of Briefy’s own tool', () => {
  /** Longer than a minute, the limit a tool of a server has where nothing else is set. */
  const HELD_MS = 75_000;

  onHost('stays open for as long as Briefy takes, and one its turn was stopped in is never answered later', async () => {
    const { cwd } = emptyHome();
    const said = { type: 'message', id: 'm', role: 'assistant', content: [{ type: 'output_text', text: 'over' }] };
    const { app, next } = await standProcess({}, { ownLogin: true, streams: [callsNext(1), callsNext(2), answered('r3', said)] });
    const tool: ManagedTool = { name: 'next', description: 'the next move', inputSchema: { type: 'object', properties: { message: { type: 'number' } } }, shape: {} };
    const opened = await app.call('thread/start', { ...codexDynamicSettings({ cwd, prefix: '', tools: [tool], effort: 'low', config: {} }), model: 'gpt-5.5', ephemeral: true });
    if (!opened.ok) throw new Error(opened.error);
    const threadId = (opened.value['thread'] as { readonly id: string }).id;
    const text = (words: string) => ({ success: true, contentItems: [{ type: 'inputText', text: words }] });
    const second = Promise.withResolvers<undefined>(), late = Promise.withResolvers<ReturnType<typeof text>>(), calls: unknown[] = [], turns: unknown[] = [], used: unknown[] = [];
    app.asks(threadId, async (method, params) => {
      if (method !== 'item/tool/call') return null;
      calls.push(params['arguments']);
      if (calls.length > 1) { second.resolve(undefined); return late.promise; }
      await new Promise((resolve) => { setTimeout(resolve, HELD_MS); });
      return text('the page after it');
    });
    app.listen(threadId, (n) => {
      if (n.method === 'turn/completed') turns.push((n.params['turn'] as { readonly status: string }).status);
      if (n.method === 'thread/tokenUsage/updated') used.push((n.params['tokenUsage'] as { readonly total: { readonly totalTokens: number } }).total.totalTokens);
    });
    const say = (words: string) => app.call('turn/start', { threadId, input: [{ type: 'text', text: words }] });
    const turn = await say('go');
    if (!turn.ok) throw new Error(turn.error);
    await next();
    // The answer given after the wait is what the model reads next, in the same turn.
    expect(await next()).toContain('the page after it');
    await second.promise;
    expect(calls).toEqual([{ message: 1 }, { message: 2 }]);
    await app.call('turn/interrupt', { threadId, turnId: (turn.value['turn'] as { readonly id: string }).id });
    await vi.waitFor(() => { expect(turns).toEqual(['interrupted']); }, 10_000);
    // Both answers of the model had ended before the stop, and both are counted.
    expect(used.at(-1)).toBe(24);
    late.resolve(text('too late'));
    await say('again');
    const after = await next();
    expect(after).toContain('call2');
    expect(after).not.toContain('too late');
  }, 180_000);
});

// Task row 63 review: a checkout now runs the developer's own codex where it is the newer, and that one is updated in
// place under a running daemon — a feature the new one turns on has to be off in a sealed thread too.
describe('the features a sealed thread turns off', () => {
  it('are read again once the codex binary has changed on disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sealed-'));
    const home = process.env['CODEX_HOME'];
    process.env['CODEX_HOME'] = dir;
    onTestFinished(() => {
      if (home === undefined) delete process.env['CODEX_HOME'];
      else process.env['CODEX_HOME'] = home;
      rmSync(dir, { recursive: true, force: true });
    });
    const bin = join(dir, 'codex');
    const lists = (features: string, at: number, models = JSON.stringify(CATALOG)): void => {
      writeFileSync(bin, `#!/bin/sh\nif [ "$1" = debug ]; then printf '%s' '${models}'; else printf '${features}'; fi\n`);
      chmodSync(bin, 0o755);
      utimesSync(bin, at, at);
    };
    const off = async (): Promise<unknown> => {
      const c = await sealedConfig(bin);
      return c.ok ? c.value.config['features'] : c.error;
    };
    lists('shell_tool  stable  true\\n', 1_700_000_000);
    expect(await off()).toEqual({ shell_tool: false });
    lists('shell_tool  stable  true\\nnew_tool  stable  true\\n', 1_700_000_100);
    expect(await off()).toEqual({ shell_tool: false, new_tool: false });
    // A front that holds Briefy's tools keeps the host it reaches them through, and nothing else the CLI has on.
    lists('shell_tool  stable  true\\ncode_mode_host  stable  true\\nfast_mode  stable  true\\n', 1_700_000_200);
    expect(await frontFeaturesOff(bin)).toEqual({ shell_tool: false });
  });
});
