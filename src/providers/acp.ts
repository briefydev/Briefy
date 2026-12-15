// One ACP connection for installed CLIs. The CLI owns its login; Briefy speaks only JSON-RPC and its own MCP.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { channel, type Channel } from '../core/channel.js';
import { lineSplitter } from '../core/rpc.js';
import { turnBridge } from '../core/runtime.js';
import { inside } from '../core/files.js';
import { makeHome, paths, writeOwnerOnly } from '../core/paths.js';
import { acpOwn } from './acp-own.js';
import { onPathAsync } from './cli-bins.js';
import type { Candidate, CandidateContext } from './index.js';
import { EMPTY_USAGE, fixedToolsRefusal, lastUserContent, lastUserImages, type ChatMessage, type ChatRequest, type CliTurnOptions, type Image, type OwnDoor, type Provider, type StreamEvent } from './types.js';

/** Later ACP fronts add data here, never another provider. Commands verified against installed help, 2026-10-25.
 *  Copilot's own shell is left out: a call of it goes to Briefy's, and Copilot ends its whole answer on any refusal (2026-12-15). */
const FRONTS = [
  { id: 'cursor', name: 'Cursor', command: 'agent', args: ['acp'] },
  { id: 'copilot', name: 'Copilot', command: 'copilot', args: ['--acp', '--excluded-tools=bash'] },
] as const;
export type AcpInstallation = {
  readonly binary: (front: string) => string | null;
  readonly ready: () => Promise<void>;
};

/** No filesystem calls while listing or painting; explicit choice/turn preparation awaits discovery. */
export const acpInstallation = (): AcpInstallation => {
  const bins = new Map<string, string>();
  let pending: Promise<void> | null = null;
  return {
    binary: (id) => bins.get(id) ?? null,
    ready: () => pending ??= Promise.all(FRONTS.filter((f) => !bins.has(f.id)).map(async (f) => {
      const bin = await onPathAsync(f.command);
      if (bin !== null) bins.set(f.id, bin);
    })).then(() => { pending = null; }),
  };
};

export const acpCandidates = (ctx: CandidateContext): Candidate[] => FRONTS.flatMap((f) => {
  const bin = ctx.acpBin?.(f.id) ?? null;
  return bin === null ? [] : [{
    id: `acp:${f.id}`, model: 'default', mark: '◇', short: `${f.name} · installed CLI`,
    effort: 'none', cacheMinTokens: null, quota: 'plan', priced: false, sealed: null,
    open: () => acpProvider({ ...ctx, bin, args: f.args }),
    proof: () => acpProvider({ bin, args: f.args, cwd: ctx.cwd, prefix: '', alone: true }),
  }];
});

/** `alone`: asked with no tools of Briefy's and no turn behind it, as a pick's one-word check is (`answers.ts`). */
type Options = CliTurnOptions & { readonly alone?: true; readonly bin: string; readonly args: readonly string[]; readonly cwd: string; readonly prefix: string; readonly own?: OwnDoor };
const object = z.record(z.string(), z.unknown());
const message = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.number(), z.string()]).optional(), method: z.string().optional(), params: object.optional(), result: object.optional(), error: z.object({ message: z.string() }).optional() });
const update = z.object({ sessionId: z.string(), update: object });
const textContent = z.object({ type: z.literal('text'), text: z.string() });
/** What the agent says it reads in a prompt (ACP `initialize`): images only where `promptCapabilities.image` is true,
 *  which the spec makes the client's to check and the SDK defaults to false. Read off Cursor's installed agent
 *  (2026.10.22-27dcf5f, 7096.index.js): `promptCapabilities:{audio:!1,embeddedContext:!1,image:!0}`, and it turns each
 *  prompt `{type:'image', data, mimeType}` block into its own `selectedImages` (`Buffer.from(e.data,"base64")`). */
const reads = z.object({ agentCapabilities: z.object({ promptCapabilities: z.object({ image: z.boolean() }).partial() }).partial() }).partial();
const VERSION = 1;
const PRIVATE_DIR = 0o700;
const STDERR_CHARS = 300;
const NOT_FOUND = -32601;

type Wire = {
  readonly call: (method: string, params: unknown) => Promise<Record<string, unknown>>;
  readonly send: (method: string, params: unknown) => void;
  readonly close: () => void;
};

/** ACP's line-delimited JSON-RPC, as shipped in the installed agent's ACP SDK. Every pending call fails on exit. */
const connect = (child: ChildProcessWithoutNullStreams, hear: (method: string, params: Record<string, unknown>) => void, ask: (method: string, params: Record<string, unknown>) => Promise<unknown>): Wire => {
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
        write({ jsonrpc: '2.0', id: m.id, ...(result === null ? { error: { code: NOT_FOUND, message: 'Use Briefy tools for this operation' } } : { result }) });
      }).catch((error: unknown) => { end(error instanceof Error ? error : new Error(String(error))); });
      return;
    }
    const p = typeof m.id === 'number' ? pending.get(m.id) : undefined;
    if (p === undefined) return;
    pending.delete(Number(m.id));
    if (m.error !== undefined) p.reject(new Error(m.error.message));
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
    close: () => {
      if (stopped) return;
      stopped = true;
      end(new Error('ACP turn closed'));
      // The MCP bridge belongs to this active turn too; leave no idle CLI or bridge descendants.
      const pid = child.pid;
      if (pid !== undefined && pid > 0) {
        try { process.kill(-pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      } else child.kill('SIGKILL');
    },
  };
};

const refusal = (o: Options, req: ChatRequest, owner: string | undefined): string | null => {
  if (!isAbsolute(o.cwd) || !isAbsolute(o.bin)) return 'ACP needs an absolute folder and installed executable';
  if (o.alone !== true && (owner === undefined || owner.trim().length < OWNER_CHARS)) return 'ACP needs this turn’s tool-owner capability';
  if (req.prefix !== o.prefix) return 'ACP prefix differs from the front';
  if (req.model !== 'default') return 'ACP uses the installed CLI’s default model';
  if (lastUserContent(req.messages).trim() === '' && lastUserImages(req.messages).length === 0) return 'ACP needs a user message';
  return fixedToolsRefusal(req, 'tools');
};
const OWNER_CHARS = 32;
// The front supplies its effort dial even for an unknown CLI model. Carry it as guidance; the CLI owns model settings.
const prompt = (req: ChatRequest, messages: readonly unknown[] = req.messages): string => `${req.prefix}\n\nUse the briefy MCP tools for Briefy tasks, board and browser, and its shell tool for every command: your own shell is not run here. They enforce this turn’s permissions.${req.effort === 'none' ? '' : ` Effort preference: ${req.effort}.`} Conversation (role and content, in order):\n${JSON.stringify(messages)}`;

/** The pictures of every user message, in conversation order, each named in the replayed text by its place
 *  (`image 1`, …) and sent once as the agent's own image block: never base64 inside the JSON text. */
const pictured = (messages: readonly ChatMessage[]): { readonly messages: readonly unknown[]; readonly images: readonly Image[] } => {
  const images: Image[] = [];
  const named = messages.map((m) => {
    if (m.role !== 'user' || m.images === undefined || m.images.length === 0) return m;
    const first = images.length + 1;
    images.push(...m.images);
    return { ...m, images: m.images.map((_, i) => `image ${String(first + i)}`) };
  });
  return { messages: named, images };
};

/** What the agent's `initialize` must agree to before a session opens: this protocol version, and pictures only where
 *  it reads them — an agent that does not is refused in words, never sent a block it would drop. */
const agree = (initialized: Record<string, unknown>, prompted: readonly Record<string, string>[]): void => {
  if (initialized['protocolVersion'] !== VERSION) throw new Error('unsupported ACP protocol version');
  if (prompted.length > 1 && reads.safeParse(initialized).data?.agentCapabilities?.promptCapabilities?.image !== true) throw new Error('images are not supported by this agent');
};

/** The prompt blocks: today's single text block when no message has a picture (byte for byte), and otherwise the
 *  text naming each picture, then the pictures in that order. */
const blocks = (req: ChatRequest): readonly Record<string, string>[] => {
  const p = pictured(req.messages);
  if (p.images.length === 0) return [{ type: 'text', text: prompt(req) }];
  const text = `${prompt(req, p.messages)}\nThe images named above follow in that order.`;
  return [{ type: 'text', text }, ...p.images.map((i) => ({ type: 'image', mimeType: i.mediaType, data: i.data }))];
};

const privateDirectory = async (cwd: string): Promise<string> => {
  await makeHome();
  await mkdir(paths.toolOwners, { recursive: true, mode: PRIVATE_DIR });
  if (inside(await realpath(cwd), await realpath(paths.toolOwners)).ok) throw new Error('ACP tool-owner files must be outside the project');
  return mkdtemp(join(paths.toolOwners, 'turn-'));
};

type Active = { readonly stop: AbortController; readonly finished: Promise<void> };
/** A process exists only during a turn. Fresh MCP setup snapshots the capability and cannot retain an old owner.
 *  History is replayed explicitly because ACP has no portable way to replace a live session's MCP configuration. */
export const acpProvider = (o: Options): Provider => {
  let active: Active | null = null;
  let closed = false;
  const unavailable = (): string | null => closed ? 'ACP provider is closed' : active !== null ? 'ACP already has a turn in flight' : null;
  async function* stream(req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
    const owner = o.toolOwner?.();
    const no = unavailable() ?? refusal(o, req, owner);
    if (no !== null) { yield { type: 'error', message: no }; return; }
    const stop = new AbortController();
    const abort = AbortSignal.any([stop.signal, ...(signal === undefined ? [] : [signal])]);
    const done = Promise.withResolvers<undefined>();
    active = { stop, finished: done.promise };
    const feed = channel<StreamEvent>();
    const own = acpOwn(o.own, o.cwd);
    let directory: string | null = null;
    let wire: Wire | null = null;
    let session: string | null = null;
    const cancel = (): void => {
      if (session !== null) wire?.send('session/cancel', { sessionId: session });
      wire?.close();
      feed.push({ type: 'error', message: 'ACP turn cancelled' });
      feed.close();
    };
    abort.addEventListener('abort', cancel, { once: true });
    try {
      abort.throwIfAborted();
      directory = await privateDirectory(o.cwd);
      const file = join(directory, 'owner');
      await writeOwnerOnly(file, owner ?? '');
      abort.throwIfAborted();
      const child = spawn(o.bin, [...o.args], { cwd: o.cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
      wire = connect(child, (method, params) => { hear({ feed, own }, session, method, params); }, (method, params) => method === 'session/request_permission' ? own.permit(session, params, abort) : Promise.resolve(null));
      const prompted = blocks(req);
      agree(await wire.call('initialize', { protocolVersion: VERSION, clientInfo: { name: 'briefy', version: '0.1.0' }, clientCapabilities: {} }), prompted);
      // The bridge's launch is every bridge's (`core/runtime.ts turnBridge`): it names the home with the owner file.
      const launch = turnBridge(file);
      const made = await wire.call('session/new', { cwd: o.cwd, mcpServers: o.alone === true ? [] : [{ name: 'briefy', command: launch.command, args: launch.args, env: Object.entries(launch.env).map(([name, value]) => ({ name, value })) }] });
      session = z.string().min(1).parse(made['sessionId']);
      const running = wire.call('session/prompt', { sessionId: session, prompt: prompted });
      void running.then((result) => {
        feed.push({ type: 'done', usageKnown: false, usage: { ...EMPTY_USAGE, cacheKnown: false }, finish: result['stopReason'] === 'end_turn' ? 'stop' : 'unknown', providerTtftMs: null });
      }).catch((error: unknown) => { feed.push({ type: 'error', message: String(error) }); }).finally(() => { feed.close(); });
      yield* feed;
    } catch (error) {
      yield { type: 'error', message: `ACP: ${String(error)}` };
    } finally {
      abort.removeEventListener('abort', cancel);
      wire?.close();
      own.close();
      if (directory !== null) await rm(directory, { recursive: true, force: true });
      active = null;
      done.resolve(undefined);
    }
  }
  return { id: 'acp', toolMode: 'managed', keepsHistory: false, stream, close: async () => {
    closed = true;
    const turn = active;
    turn?.stop.abort();
    await turn?.finished;
  } };
};

const hear = ({ feed, own }: { readonly feed: Channel<StreamEvent>; readonly own: ReturnType<typeof acpOwn> }, session: string | null, method: string, params: Record<string, unknown>): void => {
  if (method !== 'session/update') return;
  const p = update.safeParse(params);
  if (!p.success || p.data.sessionId !== session) return;
  const u = p.data.update;
  own.observe(u);
  const content = textContent.safeParse(u['content']);
  if (u['sessionUpdate'] === 'agent_message_chunk' && content.success) feed.push({ type: 'delta', text: content.data.text });
  else if (u['sessionUpdate'] === 'agent_thought_chunk' && content.success) feed.push({ type: 'doing', text: content.data.text });
};
