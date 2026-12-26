// An ACP process on pipes, not a process or account. Tests decide when its prompt ends.
import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { vi } from 'vitest';
import { z } from 'zod';

const rpc = z.object({ id: z.union([z.number(), z.string()]).optional(), method: z.string().optional(), params: z.record(z.string(), z.unknown()).optional(), result: z.unknown().optional(), error: z.unknown().optional() });
export type AcpMessage = z.infer<typeof rpc>;

const hooksFile = z.object({ hooks: z.object({ PreToolUse: z.tuple([z.object({ hooks: z.tuple([z.object({ command: z.string() })]) })]) }) });
/** The command that a CLI started with these words runs before each call. */
export const callHookIn = (args: readonly string[]): string => {
  const plugin = args.find((arg) => arg.startsWith('--plugin-dir='))?.replace('--plugin-dir=', '') ?? '';
  return hooksFile.parse(JSON.parse(readFileSync(join(plugin, 'hooks.json'), 'utf8'))).hooks.PreToolUse[0].hooks[0].command;
};

type StandIn = {
  readonly process: childProcess.ChildProcessWithoutNullStreams;
  readonly child: EventEmitter & { readonly stdin: PassThrough; readonly stdout: PassThrough; readonly stderr: PassThrough; readonly kill: ReturnType<typeof vi.fn<() => boolean>> };
  readonly calls: AcpMessage[];
  readonly prompts: Promise<AcpMessage>;
  readonly send: (m: unknown) => void;
  readonly chunk: (text: string, sessionId?: string) => void;
  readonly request: (id: string, method: string, params: unknown) => Promise<AcpMessage>;
  readonly tool: (update: Readonly<Record<string, unknown>>, sessionId?: string) => void;
};
const standInOf = (respond?: (m: AcpMessage) => void): StandIn => {
  const input = new PassThrough(), output = new PassThrough(), stderr = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin: input, stdout: output, stderr, pid: undefined, kill: vi.fn(() => true) });
  const calls: AcpMessage[] = [];
  const prompts = Promise.withResolvers<AcpMessage>();
  const send = (m: unknown): void => { output.write(`${JSON.stringify(m)}\n`); };
  input.setEncoding('utf8');
  input.on('data', (text: string) => {
    const m = rpc.parse(JSON.parse(text));
    calls.push(m);
    if (respond !== undefined) { respond(m); return; }
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
    if (m.method === 'session/new') send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1' } });
    if (m.method === 'session/prompt') prompts.resolve(m);
  });
  const process = z.custom<childProcess.ChildProcessWithoutNullStreams>((value) => value === child).parse(child);
  const chunk = (text: string, sessionId = 's1'): void => { send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } }); };
  const request = (id: string, method: string, params: unknown): Promise<AcpMessage> => {
    const response = Promise.withResolvers<AcpMessage>();
    const hear = (text: string): void => {
      const m = rpc.parse(JSON.parse(text));
      if (m.id === id) { input.off('data', hear); response.resolve(m); }
    };
    input.on('data', hear);
    send({ jsonrpc: '2.0', id, method, params });
    return response.promise;
  };
  const tool = (update: Readonly<Record<string, unknown>>, sessionId = 's1'): void => { send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } }); };
  return { process, child, calls, prompts: prompts.promise, send, chunk, request, tool };
};

/** The importing test mocks node:child_process so no real process is ever started. */
export const acpProcess = (respond?: (m: AcpMessage) => void): StandIn & { readonly spawn: ReturnType<typeof vi.mocked<typeof childProcess.spawn>> } => {
  const cli = standInOf(respond);
  return { ...cli, spawn: vi.mocked(childProcess.spawn).mockReset().mockReturnValue(cli.process) };
};

const READY: Readonly<Record<string, object>> = { initialize: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } }, 'session/new': { sessionId: 's1' } };
/** What an agent answers a call with, where a test says it: a result or an error. */
type Answers = (m: AcpMessage, cli: StandIn) => { readonly result: object } | { readonly error: object } | undefined;
/** An agent on a process of its own at every start of `bin`, in the order they started; any other program starts as it is.
 *  `prompted` answers its prompts, and `answers` any other call it has an answer for. */
export const acpAgents = (bin: string, prompted: (m: AcpMessage, cli: StandIn) => void, answers: Answers = () => undefined): readonly StandIn[] => {
  const started: StandIn[] = [], spawn = vi.mocked(childProcess.spawn), real = spawn.getMockImplementation();
  const start = (): StandIn => {
    const cli = standInOf((m) => {
      const ready = READY[m.method ?? ''], answer = answers(m, cli) ?? (ready === undefined ? undefined : { result: ready });
      if (answer !== undefined) cli.send({ jsonrpc: '2.0', id: m.id, ...answer });
      if (m.method === 'session/prompt') prompted(m, cli);
    });
    started.push(cli);
    return cli;
  };
  spawn.mockImplementation((command, args, options) => {
    if (command === bin) return start().process;
    if (real === undefined) throw new Error(`${command} has nothing to start it`);
    return real(command, args, options);
  });
  return started;
};

/** An agent that opens its session by itself, with what `offers` says it takes, and leaves each prompt to the test. */
export const acpAgent = (prompted: (m: AcpMessage) => void, offers: () => Readonly<Record<string, unknown>> = () => ({})): ReturnType<typeof acpProcess> => {
  const cli = acpProcess((m) => {
    if (m.method === 'initialize') cli.send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
    if (m.method === 'session/new') cli.send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1', ...offers() } });
    if (m.method === 'session/prompt') prompted(m);
  });
  return cli;
};
