import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEndpoints, type AuthStatus } from './auth.js';
import { answersOnOf, candidates, forOwnPrompts, legacyCandidates, spentOn, unavailableCliChats, unsealed, type Candidate, type CandidateContext } from './index.js';
import { EMPTY_CATALOG, setCatalog } from './catalog.js';
import { offlineCandidate } from './offline.js';
import { chosenFirst, quickest, rungsOf } from '../harness/ladder.js';
import type { Once } from '../harness/answerer.js';
import { DEFAULT_CONFIG, ownCallsInWorkers, ownCallsKept, readConfig } from '../core/config.js';
import { err, ok } from '../core/result.js';
import * as threads from './codex-thread.js';
import * as app from './codex-app.js';
import * as loginHomes from './login-homes.js';
import * as nativeControl from './native-control.js';
import * as runtime from './native-runtime.js';
import * as nativeChatModule from './native-chat.js';
import { nativeSignIn } from './native-chat.js';
import { nativeCatalog, nativeSession } from './native-session.js';
import { access, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { acpInstallation, acpProvider } from './acp.js';
import * as bins from './cli-bins.js';
import type { ChatRequest, StreamEvent } from './types.js';
import { acpProcess } from './acp-fixture.js';
import { inside } from '../core/files.js';
import { paths } from '../core/paths.js';
import { jailFor } from '../workers/jail.js';
import { homedir } from 'node:os';
import { claudeBinaryCandidates } from './claude-chat.js';
import { SHOWN_ROLES } from '../core/roles.js';
import { rowOfWorker, workerOfFront } from '../workers/adapter.js';
import { frameInput, frontList } from '../evals/frame-fixture.js';
import { planFrame } from '../ui/screens/frame.js';
import { compose, renderGrid } from '../engine/grid.js';
import { THEMES } from '../core/theme.js';
import { chooseFront, startingFront, nativePickerNotice } from './front.js';
import { tempDir } from '../workers/fixture.js';

vi.mock('node:child_process', async (original) => ({ ...await original<typeof import('node:child_process')>(), spawn: vi.fn() }));

const auth = (over: Partial<AuthStatus>): AuthStatus => ({ responsesKey: null, messagesKey: null, codexLogin: false, codexModel: null, sessionLogin: false, sessionHow: null, ollama: false, ollamaModels: [], endpoints: [], ...over });
const ctx: CandidateContext = { prefix: '', cwd: '/tmp', tools: [], dispatch: () => Promise.reject(new Error('not dispatched')), planChat: () => true };

const withoutNativeProfile = () => {
  beforeEach(() => { vi.spyOn(loginHomes, 'briefyCodexProfile').mockResolvedValue(err('stand-in native profile')); });
  afterEach(() => { vi.restoreAllMocks(); });
};

describe('own-login chat candidates', () => {
  withoutNativeProfile();
  const enabled = (): boolean => ownCallsInWorkers({ ...DEFAULT_CONFIG, ownCalls: { '/repo': 'on' } }, '/repo');

  // 2026-11-27: the list held the CLIs alone, so a key that was on had no row anywhere (the owner: "why dont i see
  // claude api key option"). A key's models now stand beside the CLIs, and so does a local model.
  it('offers the installed CLI connection, the models of a key that is on and a local model, opening no process while listing', async () => {
    const open = vi.spyOn(threads, 'codexThreadProvider');
    const connect = vi.spyOn(app, 'warmServer').mockResolvedValue(err('stand-in connection'));
    const released = vi.spyOn(app, 'releaseServer');
    const toolOwner = () => 'this-is-the-fronts-turn-owner-capability';
    const out = candidates(auth({ sessionLogin: true, codexLogin: true, nativeCodex: err('unused login'), responsesKey: 'test-key', ollamaModels: ['local'] }), { ...ctx, prefix: 'front instructions', ownCalls: enabled, cliBin: () => '/installed/codex', toolOwner });
    expect(out[0]?.id).toBe('codex-native-thread:cli');
    expect([...new Set(out.slice(1).map((c) => `${c.id.split(':')[0] ?? ''} ${c.quota}`))]).toEqual(['openai-api api', 'ollama local']);
    const onKey = out.filter((c) => c.quota === 'api');
    expect(onKey.length).toBeGreaterThan(0);
    expect(onKey.map((c) => workerOfFront(c.id)?.split(':')[0])).toEqual(onKey.map(() => 'raw-openai'));
    expect(workerOfFront('ollama:local')).toBe('raw-ollama:local');
    // Each key by itself: none, one vendor's, the other's — and a scripted login lists none of them.
    const listed = (status: Parameters<typeof auth>[0]): readonly string[] => [...new Set(candidates(auth(status), { ...ctx, ownCalls: enabled }).map((c) => c.id.split(':')[0] ?? ''))];
    expect([listed({}), listed({ messagesKey: 'test-key' }), listed({ messagesKey: 'test-key', responsesKey: 'test-key' }), listed({ messagesKey: 'test-key', scripted: true })]).toEqual([[], ['anthropic-api'], ['openai-api', 'anthropic-api'], []]);
    expect(candidates(auth({ messagesKey: 'test-key' }), { ...ctx, ownCalls: enabled }).map((c) => workerOfFront(c.id)?.split(':')[0])[0]).toBe('claude-code-key');
    expect(open).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    const candidate = out[0];
    if (candidate === undefined) throw new Error('no installed CLI candidate');
    const provider = candidate.open();
    expect(provider.id).toBe('codex-native-thread');
    expect(candidate.sealed).toBeNull();
    const options = open.mock.calls[0]?.[0];
    if (options?.native === undefined) throw new Error('no own-login connection');
    expect(options.model).toBeNull();
    expect(options.prefix).toBe('front instructions');
    expect(options.tools).toBe(ctx.tools);
    expect(options.dispatch).toBe(ctx.dispatch);
    expect(options.toolOwner).toBe(toolOwner);
    expect(await options.native.connect()).toEqual(err('stand-in connection'));
    const owner = connect.mock.calls[0]?.[2]?.owner;
    expect(connect).toHaveBeenCalledExactlyOnceWith('/installed/codex', {}, { ownLogin: true, owner });
    await provider.close();
    expect(released).toHaveBeenCalledExactlyOnceWith(owner);
  });

  it('offers the cached installed plan CLI with own calls on, the switch on or off, without a login probe or process during listing', async () => {
    const installed = vi.spyOn(bins, 'onPathAsync').mockResolvedValue('/installed/claude');
    const planBin = vi.fn(() => '/installed/claude');
    expect(claudeBinaryCandidates({ ...ctx, ownCalls: () => false, planBin })).toEqual([]);
    expect(planBin).not.toHaveBeenCalled();
    const rows = candidates(auth({}), { ...ctx, ownCalls: enabled, planBin });
    expect(rows.map(({ id, model, quota, sealed }) => ({ id, model, quota, sealed }))).toEqual([{ id: 'claude-binary:cli', model: 'default', quota: 'plan', sealed: null }]);
    expect(planBin).toHaveBeenCalledOnce();
    expect(installed).not.toHaveBeenCalled();
    // The installed CLI holds its own login: its row is not behind the plan-chat switch (the owner, 2026-11-19).
    expect(candidates(auth({}), { ...ctx, ownCalls: enabled, planChat: () => false, planBin }).map((r) => r.id)).toEqual(['claude-binary:cli']);
    // A row for each model its sign-in lists (the owner, 2026-11-23: "i cant see claude models to select"): the same
    // installed CLI, and for a role that spawns, that CLI's worker on that model. Its own row still names none.
    setCatalog({ at: '2026-11-23', families: { 'claude-session': ['claude-opus-5-5', 'claude-sonnet-5-5'] } });
    const listed = claudeBinaryCandidates({ ...ctx, ownCalls: enabled, planBin });
    setCatalog(EMPTY_CATALOG);
    expect(listed.map(({ id, short, quota }) => ({ id, short, quota }))).toEqual([{ id: 'claude-binary:cli', short: 'Claude Code · installed CLI', quota: 'plan' }, { id: 'claude-binary:claude-opus-5-5', short: 'opus-5-5', quota: 'plan' }, { id: 'claude-binary:claude-sonnet-5-5', short: 'sonnet-5-5', quota: 'plan' }]);
    expect(listed.map((c) => workerOfFront(c.id))).toEqual([null, 'claude-code:claude-opus-5-5', 'claude-code:claude-sonnet-5-5']);
    // A signed-out CLI's card names the command that signs it in, as a plan row's does.
    expect(new Set(listed.map((c) => [c.signIn?.command, ...(c.signIn?.args ?? [])].join(' ')))).toEqual(new Set(['claude auth login']));
    expect(rowOfWorker(listed, 'claude-code:claude-sonnet-5-5')).toBe('claude-binary:claude-sonnet-5-5');
    expect(rowOfWorker(listed, 'claude-code:claude-fable-5-2')).toBe('claude-binary:cli');
    expect(candidates(auth({ sessionLogin: true, codexLogin: true, nativeCodex: err('unused login') }), { ...ctx, ownCalls: enabled })).toEqual([]);
    expect(candidates(auth({ scripted: true }), { ...ctx, ownCalls: enabled, cliBin: () => '/installed/codex' })).toEqual([]);
    const unavailable = await unavailableCliChats();
    expect(unavailable).toContain('Claude Code — unavailable: CLI not installed');
    expect(await unavailableCliChats(rows.map((r) => r.id))).toContain('Claude Code — available: installed CLI · your plan');
    expect(unavailable).toContain('Cursor — unavailable: CLI not installed');
    expect(unavailable).toContain('Copilot — unavailable: CLI not installed');
    expect(unavailable).not.toMatch(/gemini|antigravity|qwen/iu);
  });

  it('keeps switch-off rows byte-identical and exposes keep choices without removing the installed destination', () => {
    const open = vi.spyOn(threads, 'codexThreadProvider');
    const connect = vi.spyOn(app, 'warmServer');
    const installed = vi.fn(() => '/installed/codex');
    const acpBin = vi.fn(() => '/installed/agent');
    const planBin = vi.fn(() => '/installed/claude');
    const status = auth({ sessionLogin: true, codexLogin: true, responsesKey: 'test-key', messagesKey: 'test-key', nativeCodex: ok({ command: 'fixture-sign-in', args: [] }), ollamaModels: ['local'] });
    const rows = (context: CandidateContext): string => JSON.stringify(candidates(status, context));
    const before = rows(ctx);
    // A folder that said off; own calls are on by default since the owner's decision 1 (2026-11-16).
    expect(rows({ ...ctx, ownCalls: () => ownCallsInWorkers(ownCallsKept(DEFAULT_CONFIG, '/repo', 'off'), '/repo'), cliBin: installed, acpBin, planBin })).toBe(before);
    const legacy = legacyCandidates(status, { ...ctx, ownCalls: enabled, cliBin: installed, acpBin, planBin });
    expect(JSON.stringify(legacy)).toBe(before);
    expect(installed).not.toHaveBeenCalled();
    expect(acpBin).not.toHaveBeenCalled();
    expect(planBin).not.toHaveBeenCalled();
    expect([...new Set(legacy.map((c) => c.id.split(':')[0]))]).toEqual(['openai-api', 'anthropic-api', 'claude-session', 'codex-thread', 'codex-native-thread', 'ollama']);
    expect(legacy.some((c) => c.id === 'ollama:local')).toBe(true);
    const legacyIds = new Set(legacy.map((c) => c.id));
    const destinations = candidates(status, { ...ctx, ownCalls: enabled, cliBin: installed, acpBin, planBin }).filter((c) => !legacyIds.has(c.id));
    expect(destinations.map((c) => c.id)).toEqual(['codex-native-thread:cli', 'acp:cursor', 'acp:copilot', 'claude-binary:cli']);
    expect(open).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('native profile readers', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  const nativeChoices = (signIn: NonNullable<AuthStatus['nativeCodex']>) => {
    const rows = candidates(auth({ nativeCodex: signIn }), ctx).filter((c) => c.id.startsWith('codex-native-thread:'));
    expect(rows.length).toBeGreaterThan(0);
    return rows;
  };

  it('attaches the resolved home’s sign-in command to every native model choice without resolving it while listing', async () => {
    const resolve = vi.spyOn(loginHomes, 'briefyCodexProfile').mockResolvedValue(ok('/synthetic native profile'));
    const signIn = await nativeSignIn();
    resolve.mockClear();
    const problem = vi.spyOn(nativeControl, 'nativeProblem').mockImplementation(() => undefined);
    for (let list = 0; list < 2; list += 1) {
      for (const candidate of nativeChoices(signIn)) expect(candidate.signIn).toEqual({
        command: '/usr/bin/env', args: ['CODEX_HOME=/synthetic native profile', 'codex', 'login', '-c', 'cli_auth_credentials_store="file"'],
      });
    }
    expect(resolve).not.toHaveBeenCalled();
    expect(await unavailableCliChats()).not.toContain('Codex · own login — unavailable:');
    expect(problem).not.toHaveBeenCalled();
  });

  it('withholds native choices and lists the exact home resolution error as unavailable and on the fix card without starting a runtime', async () => {
    vi.stubEnv('BRIEFY_HOME', join(process.cwd(), 'package.json', 'not-a-home'));
    const failure = await nativeSignIn();
    if (failure.ok) throw new Error('an unresolvable home produced a sign-in command');
    expect(failure.error).toContain('Cannot resolve BRIEFY_HOME for its native Codex login:');
    const problem = vi.spyOn(nativeControl, 'nativeProblem').mockImplementation(() => undefined);
    const start = vi.spyOn(runtime, 'nativeRuntime');
    expect(await nativeSession()).toEqual(failure);
    expect(await nativeCatalog()).toEqual(failure);
    expect(candidates(auth({ nativeCodex: failure }), ctx)).toEqual([]);
    expect(await unavailableCliChats()).toContain(`Codex · own login — unavailable: ${failure.error}`);
    expect(start).not.toHaveBeenCalled();
    expect(problem).toHaveBeenCalledExactlyOnceWith(failure.error);
  });
});

const OWNER = 'turn-one-private-tool-owner-capability';
const acpRequest = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  model: 'default', prefix: 'front instructions', messages: [{ role: 'user', content: 'file a task' }],
  tools: [], maxOutputTokens: 100, effort: 'none', ...over,
});
const acpOptions = () => ({ bin: '/installed/agent', args: ['acp'], cwd: process.cwd(), prefix: 'front instructions', toolOwner: () => OWNER });
const collectAcp = async (events: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> => {
  const out: StreamEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
};

describe('installed ACP chat', () => {
  withoutNativeProfile();

  it('discovers asynchronously without spawning, shares a lookup and retries only missing CLIs', async () => {
    const lookup = vi.spyOn(bins, 'onPathAsync').mockImplementation((name) => Promise.resolve(name === 'agent' ? '/installed/agent' : null));
    const cli = acpInstallation();
    expect(lookup).not.toHaveBeenCalled();
    expect(cli.binary('cursor')).toBeNull();
    await Promise.all([cli.ready(), cli.ready()]);
    expect(lookup.mock.calls).toEqual([['agent'], ['copilot']]);
    expect(cli.binary('cursor')).toBe('/installed/agent');
    expect(cli.binary('copilot')).toBeNull();
    lookup.mockResolvedValue('/installed/copilot');
    await cli.ready();
    expect(lookup.mock.calls).toEqual([['agent'], ['copilot'], ['copilot']]);
    const rows = candidates(auth({}), { ...ctx, ownCalls: () => true, acpBin: cli.binary });
    expect(rows.map((c) => [c.id, c.quota, c.sealed])).toEqual([['acp:cursor', 'plan', null], ['acp:copilot', 'plan', null]]);
    const unavailable = await unavailableCliChats(rows.map((c) => c.id));
    expect(unavailable).toContain('Cursor — available: installed CLI · your plan');
    expect(unavailable).toContain('Copilot — available: installed CLI · your plan');
    await cli.ready();
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it.each([['cursor', '/installed/agent', ['acp']], ['copilot', '/installed/copilot', ['--acp']]])('streams %s before prompt completion, hands only the private file to MCP and cleans up', async (front, bin, args) => {
    const cli = acpProcess();
    let owner = OWNER;
    const row = candidates(auth({}), { ...ctx, cwd: process.cwd(), prefix: 'front instructions', ownCalls: () => true, acpBin: (id) => id === front ? bin : null, toolOwner: () => owner })[0];
    if (row === undefined) throw new Error('missing candidate');
    const provider = row.open();
    expect(cli.spawn).not.toHaveBeenCalled();
    expect(provider.id).toBe('acp');
    const stream = provider.stream(acpRequest())[Symbol.asyncIterator]();
    const first = stream.next();
    const asked = await cli.prompts;
    owner = 'the-next-turn-has-a-different-owner';
    cli.chunk('wrong turn', 'other');
    // Split UTF-8 between chunks as a real pipe can; the reply must keep every byte.
    const bytes = Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'héllo ' } } } })}\n`);
    const split = bytes.indexOf(Buffer.from('é')) + 1;
    cli.child.stdout.write(bytes.subarray(0, split));
    cli.child.stdout.write(bytes.subarray(split));
    expect(await first).toEqual({ done: false, value: { type: 'delta', text: 'héllo ' } });
    cli.chunk('world');
    expect(await stream.next()).toEqual({ done: false, value: { type: 'delta', text: 'world' } });
    const descriptor = z.object({ mcpServers: z.array(z.object({ name: z.string(), command: z.string(), args: z.array(z.string()), env: z.array(z.object({ name: z.string(), value: z.string() })) })) }).parse(cli.calls.find((c) => c.method === 'session/new')?.params).mcpServers[0];
    const file = descriptor?.env.find((e) => e.name === 'BRIEFY_TOOL_OWNER_FILE')?.value;
    if (file === undefined) throw new Error('no private owner file');
    // Every bridge is told its home: one left to inherit it went to the daemon in ~/.briefy (2026-11-15).
    expect(descriptor?.env.find((e) => e.name === 'BRIEFY_HOME')?.value).toBe(paths.home);
    expect(await readFile(file, 'utf8')).toBe(OWNER);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(inside(process.cwd(), file).ok).toBe(false);
    expect(inside(paths.toolOwners, file).ok).toBe(true);
    const jailed = jailFor({ backend: 'seatbelt', worktree: process.cwd(), home: homedir(), writable: [paths.home], net: 'none', denied: [], guarded: [], vendor: [dirname(file)], shared: [dirname(file)] });
    expect(jailed.rules.reads(file)).toBe(false);
    expect(descriptor?.name).toBe('briefy');
    expect(descriptor?.args.at(-1)).toBe('mcp');
    expect(cli.spawn).toHaveBeenCalledExactlyOnceWith(bin, args, { cwd: process.cwd(), detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    expect(JSON.stringify(cli.calls)).not.toContain(OWNER);
    expect(cli.calls.map((c) => c.method)).toEqual(['initialize', 'session/new', 'session/prompt']);
    cli.send({ jsonrpc: '2.0', id: asked.id, result: { stopReason: 'end_turn' } });
    expect((await stream.next()).value).toMatchObject({ type: 'done', finish: 'stop', usage: { cacheKnown: false } });
    expect(await stream.next()).toEqual({ done: true, value: undefined });
    expect(cli.child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    await expect(access(file)).rejects.toThrow();
    await provider.close();
    expect(cli.spawn).toHaveBeenCalledTimes(1);
  });

  it('cancels the active prompt, releases the process and refuses overlap or later use after close', async () => {
    const cli = acpProcess();
    const provider = acpProvider(acpOptions());
    const abort = new AbortController();
    const result = collectAcp(provider.stream(acpRequest(), abort.signal));
    await cli.prompts;
    expect(await collectAcp(provider.stream(acpRequest()))).toEqual([{ type: 'error', message: 'ACP already has a turn in flight' }]);
    abort.abort();
    expect(await result).toContainEqual({ type: 'error', message: 'ACP turn cancelled' });
    expect(cli.calls.at(-1)).toMatchObject({ method: 'session/cancel', params: { sessionId: 's1' } });
    await provider.close();
    expect(await collectAcp(provider.stream(acpRequest()))).toEqual([{ type: 'error', message: 'ACP provider is closed' }]);
    expect(cli.spawn).toHaveBeenCalledTimes(1);
  });

  it.each([
    { over: { prefix: 'changed' }, reason: 'prefix differs' },
    { over: { messages: [] }, reason: 'needs a user message' },
    { over: { toolChoice: 'none' as const }, reason: 'cannot be withheld' },
    { over: { model: 'another model' }, reason: 'default model' },
  ])('refuses unsupported input before spawning: $reason', async ({ over, reason }) => {
    const cli = acpProcess();
    const provider = acpProvider(acpOptions());
    const errors = (await collectAcp(provider.stream(acpRequest(over)))).flatMap((e) => e.type === 'error' ? [e.message] : []);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(reason);
    expect(cli.spawn).not.toHaveBeenCalled();
    await provider.close();
  });

  // Images ride as the agent's own blocks only where its initialize says it reads them; an image-only turn is a turn.
  const pictures = [{ role: 'user' as const, content: 'look', images: [{ mediaType: 'image/png' as const, data: 'aGk=' }] }, { role: 'user' as const, content: '', images: [{ mediaType: 'image/jpeg' as const, data: 'eW8=' }] }];
  it('sends pictures in order as image blocks, never inside the text, where the agent reads images', async () => {
    const prompted = Promise.withResolvers<unknown>();
    const cli = acpProcess((m) => {
      if (m.method === 'initialize') cli.send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } });
      if (m.method === 'session/new') cli.send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1' } });
      if (m.method === 'session/prompt') { prompted.resolve(m.params?.['prompt']); cli.send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } }); }
    });
    const provider = acpProvider(acpOptions());
    const events = await collectAcp(provider.stream(acpRequest({ messages: pictures })));
    const blocks = z.array(z.record(z.string(), z.string())).parse(await prompted.promise);
    expect(blocks.slice(1)).toEqual([{ type: 'image', mimeType: 'image/png', data: 'aGk=' }, { type: 'image', mimeType: 'image/jpeg', data: 'eW8=' }]);
    expect(blocks[0]?.['type']).toBe('text');
    expect(blocks[0]?.['text']).toContain('"images":["image 1"]');
    expect(blocks[0]?.['text']).toContain('"images":["image 2"]');
    expect(blocks[0]?.['text']).not.toContain('aGk=');
    expect(events.at(-1)?.type).toBe('done');
    await provider.close();
  });

  it('refuses pictures after initialize where the agent does not read images, opening no session', async () => {
    const cli = acpProcess();
    const provider = acpProvider(acpOptions());
    expect(await collectAcp(provider.stream(acpRequest({ messages: pictures })))).toEqual([{ type: 'error', message: 'ACP: Error: images are not supported by this agent' }]);
    expect(cli.calls.map((c) => c.method)).toEqual(['initialize']);
    await provider.close();
  });

  it('fails visibly on a rejected initialize without proceeding to a session', async () => {
    const cli = acpProcess((m) => { cli.send({ jsonrpc: '2.0', id: m.id, error: { code: -1, message: 'please sign in using your CLI' } }); });
    const provider = acpProvider(acpOptions());
    expect(await collectAcp(provider.stream(acpRequest()))).toEqual([{ type: 'error', message: 'ACP: Error: please sign in using your CLI' }]);
    expect(cli.calls.map((c) => c.method)).toEqual(['initialize']);
    expect(cli.child.kill).toHaveBeenCalledWith('SIGKILL');
    await provider.close();
  });

  it('keeps native permissions at the existing door, refuses other sessions and offers no client filesystem or terminal', async () => {
    const cli = acpProcess();
    const permit = vi.fn(() => Promise.resolve(null));
    const forbid = vi.fn((): string | null => null);
    const provider = acpProvider({ ...acpOptions(), own: { permit, forbid, seen: () => undefined, said: () => undefined } });
    const result = collectAcp(provider.stream(acpRequest()));
    const asked = await cli.prompts;
    const params = { sessionId: 's1', toolCall: { toolCallId: 'native1', kind: 'execute', title: 'run command', rawInput: { command: 'pwd' } }, options: [{ kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'once' }] };
    expect((await cli.request('other', 'session/request_permission', { ...params, sessionId: 's2' })).result).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(permit).not.toHaveBeenCalled();
    expect((await cli.request('allowed', 'session/request_permission', params)).result).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
    expect(forbid).toHaveBeenCalledExactlyOnceWith('run command', { command: 'pwd' });
    expect(permit).toHaveBeenCalledExactlyOnceWith({ kind: 'shell', command: 'pwd' }, expect.any(AbortSignal), 'native1');
    forbid.mockReturnValue('never allowed');
    expect((await cli.request('forbidden', 'session/request_permission', params)).result).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(permit).toHaveBeenCalledTimes(1);
    expect((await cli.request('fs', 'fs/read_text_file', { sessionId: 's1', path: '/private' })).error).toEqual({ code: -32601, message: 'Use Briefy tools for this operation' });
    expect(cli.calls[0]?.params?.['clientCapabilities']).toEqual({});
    cli.send({ jsonrpc: '2.0', id: asked.id, result: { stopReason: 'end_turn' } });
    expect((await result).at(-1)).toMatchObject({ type: 'done' });
    await provider.close();
  });

  it('maps ACP kinds to existing call classes and refuses file operations whose paths are unknown', async () => {
    const permit = vi.fn(() => Promise.resolve(null));
    const cli = acpProcess();
    const provider = acpProvider({ ...acpOptions(), own: { permit, forbid: () => null, seen: () => undefined, said: () => undefined } });
    const result = collectAcp(provider.stream(acpRequest()));
    const prompt = await cli.prompts;
    const cases = [
      { kind: 'execute', rawInput: { command: 'pwd' }, expected: { kind: 'shell', command: 'pwd' } },
      ...['edit', 'delete', 'move'].map((kind) => ({ kind, rawInput: { path: '/repo/a' }, expected: { kind: 'edit', path: '/repo/a' } })),
      ...['read', 'search'].map((kind) => ({ kind, rawInput: { path: '/repo/a' }, expected: { kind: 'read', path: '/repo/a' } })),
      ...['think', 'fetch', 'switch_mode', 'other'].map((kind) => ({ kind, rawInput: {}, expected: { kind: 'other', name: 'native tool', input: {} } })),
      { kind: 'other', rawInput: { command: 'pwd', path: null }, expected: { kind: 'shell', command: 'pwd' } },
    ];
    for (const [i, c] of cases.entries()) {
      const toolCallId = `kind-${String(i)}`;
      expect((await cli.request(toolCallId, 'session/request_permission', { sessionId: 's1', toolCall: { toolCallId, title: 'native tool', kind: c.kind, rawInput: c.rawInput }, options: [{ kind: 'allow_once', optionId: 'once' }] })).result).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
      expect(permit).toHaveBeenLastCalledWith(c.expected, expect.any(AbortSignal), toolCallId);
    }
    const unknownPaths = [
      {},
      { rawInput: { file_path: '/repo/a' } },
      { rawInput: { path: '' }, locations: [{ path: ' ' }], content: [{ type: 'diff', path: '\t' }] },
    ];
    for (const kind of ['edit', 'delete', 'move', 'read', 'search']) {
      for (const [i, paths] of unknownPaths.entries()) {
        const toolCallId = `missing-path-${kind}-${String(i)}`;
        expect((await cli.request(toolCallId, 'session/request_permission', { sessionId: 's1', toolCall: { toolCallId, title: 'native tool', kind, ...paths }, options: [{ kind: 'allow_once', optionId: 'once' }] })).result).toEqual({ outcome: { outcome: 'cancelled' } });
      }
    }
    expect(permit).toHaveBeenCalledTimes(cases.length);
    cli.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } });
    await result;
    await provider.close();
  });

  it.each(THEMES.flatMap((theme) => [80, 120].map((columns) => ({ theme, columns }))))('draws the installed binary only when enabled, including with motion ($theme, $columns)', ({ theme, columns }) => {
    const choices = candidates(auth({ sessionLogin: true, codexLogin: true, responsesKey: 'fixture-only', ollamaModels: ['fixture-local'] }), { ...ctx, ownCalls: () => false });
    const fronts = { ...frontList(), fronts: choices.map((c) => ({ id: c.id, model: c.model, short: c.short, mark: c.mark, quota: c.quota, priced: c.priced, selected: false })) };
    const base = frameInput({ fronts, size: { columns, rows: 40 }, look: { depth: '16', theme } });
    const frame = { ...base, ui: { ...base.ui, picking: true, pickFor: 0, pick: -1 } };
    const text = renderGrid(compose(planFrame(frame), { cols: columns, rows: 40, ground: '' })).join('\n');
    expect(text).toContain('model for briefy');
    expect(text).toContain('your plans');
    expect(text).toContain('API keys');
    expect(text).not.toContain('pay per use');
    expect(text).toContain('on this machine · free');
    expect(text).toContain('fixture-local');
    expect(text).not.toContain('installed CLI');
    expect(choices.filter((c) => c.id.startsWith('claude-session:')).map((c) => c.short)).toEqual(['sonnet-5', 'opus-5-5', 'opus-5', 'fable-5', 'haiku-4-5']);
    const enabled = candidates(auth({}), { ...ctx, ownCalls: () => true, cliBin: () => '/installed/codex', acpBin: () => '/installed/agent', planBin: () => '/installed/claude' });
    const installed = { ...frame, fronts: { ...fronts, fronts: enabled.map((c) => ({ id: c.id, model: c.model, short: c.short, mark: c.mark, quota: c.quota, priced: c.priced, selected: false })) }, ui: { ...frame.ui, motion: true } };
    const drawn = renderGrid(compose(planFrame(installed), { cols: columns, rows: 40, ground: '' })).join('\n');
    expect(drawn).toMatch(/\d\. Claude Code\s+✳/u);
    expect(drawn).not.toContain('· installed CLI');
    expect(drawn).not.toContain('fixture-local');
    // The owner, 2026-10-29: a worker chosen on a model the installed CLI runs lit no row on its tab, and the bar sat on
    // the first CLI listed, which read as that one chosen. The roles are answered as the daemon does (`handlers.ts rowFor`).
    for (const [role, model, said] of [['worker', 'claude-code:claude-opus-5-5', 'opus-5-5'], ['reviewer', 'claude-code:claude-sonnet-5-5', 'sonnet-5-5']] as const) {
      const roles = [{ role, model, by: 'chosen for this role', why: '', front: rowOfWorker(enabled, model) }];
      const tab = { ...installed, fronts: { ...installed.fronts, roles }, ui: { ...installed.ui, pickFor: SHOWN_ROLES.indexOf(role) } };
      const ticked = renderGrid(compose(planFrame(tab), { cols: columns, rows: 40, ground: '' })).filter((l) => l.includes('✔'));
      // A worker or reviewer tab lists no chat-only row (`picker-search.ts unfit`, 8321a3b6), so Claude Code is row 1.
      expect(ticked, role).toEqual([expect.stringMatching(new RegExp(`❯ 1\\. Claude Code ✔\\s+✳ ${said} · chosen`, 'u'))]);
    }
  });
});

describe('what one plan sign-in offers (R23: the dated session list, not the priced table)', () => {
  it('defaults plan chat off where own calls are off: no plan-only candidates, and one setup line quoting the policy', async () => {
    const status = auth({ sessionLogin: true });
    const off = { prefix: ctx.prefix, cwd: ctx.cwd, tools: ctx.tools, dispatch: ctx.dispatch };
    expect(candidates(status, off)).toEqual([]);
    expect(candidates(status, { ...ctx, planChat: () => false })).toEqual([]);
    // With own calls on the installed CLI's own row needs no switch (the owner, 2026-11-19).
    expect(candidates(status, { ...off, ownCalls: () => true, planBin: () => '/installed/claude' }).map((c) => c.id)).toEqual(['claude-binary:cli']);
    const choice = startingFront(candidates(status, off), null, { ownCalls: false, planLogin: true });
    if (choice === null) throw new Error('no setup front');
    const provider = choice.candidate.open();
    const events = await collectAcp(provider.stream(acpRequest()));
    const text = events.flatMap((e) => e.type === 'delta' ? [e.text] : []).join('');
    expect(text).toContain('add your API key with /key');
    expect(text).toContain('turn Claude plan chat on in /settings models');
    expect(text).toContain('“Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users.”');
    expect(text.split('\n')).toHaveLength(1);
    await provider.close();
  });

  it('removes only Claude plan chat and preserves the order of keys, Codex login and local models', () => {
    const status = auth({ sessionLogin: true, messagesKey: 'fixture-only', responsesKey: 'fixture-only', codexLogin: true, ollamaModels: ['local'] });
    const on = candidates(status, ctx).map((c) => c.id);
    const off = candidates(status, { ...ctx, planChat: () => false }).map((c) => c.id);
    expect(off).toEqual(on.filter((id) => !id.startsWith('claude-session:')));
    expect([...new Set(off.map((id) => id.split(':')[0]))]).toEqual(['openai-api', 'anthropic-api', 'codex-thread', 'ollama']);
  });

  it('fans an enabled Claude plan out to every model and preserves a saved choice from before the setting', async () => {
    const out = candidates(auth({ sessionLogin: true }), ctx);
    expect(out.map((c) => c.id)).toEqual([
      'claude-session:claude-sonnet-5',
      'claude-session:claude-opus-5-5',
      'claude-session:claude-opus-5',
      'claude-session:claude-fable-5',
      'claude-session:claude-haiku-4-5',
    ]);
    expect(out.every((c) => c.mark === '✳' && c.quota === 'plan' && c.signIn !== undefined)).toBe(true);
    expect(out.map((c) => c.short)).toEqual(['sonnet-5', 'opus-5-5', 'opus-5', 'fable-5', 'haiku-4-5']);
    // The priced table knows Opus 5.5 (2026-09-25): its 512-token cache floor rides the row.
    expect(out.find((c) => c.short === 'opus-5-5')?.cacheMinTokens).toBe(512);
    // A model the priced table does not know still rides the plan: no invented price, no cache claim.
    expect(out.find((c) => c.short === 'fable-5')?.cacheMinTokens).toBeNull();
    const file = join(await tempDir(), 'config.json');
    await writeFile(file, JSON.stringify({ front: 'claude-session:claude-sonnet-5' }));
    const kept = await readConfig(file);
    expect(kept.planChat).toBe(true);
    expect(chooseFront(candidates(auth({ sessionLogin: true }), { ...ctx, planChat: () => kept.planChat }), kept.front)?.candidate.id).toBe('claude-session:claude-sonnet-5');
  });

  it('marks the codex path with its own family glyph', () => {
    const out = candidates(auth({ codexLogin: true }), ctx);
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((c) => c.mark === '⬢')).toBe(true);
  });
});

describe('what a sign-in says it offers beyond the dated list (2026-09-16: "i see missing astra")', () => {
  afterEach(() => {
    setCatalog(EMPTY_CATALOG);
  });

  it('lists every model the plan login named, in the login’s own order, with the family glyph', () => {
    // The owner's machine: the codex catalog names five listable models; the dated list and the login's own
    // default account for two of them. The picker drew those two and nothing else — then drew the dated one first,
    // ahead of the newer models the login itself puts first (task row 58).
    setCatalog({ at: '2026-09-16', families: { 'codex-thread': ['gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5'] } });
    const out = candidates(auth({ codexLogin: true, codexModel: 'gpt-5.6-sol' }), ctx);
    expect(out.map((c) => c.id)).toEqual(['codex-thread:gpt-6-astra', 'codex-thread:gpt-5.6-sol', 'codex-thread:gpt-5.6-terra', 'codex-thread:gpt-5.6-luna', 'codex-thread:gpt-5.5']);
    expect(out.every((c) => c.mark === '⬢' && c.quota === 'plan')).toBe(true);
  });

  it('the login’s own default is a row after its list where the list does not name it', () => {
    setCatalog({ at: '2026-10-04', families: { 'codex-thread': ['gpt-6-astra', 'gpt-5.5'] } });
    expect(candidates(auth({ codexLogin: true, codexModel: null }), ctx).map((c) => c.id)).toEqual(['codex-thread:gpt-6-astra', 'codex-thread:gpt-5.5', 'codex-thread:default']);
  });

  it('a default the config names nowhere reasons as the CLI’s first choice — its catalog’s first row (row 63 review)', () => {
    setCatalog({ at: '2026-10-04', families: { 'codex-thread': ['gpt-6.1-sol', 'gpt-5.6-luna'] } });
    expect(answersOnOf('default', null)).toBe('gpt-6.1-sol');
    expect(answersOnOf('gpt-5.6-luna', null)).toBe('gpt-5.6-luna');
    expect(answersOnOf('gpt-5.6-sol', 'gpt-5.6-sol')).toBe('gpt-5.6-sol');
  });

  it('a model the login no longer names is gone, and one under a dated or windowed name is one row, not two', () => {
    // Opus 5.5 is in the dated list and not in this answer: a vendor that retires a model takes its row with it.
    setCatalog({ at: '2026-09-16', families: { 'claude-session': ['claude-opus-5', 'claude-fable-5', 'claude-sonnet-5', 'claude-haiku-4-5-20251001', 'claude-nova-6'] } });
    const out = candidates(auth({ sessionLogin: true }), ctx);
    expect(out.map((c) => c.short)).toEqual(['opus-5', 'fable-5', 'sonnet-5', 'haiku-4-5', 'nova-6']);
  });

  it('a login that answered nothing lists the dated rows: an empty answer is a door to look at, not an empty plan', () => {
    setCatalog({ at: '2026-10-04', families: { 'claude-session': [] } });
    expect(candidates(auth({ sessionLogin: true }), ctx).map((c) => c.short)).toEqual(['sonnet-5', 'opus-5-5', 'opus-5', 'fable-5', 'haiku-4-5']);
  });

  it('an API key lists what the key can call: the priced rows it still offers first, the rest pickable and marked unpriced', () => {
    // gpt-5-nano is priced and not on this key: no row, rather than one whose first call is refused.
    setCatalog({ at: '2026-09-16', families: { 'openai-api': ['gpt-7-new', 'gpt-5.6-luna'] } });
    const out = candidates(auth({ responsesKey: 'k' }), ctx);
    expect(out.map((c) => c.id)).toEqual(['openai-api:gpt-5.6-luna', 'openai-api:gpt-7-new']);
    expect(out.map((c) => c.priced)).toEqual([true, false]);
    expect(out.every((c) => c.quota === 'api')).toBe(true);
  });
});

describe('what the machine itself offers (D18: keys, plan logins, local tags, any OpenAI-compatible endpoint)', () => {
  afterEach(() => {
    setCatalog(EMPTY_CATALOG);
    setEndpoints([]);
  });

  it('every tag the local server has pulled is a row: $0, its own glyph, unpriced, on the same root the local worker opens', () => {
    const out = candidates(auth({ ollama: true, ollamaModels: ['qwen3:8b', 'gemma4:2b'] }), ctx);
    expect(out.map((c) => c.id)).toEqual(['ollama:qwen3:8b', 'ollama:gemma4:2b']);
    expect(out.every((c) => c.quota === 'local' && !c.priced && c.mark === '⌂' && c.sealed !== null)).toBe(true);
    expect(out.map((c) => c.short)).toEqual(['qwen3:8b', 'gemma4:2b']);
  });

  it('an endpoint of the developer’s own lists what it last answered, metered by someone else: unpriced whatever the name', () => {
    setEndpoints([{ name: 'local', url: 'http://local:8080/v1', key: 'none' }]);
    // A name the price table knows is still not the vendor's when another server serves it.
    setCatalog({ at: '2026-09-18', families: { 'openai-compat:local': ['llama-4', 'gpt-5-nano'] } });
    const out = candidates(auth({}), ctx);
    expect(out.map((c) => c.id)).toEqual(['openai-compat:local:llama-4', 'openai-compat:local:gpt-5-nano']);
    expect(out.every((c) => c.quota === 'api' && !c.priced && c.mark === '⬡')).toBe(true);
    expect(out[0]?.short).toBe('llama-4 @ local');
  });

  it('nothing is a row that detection did not find: a catalog entry for an endpoint nobody has, or a tag on a machine with none', () => {
    setCatalog({ at: '2026-09-18', families: { 'openai-compat:gone': ['llama-4'] } });
    expect(candidates(auth({ ollama: false, ollamaModels: [] }), ctx)).toEqual([]);
  });

  it('spentOn: nothing on a plan login or a local model, the table’s price on a priced key, and null where nobody here knows', () => {
    const u = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };
    expect(spentOn({ model: 'gpt-5-nano', quota: 'plan', priced: true }, u)).toBe(0);
    expect(spentOn({ model: 'qwen3:8b', quota: 'local', priced: false }, u)).toBe(0);
    expect(spentOn({ model: 'gpt-5-nano', quota: 'api', priced: true }, u)).toBeCloseTo(0.05);
    expect(spentOn({ model: 'gpt-5-nano', quota: 'api', priced: false }, u)).toBeNull();
    expect(spentOn({ model: 'gpt-7-new', quota: 'api', priced: true }, u)).toBeNull();
  });

  it('a priced call is billed by its own vendor’s count: the cache read inside the input on one, beside it on the other', () => {
    // The Messages API: `input_tokens` is the uncached remainder, both cache halves sit beside it — a million read at
    // $0.20 and a hundred sent at $4/M. Read the other vendor's way, this was -$3.80.
    expect(spentOn({ model: 'claude-opus-5-5', quota: 'api', priced: true }, { input: 100, output: 0, cacheRead: 1_000_000, cacheWrite: 0 })).toBeCloseTo(0.2004);
    // …and a five-minute cache write is billed at 1.25× the input price, where it was free.
    expect(spentOn({ model: 'claude-opus-5-5', quota: 'api', priced: true }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 1_000_000 })).toBeCloseTo(5);
    // The Responses API: the million read is inside `input`, so none of it is billed at the full price.
    expect(spentOn({ model: 'gpt-5-nano', quota: 'api', priced: true }, { input: 1_000_000, output: 0, cacheRead: 1_000_000, cacheWrite: 0 })).toBeCloseTo(0.005);
    // Row 79: from GPT-5.6 a write is inside `input` too, and billed at 1.25× the input price (OpenAI's prompt caching
    // guide, 2026-10-07) — a million written on gpt-5.6-luna is $0.25, where it was read as $0.20.
    expect(spentOn({ model: 'gpt-5.6-luna', quota: 'api', priced: true }, { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 1_000_000 })).toBeCloseTo(0.25);
    // …and before GPT-5.6 a write cost what a token sent costs: no price of its own, no charge on top.
    expect(spentOn({ model: 'gpt-5-nano', quota: 'api', priced: true }, { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 1_000_000 })).toBeCloseTo(0.05);
  });
});

describe('no call carrying Briefy’s own prompt goes out on the Claude plan login (S116, task row 106)', () => {
  afterEach(() => {
    setCatalog(EMPTY_CATALOG);
  });
  const never = (): Once => () => Promise.reject(new Error('never asked'));
  // Detection order as `candidates` has it: the Claude plan ahead of the ChatGPT plan, both ahead of nothing else here.
  const machine = (): readonly Candidate[] => candidates(auth({ sessionLogin: true, codexLogin: true, messagesKey: 'k' }), ctx);
  /** What front.ts puts its own calls to: every candidate through `forOwnPrompts`, sealed and not local. */
  const own = (): readonly Candidate[] => machine().map(forOwnPrompts).filter((c) => c.sealed !== null && c.quota !== 'local');
  const session = (c: { readonly id: string }): boolean => c.id.startsWith('claude-session:');

  it('shuts the plan login’s sealed door alone, and leaves its chat and every other login as they were', () => {
    const before = machine();
    expect(before.findIndex(session)).toBeLessThan(before.findIndex((c) => c.id.startsWith('codex-thread:')));
    for (const c of before) {
      const after = forOwnPrompts(c);
      expect(after.open).toBe(c.open);
      expect(after.quota).toBe(c.quota);
      if (session(c)) expect(after.sealed).toBeNull();
      else expect(after).toBe(c);
    }
  });

  it('a ChatGPT-plan supervisor’s climb never reaches the Claude plan, though it was detected first', () => {
    const supervisor = forOwnPrompts(machine().find((c) => c.id.startsWith('codex-thread:')) ?? machine()[0] ?? offlineCandidate());
    const rungs = chosenFirst(rungsOf(own(), never, supervisor), supervisor.id).map((r) => r.name);
    expect(rungs.length).toBeGreaterThan(0);
    expect(rungs.every((r) => r.startsWith('codex-thread:'))).toBe(true);
    // Without the shut door, the login alone keeps it on its own plan too.
    expect(rungsOf(machine(), never, supervisor).every((r) => r.name.startsWith('codex-thread:'))).toBe(true);
  });

  it('a Claude-plan supervisor gets no rung, no aside and no goal call: refused, never moved to another login', () => {
    const supervisor = forOwnPrompts(machine().find(session) ?? offlineCandidate());
    expect(session(supervisor)).toBe(true);
    expect(supervisor.sealed).toBeNull();
    expect(rungsOf(own(), never, supervisor)).toEqual([]);
    expect(own().some(session)).toBe(false);
  });

  it('says why the Claude plan is refused and what moves the calls, and keeps the tool-less refusal for the rest', () => {
    for (const c of machine()) {
      const said = unsealed(c.id);
      expect(said.startsWith(c.id)).toBe(true);
      expect(said).toContain('/role supervisor <model>');
      if (session(c)) {
        expect(said).toMatch(/Claude plan login, which is never used for Briefy.s own prompts/v);
        expect(said).toMatch(/picks a key or another vendor.s plan/v);
        expect(said).not.toContain('without tools');
      } else expect(said).toContain('cannot open a session without tools');
    }
  });

  it('a key supervisor’s climb stays on that key, and a goal’s quick door never picks the plan login', () => {
    setCatalog({ at: '2026-10-15', families: { 'anthropic-api': ['claude-opus-5-5', 'claude-haiku-4-5'] } });
    const supervisor = machine().find((c) => c.id === 'anthropic-api:claude-opus-5-5') ?? offlineCandidate();
    expect(supervisor.quota).toBe('api');
    expect(rungsOf(own(), never, supervisor).map((r) => r.name)).toEqual(['anthropic-api:claude-haiku-4-5', 'anthropic-api:claude-opus-5-5']);
    // The quick door (`goal-doors.ts`) read the smallest model signed in, a plan before a key: this key supervisor's small
    // calls went to the Claude plan, or with the ChatGPT plan beside it to codex-thread. It stays on the key now, with
    // or without the shut door.
    const keyAndPlans = candidates(auth({ sessionLogin: true, codexLogin: true, messagesKey: 'k' }), ctx);
    expect(quickest(keyAndPlans, supervisor).id).toBe('anthropic-api:claude-haiku-4-5');
    expect(quickest(own(), supervisor).id).toBe('anthropic-api:claude-haiku-4-5');
  });

  it('a ChatGPT-plan supervisor’s quick door stays on its plan: never the smaller model on a key, nor the Claude plan', () => {
    setCatalog({ at: '2026-10-15', families: { 'codex-thread': ['gpt-5.6-luna'], 'openai-api': ['gpt-5-nano'] } });
    const everything = candidates(auth({ sessionLogin: true, codexLogin: true, messagesKey: 'k', responsesKey: 'k' }), ctx);
    const supervisor = forOwnPrompts(everything.find((c) => c.id === 'codex-thread:gpt-5.6-luna') ?? offlineCandidate());
    expect(supervisor.id).toBe('codex-thread:gpt-5.6-luna');
    // The one model smaller than the supervisor's is on the OpenAI key: the quick door took it, a plan's call on a key.
    expect(everything.some((c) => c.id === 'openai-api:gpt-5-nano')).toBe(true);
    expect(quickest(everything, supervisor).id).toBe('codex-thread:gpt-5.6-luna');
    expect(quickest(everything.map(forOwnPrompts), supervisor).id).toBe('codex-thread:gpt-5.6-luna');
  });
});


describe('native models beside installed chat', () => {
  afterEach(() => { setCatalog(EMPTY_CATALOG); vi.restoreAllMocks(); });
  it.each([false, true])('keeps named native models available with own calls %s and opens the native route', (ownCalls) => {
    const models = ['gpt-6.1-sol', 'gpt-6-astra'];
    setCatalog({ at: '2026-11-12', families: { 'codex-native-thread': models, 'codex-thread': models } });
    const native = vi.spyOn(nativeChatModule, 'nativeChat').mockReturnValue(offlineCandidate().open());
    const installed = vi.spyOn(app, 'warmServer');
    const signIn = { command: '/usr/bin/env', args: ['CODEX_HOME=/private/profile', 'codex', 'login'] };
    const status = auth({ nativeCodex: ok(signIn) });
    const context = { ...ctx, ownCalls: () => ownCalls, cliBin: () => '/installed/codex' };
    const rows = candidates(status, context);
    const named = rows.filter((r) => r.id !== 'codex-native-thread:cli');
    expect(named.map((r) => r.model)).toEqual(models);
    expect(native).not.toHaveBeenCalled();
    for (const row of named) {
      expect(row.signIn).toEqual(signIn);
      expect(startingFront(candidates(status, context), row.id, { ownCalls, keepChat: '' })?.candidate.id).toBe(row.id);
      expect(rowOfWorker(rows, `codex-native:${row.model}`)).toBe(row.id);
      row.open();
      expect(native).toHaveBeenLastCalledWith(expect.objectContaining({ model: row.model, answersOn: row.model }));
    }
    expect(installed).not.toHaveBeenCalled();
    expect(nativePickerNotice(status, { enabled: true }, rows)).toBe('');
  });
  it('explains a separate instance without enabling its native login and retains exact errors', () => {
    setCatalog({ at: '2026-11-12', families: { 'codex-thread': ['gpt-6.1-sol'] } });
    const status = auth({ sessionLogin: true });
    const rows = candidates(status, ctx);
    expect(rows.every((r) => r.id.startsWith('claude-session:'))).toBe(true);
    expect(nativePickerNotice(status, { enabled: false }, rows)).toContain('Codex is installed but not offered here');
    // Codex's installed CLI already a row (first-time walk, 2026-11-28): nothing to explain.
    expect(nativePickerNotice(status, { enabled: false }, [...rows, { id: 'codex-native-thread:cli' }])).toBe('');
    expect(nativePickerNotice(status, { enabled: true }, rows)).toContain('Restart Briefy');
    expect(nativePickerNotice(auth({ nativeCodex: err('profile permission denied') }), { enabled: true }, [])).toBe('profile permission denied');
    expect(status.nativeCodex).toBeUndefined();
  });
});
