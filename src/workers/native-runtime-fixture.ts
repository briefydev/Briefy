// Test-only: the pinned Codex runtime under a native worker, stood in for: one call of its model's a turn, asked about as
// 0.163.0 asks, and a command run as its executor runs one.
import { execFileSync } from 'node:child_process';
import type { ChildProcess, SpawnOptions as ProcessOptions } from 'node:child_process';
import { vi } from 'vitest';
import { z } from 'zod';
import * as channels from '../browser/channel.js';
import { ok } from '../core/result.js';
import * as shell from '../core/shell.js';
import type { Answerer, AppServer, Notice } from '../providers/codex-app.js';
import type { SpawnOptions, WorkerAdapter } from './adapter.js';
import { tempDir } from './fixture.js';
import { collectedWorkerEvents, nativeFence, pipedNativeProcess, scriptedNativeServer, underSettings } from './native-fixture.js';
import * as pty from './pty.js';

type Params = Readonly<Record<string, unknown>>;
/** One call: its item, and the ask about it. */
export type NativeCall = { readonly item: Params; readonly method: string; readonly ask: Params; /** What an accepted one does. */ readonly runs?: string };
const ID = 'call_1', THREAD = 'thread-1', TURN = 'turn-1';
export const nativeCommand = (command: string): NativeCall => ({
  item: { type: 'commandExecution', id: ID, command, status: 'inProgress' }, method: 'item/commandExecution/requestApproval', runs: command,
  ask: { kind: 'command', itemId: ID, command: `/bin/zsh -c ${shell.quoted(command)}`, commandActions: [{ type: 'unknown', command }] },
});
export const nativeEdit = (path: string): NativeCall => ({
  item: { type: 'fileChange', id: ID, status: 'inProgress', changes: [{ path, kind: { type: 'update', move_path: null }, diff: '' }] }, method: 'item/fileChange/requestApproval', ask: { itemId: ID },
});
export const nativeTool = (server: string, tool: string): NativeCall => ({
  item: { type: 'mcpToolCall', id: ID, server, tool, arguments: {}, status: 'inProgress' }, method: 'item/tool/requestUserInput',
  ask: { itemId: ID, questions: [{ id: `mcp_tool_call_approval_${ID}`, options: [{ label: 'Allow' }, { label: 'Cancel' }] }] },
});

const policy = z.object({ config: z.object({ shell_environment_policy: z.object({ exclude: z.array(z.string()).default([]), set: z.record(z.string(), z.string()).default({}) }).default({ exclude: [], set: {} }) }) });
/** The environment a command has: its executor's, as the thread's settings change it. */
const commandEnv = (executor: ProcessOptions['env'], thread: unknown): Record<string, string | undefined> => {
  const { exclude, set } = policy.parse(thread).config.shell_environment_policy;
  return { ...Object.fromEntries(Object.entries(executor ?? {}).filter(([name]) => !exclude.includes(name))), ...set };
};

/** The server the session in hand is on, for a test's `vi.mock` of the session. */
export const nativeOwner: { server: AppServer | null } = { server: null };
let executor: ProcessOptions['env'];
/** The executor, where `args` start one; else null, and the program runs as it is. */
export const executorFor = (args: readonly string[], options: ProcessOptions): ChildProcess | null => {
  if (!args.includes('exec-server')) return null;
  executor = options.env;
  return pipedNativeProcess();
};

/** All that the thread, the task's pane and the call's own output say of one call the worker's model makes. */
export const nativeCalled = async (adapter: WorkerAdapter, o: SpawnOptions, { item, method, ask, runs }: NativeCall): Promise<string> => {
  const said: string[] = [], listeners = new Set<(n: Notice) => void>();
  let answer: Answerer | undefined, thread: unknown;
  const tell = (notice: string, params: Params): void => { for (const on of listeners) on({ method: notice, params: { threadId: THREAD, turnId: TURN, ...params } }); };
  const turn = async (): Promise<void> => {
    tell('item/started', { item });
    const reply = await answer?.(method, { threadId: THREAD, turnId: TURN, ...ask });
    const runsNow = reply?.['decision'] === 'accept' && runs !== undefined;
    if (runsNow) said.push(execFileSync('/bin/sh', ['-c', runs], { env: commandEnv(executor, thread), encoding: 'utf8' }));
    tell('item/completed', { item: { ...item, status: runsNow ? 'completed' : 'declined' } });
    tell('turn/completed', { turn: { id: TURN, status: 'completed', items: [], error: null } });
  };
  const replies: Readonly<Record<string, Params>> = { 'thread/start': { thread: { id: THREAD }, approvalPolicy: 'untrusted' }, 'turn/start': { turn: { id: TURN } }, 'thread/unsubscribe': { status: 'notLoaded' } };
  nativeOwner.server = scriptedNativeServer({
    call: underSettings((asked, params) => {
      if (asked === 'thread/start') thread = params;
      if (asked === 'thread/inject_items') said.push(JSON.stringify(params));
      if (asked === 'turn/start') setImmediate(() => { void turn(); });
      return Promise.resolve(ok(replies[asked] ?? {}));
    }),
    listen: (_id, on) => { listeners.add(on); return () => { listeners.delete(on); }; },
    asks: (_id, on) => { answer = on; return () => { answer = undefined; }; },
  });
  nativeFence();
  vi.spyOn(channels, 'listenChannel').mockResolvedValue(ok({ port: 1, close: () => Promise.resolve() }));
  vi.spyOn(shell, 'killGroup').mockResolvedValue(undefined);
  // The stand-in is no process of this machine's, so nothing is signalled.
  vi.spyOn(pty, 'stopProcess').mockResolvedValue(undefined);
  const worker = adapter.spawn({ ...o, vendorHome: o.vendorHome ?? await tempDir(), sessionAuthority: () => ok(undefined) });
  try { said.push(JSON.stringify(await collectedWorkerEvents(worker.send('go on')))); } finally { await worker.close(); }
  return said.join('\n');
};
