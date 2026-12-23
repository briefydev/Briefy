// One ACP connection for installed CLIs. The CLI owns its login; Briefy speaks only JSON-RPC and its own MCP.
import { withCause, type Cause } from '../core/fault.js';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { channel, type Channel } from '../core/channel.js';
import { tryCatch } from '../core/result.js';
import { within } from '../core/time.js';
import { turnBridge } from '../core/runtime.js';
import { inside } from '../core/files.js';
import { makeHome, paths, writeOwnerOnly } from '../core/paths.js';
import { modelsOf, onModel } from './acp-models.js';
import { acpOwn, STOPPED } from './acp-own.js';
import { plainOf, speakerOf } from './acp-said.js';
import { AcpError, connect, type Wire } from './acp-wire.js';
import { onPathAsync } from './cli-bins.js';
import { heartbeat, type Heartbeat } from './heartbeat.js';
import { pdfsWithin } from './pdf.js';
import type { Candidate, CandidateContext } from './index.js';
import { EMPTY_USAGE, fixedToolsRefusal, lastUserContent, lastUserImages, type ChatMessage, type ChatRequest, type CliTurnOptions, type Image, type OwnDoor, type Provider, type StreamEvent } from './types.js';

/** Later ACP fronts add data here, never another provider. Commands verified against installed help, 2026-10-25. */
const FRONTS = [
  { id: 'cursor', name: 'Cursor', command: 'agent', args: ['acp'], login: ['login'] },
  { id: 'copilot', name: 'Copilot', command: 'copilot', args: ['--acp'], login: ['login'] },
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
  if (bin === null) return [];
  const row = (at: Pick<Candidate, 'id' | 'model' | 'short'>, pick?: string): Candidate => ({
    ...at, mark: '◇',
    effort: 'none', cacheMinTokens: null, quota: 'plan', priced: false, sealed: null, signIn: { command: f.command, args: f.login },
    open: () => acpProvider({ ...ctx, bin, args: f.args, front: f.id, pick }),
    proof: () => acpProvider({ bin, args: f.args, cwd: ctx.cwd, prefix: '', alone: true, front: f.id, pick }),
  });
  return [
    row({ id: `acp:${f.id}`, model: 'default', short: `${f.name} · installed CLI` }),
    ...modelsOf(f.id).map((model) => row({ id: `acp:${f.id}:${model}`, model, short: model }, model)),
  ];
});

/** `alone`: asked with no tools of Briefy's and no turn behind it, as a pick's one-word check is (`answers.ts`). */
type Options = CliTurnOptions & { readonly alone?: true; /** Whose CLI it is, and the model you chose of it; none is its own default. */ readonly front?: string; readonly pick?: string | undefined; readonly bin: string; readonly args: readonly string[]; readonly cwd: string; readonly prefix: string; readonly own?: OwnDoor };
const AUTH_REQUIRED = -32000;
const causeOf = (error: unknown): Cause | undefined => (error instanceof AcpError && error.code === AUTH_REQUIRED ? { kind: 'login' } : undefined);
const object = z.record(z.string(), z.unknown());
const update = z.object({ sessionId: z.string(), update: object });
const textContent = z.object({ type: z.literal('text'), text: z.string() });
/** What the agent says it reads in a prompt (ACP `initialize`): images only where `promptCapabilities.image` is true,
 *  which the spec makes the client's to check and the SDK defaults to false. Read off Cursor's installed agent
 *  (2026.10.22-27dcf5f, 7096.index.js): `promptCapabilities:{audio:!1,embeddedContext:!1,image:!0}`, and it turns each
 *  prompt `{type:'image', data, mimeType}` block into its own `selectedImages` (`Buffer.from(e.data,"base64")`). */
const reads = z.object({ agentCapabilities: z.object({ promptCapabilities: z.object({ image: z.boolean() }).partial() }).partial() }).partial();
const VERSION = 1;
const PRIVATE_DIR = 0o700;
/** How long a stopped agent has to answer the prompt it was on, as the protocol has it do, before its process is ended. */
const STOP_MS = 3000;

const refusal = (o: Options, req: ChatRequest, owner: string | undefined): string | null => {
  if (!isAbsolute(o.cwd) || !isAbsolute(o.bin)) return 'ACP needs an absolute folder and installed executable';
  if (o.alone !== true && (owner === undefined || owner.trim().length < OWNER_CHARS)) return 'ACP needs this turn’s tool-owner capability';
  if (req.prefix !== o.prefix) return 'ACP prefix differs from the front';
  if (lastUserContent(req.messages).trim() === '' && lastUserImages(req.messages).length === 0) return 'ACP needs a user message';
  return otherModel(o, req) ?? fixedToolsRefusal(req, 'tools');
};
const otherModel = (o: Options, req: ChatRequest): string | null => (req.model === (o.pick ?? 'default') ? null : `ACP answers on ${o.pick ?? 'the installed CLI’s default model'}`);
const OWNER_CHARS = 32;
// The front supplies its effort dial even for an unknown CLI model. Carry it as guidance; the CLI owns model settings.
const prompt = (req: ChatRequest, messages: readonly unknown[] = req.messages): string => `${req.prefix}\n\nYour own tools are yours to use. The briefy MCP tools reach the board, the workers and the browser.${req.effort === undefined || req.effort === 'none' ? '' : ` Effort preference: ${req.effort}.`} Conversation (role and content, in order):\n${JSON.stringify(messages)}`;

/** The pictures of every user message, in conversation order, each named in the replayed text by its place
 *  (`image 1`, …) and sent once as the agent's own image block: never base64 inside the JSON text. */
const pictured = (messages: readonly ChatMessage[]): { readonly messages: readonly unknown[]; readonly images: readonly Image[] } => {
  const images: Image[] = [];
  const named = pdfsWithin(messages, 0).map((m) => {
    if (m.role !== 'user' || m.images === undefined || m.images.length === 0) return m;
    const first = images.length + 1;
    images.push(...m.images);
    return { ...m, images: m.images.map((_, i) => `image ${String(first + i)}`) };
  });
  return { messages: named, images };
};

/** What the agent's `initialize` must agree to before a session opens: this protocol version, and pictures only where
 *  it reads them — an agent that does not is refused in words, never sent a block it would drop. */
const agree = (initialized: Record<string, unknown>, o: { readonly images: boolean }): void => {
  if (initialized['protocolVersion'] !== VERSION) throw new Error('unsupported ACP protocol version');
  if (o.images && reads.safeParse(initialized).data?.agentCapabilities?.promptCapabilities?.image !== true) throw new Error('images are not supported by this agent');
};

/** The prompt blocks: one text block when no message has a picture, and otherwise the text naming each picture, then the
 *  pictures in that order. `more`: what a session that holds the rest of the chat has not heard yet, in its own words. */
const blocks = (req: ChatRequest, more: readonly ChatMessage[] | null): readonly Record<string, string>[] => {
  const p = pictured(more ?? req.messages);
  const said = more === null ? prompt(req, p.messages) : more.map((m) => (m.role === 'user' ? m.content : '')).join('\n\n');
  if (p.images.length === 0) return [{ type: 'text', text: said }];
  const text = more === null ? `${said}\nThe images named above follow in that order.` : said.trim() === '' ? 'Look at the attached images.' : said;
  return [{ type: 'text', text }, ...p.images.map((i) => ({ type: 'image', mimeType: i.mediaType, data: i.data }))];
};

const privateDirectory = async (cwd: string): Promise<string> => {
  await makeHome();
  await mkdir(paths.toolOwners, { recursive: true, mode: PRIVATE_DIR });
  if (inside(await realpath(cwd), await realpath(paths.toolOwners)).ok) throw new Error('ACP tool-owner files must be outside the project');
  return mkdtemp(join(paths.toolOwners, 'turn-'));
};

type Turn = { readonly feed: Channel<StreamEvent>; readonly own: ReturnType<typeof acpOwn>; readonly beat: Heartbeat; readonly abort: AbortSignal };
/** **One CLI process and its session, kept from turn to turn** (the owner, 2026-12-15: each line started a new process
 *  and sent the whole chat again, and Copilot took twice its own time). `heard`: the messages it has been sent. */
type Live = { readonly wire: Wire; readonly directory: string; readonly session: string; readonly initialized: Record<string, unknown>; heard: readonly ChatMessage[]; turn: Turn | null };
type Active = { readonly stop: AbortController; readonly finished: Promise<void> };

const ownerFile = (directory: string): string => join(directory, 'owner');
/** The message as it was sent, or as the chat keeps it: a typed line went with Briefy's state in front of it and is kept
 *  bare (`turn.ts asKept`). Read as another message, it ended the session, and every line started a new process. */
const sameAs = (sent: ChatMessage, kept: ChatMessage | undefined): boolean => {
  if (kept?.role !== sent.role) return false;
  if (sent.role === 'tool' || kept.role === 'tool') return JSON.stringify(sent) === JSON.stringify(kept);
  return sent.content === kept.content || (sent.role === 'user' && kept.content !== '' && sent.content.endsWith(`\n\n${kept.content}`));
};
/** What `live` has not heard of this chat yet, or null where its session is not this chat: the messages it was sent must
 *  be there unchanged, then its own one answer at most, then the person's new lines. */
const unheard = (live: Live, messages: readonly ChatMessage[]): readonly ChatMessage[] | null => {
  if (!live.wire.alive() || live.heard.some((said, i) => !sameAs(said, messages[i]))) return null;
  const rest = messages.slice(live.heard.length), lines = rest.filter((m) => m.role === 'user');
  return lines.length > 0 && rest.length - lines.length <= 1 && rest.every((m) => m.role !== 'tool') ? lines : null;
};
const ended = async (live: Live | null): Promise<void> => {
  live?.wire.close();
  if (live !== null) await rm(live.directory, { recursive: true, force: true });
};

/** A new process and session. Its bridge is told the turn it serves by the owner file, read at each call
 *  (`clients/mcp.ts`), so one bridge serves every turn and holds none between them. */
const opened = async (o: Options, owner: string, turn: Turn, need: { readonly images: boolean }): Promise<Live> => {
  const directory = await privateDirectory(o.cwd);
  let wire: Wire | null = null;
  try {
    await writeOwnerOnly(ownerFile(directory), owner);
    turn.abort.throwIfAborted();
    const at: { live: Live | null } = { live: null };
    const child = spawn(o.bin, [...o.args], { cwd: o.cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const now = (): { readonly turn: Turn; readonly session: string } | null => { const turn = at.live?.turn ?? null; return at.live === null || turn === null ? null : { turn, session: at.live.session }; };
    wire = connect(child, (method, params) => { const t = now(); if (t !== null) hear(t.turn, { session: t.session, front: o.front, initialized: at.live?.initialized ?? {} }, method, params); }, (method, params) => {
      const t = now();
      if (method !== 'session/request_permission') return Promise.resolve(null);
      return Promise.resolve(t === null ? STOPPED : t.turn.own.permit(t.session, params, t.turn.abort));
    });
    turn.abort.addEventListener('abort', wire.close, { once: true });
    const initialized = await wire.call('initialize', { protocolVersion: VERSION, clientInfo: { name: 'briefy', version: '0.1.0' }, clientCapabilities: {} });
    agree(initialized, need);
    // The bridge's launch is every bridge's (`core/runtime.ts turnBridge`): it names the home with the owner file.
    const launch = turnBridge(ownerFile(directory), { ownTools: true });
    const made = await wire.call('session/new', { cwd: o.cwd, mcpServers: o.alone === true ? [] : [{ name: 'briefy', command: launch.command, args: launch.args, env: Object.entries(launch.env).map(([name, value]) => ({ name, value })) }] });
    await onModel(wire, made, o);
    turn.abort.removeEventListener('abort', wire.close);
    at.live = { wire, directory, session: z.string().min(1).parse(made['sessionId']), initialized, heard: [], turn };
    return at.live;
  } catch (error) {
    wire?.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
};

/** The session is kept from turn to turn, past one that was stopped or failed. An agent that does not answer a stop goes
 *  with its process, so nothing it started runs on, and the next turn opens a new one and is sent the chat so far. */
export const acpProvider = (o: Options): Provider => {
  let active: Active | null = null;
  let live: Live | null = null;
  let closed = false;
  /** A stopped turn's agent, until it has answered or its process is ended: the next turn waits for it. */
  let settling: Promise<void> = Promise.resolve();
  const unavailable = (): string | null => closed ? 'ACP provider is closed' : active !== null ? 'ACP already has a turn in flight' : null;
  /** The session this turn is said in, and what it is sent there. */
  const sessionFor = async (req: ChatRequest, owner: string, turn: Turn): Promise<{ readonly at: Live; readonly prompt: readonly Record<string, string>[] }> => {
    const more = live === null ? null : unheard(live, req.messages);
    const prompted = blocks(req, more);
    const images = prompted.length > 1;
    if (live !== null && more !== null) {
      agree(live.initialized, { images });
      await writeOwnerOnly(ownerFile(live.directory), owner);
      live.turn = turn;
      return { at: live, prompt: prompted };
    }
    await ended(live);
    live = null;
    live = await opened(o, owner, turn, { images });
    return { at: live, prompt: prompted };
  };
  async function* stream(req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
    const owner = o.toolOwner?.();
    const no = unavailable() ?? refusal(o, req, owner);
    if (no !== null) { yield { type: 'error', message: no }; return; }
    const stop = new AbortController();
    const abort = AbortSignal.any([stop.signal, ...(signal === undefined ? [] : [signal])]);
    const done = Promise.withResolvers<undefined>();
    active = { stop, finished: done.promise };
    const feed = channel<StreamEvent>(), own = acpOwn(o.own, o.cwd);
    const turn: Turn = { feed, own, beat: heartbeat(own.busy, () => { feed.push({ type: 'alive' }); }), abort };
    /** Whether the session can go on after this prompt; null until it is sent. */
    const ran: { prompt: Promise<boolean> | null; over: boolean } = { prompt: null, over: false };
    const cancel = (): void => {
      if (live !== null && ran.prompt !== null) live.wire.send('session/cancel', { sessionId: live.session });
      feed.push({ type: 'error', message: 'ACP turn cancelled' });
      feed.close();
    };
    abort.addEventListener('abort', cancel, { once: true });
    try {
      await settling;
      abort.throwIfAborted();
      const { at, prompt: said } = await sessionFor(req, owner ?? '', turn);
      abort.throwIfAborted();
      const first = at.heard.length === 0;
      ran.prompt = at.wire.call('session/prompt', { sessionId: at.session, prompt: said }).then((result) => {
        at.heard = req.messages;
        feed.push({ type: 'done', usageKnown: false, usage: { ...EMPTY_USAGE, cacheKnown: false }, finish: result['stopReason'] === 'end_turn' ? 'stop' : 'unknown', providerTtftMs: null });
        return true;
      }).catch((error: unknown) => {
        // Counted as heard, never said again by itself: the agent may have acted on it before it failed.
        at.heard = req.messages;
        const cause = causeOf(error);
        feed.push({ type: 'error', message: String(error), ...withCause(cause) });
        return !first && cause === undefined;
      }).finally(() => { ran.over = true; feed.close(); });
      yield* feed;
    } catch (error) {
      yield { type: 'error', message: `ACP: ${String(error)}`, ...withCause(causeOf(error)) };
    } finally {
      abort.removeEventListener('abort', cancel);
      turn.beat.stop();
      turn.own.close();
      settling = rested(abort.aborted || ran.over ? ran.prompt : null);
      if (!abort.aborted) await settling;
      active = null;
      done.resolve(undefined);
    }
  }
  /** Between turns the kept session serves nobody: its bridge finds no owner, and its calls no turn. */
  const rested = async (prompt: Promise<boolean> | null): Promise<void> => {
    const at = live;
    if (at === null) return;
    at.turn = null;
    // Counted from the stop, and before the file is written.
    const answered = prompt === null ? null : within(prompt, STOP_MS);
    const unowned = o.alone !== true && (await tryCatch(() => writeOwnerOnly(ownerFile(at.directory), ''))).ok;
    if (unowned && (await answered) === true && at.wire.alive()) return;
    live = null;
    await ended(at);
  };
  return { id: 'acp', toolMode: 'managed', keepsHistory: false, ownEffort: true, stream, close: async () => {
    closed = true;
    const turn = active;
    turn?.stop.abort();
    await turn?.finished;
    await ended(live);
    await settling;
    live = null;
  } };
};

const hear = ({ feed, own, beat }: Turn, from: { readonly session: string; readonly front: string | undefined; readonly initialized: Readonly<Record<string, unknown>> }, method: string, params: Record<string, unknown>): void => {
  if (method !== 'session/update') return;
  const p = update.safeParse(params);
  if (!p.success || p.data.sessionId !== from.session) return;
  beat.stirred();
  const u = p.data.update;
  own.observe(u);
  const content = textContent.safeParse(u['content']);
  if (u['sessionUpdate'] === 'agent_message_chunk' && content.success) feed.push({ type: 'delta', text: content.data.text });
  else if (u['sessionUpdate'] === 'agent_thought_chunk' && content.success) feed.push({ type: 'doing', text: content.data.text });
  const plain = plainOf(speakerOf(from.front, from.initialized), u);
  if (plain !== null) feed.push(plain);
};
