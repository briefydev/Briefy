// The native thread's asks, answered as Briefy's rules read them. The shapes are the pinned runtime's (0.163.0), as a
// stand-in model drove them on 2026-11-16 (`native-asks.ts`): a command's own line, a change's absolute paths in the item
// that starts before it asks, a context tool's question named by its call.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { err, ok } from '../core/result.js';
import type { Answerer, AppServer, Notice } from '../providers/codex-app.js';
import type { Forbid, WorkerEvent } from './adapter.js';
import { rawSpawn } from './fixture.js';
import { keepingHead } from './head-guard.js';
import { openNativeLease, retireNativeLease } from './native-lease.js';
import { nativeAsks } from './native-asks.js';
import { nativeTurn } from './native-turn.js';
import { nativeBrowser } from './native-browser.js';
import { eyeDriveFixture, screenshotFixture } from './browser-fixture.js';
import { scriptedNativeServer, underSettings } from './native-fixture.js';
import * as slots from './native-slot.js';
import { taskConstraints } from './task-constraints.js';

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
const thread = (owner: Forbid = () => null) => {
  const rules = vi.fn(owner);
  const lines = taskConstraints();
  lines.guard('7', 'src/kept.ts');
  const c = channels();
  const { unasked: close } = nativeAsks(c.server, THREAD, { ...rawSpawn({ cwd: ROOT, onPermission: () => Promise.resolve('allow') }), forbid: keepingHead(ROOT, lines.holding(ROOT, () => '7', rules)) });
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

  it('declines, unasked, what it cannot read: a change it never saw start or saw end, a grant of a root, terminal input', async () => {
    const t = thread();
    t.started(change('call_7', 'ordinary.txt'));
    t.held.heard?.({ method: 'item/completed', params: { threadId: THREAD, item: { ...change('call_7', 'ordinary.txt'), status: 'completed' } } });
    t.started(change('call_8', 'ordinary.txt'));
    const asked = [t.ask(CHANGE, { itemId: 'call_0' }), t.ask(CHANGE, { itemId: 'call_7' }), t.ask(CHANGE, { itemId: 'call_8', grantRoot: ROOT }), t.ask(COMMAND, { kind: 'writeStdin', itemId: 'call_9' })];
    expect(await Promise.all(asked)).toEqual(Array.from({ length: 4 }, () => ({ decision: 'decline' })));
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
  const leased = async (owner: Forbid = () => null) => {
    const closed = vi.fn(() => Promise.resolve());
    vi.spyOn(slots, 'nativeSlot').mockResolvedValue(ok({ url: '', token: '', alive: () => true, gone: new Promise<never>(() => undefined), close: closed, environment: { environmentId: 'briefy-slot-0', cwd: ROOT } }));
    const c = channels();
    const replies: Readonly<Record<string, Params>> = { 'thread/start': { thread: { id: THREAD } }, 'turn/start': { turn: { id: 'turn-1' } } };
    c.call.mockImplementation((method) => Promise.resolve(ok(replies[method] ?? { status: 'notLoaded' })));
    const spawned = rawSpawn({ cwd: ROOT, onPermission: () => Promise.resolve('allow'), forbid: keepingHead(ROOT, owner) });
    const lease = await openNativeLease({ ...spawned, context: [{ name: 'probe', command: ['node', 'probe.mjs'], url: '' }] }, null, { server: c.server, bin: '', profile: '' });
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
