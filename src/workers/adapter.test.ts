import { reportJson } from '../harness/fixture.js';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { anthropicProvider } from '../providers/anthropic.js';
import { openaiProvider } from '../providers/openai.js';
import type { Notice } from '../providers/codex-app.js';
import type { Provider } from '../providers/types.js';
import { ADAPTER_IDS, denialOf, routeCan, type AdapterId, type RouteControls, type WorkerAdapter } from './adapter.js';
import { claudeCodeAdapter, claudeCodeKeyAdapter } from './claude-code.js';
import { codexAdapterFor } from './codex.js';
import { codexNativeAdapterFor } from './codex-native.js';
import { nativeWorkerEvents } from './native-heard.js';
import { roomOnlyAdapters } from './index.js';
import { eventStream, legOf, rawSpawn, standIn, tempDir, type Said } from './fixture.js';
import { rawAdapter } from './raw.js';

describe('what a refused worker is told', () => {
  it('carries the user\'s own words on a typed refusal, and nothing on an allow', () => {
    expect(denialOf('deny')).toBe('denied by the user');
    expect(denialOf({ deny: 'use pnpm, not npm' })).toBe('denied by the user — they said: use pnpm, not npm');
    expect(denialOf('allow')).toBeNull();
    expect(denialOf('always')).toBeNull();
    expect(denialOf({ edit: { command: 'ls' } })).toBeNull();
  });
});

// A control a route lacks used to be a call that resolved and did nothing. Each route now says which it has.
describe('the controls a route declares', () => {
  const VALUES: { readonly [K in keyof RouteControls]: readonly RouteControls[K][] } = { stop: ['turn', 'none'], steer: ['mid-turn', 'none'], permissions: ['per-call', 'at-spawn', 'none'], usage: ['during-turn', 'after-turn', 'none'], spendCap: ['hard', 'advisory'], confinement: ['jail', 'commands', 'none'], egress: ['proxied', 'commands', 'open'] };
  const ROUTE_CONTROLS: readonly (keyof RouteControls)[] = ['stop', 'steer', 'permissions', 'usage', 'spendCap', 'confinement', 'egress'];
  /** The controls the first table prints; the jail's two are the second table's (`docs/how-it-works.md`). */
  const RUNNING: readonly (keyof RouteControls)[] = ['stop', 'steer', 'permissions', 'usage', 'spendCap'];
  const CONTAINED: readonly (keyof RouteControls)[] = ['confinement', 'egress'];
  /** Every route this build can register, whatever is signed in. A key or local worker is made only to be read: `open` never runs. */
  const routes: readonly WorkerAdapter[] = [
    claudeCodeAdapter, claudeCodeKeyAdapter, codexAdapterFor(null), codexNativeAdapterFor(null),
    ...(['raw-openai', 'raw-anthropic', 'raw-ollama'] as const).map((id) => rawAdapter({ id, model: '', window: 0, quota: 'api', open: () => { throw new Error('a route read for its controls opens no provider'); } })),
    ...roomOnlyAdapters(),
  ];
  const routesThatCan = (control: keyof RouteControls): { readonly can: readonly AdapterId[]; readonly cannot: readonly AdapterId[] } => ({
    can: routes.filter((a) => routeCan(a.capability, control)).map((a) => a.capability.id),
    cannot: routes.filter((a) => !routeCan(a.capability, control)).map((a) => a.capability.id),
  });
  const declared = (id: AdapterId): RouteControls => {
    const route = routes.find((a) => a.capability.id === id);
    if (route === undefined) throw new Error(`no route ${id}`);
    return route.capability.controls;
  };

  it('are all seven, on every route this build can register', () => {
    expect(ROUTE_CONTROLS).toHaveLength(Object.keys(VALUES).length);
    // Every adapter id but the scripted dry run, which registers through no login.
    expect(routes.map((a) => a.capability.id).toSorted()).toEqual(ADAPTER_IDS.filter((id) => id !== 'dry-run').toSorted());
    expect(routes).toHaveLength(21);
    const cells = routes.flatMap((a) => ROUTE_CONTROLS.map((control) => ({ id: a.capability.id, control, value: a.capability.controls[control] })));
    expect(cells).toHaveLength(21 * 7);
    const allowed = (control: keyof RouteControls): readonly string[] => VALUES[control];
    expect(cells.filter((c) => !allowed(c.control).includes(c.value))).toEqual([]);
  });

  it('answer which routes can do a thing, and say so of the ones that cannot', () => {
    const stop = routesThatCan('stop');
    expect(stop.can).toEqual(['claude-code', 'claude-code-key', 'codex', 'codex-native']);
    expect(stop.cannot).toHaveLength(17);
    expect(routesThatCan('permissions').can).toEqual(['codex', 'codex-native', 'raw-openai', 'raw-anthropic', 'raw-ollama']);
    for (const id of ['claude-code', 'claude-code-key'] as const) expect(declared(id).permissions).toBe('none');
    expect(routesThatCan('usage').can).toHaveLength(7);
    // Only this CLI, on a plan or a key, takes a line into the turn it runs; only the routes whose calls Briefy makes
    // itself hold each one to its room.
    expect(routesThatCan('steer')).toMatchObject({ can: ['claude-code', 'claude-code-key'] });
    expect(routesThatCan('spendCap')).toMatchObject({ can: ['raw-openai', 'raw-anthropic', 'raw-ollama'] });
    expect(routesThatCan('steer').cannot).toHaveLength(19);
  });

  it('are the native session’s own, not the exec route’s by inheritance', () => {
    expect(codexNativeAdapterFor(null).capability.controls).not.toBe(declared('codex'));
    expect(declared('codex-native')).toEqual({ stop: 'turn', steer: 'none', permissions: 'at-spawn', usage: 'after-turn', spendCap: 'advisory', confinement: 'commands', egress: 'commands' });
  });

  it('say none where the worker’s interrupt does nothing', () => {
    for (const id of ['raw-openai', 'raw-anthropic', 'raw-ollama'] as const) expect(routeCan({ controls: declared(id) }, 'stop'), id).toBe(false);
    expect(declared('raw-openai')).toEqual({ stop: 'none', steer: 'none', permissions: 'per-call', usage: 'during-turn', spendCap: 'hard', confinement: 'commands', egress: 'commands' });
  });

  it('match the table the docs print, row for row', () => {
    const doc = readFileSync(new URL('../../docs/how-it-works.md', import.meta.url), 'utf8');
    const table = doc.slice(doc.indexOf('## What Briefy can control on each route'), doc.indexOf('## Under the hood'));
    const rows = [...table.matchAll(/^\| ([^|]+) \| (\S+) \| (\S+) \| (\S+) \| (\S+) \| (\S+) \|$/gmu)].filter((m) => m[1] !== 'Route' && m[1] !== '---').map((m) => m.slice(2, 7));
    // One row a route, in the order the build registers them; routes of one kind share a row.
    const printed = [['codex'], ['codex-native'], ['claude-code'], ['claude-code-key'], ['raw-openai', 'raw-anthropic', 'raw-ollama'], roomOnlyAdapters().map((a) => a.capability.id)] as const;
    expect(rows).toHaveLength(printed.length);
    expect(printed.flat()).toHaveLength(21);
    printed.forEach((ids, row) => { for (const id of ids) expect(RUNNING.map((control) => declared(id)[control]), id).toEqual(rows[row]); });
    // The jail's two, in a table of their own beside it: the same routes, in the same order.
    const contained = [...table.matchAll(/^\| ([^|]+) \| (\S+) \| (\S+) \|$/gmu)].filter((m) => m[1] !== 'Route' && m[1] !== '---');
    expect(contained.map((m) => m[1])).toEqual([...table.matchAll(/^\| ([^|]+) \| (\S+) \| (\S+) \| (\S+) \| (\S+) \| (\S+) \|$/gmu)].map((m) => m[1]).filter((r) => r !== 'Route' && r !== '---'));
    printed.forEach((ids, row) => { for (const id of ids) expect(CONTAINED.map((control) => declared(id)[control]), id).toEqual(contained[row]?.slice(2, 4)); });
  });

  // S1: `jail` only where the agent itself starts inside Briefy's jail — never where it runs outside and sends only its
  // commands in — and the network held whole exactly where the process is.
  it('say the jail holds a route whole only where its agent starts inside it', () => {
    const whole = routes.filter((a) => a.capability.controls.confinement === 'jail').map((a) => a.capability.id);
    expect(whole).toEqual(['codex', ...roomOnlyAdapters().map((a) => a.capability.id)]);
    for (const id of ['codex-native', 'claude-code', 'claude-code-key', 'raw-openai', 'raw-anthropic', 'raw-ollama'] as const) expect([declared(id).confinement, declared(id).egress], id).toEqual(['commands', 'commands']);
    expect(routes.filter((a) => a.capability.controls.egress === 'proxied').map((a) => a.capability.id)).toEqual(whole);
    expect(routesThatCan('confinement').cannot).toEqual([]);
  });
});

// A usage names the model the vendor's answer named, or none. The model a route was asked for is what Briefy chose,
// not what served the turn: said as the served one, a vendor answering on another model could never be seen.
describe('the model a route\'s usage names', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  const ASKED = 'asked-model';
  const REPORT = reportJson([], 'done');
  /** One answer that ends the leg, in the Responses shape, naming `model` as the one that served it. */
  const responded = (model: string): Said => eventStream([
    { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', id: 'fc_1', call_id: 'c1', name: 'report', arguments: REPORT, status: 'completed' } },
    { type: 'response.completed', response: { id: 'resp_1', model, output: [{ type: 'function_call', call_id: 'c1', name: 'report', arguments: '{}' }], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
  ]);
  /** The same, in the Messages shape. */
  const messaged = (model: string): Said => eventStream([
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'c1', name: 'report', input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: REPORT } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ]);
  const WIRES: Readonly<Record<'raw-openai' | 'raw-anthropic' | 'raw-ollama', { readonly said: (model: string) => Said; readonly open: (url: string) => Provider }>> = {
    'raw-openai': { said: responded, open: (url) => openaiProvider('test-key', `${url}/v1`) },
    'raw-ollama': { said: responded, open: (url) => openaiProvider('ollama', `${url}/v1`) },
    'raw-anthropic': { said: messaged, open: (url) => { vi.stubEnv('ANTHROPIC_BASE_URL', url); return anthropicProvider('test-key'); } },
  };
  /** The models a route's usage named over one leg it was asked to run on `ASKED`, the vendor's answer naming `served`. */
  const namedBy = async (id: keyof typeof WIRES, served: string): Promise<readonly (string | null)[]> => {
    const stand = await standIn(() => WIRES[id].said(served));
    const events = await legOf(rawAdapter({ id, model: ASKED, window: 200_000, quota: 'plan', open: () => WIRES[id].open(stand.url) }).spawn(rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') })));
    stand.close();
    return events.flatMap((e) => (e.type === 'usage' ? [e.model] : []));
  };

  it.each(['raw-openai', 'raw-ollama', 'raw-anthropic'] as const)('is the one the answer named, not the one %s was asked for', async (id) => {
    expect(await namedBy(id, 'served-model')).toEqual(['served-model']);
  });

  it.each(['raw-openai', 'raw-ollama'] as const)('is none where the answer %s got named none', async (id) => {
    expect(await namedBy(id, '')).toEqual([null]);
  });

  // The app-server's answer names no model: a thread's own is its setting. A reroute is the one notice that names another.
  it('is none on codex-native, until its server says it moved this turn to another', async () => {
    const said = async (notices: readonly Notice[]): Promise<readonly (string | null)[]> => {
      const inbox = async function* (): AsyncGenerator<Notice> { yield* notices; await Promise.resolve(); };
      const named: (string | null)[] = [];
      for await (const e of nativeWorkerEvents(inbox(), { turnId: 'turn-1', asked: ASKED, before: null }, () => undefined)) if (e.type === 'usage' || e.type === 'context') named.push(e.model);
      return named;
    };
    const counts = { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 15 };
    const answered: readonly Notice[] = [
      { method: 'thread/tokenUsage/updated', params: { threadId: 'th', turnId: 'turn-1', tokenUsage: { total: counts, last: counts, modelContextWindow: 200_000 } } },
      { method: 'turn/completed', params: { threadId: 'th', turn: { id: 'turn-1', status: 'completed' } } },
    ];
    const rerouted = (turnId: string): Notice => ({ method: 'model/rerouted', params: { threadId: 'th', turnId, fromModel: ASKED, toModel: 'served-model', reason: 'highRiskCyberActivity' } });
    expect(await said(answered)).toEqual([null, null]);
    expect(await said([rerouted('turn-1'), ...answered])).toEqual(['served-model', 'served-model']);
    expect(await said([rerouted('turn-0'), ...answered])).toEqual([null, null]);
  });
});
