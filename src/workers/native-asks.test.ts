// The native thread's asks, answered as Briefy's rules read them. The shapes are the pinned runtime's (0.163.0), as a
// stand-in model drove them on 2026-11-16 (`native-asks.ts`): a command's own line, a change's absolute paths in the item
// that starts before it asks, a context tool's question named by its call.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Profile } from '../core/profile.js';
import { err, ok } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { Answerer, AppServer, Notice } from '../providers/codex-app.js';
import type { Decision, Forbid, PermissionRequest, SpawnOptions, WorkerEvent } from './adapter.js';
import { describePermission } from './describe.js';
import { fixtureRepo, rawSpawn, tempDir } from './fixture.js';
import { keepingHead } from './head-guard.js';
import { openNativeLease, retireNativeLease } from './native-lease.js';
import { nativeAsks } from './native-asks.js';
import { nativeTurn } from './native-turn.js';
import { nativeBrowser } from './native-browser.js';
import { eyeDriveFixture, screenshotFixture } from './browser-fixture.js';
import { scriptedNativeServer, underSettings } from './native-fixture.js';
import * as slots from './native-slot.js';
import { taskConstraints } from './task-constraints.js';
import { launchWith, terminalWith } from './terminal-env-fixture.js';
import { remotePair } from '../tools/fixture.js';
import { openGate } from '../tools/open-run-fixture.js';
import { workerLaunch } from '../tools/worker-launch.js';

afterEach(() => { vi.restoreAllMocks(); });

const ROOT = '/work/checkout';
const THREAD = 'thread-1';
type Params = Readonly<Record<string, unknown>>;

/** The server's two channels for one thread, held where a test can drive them; `heard` is null once nobody listens. */
const channels = () => {
  const listeners = new Set<(n: Notice) => void>();
  const held: { readonly heard: ((n: Notice) => void) | null; answer: Answerer | null } = {
    get heard() { return listeners.size === 0 ? null : (n: Notice) => { for (const on of listeners) on(n); }; },
    answer: null,
  };
  const call = vi.fn<AppServer['call']>(() => Promise.resolve(ok({})));
  const server = scriptedNativeServer({
    call: underSettings(call),
    listen: (_id, on) => { listeners.add(on); return () => { listeners.delete(on); }; },
    asks: (_id, on) => { held.answer = on; return () => { held.answer = null; }; },
  });
  return { server, held, call, ask: (method: string, p: Params) => held.answer?.(method, { threadId: THREAD, ...p }) ?? Promise.resolve('unanswered') };
};

/** A worker's `forbid` as the pool composes it: the owner's rules (`owner`), the guarded file, the HEAD guard. */
const thread = (owner: Forbid = () => null, over: Partial<SpawnOptions> = {}) => {
  const rules = vi.fn(owner);
  const lines = taskConstraints();
  lines.guard('7', 'src/kept.ts');
  const c = channels();
  const { unasked: close } = nativeAsks(c.server, THREAD, { ...rawSpawn({ cwd: ROOT, onPermission: () => Promise.resolve('allow') }), forbid: keepingHead(ROOT, lines.holding(ROOT, () => '7', rules)), ...over });
  const started = (item: Params): void => { c.held.heard?.({ method: 'item/started', params: { threadId: THREAD, item } }); };
  return { ...c, rules, close, started };
};

const command = (itemId: string, line: string): Params => ({ kind: 'command', itemId, command: `/bin/zsh -c '${line}'`, commandActions: [{ type: 'unknown', command: line }] });
const change = (id: string, path: string, moved: string | null = null): Params => ({ type: 'fileChange', id, status: 'inProgress', changes: [{ path: join(ROOT, path), kind: { type: 'update', move_path: moved === null ? null : join(ROOT, moved) }, diff: '' }] });
const toolQuestion = (call: string): Params => ({ id: `mcp_tool_call_approval_${call}`, options: [{ label: 'Allow' }, { label: 'Cancel' }] });
const toolAsk = (call: string): Params => ({ itemId: call, questions: [toolQuestion(call)] });
const COMMAND = 'item/commandExecution/requestApproval';
const CHANGE = 'item/fileChange/requestApproval';
const QUESTION = 'item/tool/requestUserInput';
const ELICIT = 'mcpServer/elicitation/request';

describe('the native thread’s asks', () => {
  it('declines a move of HEAD and accepts an ordinary command, asking the owner’s rules once each', async () => {
    const t = thread();
    expect(await t.ask(COMMAND, command('call_1', 'git switch main'))).toEqual({ decision: 'decline' });
    expect(await t.ask(COMMAND, command('call_2', 'ls'))).toEqual({ decision: 'accept' });
    expect(t.rules.mock.calls).toEqual([['Bash', { command: "/bin/zsh -c 'git switch main'" }, undefined], ['Bash', { command: "/bin/zsh -c 'ls'" }, undefined]]);
  });

  it('puts a command run in another folder to the rules with that folder, and reads the checkout’s own HEAD from there', async () => {
    const t = thread(), asked = [['call_1', 'git switch main', join(ROOT, 'src')], ['call_2', 'git switch main', '/other/it’s one'], ['call_3', 'ls', ROOT]] as const;
    expect(await Promise.all(asked.map(([id, line, cwd]) => t.ask(COMMAND, { ...command(id, line), cwd })))).toEqual([{ decision: 'decline' }, { decision: 'accept' }, { decision: 'accept' }]);
    expect(t.rules.mock.calls.map(([, input]) => input)).toEqual([{ command: `cd '${ROOT}/src' && git switch main` }, { command: "cd '/other/it’s one' && git switch main" }, { command: "/bin/zsh -c 'ls'" }]);
  });

  it('reads a command’s folder as the disk has it, by its very name', async () => {
    const at = realpathSync(await tempDir()), work = join(at, 'work'), away = join(at, 'away'), route = join(work, 'routes', '$id'), rules = vi.fn<Forbid>(() => null);
    for (const folder of [route, away]) mkdirSync(folder, { recursive: true });
    symlinkSync(away, join(work, 'out'));
    symlinkSync(work, join(at, 'in'));
    const t = thread(undefined, { cwd: work, forbid: keepingHead(work, rules) }), run = (line: string, cwd: string): Promise<unknown> => t.ask(COMMAND, { ...command('call_1', line), cwd });
    expect(await Promise.all([run('git switch main', join(at, 'in', 'routes')), run('git switch main', route)])).toEqual([{ decision: 'decline' }, { decision: 'decline' }]);
    expect(await run('rm ../notes.md', join(work, 'out'))).toEqual({ decision: 'accept' });
    expect(rules.mock.lastCall?.[1]).toEqual({ command: `cd '${away}' && rm ../notes.md` });
  });

  it('declines a command an owner rule refuses', async () => {
    const t = thread((tool, input) => (tool === 'Bash' && JSON.stringify(input).includes('npm publish') ? 'never run npm publish' : null));
    let told = false;
    t.call.mockImplementationOnce(async () => { await Promise.resolve(); told = true; return err('the thread is gone'); });
    // Told before the answer, and refused all the same where the thread cannot be told.
    expect(await t.ask(COMMAND, command('call_1', 'npm publish')).then((reply) => [reply, told])).toEqual([{ decision: 'decline' }, true]);
    const [method, params] = t.call.mock.calls[0] ?? [];
    expect([method, params]).toEqual(['thread/inject_items', { threadId: THREAD, items: [expect.objectContaining({ type: 'message', role: 'developer' })] }]);
    expect(JSON.stringify(params)).toMatch(/npm publish.+ did not run: .*never run npm publish/u);
    expect(await t.ask(COMMAND, command('call_2', 'ls'))).toEqual({ decision: 'accept' });
    expect(t.call).toHaveBeenCalledOnce();
  });

  it('declines a change to the guarded file, a move onto it too, and accepts another, by the paths its item started with', async () => {
    const t = thread();
    t.started(change('call_4', 'src/old.ts', 'src/kept.ts'));
    t.started(change('call_5', 'src/kept.ts'));
    t.started(change('call_6', 'ordinary.txt'));
    expect(await Promise.all(['call_4', 'call_5', 'call_6'].map((itemId) => t.ask(CHANGE, { itemId })))).toEqual([{ decision: 'decline' }, { decision: 'decline' }, { decision: 'accept' }]);
    expect(t.rules).toHaveBeenCalledWith('Edit', { file_path: join(ROOT, 'ordinary.txt') }, undefined);
  });

  it('declines, unasked, what it cannot read: a change it never saw start or saw end, a grant of a root, terminal input, a command for a person alone', async () => {
    const t = thread();
    t.started(change('call_7', 'ordinary.txt'));
    t.held.heard?.({ method: 'item/completed', params: { threadId: THREAD, item: { ...change('call_7', 'ordinary.txt'), status: 'completed' } } });
    t.started(change('call_8', 'ordinary.txt'));
    const asked = [t.ask(CHANGE, { itemId: 'call_0' }), t.ask(CHANGE, { itemId: 'call_7' }), t.ask(CHANGE, { itemId: 'call_8', grantRoot: ROOT }), t.ask(COMMAND, { kind: 'writeStdin', itemId: 'call_9' }), t.ask(COMMAND, { ...command('call_10', 'ls'), kind: 'humanCommand' })];
    expect(await Promise.all(asked)).toEqual(asked.map(() => ({ decision: 'decline' })));
    expect(t.rules).not.toHaveBeenCalled();
  });

  const elicited = (server: string, args: unknown): Params => ({ serverName: server, mode: 'form', message: 'Allow?', requestedSchema: { type: 'object', properties: {} }, _meta: { codex_approval_kind: 'mcp_tool_call', tool_params: args } });
  // Codex 0.163.0 asks a question of the call's item; a newer one its server's elicitation, naming the server and the
  // arguments alone. Either reaches the owner's rules, and a call it never saw start is refused unasked.
  it.each([
    { shape: 'a question of its item', method: QUESTION, ask: (id: string) => toolAsk(id), allowed: (id: string) => ({ answers: { [`mcp_tool_call_approval_${id}`]: { answers: ['Allow'] } } }), refused: null },
    { shape: 'the elicitation a newer Codex sends', method: ELICIT, ask: (id: string) => elicited(id === 'call_9' ? 'other' : 'probe', id === 'call_1' ? { target: 'prod' } : { q: 'x' }), allowed: () => ({ action: 'accept', content: null, _meta: null }), refused: { action: 'decline', content: null, _meta: null } },
  ])('puts a context tool asked as $shape to the owner’s rules by the name every route gives it, and lets it run only as asked', async ({ method, ask, allowed, refused }) => {
    const t = thread((tool) => (tool === 'mcp__probe__deploy' ? 'never deploy' : null));
    t.started({ type: 'mcpToolCall', id: 'call_1', server: 'probe', tool: 'deploy', arguments: { target: 'prod' }, status: 'inProgress' });
    t.started({ type: 'mcpToolCall', id: 'call_2', server: 'probe', tool: 'search', arguments: { q: 'x' }, status: 'inProgress' });
    expect(await Promise.all(['call_1', 'call_2', 'call_9'].map((id) => t.ask(method, ask(id))))).toEqual([refused, allowed('call_2'), refused]);
    expect(t.rules.mock.calls).toEqual([['mcp__probe__deploy', { target: 'prod' }, undefined], ['mcp__probe__search', { q: 'x' }, undefined]]);
  });

  it('answers no other question or request, and nothing once it is closed', async () => {
    const t = thread();
    t.started({ type: 'mcpToolCall', id: 'call_1', server: 'probe', tool: 'search', arguments: {}, status: 'inProgress' });
    const mixed = { itemId: 'call_1', questions: [toolQuestion('call_1'), { id: 'pick', options: [{ label: 'Allow' }] }] };
    expect(await Promise.all([t.ask(QUESTION, mixed), t.ask(ELICIT, { serverName: 'probe', mode: 'form', message: 'a form of its own', requestedSchema: {} }), t.ask('item/permissions/requestApproval', {})])).toEqual([null, null, null]);
    t.close();
    expect([t.held.answer, t.held.heard]).toEqual([null, null]);
    expect(t.rules).not.toHaveBeenCalled();
  });
});

describe('the asks of a native worker with no sandbox', () => {
  const FILES = { type: 'fileChange', id: 'call_2', status: 'inProgress', changes: ['a.txt', 'b.txt'].map((path) => ({ path: join(ROOT, path), kind: { type: 'update', move_path: null }, diff: '' })) };
  /** A worker with no sandbox, its gate answered by `said`. */
  const open = (said: (req: PermissionRequest, signal?: AbortSignal) => Promise<Decision>, owner?: Forbid) => {
    const onPermission = vi.fn(said), ended = vi.fn(), t = thread(owner, { onPermission, asYou: launchWith({ ended }) });
    return { ...t, onPermission, ended };
  };

  it('puts a command to the gate as its model wrote it, once the rules let it run, and none that they refuse', async () => {
    const t = open(() => Promise.resolve('allow'));
    expect(await t.ask(COMMAND, command('call_1', 'git switch main'))).toEqual({ decision: 'decline' });
    expect(t.onPermission).not.toHaveBeenCalled();
    expect(await t.ask(COMMAND, command('call_2', 'git push origin HEAD:main'))).toEqual({ decision: 'accept' });
    expect(t.onPermission.mock.calls.map(([req]) => req)).toEqual([{ ...describePermission('Bash', { command: 'git push origin HEAD:main' }, ROOT), callId: 'call_2' }]);
  });

  it.each<{ readonly dial: Profile; readonly asked: 'cards' | 'parked' }>([{ dial: 'full-auto', asked: 'parked' }, { dial: 'auto-edits', asked: 'cards' }])('reads what a command run in another folder deletes and opens there, and names the folder: on $dial', async ({ dial, asked }) => {
    const { work } = await remotePair(), beside = await fixtureRepo({ '.env': 'SERVICE_KEY=held\n' }, 'base'), g = openGate(work, { dial, reply: 'deny' });
    const t = thread(undefined, { cwd: work, ...workerLaunch.launch(work, g.gate) });
    try {
      for (const [id, line, cwd] of [['call_1', 'rm hosts', '/etc'], ['call_2', 'cat .env', beside]] as const) {
        expect(await t.ask(COMMAND, { ...command(id, line), cwd })).toEqual({ decision: 'decline' });
        expect([g[asked].length, g[asked].at(-1)]).toEqual([id === 'call_1' ? 1 : 2, expect.stringContaining(`cd '${realpathSync(cwd)}' && ${line}`)]);
      }
      expect(g[asked === 'cards' ? 'parked' : 'cards']).toEqual([]);
    } finally { g.close(); }
  });

  it.each<readonly [string, Decision, string]>([
    ['a no', { deny: 'not today' }, 'not today'], ['nobody there', { refused: 'nobody answered' }, 'nobody answered'], ['an edit of the call', { edit: { command: 'ls' } }, 'with the edit made to it'],
  ])('runs nothing on %s, and tells the thread why', async (_name, said, why) => {
    const t = open(() => Promise.resolve(said));
    expect(await t.ask(COMMAND, command('call_1', 'make ship'))).toEqual({ decision: 'decline' });
    expect(JSON.stringify(t.call.mock.calls)).toContain(why);
  });

  it('puts each file of a change, and a context tool by its name, to the gate, and runs a change only where every file may be', async () => {
    const t = open((req) => Promise.resolve(JSON.stringify(req.input).includes('b.txt') ? 'deny' : 'allow'));
    t.started(FILES);
    t.started({ type: 'mcpToolCall', id: 'call_3', server: 'probe', tool: 'search', arguments: { q: 'x' }, status: 'inProgress' });
    expect(await t.ask(CHANGE, { itemId: 'call_2' })).toEqual({ decision: 'decline' });
    expect(await t.ask(QUESTION, toolAsk('call_3'))).toMatchObject({ answers: {} });
    expect(t.onPermission.mock.calls.map(([req]) => [req.tool, req.callId])).toEqual([['Edit', 'call_2'], ['Edit', 'call_2'], ['mcp__probe__search', 'call_3']]);
  });

  it('ends what a yes covers with its call, and every one with the turn, whose unanswered card comes down', async () => {
    let waits: AbortSignal | undefined;
    const t = open((_req, signal) => new Promise((resolve) => { waits = signal; signal?.addEventListener('abort', () => { resolve({ refused: 'withdrawn' }); }); }));
    t.held.heard?.({ method: 'item/completed', params: { threadId: THREAD, item: { type: 'commandExecution', id: 'call_1' } } });
    expect(t.ended.mock.calls).toEqual([['call_1']]);
    const asked = t.ask(COMMAND, command('call_2', 'make ship'));
    await vi.waitFor(() => { expect(waits?.aborted).toBe(false); });
    t.held.heard?.({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: 'turn-1' } } });
    expect(await asked).toEqual({ decision: 'decline' });
    expect([waits?.aborted, t.ended.mock.calls.at(-1), t.call.mock.calls]).toEqual([true, [], []]);
  });
});

describe('a native lease', () => {
  it('carries a browser goal, its screenshot and its answer on the admitted turn and checks each call', async () => {
    const { png } = await screenshotFixture();
    const access = eyeDriveFixture(png);
    let holds = true;
    let rule: string | null = null;
    let current = true;
    const forbid = vi.fn(() => rule);
    const o = { ...rawSpawn({ cwd: ROOT, onPermission: () => Promise.resolve('allow'), forbid }), browser: { ...access, gate: () => (holds ? { line: 'read', card: () => Promise.resolve(null) } : null) }, sessionAuthority: () => current ? ok(undefined) : err('task stopped') };
    const browser = nativeBrowser(o, () => true);
    if (browser === undefined) throw new Error('Missing task browser tools');
    const c = channels();
    const { unasked: close } = nativeAsks(c.server, THREAD, o, browser);
    const cut = new AbortController();
    let serial = 0;
    const call = (tool: string, input: unknown, over: Params = {}) => c.ask('item/tool/call', { turnId: 't', namespace: 'briefy', callId: String(++serial), tool, arguments: input, ...over });
    try {
      expect(await call('browser_do', { goal: 'read' })).toMatchObject({ success: false });
      browser.bindTurn('t', cut.signal);
      for (const over of [{ threadId: 'other' }, { namespace: 'other' }, { tool: 'device_do' }]) expect(await call('browser_do', { goal: 'read' }, over)).toBeNull();
      expect(await call('browser_do', { goal: 'read' }, { turnId: 'old' })).toMatchObject({ success: false });
      expect(await call('browser_do', { goal: 42 })).toMatchObject({ success: false });
      expect(forbid).not.toHaveBeenCalled();
      const goal = await call('browser_do', { goal: 'read' });
      expect(goal).toMatchObject({ success: true, contentItems: [{ type: 'inputText' }, { type: 'inputImage', imageUrl: `data:image/png;base64,${png}` }] });
      expect(goal).toHaveProperty('contentItems.0.text', expect.stringContaining('read this screenshot'));
      const input = { action: 'answer', decision: '1', text: 'I read the page' };
      rule = 'no browser answers';
      expect(await call('browser', input, { callId: 'refused' })).toMatchObject({ success: false, contentItems: [{ text: 'refused by Briefy: no browser answers' }] });
      expect(forbid).toHaveBeenLastCalledWith('mcp__briefy__browser', input, 'refused');
      rule = null;
      holds = false;
      const held = await call('browser', { action: 'click', selector: '#held' });
      expect(held).toHaveProperty('success', false);
      expect(held).toHaveProperty('contentItems.0.text', expect.stringContaining('needs a task this worker holds'));
      expect(await call('browser', input)).toMatchObject({ success: true, contentItems: [{ type: 'inputText', text: 'I read the page' }] });
      current = false;
      expect(await call('browser', { action: 'text' })).toMatchObject({ success: false, contentItems: [{ text: 'task stopped' }] });
      current = true;
      cut.abort();
      expect(await call('browser', { action: 'text' })).toMatchObject({ success: false });
    } finally { access.worker?.()?.close('test ended'); close(); }
  });

  /** A lease as the pool opens one, on a server a test drives; `turn` runs one turn of it through `items` and gives back its results. */
  const leased = async (owner: Forbid = () => null, over: Partial<SpawnOptions> = {}) => {
    const closed = vi.fn(() => Promise.resolve());
    vi.spyOn(slots, 'nativeSlot').mockResolvedValue(ok({ url: '', token: '', alive: () => true, gone: new Promise<never>(() => undefined), close: closed, environment: { environmentId: 'briefy-slot-0', cwd: ROOT } }));
    const c = channels();
    const replies: Readonly<Record<string, Params>> = { 'thread/start': { thread: { id: THREAD } }, 'turn/start': { turn: { id: 'turn-1' } } };
    c.call.mockImplementation((method) => Promise.resolve(ok(replies[method] ?? { status: 'notLoaded' })));
    const spawned = rawSpawn({ cwd: ROOT, onPermission: () => Promise.resolve('allow'), forbid: keepingHead(ROOT, owner) });
    const lease = await openNativeLease({ ...spawned, context: [{ name: 'probe', command: ['node', 'probe.mjs'], url: '' }], ...over }, null, { server: c.server, bin: '', profile: '' });
    if (!lease.ok) throw new Error(lease.error);
    const turn = async (items: readonly Params[]) => {
      const events: WorkerEvent[] = [];
      c.call.mockClear();
      const reading = (async () => { for await (const e of nativeTurn(lease.value, { model: undefined, effort: null, fast: false, before: null, saved: () => undefined }).send('go')) events.push(e); })();
      await vi.waitFor(() => { expect(c.call.mock.calls.map(([method]) => method)).toContain('turn/start'); });
      for (const item of items) c.held.heard?.({ method: 'item/completed', params: { threadId: THREAD, turnId: 'turn-1', item } });
      c.held.heard?.({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: 'turn-1', status: 'completed', items: [], error: null } } });
      await reading;
      return events.flatMap((e) => (e.type === 'result' ? [e] : []));
    };
    return { ...c, lease: lease.value, closed, turn };
  };
  const ended = (id: string, status: string, output: string | null = null): Params => ({ type: 'commandExecution', id, command: 'git switch main', aggregatedOutput: output, exitCode: output === null ? null : 1, status });

  const TOOL = { type: 'mcpToolCall', id: 'call_1', server: 'probe', tool: 'deploy', arguments: {} };
  it.each([
    { kind: 'command', method: COMMAND, ask: command('call_1', 'npm publish'), item: ended('call_1', 'declined'), kept: [], refused: true },
    { kind: 'command that ran on past its refused part', method: COMMAND, ask: command('call_1', 'npm publish'), item: ended('call_1', 'failed', 'built\n2 errors'), kept: ['built', '2 errors'], refused: undefined },
    { kind: 'file change', method: CHANGE, ask: { itemId: 'call_1' }, item: { ...change('call_1', 'src/a.ts'), status: 'declined' }, kept: [], refused: true },
    { kind: 'context tool', method: QUESTION, ask: toolAsk('call_1'), item: { ...TOOL, status: 'failed', error: { message: 'user rejected MCP tool call' } }, kept: ['user rejected MCP tool call'], refused: true },
  ])('says why on the row of a refused $kind, after what the call itself gave back', async ({ method, ask, item, kept, refused }) => {
    const t = await leased(() => 'never do this here');
    t.held.heard?.({ method: 'item/started', params: { threadId: THREAD, item: { ...item, status: 'inProgress' } } });
    await t.ask(method, ask);
    const [row] = await t.turn([item]);
    expect([row?.ok, row?.tail.includes('never do this here'), row?.refused]).toEqual([false, true, refused]);
    expect(row?.lines).toEqual([...kept, expect.stringContaining('never do this here')]);
  });

  it('forgets a reason once its call ends, however it ends, and every one when the lease retires', async () => {
    const t = await leased();
    const refuse = (id: string) => t.ask(COMMAND, command(id, 'git switch main'));
    await refuse('call_1');
    await refuse('call_2');
    await t.turn([ended('call_1', 'declined'), ended('call_2', 'completed')]);
    const again = await t.turn([ended('call_1', 'failed', 'its own error'), ended('call_2', 'failed', 'its own error')]);
    expect(again.map((row) => row.lines)).toEqual([['its own error'], ['its own error']]);
    await refuse('call_3');
    await retireNativeLease(t.lease);
    expect(t.lease.takeRefusal('call_3')).toBeUndefined();
  });

  it.each<readonly [string, Partial<SpawnOptions>, unknown]>([
    ['a sandboxed worker’s settings as they are', {}, undefined],
    ['no home of Briefy’s to the commands of one with no sandbox', { asYou: launchWith(), terminal: terminalWith() }, { exclude: ['CODEX_HOME'] }],
    ['the home its terminal names to those commands', { asYou: launchWith(), terminal: terminalWith({ CODEX_HOME: '/opt/own' }) }, { set: { CODEX_HOME: '/opt/own' } }],
  ])('leaves %s', async (_name, over, policy) => {
    const t = await leased(undefined, over);
    const [, settings] = t.call.mock.calls[0] ?? [], config = isObject(settings) ? settings['config'] : undefined;
    expect(isObject(config) ? config['shell_environment_policy'] : 'no config').toEqual(policy);
  });

  it('opens its thread asking of every act and every context tool, is answered while leased, and is not after', async () => {
    const t = await leased();
    const { calls } = t.call.mock;
    expect(calls.map(([method]) => method)).toEqual(['thread/start']);
    expect(calls[0]?.[1]).toMatchObject({ approvalPolicy: 'untrusted', approvalsReviewer: 'user', config: { mcp_servers: { probe: { default_tools_approval_mode: 'prompt' } } } });
    expect(await t.ask(COMMAND, command('call_1', 'git switch main'))).toEqual({ decision: 'decline' });
    expect(t.held.heard).not.toBeNull();
    expect(await retireNativeLease(t.lease)).toEqual(ok(undefined));
    expect([t.held.answer, t.held.heard, t.closed.mock.calls.length]).toEqual([null, null, 1]);
  });
});
