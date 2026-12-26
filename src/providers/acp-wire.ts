// One agent's JSON-RPC on its process's pipes: the calls made of it, what it says, and what it asks.
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { z } from 'zod';
import { lineSplitter } from '../core/rpc.js';

/** An agent's own error answer, with its code and what it says beside it: the protocol keeps one for an agent that must sign in first. */
export class AcpError extends Error { constructor(said: string, readonly code: number | undefined, readonly data?: unknown) { super(said); this.name = 'Error'; } }
const AUTH_REQUIRED = -32000;
/** The agent's login is gone, as its own code says. */
export const signedOut = (error: unknown): boolean => error instanceof AcpError && error.code === AUTH_REQUIRED;
const object = z.record(z.string(), z.unknown());
const message = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.number(), z.string()]).optional(), method: z.string().optional(), params: object.optional(), result: object.optional(), error: z.object({ code: z.number().optional(), message: z.string(), data: z.unknown().optional() }).optional() });
const STDERR_CHARS = 300;
const NOT_FOUND = -32601;

export type Wire = {
  readonly call: (method: string, params: unknown) => Promise<Record<string, unknown>>;
  readonly send: (method: string, params: unknown) => void;
  readonly alive: () => boolean;
  readonly close: () => void;
};

/** ACP's line-delimited JSON-RPC, as shipped in the installed agent's ACP SDK. Every pending call fails on exit. */
export const connect = (child: ChildProcessWithoutNullStreams, hear: (method: string, params: Record<string, unknown>) => void, ask: (method: string, params: Record<string, unknown>) => Promise<unknown>): Wire => {
  const pending = new Map<number, { readonly resolve: (value: Record<string, unknown>) => void; readonly reject: (why: Error) => void }>();
  let next = 0;
  let gone: Error | null = null;
  let stopped = false;
  let stderr = '';
  const write = (value: unknown): void => { child.stdin.write(`${JSON.stringify(value)}\n`); };
  const end = (why: Error): void => {
    gone ??= why;
    for (const p of pending.values()) p.reject(gone);
    pending.clear();
  };
  const receive = (raw: string): void => {
    const parsed = message.safeParse(JSON.parse(raw));
    if (!parsed.success) throw new Error('invalid ACP message');
    const m = parsed.data;
    if (m.method !== undefined) {
      if (m.id === undefined) hear(m.method, m.params ?? {});
      else void ask(m.method, m.params ?? {}).then((result) => {
        write({ jsonrpc: '2.0', id: m.id, ...(result === null ? { error: { code: NOT_FOUND, message: 'Not offered here: use your own tools for this' } } : { result }) });
      }).catch((error: unknown) => { end(error instanceof Error ? error : new Error(String(error))); });
      return;
    }
    const p = typeof m.id === 'number' ? pending.get(m.id) : undefined;
    if (p === undefined) return;
    pending.delete(Number(m.id));
    if (m.error !== undefined) p.reject(new AcpError(m.error.message, m.error.code, m.error.data));
    else p.resolve(m.result ?? {});
  };
  const split = lineSplitter();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    try {
      const part = split(chunk);
      if (part.overflowed) throw new Error('ACP message exceeds the wire limit');
      for (const line of part.lines) receive(line);
    } catch (error) { end(error instanceof Error ? error : new Error(String(error))); }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-STDERR_CHARS); });
  child.on('error', end);
  child.stdin.on('error', end);
  child.once('close', () => { end(new Error(`ACP process ended${stderr === '' ? '' : `: ${stderr.trim()}`}`)); });
  return {
    call: (method, params) => new Promise((resolve, reject) => {
      if (gone !== null) { reject(gone); return; }
      const id = ++next;
      pending.set(id, { resolve, reject });
      try { write({ jsonrpc: '2.0', id, method, params }); }
      catch (error) { end(error instanceof Error ? error : new Error(String(error))); }
    }),
    send: (method, params) => { if (gone === null) write({ jsonrpc: '2.0', method, params }); },
    alive: () => gone === null,
    close: () => {
      if (stopped) return;
      stopped = true;
      end(new Error('ACP session closed'));
      // Its MCP bridge and every command it runs go with it.
      const pid = child.pid;
      if (pid !== undefined && pid > 0) {
        try { process.kill(-pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      } else child.kill('SIGKILL');
    },
  };
};
