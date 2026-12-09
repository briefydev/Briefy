// The native thread's asks, answered as Briefy's rules read them. The shapes are the pinned runtime's (0.163.0), as a
// stand-in model drove them on 2026-11-16 (`native-asks.ts`): a command's own line, a change's absolute paths in the item
// that starts before it asks, a context tool's question named by its call.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { err, ok } from '../core/result.js';
import type { Answerer, Notice } from '../providers/codex-app.js';
import type { Forbid } from './adapter.js';
import { rawSpawn } from './fixture.js';
import { keepingHead } from './head-guard.js';
import { openNativeLease, retireNativeLease } from './native-lease.js';
import { nativeAsks } from './native-asks.js';
import { nativeBrowser } from './native-browser.js';
import { eyeDriveFixture, screenshotFixture } from './browser-fixture.js';
import { scriptedNativeServer } from './native-fixture.js';
import * as slots from './native-slot.js';
import { taskConstraints } from './task-constraints.js';

afterEach(() => { vi.restoreAllMocks(); });

const ROOT = '/work/checkout';
const THREAD = 'thread-1';
const KEPT = 'Never touch src/kept.ts';
type Params = Readonly<Record<string, unknown>>;

/** The server's two channels for one thread, held where a test can drive them. */
const channels = () => {
  const held: { heard: ((n: Notice) => void) | null; answer: Answerer | null } = { heard: null, answer: null };
  const server = scriptedNativeServer({
    listen: (_id, on) => { held.heard = on; return () => { held.heard = null; }; },
    asks: (_id, on) => { held.answer = on; return () => { held.answer = null; }; },
  });
  return { server, held, ask: (method: string, p: Params) => held.answer?.(method, { threadId: THREAD, ...p }) ?? Promise.resolve('unanswered') };
};

/** A worker's `forbid` as the pool composes it: the owner's rules (`owner`), the task's Constraint lines, the HEAD guard. */
const thread = async (owner: Forbid = () => null) => {
  const rules = vi.fn(owner);
  const lines = taskConstraints((brief) => Promise.resolve(brief.includes(KEPT) ? (file: string) => (file === 'src/kept.ts' ? KEPT : undefined) : null));
  await lines.read('7', `Constraint: ${KEPT}`, 'HEAD');
  const c = channels();
  const close = nativeAsks(c.server, THREAD, { ...rawSpawn({ cwd: ROOT, onPermission: () => Promise.resolve('allow') }), forbid: keepingHead(ROOT, lines.holding(ROOT, () => '7', rules)) });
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

describe('the native thread’s asks', () => {
  it('declines a move of HEAD and accepts an ordinary command, asking the owner’s rules once each', async () => {
    const t = await thread();
    expect(await t.ask(COMMAND, command('call_1', 'git switch main'))).toEqual({ decision: 'decline' });
    expect(await t.ask(COMMAND, command('call_2', 'ls'))).toEqual({ decision: 'accept' });
    expect(t.rules.mock.calls).toEqual([['Bash', { command: "/bin/zsh -c 'git switch main'" }, undefined], ['Bash', { command: "/bin/zsh -c 'ls'" }, undefined]]);
  });

  it('declines a command an owner rule refuses', async () => {
    const t = await thread((tool, input) => (tool === 'Bash' && JSON.stringify(input).includes('npm publish') ? 'never run npm publish' : null));
    expect(await t.ask(COMMAND, command('call_1', 'npm publish'))).toEqual({ decision: 'decline' });
  });

  it('declines a change to a Constraint file, or a move onto one, and accepts another, by the paths its item started with', async () => {
    const t = await thread();
    t.started(change('call_4', 'src/kept.ts'));
    t.started(change('call_5', 'src/old.ts', 'src/kept.ts'));
    t.started(change('call_6', 'ordinary.txt'));
    expect(await Promise.all(['call_4', 'call_5', 'call_6'].map((itemId) => t.ask(CHANGE, { itemId })))).toEqual([{ decision: 'decline' }, { decision: 'decline' }, { decision: 'accept' }]);
    expect(t.rules).toHaveBeenCalledWith('Edit', { file_path: join(ROOT, 'ordinary.txt') }, undefined);
  });

  it('declines, unasked, what it cannot read: a change it never saw start or saw end, a grant of a root, terminal input', async () => {
    const t = await thread();
    t.started(change('call_7', 'ordinary.txt'));
    t.held.heard?.({ method: 'item/completed', params: { threadId: THREAD, item: { ...change('call_7', 'ordinary.txt'), status: 'completed' } } });
    t.started(change('call_8', 'ordinary.txt'));
    const asked = [t.ask(CHANGE, { itemId: 'call_0' }), t.ask(CHANGE, { itemId: 'call_7' }), t.ask(CHANGE, { itemId: 'call_8', grantRoot: ROOT }), t.ask(COMMAND, { kind: 'writeStdin', itemId: 'call_9' })];
    expect(await Promise.all(asked)).toEqual(Array.from({ length: 4 }, () => ({ decision: 'decline' })));
    expect(t.rules).not.toHaveBeenCalled();
  });

  it('puts a context tool to the owner’s rules by the name every route gives it, and lets it run only as asked', async () => {
    const t = await thread((tool) => (tool === 'mcp__probe__deploy' ? 'never deploy' : null));
    t.started({ type: 'mcpToolCall', id: 'call_1', server: 'probe', tool: 'deploy', arguments: { target: 'prod' }, status: 'inProgress' });
    t.started({ type: 'mcpToolCall', id: 'call_2', server: 'probe', tool: 'search', arguments: { q: 'x' }, status: 'inProgress' });
    expect(await t.ask(QUESTION, toolAsk('call_1'))).toBeNull();
    expect(await t.ask(QUESTION, toolAsk('call_2'))).toEqual({ answers: { mcp_tool_call_approval_call_2: { answers: ['Allow'] } } });
    expect(t.rules.mock.calls).toEqual([['mcp__probe__deploy', { target: 'prod' }, undefined], ['mcp__probe__search', { q: 'x' }, undefined]]);
  });

  it('answers no other question or request, and nothing once it is closed', async () => {
    const t = await thread();
    t.started({ type: 'mcpToolCall', id: 'call_1', server: 'probe', tool: 'search', arguments: {}, status: 'inProgress' });
    const mixed = { itemId: 'call_1', questions: [toolQuestion('call_1'), { id: 'pick', options: [{ label: 'Allow' }] }] };
    expect(await Promise.all([t.ask(QUESTION, mixed), t.ask('mcpServer/elicitation/request', {}), t.ask('item/permissions/requestApproval', {})])).toEqual([null, null, null]);
    t.close();
    expect([t.held.answer, t.held.heard]).toEqual([null, null]);
    expect(t.rules).not.toHaveBeenCalled();
  });
});

describe('a native lease', () => {
  it('carries a browser goal, its screenshot and its answer on the admitted turn and checks each call', async () => {
    const { png } = await screenshotFixture();
    const access = eyeDriveFixture(png);
    let ownCalls = true;
    let rule: string | null = null;
    let current = true;
    const forbid = vi.fn(() => rule);
    const o = { ...rawSpawn({ cwd: ROOT, onPermission: () => Promise.resolve('allow'), forbid }), browser: { ...access, gate: () => ({ once: null, line: 'read', card: () => Promise.resolve(null), ownCalls: () => ownCalls }) }, sessionAuthority: () => current ? ok(undefined) : err('task stopped') };
    const browser = nativeBrowser(o, () => true);
    if (browser === undefined) throw new Error('Missing task browser tools');
    const c = channels();
    const close = nativeAsks(c.server, THREAD, o, browser);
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
      expect(await call('browser', input, { callId: 'refused' })).toMatchObject({ success: false, contentItems: [{ text: 'forbidden by rule: no browser answers' }] });
      expect(forbid).toHaveBeenLastCalledWith('mcp__briefy__browser', input, 'refused');
      rule = null;
      ownCalls = false;
      const held = await call('browser', { action: 'click', selector: '#held' });
      expect(held).toHaveProperty('success', false);
      expect(held).toHaveProperty('contentItems.0.text', expect.stringContaining('needs own calls'));
      expect(await call('browser', input)).toMatchObject({ success: true, contentItems: [{ type: 'inputText', text: 'I read the page' }] });
      current = false;
      expect(await call('browser', { action: 'text' })).toMatchObject({ success: false, contentItems: [{ text: 'task stopped' }] });
      current = true;
      cut.abort();
      expect(await call('browser', { action: 'text' })).toMatchObject({ success: false });
    } finally { access.worker?.()?.close('test ended'); close(); }
  });

  it('opens its thread asking of every act and every context tool, is answered while leased, and is not after', async () => {
    const closed = vi.fn(() => Promise.resolve());
    vi.spyOn(slots, 'nativeSlot').mockResolvedValue(ok({ url: '', token: '', alive: () => true, gone: new Promise<never>(() => undefined), close: closed, environment: { environmentId: 'briefy-slot-0', cwd: ROOT } }));
    const c = channels();
    const calls: [string, unknown][] = [];
    const server = { ...c.server, call: (method: string, params: unknown) => { calls.push([method, params]); return Promise.resolve(ok(method === 'thread/start' ? { thread: { id: THREAD } } : { status: 'notLoaded' })); } };
    const spawned = rawSpawn({ cwd: ROOT, onPermission: () => Promise.resolve('allow'), forbid: keepingHead(ROOT, () => null) });
    const lease = await openNativeLease({ ...spawned, context: [{ name: 'probe', command: ['node', 'probe.mjs'], url: '' }] }, null, { server, bin: '', profile: '' });
    if (!lease.ok) throw new Error(lease.error);
    expect(calls.map(([method]) => method)).toEqual(['thread/start']);
    expect(calls[0]?.[1]).toMatchObject({ approvalPolicy: 'untrusted', config: { mcp_servers: { probe: { default_tools_approval_mode: 'prompt' } } } });
    expect(await c.ask(COMMAND, command('call_1', 'git switch main'))).toEqual({ decision: 'decline' });
    expect(await retireNativeLease(lease.value)).toEqual(ok(undefined));
    expect([c.held.answer, c.held.heard, closed.mock.calls.length]).toEqual([null, null, 1]);
  });
});
