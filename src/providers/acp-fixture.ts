// An ACP process on pipes, not a process or account. Tests decide when its prompt ends.
import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { vi } from 'vitest';
import { z } from 'zod';

const rpc = z.object({ id: z.union([z.number(), z.string()]).optional(), method: z.string().optional(), params: z.record(z.string(), z.unknown()).optional(), result: z.unknown().optional(), error: z.unknown().optional() });
export type AcpMessage = z.infer<typeof rpc>;

/** The importing test mocks node:child_process so no real process is ever started. */
export const acpProcess = (respond?: (m: AcpMessage) => void): {
  readonly spawn: ReturnType<typeof vi.mocked<typeof childProcess.spawn>>;
  readonly child: EventEmitter & { readonly stdin: PassThrough; readonly stdout: PassThrough; readonly stderr: PassThrough; readonly kill: ReturnType<typeof vi.fn<() => boolean>> };
  readonly calls: AcpMessage[];
  readonly prompts: Promise<AcpMessage>;
  readonly send: (m: unknown) => void;
  readonly chunk: (text: string, sessionId?: string) => void;
  readonly request: (id: string, method: string, params: unknown) => Promise<AcpMessage>;
  readonly tool: (update: Readonly<Record<string, unknown>>, sessionId?: string) => void;
} => {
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
  const standIn = z.custom<childProcess.ChildProcessWithoutNullStreams>((value) => value === child).parse(child);
  const spawn = vi.mocked(childProcess.spawn).mockReset().mockReturnValue(standIn);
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
  return { spawn, child, calls, prompts: prompts.promise, send, chunk, request, tool };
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
