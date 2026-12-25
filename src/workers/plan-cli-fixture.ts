// Test-only: the Claude CLI a worker starts, on its plan or through the SDK on a key, stood in for by its streams: a turn
// on record, and the control requests it sends Briefy.
import type { ChildProcess, SpawnOptions as ProcessOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { vi } from 'vitest';
import { z } from 'zod';
import { channel } from '../core/channel.js';
import { ok } from '../core/result.js';
import * as binaryLookup from '../providers/cli-bins.js';
import { PipedProcess } from './piped-process-fixture.js';
import { HEADLESS_TURN, SESSION_ID } from './transcripts/headless-turn.js';

/** What Briefy writes to it. */
const wire = z.object({ type: z.string(), request_id: z.string().optional(), uuid: z.string().optional(), message: z.object({ content: z.string() }).optional(), request: z.object({ subtype: z.string() }).loose().optional() }).loose();
const starting = z.object({ request: z.object({ subtype: z.literal('initialize'), hooks: z.object({ PreToolUse: z.array(z.object({ hookCallbackIds: z.array(z.string()) })) }) }) });
const HOOKS: readonly string[] = ['worker-0-0', 'worker-0-1'];
/** One start of the CLI: what it was handed, what it was written, and what it says back. */
export class BinaryRun extends PipedProcess {
  readonly written: Record<string, unknown>[] = [];
  readonly frames = channel<Record<string, unknown>>();
  readonly reads = this.frames[Symbol.asyncIterator]();
  replies: readonly SDKMessage[] = HEADLESS_TURN;
  /** The mode it says it is in, whatever mode it is put in. */
  staysIn: string | null = null;
  /** Stopped answering: it still reads, and says nothing back. */
  frozen = false;
  constructor(readonly args: readonly string[], readonly options: ProcessOptions) {
    super();
    this.stdin.on('data', (chunk: Buffer) => {
      const m = wire.parse(JSON.parse(chunk.toString()));
      this.written.push(m); this.frames.push(m);
      if (this.frozen) return;
      if (m.type === 'control_request') this.frame({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: m.request?.subtype === 'set_permission_mode' ? { mode: this.staysIn ?? m.request['mode'] } : {} } });
      if (m.type === 'user') for (const reply of this.replies) this.frame(reply.type === 'result' ? { ...reply, uuid: randomUUID(), user_message_uuid: m.uuid } : reply);
    });
  }
  frame(value: unknown): void { this.stdout.write(`${JSON.stringify(value)}\n`); }
  async next(type: string): Promise<Record<string, unknown>> {
    for (;;) {
      const m = await this.reads.next();
      if (m.done) throw new Error('binary fixture ended');
      if (m.value['type'] === type) return m.value;
    }
  }
  /** What Briefy answers a control request of the CLI's. */
  async answers(request: Readonly<Record<string, unknown>>): Promise<unknown> {
    const id = `cli-${randomUUID()}`;
    this.frame({ type: 'control_request', request_id: id, request });
    return z.object({ response: z.object({ request_id: z.literal(id), response: z.unknown() }) }).parse(await this.next('control_response')).response.response;
  }
  /** What one of Briefy's hooks says of a call before it is made: `worker-0-0` refuses, `worker-0-1` asks. `cwd`: the folder the
   *  CLI is in, the one it started in where none is given. */
  hooked(call: { readonly tool: string; readonly input?: unknown; readonly mode?: string; readonly cwd?: string }, hook: 'worker-0-0' | 'worker-0-1'): Promise<unknown> {
    return this.answers({ subtype: 'hook_callback', callback_id: this.callbacks()[HOOKS.indexOf(hook)] ?? hook, input: {
      hook_event_name: 'PreToolUse', session_id: SESSION_ID, transcript_path: '/transcript', cwd: call.cwd ?? String(this.options.cwd), permission_mode: call.mode ?? 'default', tool_name: call.tool, tool_input: call.input ?? {}, tool_use_id: 'u1',
    } });
  }
  /** The names its start gave those hooks: the SDK gives its own. */
  private callbacks(): readonly string[] {
    const started = this.written.map((m) => starting.safeParse(m)).find((m) => m.success);
    return started?.data.request.hooks.PreToolUse.flatMap((matcher) => matcher.hookCallbackIds) ?? [];
  }
  override kill(): boolean {
    this.exitCode = 0;
    this.stdout.end(); this.stderr.end(); this.frames.close();
    this.emit('exit', 0); this.emit('close', 0);
    return true;
  }
}
const runs = channel<BinaryRun>(), runReader = runs[Symbol.asyncIterator]();
let starts = 0;
export const binaryStarts = (): number => starts;
/** The stand-in, where `args` start the CLI for a worker; else null, and the program runs as it is. */
export const standInFor = (args: readonly string[], options: ProcessOptions): ChildProcess | null => {
  if (!args.includes('--input-format')) return null;
  const run = new BinaryRun(args, options);
  starts += 1;
  runs.push(run);
  return run;
};
/** The start that comes next, or came and was not taken yet. */
export const binaryRun = async (): Promise<BinaryRun> => {
  const run = await runReader.next();
  if (run.done) throw new Error('no binary fixture');
  return run.value;
};

/** The installed CLI a plan worker runs, at a version whose controls it supports. */
export const installedClaude = (): void => {
  vi.spyOn(binaryLookup, 'onPathAsync').mockResolvedValue('/installed/claude');
  vi.spyOn(binaryLookup, 'cliVersion').mockResolvedValue(ok('2.1.310'));
};
