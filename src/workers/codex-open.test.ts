// A Codex worker with no sandbox of Briefy's: the user's own Codex settings decide its calls, Briefy asks first at what it asks
// about whatever they say, and what Codex asks is the person's.
import type { ChildProcess, SpawnOptions as SpawnOptionsOf } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { faulted } from '../core/fault.js';
import { ok } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import type { PermissionRequest, SpawnOptions, WorkerEvent } from './adapter.js';
import { codexAdapterFor } from './codex.js';
import { untrustedLine } from './codex-checkout.js';
import { hookHash, hooksFileIn } from './codex-hooks.js';
import { accessCall, codexServerFor, codexServers, patchCall, shellCall, toolCall, type CodexServer } from './codex-server-fixture.js';
import { codexUnasked } from './codex-open.js';
import { rawSpawn, tempDir, until } from './fixture.js';
import { collectedWorkerEvents } from './native-fixture.js';
import { ownStarts } from './own-starts-fixture.js';
import { launchWith, terminalWith } from './terminal-env-fixture.js';

vi.mock('node:child_process', async (load) => {
  const { spawn, ...rest } = await load<typeof import('node:child_process')>();
  const standIn = (file: string, args: readonly string[], options: SpawnOptionsOf): ChildProcess => codexServerFor(args, options) ?? spawn(file, args, options);
  return { ...rest, spawn: standIn };
});
afterEach(() => { vi.restoreAllMocks(); });

const HOOKS_FILE = z.object({ hooks: z.object({ PreToolUse: z.tuple([z.object({ hooks: z.tuple([z.record(z.string(), z.unknown())]) })]) }) });
type Launch = Parameters<typeof launchWith>[0];
type Opened = { readonly worker: ReturnType<ReturnType<typeof codexAdapterFor>['spawn']>; readonly servers: readonly CodexServer[]; readonly cards: PermissionRequest[]; readonly cwd: string; readonly turn: () => Promise<readonly WorkerEvent[]> };
/** An open worker on a stand-in of its CLI: `reply` is the person's to each card, `launch` what Briefy asks about itself. */
const opened = async (script: Parameters<typeof codexServers>[0], { launch, reply = 'allow', ...over }: Partial<SpawnOptions> & { readonly launch?: Launch; readonly reply?: Awaited<ReturnType<SpawnOptions['onPermission']>> } = {}): Promise<Opened> => {
  const servers = codexServers(script), cards: PermissionRequest[] = [], cwd = over.cwd ?? await tempDir();
  const worker = codexAdapterFor(null).spawn({ ...rawSpawn({ cwd, onPermission: (req) => { cards.push(req); return Promise.resolve(reply); } }), vendorHome: await tempDir(), terminal: terminalWith(), asYou: launchWith(launch), ...over });
  onTestFinished(() => worker.close());
  return { worker, servers, cards, cwd, turn: () => collectedWorkerEvents(worker.send('go on')) };
};
/** What a turn tells the pane that no other event models. */
const rows = (events: readonly WorkerEvent[]): readonly string[] => events.flatMap((e) => (e.type === 'unmodeled' ? [e.text] : []));
/** What ends a start that is made again in the sandbox. */
const boxedFor = (why: string): unknown => { const said: unknown = expect.stringContaining(why); return { kind: 'sandbox', why: said }; };

describe('an open Codex worker’s thread', () => {
  it('runs on Codex’s defaults where the user set none, asks for no whole session, and says once which sandbox it is in', async () => {
    const { turn, servers, cards } = await opened({}), first = await turn(), second = await turn();
    expect(servers.map((s) => s.named('thread/start'))).toEqual([[expect.objectContaining({ approvalPolicy: 'on-request' })]]);
    expect(servers[0]?.named('turn/start')).toEqual([expect.objectContaining({ approvalPolicy: 'on-request' }), expect.objectContaining({ approvalPolicy: 'on-request' })]);
    expect([rows(first).join('\n'), rows(second)]).toEqual([expect.stringContaining('Codex’s sandbox mode is workspace-write, with no network until you allow it'), []]);
    expect([cards, first.at(-1)?.type]).toEqual([[], 'output']);
  });

  it('is told the context size set, on a new thread and on one taken up again, and none where none is set', async () => {
    onTestFinished(() => { holdSettings({}); });
    const plain = await opened({});
    await plain.turn();
    expect(JSON.stringify(plain.servers[0]?.named('thread/start'))).not.toContain('auto_compact');
    holdSettings({ '': { contextSize: 100_000 } });
    const fresh = await opened({});
    await fresh.turn();
    expect(fresh.servers[0]?.named('thread/start')).toMatchObject([{ config: { model_auto_compact_token_limit: 100_000 } }]);
    // The stand-in keeps one list of servers, emptied as the next worker opens.
    const again = await opened({}, { resume: 'thread-1' });
    await again.turn();
    expect(again.servers[0]?.named('thread/resume')).toMatchObject([{ config: { model_auto_compact_token_limit: 100_000 } }]);
  });

  it('runs on the approval policy the user set', async () => {
    const { turn, servers } = await opened({ config: { approval_policy: 'never' } });
    await turn();
    expect(servers[0]?.named('thread/start')).toEqual([expect.objectContaining({ approvalPolicy: 'never' })]);
  });

  it('asks about every call on manual, and changes nothing in a plan, for as long as the dial says so', async () => {
    const { worker, turn, servers } = await opened({}, { profile: 'manual' });
    await turn(); worker.dial?.('plan'); await turn(); worker.dial?.('auto-edits'); await turn();
    expect(servers[0]?.named('turn/start').map((p) => [p['approvalPolicy'], p['sandboxPolicy']])).toEqual([
      ['untrusted', undefined], ['on-request', { type: 'readOnly', networkAccess: false }], ['on-request', { type: 'workspaceWrite', networkAccess: false }],
    ]);
  });

  it('takes a saved thread up again in the sandbox mode the user’s settings name', async () => {
    const { turn, servers } = await opened({ config: { sandbox_mode: 'read-only' } }, { resume: 'thread-1' });
    await turn();
    expect(servers[0]?.named('thread/resume')).toEqual([expect.objectContaining({ threadId: 'thread-1', sandbox: 'read-only' })]);
  });

  it('gives its commands what git’s ask at a push needs, whatever variables the user’s settings keep', async () => {
    const launch: Launch = { start: () => Promise.resolve({ env: { GIT_MARK: 'asks' }, done: () => undefined }) };
    const { turn, servers } = await opened({ config: { shell_environment_policy: { include_only: ['PATH'] } }, calls: [shellCall('echo "mark:$GIT_MARK"')] }, { launch });
    await turn();
    expect(servers[0]?.said).toEqual(['mark:asks\n']);
    expect(servers[0]?.named('thread/start')).toMatchObject([{ config: { shell_environment_policy: { set: { GIT_MARK: 'asks' }, include_only: ['PATH', 'GIT_MARK'] } } }]);
  });

  it.each([
    { where: 'the network is on in its sandbox', config: { sandbox_workspace_write: { network_access: true, writable_roots: ['/cache'] } }, given: (at: string) => ({ sandbox_workspace_write: { writable_roots: ['/cache', at] } }) },
    { where: 'its permission profile has the network on', config: { default_permissions: 'mine', permissions: { mine: { network: { enabled: true } } } }, given: (at: string) => ({ permissions: { mine: { filesystem: { [at]: 'write' } } } }) },
  ])('may write in the folder git asks from where $where', async ({ config, given }) => {
    const asksIn = realpathSync(await tempDir()), { turn, servers } = await opened({ config }, { launch: { start: () => Promise.resolve({ env: {}, asksIn, done: () => undefined }) } });
    await turn();
    expect(servers[0]?.named('thread/start')).toMatchObject([{ config: given(asksIn) }]);
  });

  it.each([{}, { sandbox_mode: 'read-only', sandbox_workspace_write: { network_access: true } }])('is given no more to write where its commands have no network: %o', async (config) => {
    const { turn, servers } = await opened({ config }, { launch: { start: () => Promise.resolve({ env: {}, asksIn: '/asks', done: () => undefined }) } });
    await turn();
    expect(JSON.stringify(servers[0]?.named('thread/start'))).not.toContain('/asks');
  });

  it('is not opened where git asks from a hooks folder and its home sets a permission profile', async () => {
    const vendorHome = await tempDir(), repo = await tempDir();
    await writeFile(join(vendorHome, 'config.toml'), '[permissions.mine.network]\nenabled = true\n');
    const { turn, servers } = await opened({}, { repo, vendorHome, launch: { hooksFolder: true } });
    expect((await turn()).flatMap((e) => (e.type === 'error' ? [e.cause] : []))).toEqual([boxedFor('a permission profile set in')]);
    expect(servers.flatMap((s) => s.named('thread/start'))).toEqual([]);
    expect(codexUnasked.why(repo)).toContain('a permission profile set in');
  });

  it.each([
    { where: 'a setting above it keeps variables from its commands', script: { layers: [{ name: { type: 'legacyManagedConfigTomlFromFile', file: '/etc/codex/managed_config.toml' }, config: { shell_environment_policy: { include_only: ['PATH'] } } }] }, why: '/etc/codex/managed_config.toml' },
    { where: 'its hook is switched off', script: { unrun: { enabled: false, trustStatus: 'trusted' } }, why: 'Briefy’s own hook' },
    { where: 'its hook is not trusted', script: { unrun: { enabled: true, trustStatus: 'untrusted' } }, why: 'Briefy’s own hook' },
    { where: 'its hook cannot say which folder a command runs in', script: { version: '0.165.0' }, why: 'Codex 0.165.0 does not tell Briefy which folder' },
  ])('is not opened where $where: its next start in that repository is in the sandbox', async ({ script, why }) => {
    const repo = await tempDir(), { turn, servers } = await opened(script, { repo });
    expect(codexUnasked.why(repo)).toBeNull();
    expect((await turn()).flatMap((e) => (e.type === 'error' ? [[e.message, e.cause]] : []))).toEqual([[expect.stringContaining(why), boxedFor(why)]]);
    expect(servers.flatMap((s) => s.named('thread/start'))).toEqual([]);
    expect([codexUnasked.why(repo), codexUnasked.why('/another')]).toEqual([expect.stringContaining(why), null]);
  });

  it('has the line Briefy puts before its commands allowed by a rule of its home, so that Codex asks about none for it', async () => {
    const vendorHome = await tempDir(), { turn } = await opened({}, { vendorHome, terminal: terminalWith({ JAVA_HOME: '/opt/jdk' }) });
    await turn();
    expect(await readFile(join(vendorHome, 'rules', 'briefy-first-line.rules'), 'utf8')).toContain('decision="allow"');
  });

  it.each([{ thread: 'a new thread', saved: {} }, { thread: 'a saved one', saved: { resume: 'thread-1' } }])('is given the hook’s trust and the checkout’s distrust after `app-server`, for $thread', async ({ saved }) => {
    const vendorHome = await tempDir(), { turn, servers, cwd } = await opened({}, { ...saved, vendorHome });
    await turn();
    const args = servers[0]?.args ?? [], at = args.indexOf('app-server');
    const given = args.flatMap((arg, i) => (args[i - 1] === '-c' && /^(?:hooks|projects)=/u.test(arg) ? [[i > at, arg]] : []));
    const { hooks: { PreToolUse: [{ hooks: [handler] }] } } = HOOKS_FILE.parse(JSON.parse(await readFile(hooksFileIn(vendorHome), 'utf8')));
    const trust = `hooks={"state" = {${JSON.stringify(`${realpathSync(hooksFileIn(vendorHome))}:pre_tool_use:0:0`)} = {"trusted_hash" = ${JSON.stringify(hookHash('PreToolUse', handler))}, "enabled" = true}}}`;
    expect(given).toEqual([[true, trust], [true, untrustedLine(cwd)]]);
    // The launcher, which is what stands before the subcommand, holds neither.
    expect(await readFile(args[at - 1] ?? '', 'utf8')).not.toMatch(/hooks=|projects=/u);
  });

  it('opens on the first Codex whose hook names the folder', async () => {
    const { turn, servers } = await opened({ version: '0.166.0' });
    await turn();
    expect(servers).toHaveLength(1);
  });

  it('names a tool server of the user’s that did not start', async () => {
    const { turn } = await opened({ during: (tell) => { tell('mcpServer/startupStatus/updated', { name: 'docs', status: 'failed', error: 'no such file' }); } });
    expect(rows(await turn()).join('\n')).toContain('the tool server “docs” did not start here: no such file');
  });
});

describe('Codex workers of one repository that start at once', () => {
  it('are each in the sandbox for what their own start could not read, and open where theirs could', async () => {
    const repo = await tempDir(), scripts: Readonly<Record<string, Parameters<typeof codexServers>[0]>> = { b: { version: null }, c: { fails: 'config/read' } };
    let before: Promise<unknown> = Promise.resolve();
    // One at a time: the stand-in follows one script. No task starts again before the last of them is over.
    const starts = ownStarts(repo, codexAdapterFor(null), (taskId) => {
      const turn = before.then(async () => (await (await opened(scripts[taskId] ?? {}, { repo })).turn()).at(-1));
      before = turn;
      return turn.then((last) => (last?.type === 'error' ? faulted(last.message, { cause: last.cause }) : ok(null)));
    });
    const OPEN = { ran: ['open'], kept: [] }, again = (why: string): unknown => ({ ran: ['open', 'sandboxed'], kept: [expect.stringContaining(why)] });
    expect(await starts.atOnce(['a', 'b', 'c'])).toEqual([OPEN, again('Codex did not say its version'), again('Codex did not say which settings it runs under')]);
    expect(await starts.atOnce(['later'])).toEqual([OPEN]);
  });
});

describe('the calls of an open Codex worker', () => {
  it('ask nobody where neither Codex nor Briefy asks', async () => {
    const { turn, servers, cards } = await opened({ calls: [shellCall('echo ran')] }, { launch: { first: () => Promise.resolve(false) } });
    await turn();
    expect([servers[0]?.said, cards]).toEqual([['ran\n'], []]);
  });

  it('are asked about where Briefy’s own reading of them fails, as calls that Codex’s own check decides', async () => {
    const { turn, servers, cards } = await opened({ calls: [shellCall('echo ran')] }, { launch: { first: () => Promise.reject(new Error('unread')) } });
    await turn();
    expect(cards.map((c) => [c.input, c.cliDecidesNow])).toEqual([[{ command: 'echo ran' }, true]]);
    expect(servers[0]?.said).toEqual(['ran\n']);
  });

  it('put what Codex asks to the person as the model wrote it, with Codex’s reason and the host it wants to reach', async () => {
    const { turn, servers, cards } = await opened({ calls: [shellCall('echo ran', { reason: 'it writes outside the folder', networkApprovalContext: { host: 'example.com' } })] });
    await turn();
    expect(cards.map((c) => [c.tool, c.input, c.what])).toEqual([['Bash', { command: 'echo ran' }, expect.stringMatching(/reach example\.com.*writes outside the folder/u)]]);
    expect(servers[0]?.said).toEqual([JSON.stringify({ decision: 'accept' }), 'ran\n']);
  });

  it.each([
    { reply: 'session' as const, decision: 'acceptForSession' }, { reply: 'allow' as const, decision: 'accept' }, { reply: 'deny' as const, decision: 'decline' },
  ])('pass the person’s $reply on to Codex as $decision', async ({ reply, decision }) => {
    const { turn, servers, cards } = await opened({ calls: [patchCall('a.txt')] }, { reply });
    await turn();
    expect(servers[0]?.said).toEqual([JSON.stringify({ decision })]);
    expect(cards.map((c) => [c.tool, c.lasts?.session])).toEqual([['Edit', expect.stringContaining('until this worker’s session ends')]]);
  });

  it('offer no lasting answer where Codex takes none', async () => {
    const { turn, cards } = await opened({ calls: [toolCall('docs', 'search'), shellCall('echo ran', { availableDecisions: ['accept', 'decline'] })] });
    await turn(); await turn();
    expect(cards.map((c) => [c.tool, c.lasts])).toEqual([['mcp__docs__search', undefined], ['Bash', undefined]]);
  });

  it('are asked about by Briefy first, and a yes there answers Codex’s own ask of the same call', async () => {
    const { turn, servers, cards } = await opened({ calls: [shellCall('echo pushed', {})] }, { launch: { first: () => Promise.resolve(true), asked: (_call, req) => Promise.resolve({ ...req, what: 'it pushes' }) } });
    await turn();
    expect(cards.map((c) => [c.what, c.blastRadius])).toEqual([['it pushes', expect.stringContaining('a yes also lets Codex run this command as it asked to, outside its own sandbox where it asks for that')]]);
    expect(servers[0]?.said).toEqual([JSON.stringify({ decision: 'accept' }), 'pushed\n']);
  });

  it.each([
    { part: 'its deletion alone', asks: (kind: string) => kind === 'shell', shown: ['Bash', 'Edit', 'Edit'], also: false, both: 2 },
    { part: 'every part of it', asks: () => true, shown: ['Edit', 'Bash'], also: true, both: 0 },
  ])('of a patch that Codex asks about are the person’s but where Briefy asked about all of it: $part', async ({ asks, shown, also, both }) => {
    const { turn, servers, cards } = await opened({ calls: [patchCall('a.txt', '/mine/old.txt')] }, { launch: { first: (_id, call) => Promise.resolve(asks(call.kind)) } });
    await turn();
    expect([cards.map((c) => c.tool), cards[0]?.blastRadius.includes('a yes also lets Codex')]).toEqual([shown, also]);
    expect(cards.filter((c) => ['a.txt', '/mine/old.txt'].every((file) => c.what.includes(file)))).toHaveLength(both);
    expect(servers[0]?.said).toEqual([JSON.stringify({ decision: 'accept' })]);
  });

  it.each([
    { what: 'the host it reaches', asks: [{ networkApprovalContext: { host: 'example.com' } }], says: 'reach example.com' },
    { what: 'the access it wants beside its sandbox', asks: [{ reason: 'it writes a cache', additionalPermissions: { fileSystem: { write: ['/cache'] } } }], says: '"/cache"' },
    { what: 'a part of it that Codex asks about apart', asks: [{ reason: 'one step of it', approvalId: 'step-1' }], says: 'one step of it' },
    { what: 'a second ask about it', asks: [{}, { reason: 'try again without the sandbox' }], says: 'try again without the sandbox' },
  ])('put $what to the person after a yes on Briefy’s own card', async ({ asks, says }) => {
    const { turn, servers, cards } = await opened({ calls: [shellCall('echo pushed', ...asks)] }, { launch: { first: () => Promise.resolve(true) } });
    await turn();
    expect(cards.map((c) => c.what)).toEqual([expect.not.stringContaining(says), expect.stringContaining(says)]);
    expect(servers[0]?.said).toEqual([...asks.map(() => JSON.stringify({ decision: 'accept' })), 'pushed\n']);
  });

  it('put each later ask about a call to the person too, where its first one named a host', async () => {
    const { turn, cards } = await opened({ calls: [shellCall('echo pushed', { networkApprovalContext: { host: 'example.com' } }, {})] }, { launch: { first: () => Promise.resolve(true) } });
    await turn();
    expect(cards).toHaveLength(3);
  });

  it('put a command that Codex lets a person alone allow to the person once each time, with its reason', async () => {
    const human = { kind: 'humanCommand', approvalId: 'one', reason: 'a rule of this computer', availableDecisions: ['accept', 'decline', 'cancel'] };
    const { turn, servers, cards } = await opened({ calls: [shellCall('echo ran', human)] }, { launch: { first: () => Promise.resolve(true) } });
    await turn();
    expect(cards.slice(1).map((c) => [c.what, c.lasts])).toEqual([[expect.stringContaining('a rule of this computer'), undefined]]);
    expect(servers[0]?.named('initialize')).toMatchObject([{ capabilities: { experimentalApi: true, requiredHumanApproval: true } }]);
  });

  it.each([{ reply: 'allow' as const, given: { network: { enabled: true } } }, { reply: 'deny' as const, given: {} }])('give the access its model asks for until the turn ends on $reply', async ({ reply, given }) => {
    const { turn, servers, cards } = await opened({ calls: [accessCall({ network: { enabled: true } }, 'to install')] }, { reply });
    await turn();
    expect(cards.map((c) => [c.what, c.lasts])).toEqual([[expect.stringMatching(/network.*to install; until this turn ends/u), undefined]]);
    expect(servers[0]?.said).toEqual([JSON.stringify({ permissions: given, scope: 'turn' })]);
  });

  it('do not run where the person says no to Briefy, whatever Codex’s own check would say', async () => {
    const { turn, servers } = await opened({ calls: [shellCall('echo pushed')] }, { reply: 'deny', launch: { first: () => Promise.resolve(true) } });
    await turn();
    expect(servers[0]?.said).toEqual([expect.not.stringContaining('pushed')]);
  });

  it('are held to the never-rules before anybody is asked', async () => {
    const { turn, servers, cards } = await opened({ calls: [shellCall('npm publish', {})] }, { forbid: () => 'never run npm publish' });
    await turn();
    expect([servers[0]?.said, cards]).toEqual([[expect.stringContaining('never run npm publish')], []]);
  });

  it('reach the person from its sub-agents’ threads too', async () => {
    const { turn, servers, cards } = await opened({ by: 'thread-2', calls: [shellCall('echo ran', {})] });
    await turn();
    expect([servers[0]?.said, cards.length]).toEqual([[JSON.stringify({ decision: 'accept' }), 'ran\n'], 1]);
  });
});

describe('an open Codex worker that is stopped', () => {
  /** A turn whose Codex was asked `silent` and never answers it. */
  const stuckAt = async (silent: string) => {
    const { worker, servers } = await opened({ silent }), stop = new AbortController(), turn = collectedWorkerEvents(worker.send('go on', stop.signal));
    expect(await until(() => (servers[0]?.named(silent).length ?? 0) > 0, 20_000)).toBe(true);
    return { worker, servers, stop, turn };
  };

  it.each([
    { silent: 'thread/start', next: 'thread/start' },
    { silent: 'turn/start', next: 'thread/resume' },
    { silent: 'thread/backgroundTerminals/clean', next: 'thread/resume' },
  ])('ends its turn as any stopped one though its Codex never answers $silent, and goes on with $next', async ({ silent, next }) => {
    const { worker, servers, stop, turn } = await stuckAt(silent);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // Not stopped, it is waited for however slow it is.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(servers[0]?.exitCode).toBeNull();
      stop.abort();
      await vi.advanceTimersByTimeAsync(9_000);
      expect(servers[0]?.exitCode).toBeNull();
      await vi.advanceTimersByTimeAsync(1_000);
    } finally { vi.useRealTimers(); }
    const events = await turn;
    expect(events.filter((e) => e.type === 'error')).toEqual(silent === 'thread/backgroundTerminals/clean' ? [] : [{ type: 'error', message: 'interrupted' }]);
    expect([servers.length, servers[0]?.exitCode]).toEqual([1, 0]);
    const again = codexServers({});
    expect((await collectedWorkerEvents(worker.send('go on'))).at(-1)).toMatchObject({ type: 'output' });
    expect(again[0]?.named(next)).toHaveLength(1);
  });

  it('leaves the Codex of another worker alone', async () => {
    const one = await opened({}), first = (await one.turn(), one.servers[0]), { servers, stop, turn } = await stuckAt('turn/start');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try { stop.abort(); await vi.advanceTimersByTimeAsync(10_000); } finally { vi.useRealTimers(); }
    await turn;
    expect([first?.exitCode, servers[0]?.exitCode]).toEqual([null, 0]);
  });
});

describe('what an open Codex worker leaves running', () => {
  it('ends with its turn: its sub-agents’ turns and the commands left in the background', async () => {
    const { turn, servers } = await opened({ during: (tell) => { tell('turn/started', { threadId: 'thread-2', turn: { id: 'turn-2' } }); } });
    await turn();
    expect(servers[0]?.named('turn/interrupt')).toEqual([{ threadId: 'thread-2', turnId: 'turn-2' }]);
    expect(servers[0]?.named('thread/backgroundTerminals/clean').map((p) => p['threadId'])).toEqual(expect.arrayContaining(['thread-1', 'thread-2']));
  });

  it('ends with the worker: its Codex, and what its commands were started with', async () => {
    const done = vi.fn(), { worker, turn, servers } = await opened({}, { launch: { start: () => Promise.resolve({ env: {}, done }) } });
    await turn();
    expect([servers[0]?.exitCode, done.mock.calls.length]).toEqual([null, 0]);
    await worker.close();
    expect([servers[0]?.exitCode, done.mock.calls.length]).toEqual([0, 1]);
  });
});
