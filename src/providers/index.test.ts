import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEndpoints, type AuthStatus } from './auth.js';
import { answersOnOf, asYouIn, candidates, cliFace, frontPaid, legacyCandidates, spentOn, unavailableCliChats, type CandidateContext, OWN_CLI_CHAT } from './index.js';
import { EMPTY_CATALOG, setCatalog } from './catalog.js';
import { offlineCandidate } from './offline.js';
import { readConfig } from '../core/config.js';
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
import { answers } from './answers.js';
import { acpInstallation, acpProvider } from './acp.js';
import type { First } from './acp-first.js';
import * as bins from './cli-bins.js';
import type { OwnDoor, ChatRequest, StreamEvent } from './types.js';
import { acpAgent, acpProcess } from './acp-fixture.js';
import { inside } from '../core/files.js';
import { paths } from '../core/paths.js';
import { CURSOR_FIRST } from '../workers/cursor-own.js';
import { jailFor } from '../workers/jail.js';
import { homedir } from 'node:os';
import { claudeBinaryCandidates } from './claude-chat.js';
import { SHOWN_ROLES } from '../core/roles.js';
import { rowOfWorker, workerOfFront } from '../workers/adapter.js';
import { roomAdapters } from '../workers/index.js';
import { frameInput, frontList } from '../evals/frame-fixture.js';
import { planFrame } from '../ui/screens/frame.js';
import { compose, renderGrid } from '../engine/grid.js';
import { THEMES } from '../core/theme.js';
import { chooseFront, startingFront } from './front.js';
import { nativePickerNotice } from './logins.js';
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

  // A list of the CLIs alone would give a key that is on no row anywhere. A key's models stand beside the CLIs, and so
  // does a local model.
  it('offers the installed CLI connection, the models of a key that is on and a local model, opening no process while listing', async () => {
    const open = vi.spyOn(threads, 'codexThreadProvider');
    const connect = vi.spyOn(app, 'warmServer').mockResolvedValue(err('stand-in connection'));
    const released = vi.spyOn(app, 'releaseServer');
    const toolOwner = () => 'this-is-the-fronts-turn-owner-capability';
    const out = candidates(auth({ sessionLogin: true, codexLogin: true, nativeCodex: err('unused login'), responsesKey: 'test-key', ollamaModels: ['local'] }), { ...ctx, prefix: 'front instructions', cliBin: () => '/installed/codex', toolOwner });
    expect(out[0]?.id).toBe('codex-native-thread:cli');
    expect([...new Set(out.slice(1).map((c) => `${c.id.split(':')[0] ?? ''} ${c.quota}`))]).toEqual(['openai-api api', 'ollama local']);
    const onKey = out.filter((c) => c.quota === 'api');
    expect(onKey.length).toBeGreaterThan(0);
    expect(onKey.map((c) => workerOfFront(c.id)?.split(':')[0])).toEqual(onKey.map(() => 'raw-openai'));
    expect(workerOfFront('ollama:local')).toBe('raw-ollama:local');
    // Each key by itself: none, one vendor's, the other's — and a scripted login lists none of them.
    const listed = (status: Parameters<typeof auth>[0]): readonly string[] => [...new Set(candidates(auth(status), { ...ctx }).map((c) => c.id.split(':')[0] ?? ''))];
    expect([listed({}), listed({ messagesKey: 'test-key' }), listed({ messagesKey: 'test-key', responsesKey: 'test-key' }), listed({ messagesKey: 'test-key', scripted: true })]).toEqual([[], ['anthropic-api'], ['openai-api', 'anthropic-api'], []]);
    expect(candidates(auth({ messagesKey: 'test-key' }), { ...ctx }).map((c) => workerOfFront(c.id)?.split(':')[0])[0]).toBe('claude-code-key');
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
    // 2026-12-16: the pick's one-word check went through the chat's own door, which refuses a call with no turn behind
    // it, so every pick of Codex said it did not answer.
    await answers(candidate);
    const checked = open.mock.lastCall;
    expect(checked).toMatchObject([{ sealed: true }]);
    expect(checked).not.toMatchObject([{ native: { mcp: true } }]);
    expect([connect.mock.calls.length, released.mock.calls.length]).toEqual([2, 2]);
  });

  it('offers a row for each model the installed Codex listed, all of one chat, and none of them for a task', () => {
    setCatalog({ at: '2026-12-26', families: { 'acp:codex': ['gpt-x'] } });
    const rows = candidates(auth({}), { ...ctx, cliBin: () => '/installed/codex' });
    setCatalog(EMPTY_CATALOG);
    expect(rows.map(({ id, model, chat, saves }) => [id, model, chat, saves])).toEqual([[OWN_CLI_CHAT, 'default', OWN_CLI_CHAT, 'codex'], [`${OWN_CLI_CHAT}:gpt-x`, 'gpt-x', OWN_CLI_CHAT, 'codex']]);
    expect(rows.map((c) => workerOfFront(c.id))).toEqual([null, null]);
  });

  it('offers the cached installed plan CLI without a login probe or process during listing', async () => {
    const installed = vi.spyOn(bins, 'onPathAsync').mockResolvedValue('/installed/claude');
    const planBin = vi.fn(() => '/installed/claude');
    const rows = candidates(auth({}), { ...ctx, planBin });
    expect(rows.map(({ id, model, quota, sealed }) => ({ id, model, quota, sealed }))).toEqual([{ id: 'claude-binary:cli', model: 'default', quota: 'plan', sealed: null }]);
    expect(planBin).toHaveBeenCalledOnce();
    expect(installed).not.toHaveBeenCalled();
    // The installed CLI holds its own login: its row is not behind the plan-chat switch.
    expect(candidates(auth({}), { ...ctx, planChat: () => false, planBin }).map((r) => r.id)).toEqual(['claude-binary:cli']);
    // A row for each model its sign-in lists: the same installed CLI, and for a role that spawns, that CLI's worker on
    // that model. Its own row still names none.
    setCatalog({ at: '2026-11-23', families: { 'claude-session': ['claude-opus-5-5', 'claude-sonnet-5-5'] } });
    const listed = claudeBinaryCandidates({ ...ctx, planBin });
    setCatalog(EMPTY_CATALOG);
    expect(listed.map(({ id, short, quota }) => ({ id, short, quota }))).toEqual([{ id: 'claude-binary:cli', short: 'Claude Code · installed CLI', quota: 'plan' }, { id: 'claude-binary:claude-opus-5-5', short: 'opus-5-5', quota: 'plan' }, { id: 'claude-binary:claude-sonnet-5-5', short: 'sonnet-5-5', quota: 'plan' }]);
    expect(listed.map((c) => workerOfFront(c.id))).toEqual([null, 'claude-code:claude-opus-5-5', 'claude-code:claude-sonnet-5-5']);
    // A signed-out CLI's card names the command that signs it in, as a plan row's does.
    expect(new Set(listed.map((c) => [c.signIn?.command, ...(c.signIn?.args ?? [])].join(' ')))).toEqual(new Set(['claude auth login']));
    expect(rowOfWorker(listed, 'claude-code:claude-sonnet-5-5')).toBe('claude-binary:claude-sonnet-5-5');
    expect(rowOfWorker(listed, 'claude-code:claude-fable-5-2')).toBe('claude-binary:cli');
    expect(candidates(auth({ sessionLogin: true, codexLogin: true, nativeCodex: err('unused login') }), { ...ctx })).toEqual([]);
    expect(candidates(auth({ scripted: true }), { ...ctx, cliBin: () => '/installed/codex' })).toEqual([]);
    const unavailable = await unavailableCliChats();
    expect(unavailable).toContain('Claude Code — unavailable: CLI not installed');
    expect(await unavailableCliChats(rows.map((r) => r.id))).toContain('Claude Code — available: installed CLI · your plan');
    expect(unavailable).toContain('Cursor — unavailable: CLI not installed');
    expect(unavailable).toContain('Copilot — unavailable: CLI not installed');
    // Every CLI that only opens in a tab has its line, by its name.
    const inTabs = roomAdapters([]).filter((a) => a.capability.roomOnly === true).map((a) => cliFace(a.capability.id).name);
    expect(inTabs).toContain('Goose');
    for (const name of inTabs) expect(unavailable).toContain(`${name} — unavailable: `);
  });

  it('keeps a kept chat’s rows apart from the installed destinations, listing them without a process', () => {
    const open = vi.spyOn(threads, 'codexThreadProvider');
    const connect = vi.spyOn(app, 'warmServer');
    const installed = vi.fn(() => '/installed/codex');
    const acpBin = vi.fn((id: string) => (id === 'cursor' ? '/installed/agent' : '/installed/copilot'));
    const planBin = vi.fn(() => '/installed/claude');
    const status = auth({ sessionLogin: true, codexLogin: true, responsesKey: 'test-key', messagesKey: 'test-key', nativeCodex: ok({ command: 'fixture-sign-in', args: [] }), ollamaModels: ['local'] });
    const legacy = legacyCandidates(status, { ...ctx, cliBin: installed, acpBin, planBin });
    expect(installed).not.toHaveBeenCalled();
    expect(acpBin).not.toHaveBeenCalled();
    expect(planBin).not.toHaveBeenCalled();
    expect([...new Set(legacy.map((c) => c.id.split(':')[0]))]).toEqual(['openai-api', 'anthropic-api', 'claude-session', 'codex-thread', 'codex-native-thread', 'ollama']);
    expect(legacy.some((c) => c.id === 'ollama:local')).toBe(true);
    const legacyIds = new Set(legacy.map((c) => c.id));
    const destinations = candidates(status, { ...ctx, cliBin: installed, acpBin, planBin }).filter((c) => !legacyIds.has(c.id));
    expect(destinations.map((c) => c.id)).toEqual(['codex-native-thread:cli', 'acp:cursor', 'acp:copilot', 'claude-binary:cli']);
    // 2026-12-16: the card of a signed-out Cursor offered `l · sign in now` and could only say to use its own CLI.
    expect(destinations.map((c) => [c.signIn?.command, ...(c.signIn?.args ?? [])])).toEqual([['codex', 'login'], ['agent', 'login'], ['copilot', 'login'], expect.arrayContaining(['claude'])]);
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
it('sends no command that publishes where no card can be shown, and says so', async () => {
  const cli = acpProcess(), provider = acpProvider({ ...acpOptions(), front: 'copilot' });
  const events = await collectAcp(provider.stream(acpRequest({ bare: true, messages: [{ role: 'user', content: '/share gist' }] })));
  expect(events.map((e) => (e.type === 'delta' ? e.text : e.type))).toEqual([expect.stringContaining('was not sent to the CLI'), 'done']);
  expect(cli.calls.map((c) => c.method)).not.toContain('session/prompt');
  await provider.close();
});
/** An agent whose calls `permit` decides. */
const asking = (permit: OwnDoor['permit']) => ({ cli: acpProcess(), provider: acpProvider({ ...acpOptions(), own: { permit, forbid: () => null, seen: () => undefined, said: () => undefined } }) });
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
    const rows = candidates(auth({}), { ...ctx, acpBin: cli.binary });
    expect(rows.map((c) => [c.id, c.quota, c.sealed])).toEqual([['acp:cursor', 'plan', null], ['acp:copilot', 'plan', null]]);
    const unavailable = await unavailableCliChats(rows.map((c) => c.id));
    expect(unavailable).toContain('Cursor — available: installed CLI · your plan');
    expect(unavailable).toContain('Copilot — available: installed CLI · your plan');
    lookup.mockClear();
    await cli.ready();
    expect(lookup).not.toHaveBeenCalled();
  });

  it('starts Cursor’s program as it is when a chat opens, where an update has made Grok of the one found before', async () => {
    const folder = await tempDir(), agent = join(folder, 'agent'), older = join(folder, 'cursor-agent');
    const says = (file: string, words: string): Promise<void> => writeFile(file, `#!/bin/sh\necho '${words}'\n`, { mode: 0o755 });
    await Promise.all([says(agent, '2026.12.23-045d656'), says(older, '2026.12.23-045d656')]);
    vi.stubEnv('PATH', folder);
    const cli = acpInstallation();
    await cli.ready();
    const hook: string[] = [];
    const hooked: First = {
      ...CURSOR_FIRST,
      settles: () => { hook.push('asked'); return Promise.resolve(true); },
      enters: () => { hook.push('entered'); return Promise.resolve(ok({ close: () => Promise.resolve(ok(undefined)) })); },
    };
    const own: OwnDoor = { permit: () => Promise.resolve(null), forbid: () => null, seen: () => undefined, said: () => undefined };
    /** The program a chat found at the first look starts now, or what it says instead. */
    const started = async (): Promise<unknown> => {
      const stand = acpProcess(), provider = acpProvider({ ...acpOptions(), bin: agent, front: 'cursor', first: hooked, own });
      await provider.holds();
      const said = collectAcp(provider.stream(acpRequest()));
      const first = await Promise.race([stand.prompts.then(() => stand.spawn.mock.calls[0]?.[0]), said]);
      await provider.close();
      return first;
    };
    expect([cli.binary('cursor'), await started()]).toEqual([agent, agent]);
    await says(agent, 'grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]');
    await cli.ready();
    expect([cli.binary('cursor'), await started()]).toEqual([older, older]);
    expect(hook.splice(0)).toEqual(['asked', 'entered', 'asked', 'entered']);
    await says(older, 'grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]');
    await cli.ready();
    expect(cli.binary('cursor')).toBeNull();
    expect(JSON.stringify(await started())).toContain('is now Grok 2.0.25');
    // Grok is given no hook of Cursor's, and the user no question about one.
    expect(hook).toEqual([]);
  });

  it.each([['cursor', '/installed/agent', ['acp']], ['copilot', '/installed/copilot', ['--acp']]])('streams %s before prompt completion, hands only the private file to MCP and cleans up', async (front, bin, args) => {
    const cli = acpProcess();
    let owner = OWNER;
    const row = candidates(auth({}), { ...ctx, cwd: process.cwd(), prefix: 'front instructions', acpBin: (id) => id === front ? bin : null, toolOwner: () => owner })[0];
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
    // Kept for the next turn, its bridge told no turn's owner meanwhile; gone with the chat.
    expect(cli.child.kill).not.toHaveBeenCalled();
    expect(await readFile(file, 'utf8')).toBe('');
    await provider.close();
    expect(cli.child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    await expect(access(file)).rejects.toThrow();
    expect(cli.spawn).toHaveBeenCalledTimes(1);
  });

  /** A provider whose agent ends each prompt at once, and what it was sent. */
  const answering = () => {
    const prompts: unknown[] = [];
    const cli = acpAgent((m) => { prompts.push(m.params?.['prompt']); cli.send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } }); });
    const provider = acpProvider(acpOptions());
    return { cli, prompts, provider, say: (content: string) => collectAcp(provider.stream(acpRequest({ messages: [{ role: 'user', content }] }))) };
  };

  it('says a later line alone in the session it kept, and opens a new one that holds nothing where its process is gone', async () => {
    const { cli, prompts, provider, say } = answering();
    expect(await provider.holds()).toBe(false);
    expect((await say('one')).map((e) => e.type)).toEqual(['done']);
    expect(await provider.holds()).toBe(true);
    const before = provider.threadOf?.('sandbox');
    expect((await say('two')).map((e) => e.type)).toEqual(['done']);
    expect(cli.calls.map((c) => c.method)).toEqual(['initialize', 'session/new', 'session/prompt', 'session/prompt']);
    expect(JSON.stringify(prompts[0])).toContain('front instructions');
    expect(prompts[1]).toEqual([{ type: 'text', text: 'two' }]);
    expect(provider.threadOf?.('sandbox')).toBe(before);
    cli.child.emit('close');
    expect([await provider.holds(), provider.threadOf?.('sandbox') === before]).toEqual([false, false]);
    await provider.close();
  });

  it('says what the agent goes on to say with no line open, whole once it is quiet', async () => {
    const { cli, provider, say } = answering(), spoken: string[] = [];
    provider.speaks?.(() => (end) => { if ('words' in end) spoken.push(end.words); });
    await say('one');
    vi.useFakeTimers();
    try {
      cli.tool({ sessionUpdate: 'tool_call', toolCallId: 'b1', title: 'read the shell', kind: 'read', status: 'pending' });
      cli.chunk('the build ');
      cli.chunk('passed');
      await vi.advanceTimersByTimeAsync(1900);
      expect(spoken).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      expect(spoken).toEqual(['▸ read the shell\n\nthe build passed']);
    } finally { vi.useRealTimers(); }
    await provider.close();
  });

  it('says a round’s new line alone, never the turn’s earlier ones again', async () => {
    const { prompts, provider } = answering(), first = { role: 'user' as const, content: 'one' };
    await collectAcp(provider.stream(acpRequest({ messages: [first] })));
    await collectAcp(provider.stream(acpRequest({ messages: [first, { role: 'user', content: 'and now?' }] })));
    expect(prompts[1]).toEqual([{ type: 'text', text: 'and now?' }]);
    await provider.close();
  });

  it('has a session opened in the middle of a turn, after it was said to hold the chat, brought the chat on the next line', async () => {
    const { cli, provider, say } = answering();
    await provider.holds();
    await say('one');
    expect(await provider.holds()).toBe(true);
    cli.child.emit('close');
    answering();
    await say('two');
    expect(await provider.holds()).toBe(false);
    await say('three');
    expect(await provider.holds()).toBe(true);
    await provider.close();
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

  describe('after a turn that was stopped or failed', () => {
    const line = (content: string) => ({ role: 'user' as const, content });
    /** An agent whose prompts the test answers itself. */
    const byHand = () => {
      const prompts: { readonly id: unknown; readonly said: string }[] = [];
      const cli = acpAgent((m) => { prompts.push({ id: m.id, said: JSON.stringify(m.params?.['prompt']) }); });
      const provider = acpProvider(acpOptions());
      const say = (messages: ChatRequest['messages'], signal?: AbortSignal) => collectAcp(provider.stream(acpRequest({ messages }), signal));
      const prompted = (n: number) => vi.waitFor(() => { expect(prompts).toHaveLength(n); });
      const answer = (n: number, body: object) => { cli.send({ jsonrpc: '2.0', id: prompts[n]?.id, ...body }); };
      const sessions = () => cli.calls.filter((c) => c.method === 'session/new').length;
      /** A first line, said and then stopped with its prompt unanswered. */
      const stopped = async () => {
        const stop = new AbortController(), first = say([line('one')], stop.signal);
        await prompted(1);
        return { stop: () => { stop.abort(); }, first };
      };
      return { cli, provider, prompts, say, prompted, answer, sessions, stopped };
    };
    const ENDED = { result: { stopReason: 'end_turn' } };

    it.each([['as cancelled', { result: { stopReason: 'cancelled' } }], ['with an error', { error: { code: -32603, message: 'aborted' } }]])('says a line typed right after a stop once, in the same session, when the agent has answered the stop %s', async (_how, stopping) => {
      const a = byHand(), { stop, first } = await a.stopped();
      const spoke = vi.fn();
      a.provider.speaks?.(spoke);
      stop();
      expect((await first).map((e) => e.type)).toEqual(['error']);
      a.cli.chunk('half a word');
      const second = a.say([line('two')]);
      a.answer(0, stopping);
      await a.prompted(2);
      a.answer(1, ENDED);
      expect((await second).map((e) => e.type)).toEqual(['done']);
      expect(a.cli.calls.map((c) => c.method)).toEqual(['initialize', 'session/new', 'session/prompt', 'session/cancel', 'session/prompt']);
      expect(JSON.parse(a.prompts[1]?.said ?? '')).toEqual([{ type: 'text', text: 'two' }]);
      expect(a.cli.child.kill).not.toHaveBeenCalled();
      await a.provider.close();
      expect(spoke).not.toHaveBeenCalled();
    });

    it('ends the process of an agent that does not answer the stop, and says the next line once in a new session', async () => {
      const a = byHand(), { stop, first } = await a.stopped();
      vi.useFakeTimers();
      try {
        stop();
        await first;
        await vi.advanceTimersByTimeAsync(2900);
        expect(a.cli.child.kill).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(200);
      } finally { vi.useRealTimers(); }
      await vi.waitFor(() => { expect(a.cli.child.kill).toHaveBeenCalledOnce(); });
      expect(await a.provider.holds()).toBe(false);
      const second = a.say([line('two')]);
      await a.prompted(2);
      a.answer(1, ENDED);
      expect((await second).at(-1)?.type).toBe('done');
      expect([a.prompts.length, a.sessions()]).toEqual([2, 2]);
      await a.provider.close();
    });

    it('answers an open permission as cancelled at the stop, and one asked after it, and keeps the session', async () => {
      const card = Promise.withResolvers<string | null>(), permit = vi.fn(() => card.promise);
      const { cli, provider } = asking(permit);
      const stop = new AbortController(), result = collectAcp(provider.stream(acpRequest(), stop.signal));
      const prompt = await cli.prompts;
      const asks = (id: string) => cli.request(id, 'session/request_permission', { sessionId: 's1', toolCall: { toolCallId: id, title: 'run', kind: 'execute', rawInput: { command: 'pwd' } }, options: [{ kind: 'allow_once', optionId: 'once' }, { kind: 'reject_once', optionId: 'no' }] });
      const open = asks('open');
      await vi.waitFor(() => { expect(permit).toHaveBeenCalledOnce(); });
      stop.abort();
      expect((await open).result).toEqual({ outcome: { outcome: 'cancelled' } });
      await result;
      expect((await asks('late')).result).toEqual({ outcome: { outcome: 'cancelled' } });
      expect(permit).toHaveBeenCalledOnce();
      cli.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'cancelled' } });
      card.resolve(null);
      const next = collectAcp(provider.stream(acpRequest({ messages: [line('two')] })));
      await vi.waitFor(() => { expect(cli.calls.filter((c) => c.method === 'session/prompt')).toHaveLength(2); });
      expect(cli.child.kill).not.toHaveBeenCalled();
      await provider.close();
      await next;
    });

    it('says it lives while a card or a tool is open, however long, and not once neither is', async () => {
      const card = Promise.withResolvers<string | null>(), { cli, provider } = asking(() => card.promise);
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      try {
        const said: string[] = [], turn = (async () => { for await (const e of provider.stream(acpRequest())) said.push(e.type); })();
        const prompt = await cli.prompts, call = { toolCallId: 't1', title: 'npm test', kind: 'execute', rawInput: { command: 'npm test' } };
        const answered = cli.request('p1', 'session/request_permission', { sessionId: 's1', toolCall: call, options: [{ kind: 'allow_once', optionId: 'yes' }] });
        const beats = async (n: number): Promise<void> => { vi.advanceTimersByTime(660_000); await vi.waitFor(() => { expect(said).toHaveLength(n); }); };
        await beats(22);
        card.resolve(null);
        await answered;
        await beats(44);
        cli.tool({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
        // One more for the update itself, then nothing.
        await beats(45);
        cli.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } });
        await turn;
        expect(new Set(said)).toEqual(new Set(['alive', 'done']));
      } finally { vi.useRealTimers(); await provider.close(); }
    });

    it('keeps the session past a prompt that failed and never says its line again by itself; a first one that failed starts fresh', async () => {
      const a = byHand(), FAILED = { error: { code: -32603, message: 'the model is overloaded' } };
      const first = a.say([line('one')]);
      await a.prompted(1);
      a.answer(0, FAILED);
      expect((await first).map((e) => e.type)).toEqual(['error']);
      const again = a.say([line('two')]);
      await a.prompted(2);
      expect(a.sessions()).toBe(2);
      a.answer(1, ENDED);
      await again;
      const third = a.say([line('three')]);
      await a.prompted(3);
      a.answer(2, FAILED);
      expect((await third).map((e) => e.type)).toEqual(['error']);
      const fourth = a.say([line('four')]);
      await a.prompted(4);
      a.answer(3, ENDED);
      await fourth;
      expect(JSON.parse(a.prompts[3]?.said ?? '')).toEqual([{ type: 'text', text: 'four' }]);
      expect([a.prompts.length, a.sessions()]).toEqual([4, 2]);
      const [fifth, sixth] = [4, 5];
      for (const n of [fifth, sixth]) {
        const turn = a.say([line(String(n))]);
        await a.prompted(n + 1);
        a.answer(n, FAILED);
        await turn;
      }
      // Two in a row, and what the session holds may be why: the next line has a new one.
      expect(await a.provider.holds()).toBe(false);
      await a.provider.close();
    });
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
    const picturing = acpProvider(acpOptions()), events = await collectAcp(picturing.stream(acpRequest({ messages: pictures })));
    const blocks = z.array(z.record(z.string(), z.string())).parse(await prompted.promise);
    expect(blocks.slice(1)).toEqual([{ type: 'image', mimeType: 'image/png', data: 'aGk=' }, { type: 'image', mimeType: 'image/jpeg', data: 'eW8=' }]);
    expect(blocks[0]?.['type']).toBe('text');
    expect(blocks[0]?.['text']).toMatch(/look$/u);
    expect(blocks[0]?.['text']).not.toContain('aGk=');
    expect(events.at(-1)?.type).toBe('done');
    await picturing.close();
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
    expect((await cli.request('refused', 'session/request_permission', { ...params, toolCall: { ...params.toolCall, toolCallId: 'native2' }, options: [...params.options, { kind: 'reject_once', optionId: 'not-this' }] })).result).toEqual({ outcome: { outcome: 'selected', optionId: 'not-this' } });
    expect(permit).toHaveBeenCalledTimes(1);
    expect((await cli.request('fs', 'fs/read_text_file', { sessionId: 's1', path: '/private' })).error).toEqual({ code: -32601, message: 'Not offered here: use your own tools for this' });
    expect(cli.calls[0]?.params?.['clientCapabilities']).toEqual({});
    cli.send({ jsonrpc: '2.0', id: asked.id, result: { stopReason: 'end_turn' } });
    expect((await result).at(-1)).toMatchObject({ type: 'done' });
    await provider.close();
  });

  it('leaves Briefy’s own tools to Briefy’s dispatcher: no second card and no second row', async () => {
    const cli = acpProcess(), permit = vi.fn(() => Promise.resolve('asked')), forbid = vi.fn<(tool: string) => string | null>(() => null), seen = vi.fn(), said = vi.fn();
    const provider = acpProvider({ ...acpOptions(), own: { permit, forbid, seen, said } });
    const result = collectAcp(provider.stream(acpRequest())), prompt = await cli.prompts;
    const allowed = async (toolCallId: string, title: string, kind: string, asked = 'other'): Promise<unknown> => {
      const toolCall = { toolCallId, title, kind, rawInput: { command: 'pwd' } };
      cli.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', ...toolCall, status: 'pending' } } });
      return (await cli.request(toolCallId, 'session/request_permission', { sessionId: 's1', toolCall: { ...toolCall, title: title.replace('briefy-', ''), kind: asked }, options: [{ kind: 'allow_once', optionId: 'once' }] })).result;
    };
    const yes = { outcome: { outcome: 'selected', optionId: 'once' } }, no = { outcome: { outcome: 'cancelled' } };
    expect([await allowed('a', 'briefy-shell', 'execute'), await allowed('b', 'briefy: git', 'other')]).toEqual([yes, yes]);
    expect([permit.mock.calls.length, seen.mock.calls.length, said.mock.calls.length]).toEqual([0, 0, 0]);
    // The person's own rules bind them by their bare names, and a call they refuse is shown here.
    expect(forbid.mock.calls.map(([tool]) => tool)).toEqual(['shell', 'git']);
    forbid.mockReturnValueOnce('never read .env');
    expect(await allowed('e', 'briefy-shell', 'execute')).toEqual(no);
    expect(said).toHaveBeenCalledExactlyOnceWith('e', 'never read .env', true, true);
    expect([permit.mock.calls.length, seen.mock.calls.length]).toEqual([0, 1]);
    // Another server's tool, and a command that only bears the name, are asked of as before.
    expect([await allowed('c', 'other-git', 'other'), await allowed('d', 'briefy-git', 'execute', 'execute')]).toEqual([no, no]);
    expect(permit).toHaveBeenCalledTimes(2);
    cli.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } });
    expect((await result).at(-1)?.type).toBe('done');
    await provider.close();
  });

  it('answers a pick’s check with no turn behind it, and hands that process none of Briefy’s tools', async () => {
    const cli = acpProcess();
    const c = candidates(auth({}), { ...ctx, cwd: process.cwd(), acpBin: (id) => id === 'copilot' ? '/installed/copilot' : null }).find((x) => x.id === 'acp:copilot');
    if (c === undefined) throw new Error('no copilot row');
    const checked = answers(c), prompt = await cli.prompts;
    cli.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } });
    expect((await checked).ok).toBe(true);
    expect(cli.calls.find((m) => m.method === 'session/new')?.params?.['mcpServers']).toEqual([]);
  });

  it('shows its plan, a picture, a mode it moved to and a kind this build does not know, and nothing for the session’s bookkeeping', async () => {
    const cli = acpProcess(), provider = acpProvider({ ...acpOptions(), front: 'cursor' });
    const result = collectAcp(provider.stream(acpRequest())), prompt = await cli.prompts;
    cli.tool({ sessionUpdate: 'available_commands_update', availableCommands: [] });
    cli.tool({ sessionUpdate: 'usage_update', used: 10, size: 100 });
    cli.tool({ sessionUpdate: 'plan', entries: [{ content: 'read it', status: 'completed', priority: 'low' }, { content: 'fix it', status: 'in_progress', priority: 'high' }, { content: 'test it', status: 'pending', priority: 'low' }] });
    cli.tool({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', mimeType: 'image/png', data: 'AAAA' } });
    cli.tool({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' });
    cli.tool({ sessionUpdate: 'shiny_new', words: 'look' });
    cli.chunk('done');
    cli.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } });
    expect((await result).slice(0, -1)).toEqual([
      { type: 'unmodeled', kind: 'plan', text: '☑ read it\n▸ fix it\n☐ test it' },
      { type: 'unmodeled', kind: 'image', text: '{"type":"image","mimeType":"image/png","bytes":3}' },
      { type: 'unmodeled', kind: 'current_mode_update', text: '{"currentModeId":"plan"}' },
      { type: 'unmodeled', kind: 'shiny_new', text: '{"words":"look"}' },
      { type: 'delta', text: 'done' },
    ]);
    await provider.close();
  });

  it('refuses alone a call it cannot read, says why, and lets the turn go on', async () => {
    const cli = acpProcess(), said = vi.fn(), permit = vi.fn(() => Promise.reject(new Error('the door broke')));
    const provider = acpProvider({ ...acpOptions(), own: { permit, forbid: () => null, seen: () => undefined, said } });
    const result = collectAcp(provider.stream(acpRequest())), prompt = await cli.prompts;
    const once = { kind: 'allow_once', optionId: 'once' }, reject = { kind: 'reject_once', optionId: 'not-this' };
    const answer = async (id: string, toolCall: object, options: readonly object[]) => (await cli.request(id, 'session/request_permission', { sessionId: 's1', toolCall, options })).result;
    const refused = { outcome: { outcome: 'selected', optionId: 'not-this' } };
    expect(await answer('path', { toolCallId: 'path', title: 'change it', kind: 'edit' }, [once, reject])).toEqual(refused);
    expect(await answer('always', { toolCallId: 'always', title: 'run', kind: 'execute', rawInput: { command: 'pwd' } }, [{ kind: 'allow_always', optionId: 'always' }, reject])).toEqual(refused);
    expect(await answer('shape', { title: 'no id' }, [once, reject])).toEqual(refused);
    expect(permit).not.toHaveBeenCalled();
    expect(await answer('door', { toolCallId: 'door', title: 'run', kind: 'execute', rawInput: { command: 'pwd' } }, [once, reject])).toEqual(refused);
    expect(said.mock.calls.map((c: readonly unknown[]) => c.slice(0, 2))).toEqual([['path', expect.stringContaining('which file')], ['always', expect.stringContaining('allow this once')], ['door', 'the door broke']]);
    cli.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } });
    expect((await result).map((e) => e.type)).toEqual(['done']);
    await provider.close();
  });

  it('maps ACP kinds to existing call classes and refuses file operations whose paths are unknown', async () => {
    const permit = vi.fn(() => Promise.resolve(null));
    const { cli, provider } = asking(permit);
    const result = collectAcp(provider.stream(acpRequest()));
    const prompt = await cli.prompts;
    const cases = [
      { kind: 'execute', rawInput: { command: 'pwd' }, expected: { kind: 'shell', command: 'pwd' } },
      { kind: 'edit', rawInput: { path: '/repo/a' }, expected: { kind: 'edit', path: '/repo/a' } },
      { kind: 'delete', rawInput: { path: '/repo/a' }, expected: { kind: 'edit', path: '/repo/a', does: 'delete' } },
      { kind: 'move', rawInput: { path: '/repo/a' }, expected: { kind: 'edit', path: '/repo/a', does: { move: '/repo/a' } } },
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

  it.each(THEMES.flatMap((theme) => [80, 120].map((columns) => ({ theme, columns }))))('draws a kept chat’s rows without the installed binary, and the installed binary with motion ($theme, $columns)', ({ theme, columns }) => {
    const choices = legacyCandidates(auth({ sessionLogin: true, codexLogin: true, responsesKey: 'fixture-only', ollamaModels: ['fixture-local'] }), ctx);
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
    const enabled = candidates(auth({}), { ...ctx, cliBin: () => '/installed/codex', acpBin: () => '/installed/agent', planBin: () => '/installed/claude' });
    const installed = { ...frame, fronts: { ...fronts, fronts: enabled.map((c) => ({ id: c.id, model: c.model, short: c.short, mark: c.mark, quota: c.quota, priced: c.priced, selected: false })) }, ui: { ...frame.ui, motion: true } };
    const drawn = renderGrid(compose(planFrame(installed), { cols: columns, rows: 40, ground: '' })).join('\n');
    expect(drawn).toMatch(/\d\. Claude Code\s+✳/u);
    expect(drawn).not.toContain('· installed CLI');
    expect(drawn).not.toContain('fixture-local');
    // A worker chosen on a model the installed CLI runs lights its own row: a bar on the first CLI listed would read as
    // that one chosen. The roles are answered as the daemon does (`handlers.ts rowFor`).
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
  it('defaults a kept chat’s plan chat off: no plan-only candidates, and one setup line quoting the policy', async () => {
    const status = auth({ sessionLogin: true });
    const off = { prefix: ctx.prefix, cwd: ctx.cwd, tools: ctx.tools, dispatch: ctx.dispatch };
    expect(legacyCandidates(status, off)).toEqual([]);
    expect(legacyCandidates(status, { ...ctx, planChat: () => false })).toEqual([]);
    // The installed CLI's own row needs no switch.
    expect(candidates(status, { ...off, planBin: () => '/installed/claude' }).map((c) => c.id)).toEqual(['claude-binary:cli']);
    const choice = startingFront(legacyCandidates(status, off), null, { keepChat: 'keep', planLogin: true });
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
    const on = legacyCandidates(status, ctx).map((c) => c.id);
    const off = legacyCandidates(status, { ...ctx, planChat: () => false }).map((c) => c.id);
    expect(off).toEqual(on.filter((id) => !id.startsWith('claude-session:')));
    expect([...new Set(off.map((id) => id.split(':')[0]))]).toEqual(['openai-api', 'anthropic-api', 'codex-thread', 'ollama']);
  });

  it('fans an enabled Claude plan out to every model and preserves a saved choice from before the setting', async () => {
    const out = legacyCandidates(auth({ sessionLogin: true }), ctx);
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
    expect(chooseFront(legacyCandidates(auth({ sessionLogin: true }), { ...ctx, planChat: () => kept.planChat }), kept.front)?.candidate.id).toBe('claude-session:claude-sonnet-5');
  });

  it('marks the codex path with its own family glyph', () => {
    const out = legacyCandidates(auth({ codexLogin: true }), ctx);
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((c) => c.mark === '⬢')).toBe(true);
  });
});

describe('what a sign-in says it offers beyond the dated list', () => {
  afterEach(() => {
    setCatalog(EMPTY_CATALOG);
  });

  it('lists every model the plan login named, in the login’s own order, with the family glyph', () => {
    // The codex catalog names five listable models; the dated list and the login's own default account for two of them.
    // The picker draws all of them, and the newer models the login itself puts first stay ahead of the dated one.
    setCatalog({ at: '2026-09-16', families: { 'codex-thread': ['gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5'] } });
    const out = legacyCandidates(auth({ codexLogin: true, codexModel: 'gpt-5.6-sol' }), ctx);
    expect(out.map((c) => c.id)).toEqual(['codex-thread:gpt-6-astra', 'codex-thread:gpt-5.6-sol', 'codex-thread:gpt-5.6-terra', 'codex-thread:gpt-5.6-luna', 'codex-thread:gpt-5.5']);
    expect(out.every((c) => c.mark === '⬢' && c.quota === 'plan')).toBe(true);
  });

  it('the login’s own default is a row after its list where the list does not name it', () => {
    setCatalog({ at: '2026-10-04', families: { 'codex-thread': ['gpt-6-astra', 'gpt-5.5'] } });
    expect(legacyCandidates(auth({ codexLogin: true, codexModel: null }), ctx).map((c) => c.id)).toEqual(['codex-thread:gpt-6-astra', 'codex-thread:gpt-5.5', 'codex-thread:default']);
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
    const out = legacyCandidates(auth({ sessionLogin: true }), ctx);
    expect(out.map((c) => c.short)).toEqual(['opus-5', 'fable-5', 'sonnet-5', 'haiku-4-5', 'nova-6']);
  });

  it('a login that answered nothing lists the dated rows: an empty answer is a door to look at, not an empty plan', () => {
    setCatalog({ at: '2026-10-04', families: { 'claude-session': [] } });
    expect(legacyCandidates(auth({ sessionLogin: true }), ctx).map((c) => c.short)).toEqual(['sonnet-5', 'opus-5-5', 'opus-5', 'fable-5', 'haiku-4-5']);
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

describe('native models beside installed chat', () => {
  afterEach(() => { setCatalog(EMPTY_CATALOG); vi.restoreAllMocks(); });
  it('keeps named native models available and opens the native route', () => {
    const models = ['gpt-6.1-sol', 'gpt-6-astra'];
    setCatalog({ at: '2026-11-12', families: { 'codex-native-thread': models, 'codex-thread': models } });
    const native = vi.spyOn(nativeChatModule, 'nativeChat').mockReturnValue(offlineCandidate().open());
    const installed = vi.spyOn(app, 'warmServer');
    const signIn = { command: '/usr/bin/env', args: ['CODEX_HOME=/private/profile', 'codex', 'login'] };
    const status = auth({ nativeCodex: ok(signIn) });
    const context = { ...ctx, cliBin: () => '/installed/codex' };
    const rows = candidates(status, context);
    const named = rows.filter((r) => r.id !== 'codex-native-thread:cli');
    expect(named.map((r) => r.model)).toEqual(models);
    expect(native).not.toHaveBeenCalled();
    for (const row of named) {
      expect(row.signIn).toEqual(signIn);
      expect(startingFront(candidates(status, context), row.id, { keepChat: '' })?.candidate.id).toBe(row.id);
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

it('names the CLI a chat runs its commands in as the user, where the switch for their own work does not reach it', () => {
  expect(['codex-native-thread:cli', 'acp:cursor', 'acp:copilot:fast-1'].map(asYouIn)).toEqual(['the installed Codex CLI', 'Cursor', 'Copilot']);
  // A named model on that login looks only, with Briefy's tools.
  expect(['claude-binary:cli', 'codex-native-thread:gpt-b', 'codex-thread:gpt-b', 'openai-api:gpt-a', ''].map(asYouIn)).toEqual(['', '', '', '', '']);
});

// A CLI signed in with an API key was called a plan, by its row's quota alone.
it('says what pays for a chat model by the sign-in of the CLI it runs on, and neither a plan nor a key where that does not say', () => {
  const cli = { id: 'claude-binary:cli', quota: 'plan' } as const;
  expect([frontPaid(cli, { billing: 'api' }), frontPaid(cli, { billing: null }), frontPaid(cli, { billing: 'plan' }), frontPaid(cli)]).toEqual(['API key', 'billing not reported', 'plan', 'plan']);
  expect([frontPaid({ id: 'codex-native-thread:cli', quota: 'plan' }, { billing: null }), frontPaid({ id: 'codex-native-thread:cli', quota: 'plan' })]).toEqual(['billing not reported', 'ChatGPT']);
  expect([frontPaid({ id: 'openai-api:m', quota: 'api' }, { billing: 'plan' }), frontPaid({ id: 'ollama:m', quota: 'local' })]).toEqual(['API key', 'this machine']);
});
