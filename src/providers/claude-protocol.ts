// The binary driver's single stdout owner. No SDK runtime or authentication boundary.
import { commandsIn, commandsListed, type CliCommand } from '../core/cli-commands.js';
import { z } from 'zod';
import type { Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { channel, type Channel } from '../core/channel.js';
import { toError } from '../core/result.js';
import { claudeHookReply, claudeMcpReply, TAKES_NONE, takesMode } from './claude-controls.js';
import type { mcpManifest } from './mcp-rpc.js';
import { claudeSdkMessage } from './claude-messages.js';
import { childStream, endsLine, forPerson, interruptOf, matchesTurn, STEERS, Whose, type Between, type Stop } from './claude-unasked.js';

export type BinaryExit = { readonly code: number | null; readonly error: string };
export type BinaryProcess = {
  readonly lines: AsyncIterable<string>;
  readonly ended: Promise<BinaryExit>;
  readonly send: (text: string) => void;
  readonly stop: () => void;
};
type JsonObject = Readonly<Record<string, unknown>>;
export type BinaryControls = {
  readonly canUseTool?: (request: JsonObject, signal: AbortSignal) => Promise<JsonObject>;
  readonly elicit?: (request: JsonObject, signal: AbortSignal) => Promise<JsonObject>;
  readonly hooks?: Readonly<Record<string, readonly { readonly matcher?: string; readonly timeout?: number; readonly callbacks: Readonly<Record<string, (input: unknown, signal: AbortSignal) => Promise<JsonObject>>> }[]>>;
  readonly mcp?: Readonly<Record<string, {
    readonly manifest: ReturnType<typeof mcpManifest>;
    readonly message: (message: unknown, signal: AbortSignal) => Promise<unknown>;
  }>>;
};
/** A worker needs background completions and usage too, including between its own sends. */
export type BinaryObserver = {
  readonly message: (value: unknown) => void;
  readonly ended: (cause: Error) => void;
  readonly foregroundOnly?: true;
  /** What the CLI says in a turn it started itself, between the person's lines (`unasked`). Absent: it stays in the stream. */
  readonly between?: (value: unknown, o: Between) => void;
};
export type ProtocolCounts = { spawns: number; sentBytes: number; receivedBytes: number };
const envelope = z.object({ type: z.string() });
const response = z.object({ response: z.object({ request_id: z.string(), subtype: z.enum(['success', 'error']), error: z.string().optional(), response: z.record(z.string(), z.unknown()).optional() }) });
const request = z.object({ request_id: z.string(), request: z.object({ subtype: z.string() }).catchall(z.unknown()) });
const cancel = z.object({ request_id: z.string() });
export const metadata = z.object({
  session_id: z.uuid().optional(), parent_tool_use_id: z.string().nullable().optional(),
  result_index: z.number().int().nonnegative().optional(),
  user_message_uuid: z.string().optional(), user_message_uuids: z.array(z.string()).optional(),
  subtype: z.string().optional(), capabilities: z.array(z.string()).optional(), state: z.string().optional(), command_uuid: z.string().optional(),
  origin: z.union([z.object({ kind: z.string() }), z.string()]).optional(),
});
type Pending = { readonly resolve: (value: JsonObject) => void; readonly reject: (cause: Error) => void };
type Turn = { readonly messages: Channel<unknown>; readonly done: PromiseWithResolvers<undefined>; readonly uuid?: string; readonly delivery: 'turn' | 'observer'; failure: Error | null; complete: boolean; started?: true };

export class ClaudeProtocol {
  private readonly pending = new Map<string, Pending>();
  private readonly callbacks = new Map<string, AbortController>();
  private turn: Turn | null = null;
  private readonly whose = new Whose();
  private serial = 0;
  private failure: Error | null = null;
  private closing: Promise<void> | null = null;
  private initialized: Promise<JsonObject> | null = null;
  private pushed: readonly CliCommand[] | null = null;
  private steers = false;
  private readonly reader: Promise<void>;
  constructor(
    private readonly process: BinaryProcess,
    private readonly controls: BinaryControls,
    private readonly counts: ProtocolCounts,
    private readonly notifications: { readonly session: (id: string) => void; readonly observer?: BinaryObserver },
  ) {
    this.reader = this.read();
  }
  get alive(): boolean { return this.failure === null; }
  private send(value: unknown): void {
    if (this.failure !== null) throw this.failure;
    const line = `${JSON.stringify(value)}\n`;
    this.counts.sentBytes += Buffer.byteLength(line);
    this.process.send(line);
  }
  control(value: JsonObject): Promise<JsonObject> {
    const requestId = `briefy-${String(++this.serial)}`;
    const reply = Promise.withResolvers<JsonObject>();
    this.pending.set(requestId, reply);
    try { this.send({ type: 'control_request', request_id: requestId, request: value }); }
    catch (cause) { this.pending.delete(requestId); reply.reject(toError(cause)); }
    return reply.promise;
  }
  initialize(): Promise<JsonObject> {
    const hooks = Object.fromEntries(Object.entries(this.controls.hooks ?? {}).map(([event, matchers]) => [
      event, matchers.map(({ matcher, timeout, callbacks }) => ({ matcher, hookCallbackIds: Object.keys(callbacks), ...(timeout === undefined ? {} : { timeout }) })),
    ]));
    const mcp = this.controls.mcp;
    return this.initialized ??= this.control({ subtype: 'initialize', hooks, ...(mcp === undefined ? {} : {
      sdkMcpServers: Object.keys(mcp), sdkMcpServerManifests: Object.fromEntries(Object.entries(mcp).map(([name, server]) => [name, server.manifest])),
    }) });
  }
  /** Its slash commands: the list it last pushed whole, which replaces the one its start listed. The push is read
   *  after the start's answer, for one can land while that is awaited. */
  async commands(): Promise<readonly CliCommand[]> { const listed = commandsListed(await this.initialize()); return this.pushed ?? listed; }
  /** A push in another shape replaces nothing. */
  private relisted(push: unknown): void { this.pushed = commandsIn(push) ?? this.pushed; }
  begin(content: unknown, sessionId: string | null, uuid?: string, delivery: Turn['delivery'] = 'turn'): Turn {
    if (this.turn !== null) throw new Error('The installed CLI is still draining its previous turn.');
    const turn: Turn = { messages: channel<unknown>(), done: Promise.withResolvers<undefined>(), ...(uuid === undefined ? {} : { uuid }), delivery, failure: null, complete: false };
    this.turn = turn;
    this.whose.sends(uuid);
    try { this.send({ type: 'user', session_id: sessionId ?? '', parent_tool_use_id: null, origin: { kind: 'human' }, message: { role: 'user', content }, ...(uuid === undefined ? {} : { uuid }) }); }
    catch (cause) { this.fail(toError(cause)); }
    return turn;
  }
  /** **A line taken into the turn that is running** (`priority: 'next'`): the CLI reads it at the turn's next step, or runs it
   *  as the turn after where the turn is already ending, and a result names it (`user_message_uuids`). Measured on the
   *  installed CLI 2.1.341 (2026-12-10): sent during a tool call, one result, its text the steered line's answer. False
   *  where no turn is open, or its own line has not begun (a stop could cancel it unanswered), or the CLI cannot
   *  cancel a waiting line (`STEERS`): the caller keeps the line for the next one. */
  steer(content: string, sessionId: string | null, uuid: string): boolean {
    if (!this.steers || this.turn?.started !== true || this.turn.complete || this.failure !== null) return false;
    this.whose.sends(uuid);
    this.send({ type: 'user', session_id: sessionId ?? '', parent_tool_use_id: null, origin: { kind: 'human' }, priority: 'next', message: { role: 'user', content }, uuid });
    return true;
  }
  /** `cancelQueued` where lines were steered: one no turn has begun is cancelled, never run after the stop. */
  async interrupt(turn: Turn | null, o: Stop = {}): Promise<void> {
    this.whose.halts();
    // The acknowledgement and the turn's result, or its line's cancel, are separate frames; both must drain.
    await Promise.all([this.control(interruptOf(o)), turn?.done.promise]);
  }
  /** Stops a command of the CLI's own at work: false, sending nothing, where none is or a line of the person's has begun.
   *  A line sent that has not begun stays: a stop without `cancel_queued` leaves it queued (`still_queued`), to run next. */
  stopsOwn(): boolean {
    if (this.turn?.started === true || this.failure !== null || !this.whose.working) return false;
    void this.interrupt(null).catch(() => undefined);
    return true;
  }
  /** What any frame says of the session: its id; what the CLI can do (a turn's `init`); its commands, pushed whole as
   *  they change; and that the open turn's own line has begun — its `started` lifecycle frame, never another turn's
   *  `init`, which can come while it still waits. */
  private heard(value: unknown, m: z.infer<typeof metadata>, type: string): void {
    if (m.session_id !== undefined) this.notifications.session(m.session_id);
    if (type === 'system' && m.subtype === 'init') this.steers = STEERS.every((c) => m.capabilities?.includes(c) === true);
    if (type === 'system' && m.subtype === 'commands_changed') this.relisted(value);
    if (type !== 'command_lifecycle' || m.state !== 'started') return;
    this.whose.begins(m.command_uuid, this.turn);
    if (this.turn !== null && m.command_uuid === this.turn.uuid) this.turn.started = true;
  }
  private fail(cause: Error): void {
    const first = this.failure === null;
    this.failure ??= cause;
    for (const waiting of this.pending.values()) waiting.reject(cause);
    this.pending.clear();
    for (const callback of this.callbacks.values()) callback.abort(cause);
    this.callbacks.clear();
    if (this.turn !== null) {
      this.turn.failure = cause;
      this.turn.messages.close();
      this.turn.done.resolve(undefined);
      this.turn = null;
    }
    if (first) this.notifications.observer?.ended(this.failure);
  }
  private settle(value: unknown): void {
    const r = response.parse(value).response;
    const waiting = this.pending.get(r.request_id);
    if (waiting === undefined) return;
    this.pending.delete(r.request_id);
    if (r.subtype === 'error') waiting.reject(new Error(r.error ?? 'The installed CLI refused a control request.'));
    else waiting.resolve(r.response ?? {});
  }
  private async callback(value: unknown): Promise<void> {
    const r = request.parse(value);
    const controller = new AbortController();
    this.callbacks.get(r.request_id)?.abort();
    this.callbacks.set(r.request_id, controller);
    try {
      const output = await this.handle({ ...r.request, request_id: r.request_id }, controller.signal);
      if (!controller.signal.aborted) this.send({ type: 'control_response', response: { subtype: 'success', request_id: r.request_id, response: output } });
    } catch (cause) {
      if (!controller.signal.aborted) this.send({ type: 'control_response', response: { subtype: 'error', request_id: r.request_id, error: toError(cause).message } });
    } finally {
      if (this.callbacks.get(r.request_id) === controller) this.callbacks.delete(r.request_id);
    }
  }
  private async handle(r: { readonly subtype: string } & JsonObject, signal: AbortSignal): Promise<JsonObject> {
    if (r.subtype === 'mcp_message') return claudeMcpReply(this.controls.mcp ?? {}, r, signal);
    if (r.subtype === 'elicitation') return await this.controls.elicit?.(r, signal) ?? { action: 'decline' };
    if (r.subtype === 'can_use_tool') {
      const checked = z.object({ tool_name: z.string(), input: z.record(z.string(), z.unknown()), tool_use_id: z.string() }).loose().parse(r);
      return await this.controls.canUseTool?.(checked, signal) ?? { behavior: 'deny', message: 'No tool permission handler is registered.' };
    }
    if (r.subtype !== 'hook_callback') throw new Error(`Unsupported installed CLI control: ${r.subtype}`);
    return claudeHookReply(this.controls.hooks, r, signal);
  }
  private foreground(m: z.infer<typeof metadata>, type: string): boolean {
    // Background/subagent answers never complete a foreground turn.
    if (typeof m.parent_tool_use_id === 'string' && type === 'result') return false;
    const line = this.turn?.uuid;
    if (!forPerson(m, line) || (type === 'result' && !matchesTurn(m, line))) return false;
    return type !== 'result' || this.whose.counts(m);
  }
  /** A frame between the person's lines goes to who hears those; true where it went there. */
  private went(value: unknown, m: z.infer<typeof metadata>, type: string): boolean {
    const between = this.notifications.observer?.between, stopped = type === 'result' && this.whose.stopped;
    if (between === undefined || !this.whose.unasked(m, type, { turn: this.turn === null ? null : this.turn.uuid, named: this.steers })) return false;
    // A turn of the person's open covers it: its stop stops both, and no second turn is shown.
    between(value, { stopped, opens: this.whose.shows(m, value, type) && this.turn === null });
    return true;
  }
  private deliver(value: unknown, type: string): void {
    const m = metadata.parse(value);
    this.heard(value, m, type);
    if (this.went(value, m, type)) return;
    const foreground = this.foreground(m, type);
    const observer = this.notifications.observer;
    if (observer !== undefined && ((foreground && !childStream(m, type)) || observer.foregroundOnly !== true)) observer.message(value);
    if (!foreground) return;
    const turn = this.turn;
    if (turn === null) return;
    if (turn.delivery === 'turn') turn.messages.push(value);
    if (endsLine(m, type, turn.uuid)) {
      turn.complete = true;
      turn.messages.close();
      turn.done.resolve(undefined);
      this.turn = null;
    }
  }
  private async read(): Promise<void> {
    try {
      for await (const line of this.process.lines) {
        this.counts.receivedBytes += Buffer.byteLength(line) + 1;
        const value: unknown = JSON.parse(line);
        const { type } = envelope.parse(value);
        if (type === 'control_response') this.settle(value);
        else if (type === 'control_request') void this.callback(value).catch((cause: unknown) => { this.fail(toError(cause)); this.process.stop(); });
        else if (type === 'control_cancel_request') this.callbacks.get(cancel.parse(value).request_id)?.abort();
        else this.deliver(value, type);
      }
      const exit = await this.process.ended;
      this.fail(new Error(exit.error || (exit.code === 0 ? 'The installed CLI ended without a result.' : `The installed CLI exited with code ${String(exit.code)}.`)));
    } catch (cause) { this.fail(toError(cause)); this.process.stop(); }
  }
  close(): Promise<void> {
    this.closing ??= this.stop();
    return this.closing;
  }
  private async stop(): Promise<void> {
    this.fail(new Error('The installed CLI chat is closed.'));
    this.process.stop();
    await this.process.ended;
    await this.reader;
  }
}

type WorkerSource = {
  readonly ready: Promise<ClaudeProtocol>;
  readonly sessionId: () => string | null;
  readonly close: () => Promise<void>; readonly closed: () => Promise<void>;
  readonly beforeTurn?: () => void;
};

/** Both readers need this small query surface, independent of the SDK's runtime. */
export type ClaudeQuery = Pick<Query, 'next' | 'setModel' | 'applyFlagSettings'> & { /** Whether its process ended, or never started: it answers nothing more. */ readonly ended?: () => boolean; readonly interrupt: (o?: Stop) => Promise<unknown>; /** The permission mode put to the live session (`claude-controls.ts takesMode`). */ readonly permits?: (mode: string) => Promise<string | null>; /** Settles once the CLI is open: it fails where the CLI did not start. */ readonly ready?: () => Promise<unknown>; readonly close: () => void | Promise<void>; /** A steered line no step has read yet, taken back: false where it was too late. */ readonly unsteer?: (uuid: string) => Promise<boolean>; /** Hears the messages of a turn the CLI started itself (`Between`). */ readonly between?: (listener: (m: SDKMessage, o: Between) => void) => void; /** Hears that its process failed, or null where it was closed. */ readonly ends?: (listener: (cause: Error | null) => void) => void; /** `ClaudeProtocol.stopsOwn`, where the reader has one. */ readonly stopsOwn?: () => boolean; /** `ClaudeProtocol.steer`, where the reader has one. */ readonly steer?: (content: string, uuid: string) => boolean; /** `ClaudeProtocol.commands`, where the reader has one. */ readonly commands?: () => Promise<readonly CliCommand[]> };

/** Start loading immediately, retain failures for the reader, and close even during construction. */
export const lazyClaudeQuery = (open: () => Promise<ClaudeQuery>): ClaudeQuery => {
  const ready = open();
  // A warm session can fail before its first next(); that caller must still receive the failure.
  let opened: ClaudeQuery | null = null;
  void ready.then((q) => { opened = q; }, () => undefined);
  let closing: Promise<void> | null = null;
  return {
    next: async () => (await ready).next(),
    interrupt: async (o) => (await ready).interrupt(o),
    setModel: async (model) => (await ready).setModel(model),
    applyFlagSettings: async (settings) => (await ready).applyFlagSettings(settings),
    between: (listener) => { void ready.then((q) => { q.between?.(listener); }, () => undefined); },
    steer: (content, uuid) => opened?.steer?.(content, uuid) ?? false,
    unsteer: async (uuid) => (await opened?.unsteer?.(uuid)) ?? false,
    ready: async () => { const { ready: opens } = await ready; await opens?.(); }, permits: async (mode) => { const { permits } = await ready; return permits === undefined ? TAKES_NONE : permits(mode); },
    commands: async () => (await (await ready).commands?.()) ?? [],
    close: () => closing ??= ready.then((q) => q.close()),
  };
};

/** Project one raw observer onto the existing worker reader, including frames received between sends. */
export const claudeWorkerQuery = (inbox: Channel<SDKUserMessage>, open: (observer: BinaryObserver) => WorkerSource, options: Pick<BinaryObserver, 'foregroundOnly'> = {}): ClaudeQuery => {
  let aside: ((m: SDKMessage, o: Between) => void) | null = null;
  const messages = channel<SDKMessage>(), output = messages[Symbol.asyncIterator]();
  let failure: Error | null = null;
  let turn: ReturnType<ClaudeProtocol['begin']> | null = null;
  let gone: ((cause: Error | null) => void) | null = null;
  const failed = (cause: unknown): void => { failure ??= toError(cause); messages.close(); gone?.(failure); };
  const source = open({ ...options, ...(options.foregroundOnly === true ? { between: (value: unknown, o: Between) => { aside?.(claudeSdkMessage(value), o); } } : {}), message: (value) => { messages.push(claudeSdkMessage(value)); }, ended: failed });
  // Held once ready, so a steer is decided at once: an await between it and the send would let the turn's result in.
  let ready: ClaudeProtocol | null = null;
  const pumping = (async (): Promise<void> => {
    try {
      const protocol = ready = await source.ready;
      for await (const message of inbox) {
        source.beforeTurn?.();
        turn = protocol.begin(message.message.content, source.sessionId(), message.uuid, 'observer');
        await turn.done.promise;
        if (turn.failure !== null) throw turn.failure;
        turn = null;
      }
    } catch (cause) { failed(cause); }
  })();
  let closing: Promise<void> | null = null;
  return {
    next: async () => {
      const next = await output.next();
      if (next.done && failure !== null) throw failure;
      return next;
    },
    interrupt: async (o) => {
      const protocol = await source.ready;
      await protocol.interrupt(turn, o);
    },
    between: (listener) => { aside = listener; },
    ends: (listener) => { gone = listener; },
    stopsOwn: () => ready?.stopsOwn() ?? false,
    steer: (content, uuid) => ready?.steer(content, source.sessionId(), uuid) ?? false,
    unsteer: async (uuid) => (await ready?.control({ subtype: 'cancel_async_message', message_uuid: uuid }))?.['cancelled'] === true,
    commands: async () => (await source.ready).commands(),
    ready: () => source.ready, ended: () => failure !== null, permits: async (mode) => takesMode(await source.ready, mode),
    setModel: async (model) => { await (await source.ready).control({ subtype: 'set_model', model }); },
    applyFlagSettings: async (settings) => { await (await source.ready).control({ subtype: 'apply_flag_settings', settings }); },
    close: () => {
      inbox.close();
      gone?.(null);
      return closing ??= (async () => { await source.close(); await pumping; await source.closed(); })();
    },
  };
};
