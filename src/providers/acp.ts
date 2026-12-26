// One ACP connection for installed CLIs. The CLI owns its login; Briefy speaks only JSON-RPC and its own MCP.
import { withCause, type Cause } from '../core/fault.js';
import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { channel, type Channel } from '../core/channel.js';
import { tryCatch } from '../core/result.js';
import { within } from '../core/time.js';
import { turnBridge } from '../core/runtime.js';
import { modelsOf, onModel } from './acp-models.js';
import { heldIn, type Held } from './acp-held.js';
import { acpOwn, STOPPED } from './acp-own.js';
import { plainOf, speakerOf } from './acp-said.js';
import { AcpError, connect, type Wire } from './acp-wire.js';
import { onPathAsync } from './cli-bins.js';
import { heartbeat, type Heartbeat } from './heartbeat.js';
import { pdfsWithin } from './pdf.js';
import { toolOwner, type ToolOwner } from './tool-owner.js';
import { acpChat } from './acp-chat.js';
import type { Candidate, CandidateContext } from './index.js';
import { EMPTY_USAGE, fixedToolsRefusal, lastUserContent, lastUserImages, type ChatMessage, type ChatRequest, type CliTurnOptions, type OwnDoor, type Provider, type StreamEvent } from './types.js';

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
    open: acpChat(ctx, (its) => acpProvider({ ...ctx, ...its, bin, args: f.args, front: f.id, pick })),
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
const opening = (req: ChatRequest): string => `${req.prefix}\n\nYour own tools are yours to use. The briefy MCP tools reach the board, the workers and the browser.${req.effort === undefined || req.effort === 'none' ? '' : ` Effort preference: ${req.effort}.`}\n\nThe conversation starts here:\n\n`;

/** What the agent's `initialize` must agree to before a session opens: this protocol version, and pictures only where
 *  it reads them — an agent that does not is refused in words, never sent a block it would drop. */
const agree = (initialized: Record<string, unknown>, o: { readonly images: boolean }): void => {
  if (initialized['protocolVersion'] !== VERSION) throw new Error('unsupported ACP protocol version');
  if (o.images && reads.safeParse(initialized).data?.agentCapabilities?.promptCapabilities?.image !== true) throw new Error('images are not supported by this agent');
};

type Said = Extract<ChatMessage, { readonly role: 'user' }>;
/** What a session is sent, as one message: the lines it has not heard, behind its opening where it is new (`opens`), and
 *  their pictures, each as the agent's own image block and never as base64 in the text. */
const saidOf = (lines: readonly ChatMessage[], opens: string): Said => {
  const users = pdfsWithin(lines, 0).flatMap((m) => (m.role === 'user' ? [m] : [])), images = users.flatMap((m) => m.images ?? []);
  const words = users.map((m) => m.content).filter((said) => said.trim() !== '').join('\n\n'), content = words === '' && images.length > 0 ? 'Look at the attached images.' : words;
  return { role: 'user', content: `${opens}${content}`, images };
};
const blocks = ({ content, images = [] }: Said): readonly Record<string, string>[] => [{ type: 'text', text: content }, ...images.map((i) => ({ type: 'image', mimeType: i.mediaType, data: i.data }))];

type Turn = { readonly feed: Channel<StreamEvent>; readonly own: ReturnType<typeof acpOwn>; readonly beat: Heartbeat; readonly abort: AbortSignal };
/** **One CLI process and its session, kept from turn to turn.** `told`: it was opened on what the chat held before it, or
 *  on a chat that held nothing. `prompts` and `fails`: how many it was sent, and how many of the newest failed. */
type Live = { readonly wire: Wire; readonly owned: ToolOwner; readonly session: string; readonly initialized: Record<string, unknown>; readonly held: Held; told: boolean; prompts: number; fails: number; turn: Turn | null };
export type AcpProvider = Provider & { readonly holds: () => Promise<boolean> };
type Active = { readonly stop: AbortController; readonly finished: Promise<void> };

/** Why the chat goes on in a new session, said once as it does. */
const ENDED = 'The session with this CLI had ended, so the chat goes on in a new one, on its newest turns. Commands it left running may have ended with it.';
const FULL = 'The session with this CLI had grown long, so the chat goes on in a new one, on its newest turns. Commands it left running may have ended with it.';
/** A session whose newest prompts failed this many times in a row is let go, so what it holds never keeps a chat from going on. */
const FAILS = 2;
const ended = async (live: Live | null): Promise<void> => {
  live?.wire.close();
  await live?.owned.close();
};

type Hearing = Live & { readonly turn: Turn };
/** A new process and session. Its bridge is told the turn it serves by the owner file, read at each call
 *  (`clients/mcp.ts`), so one bridge serves every turn and holds none between them. */
const opened = async (o: Options, owner: string, turn: Turn, need: { readonly images: boolean }): Promise<Live> => {
  const owned = await toolOwner('acp', o.cwd);
  let wire: Wire | null = null;
  try {
    await owned.give(owner);
    turn.abort.throwIfAborted();
    const at: { live: Live | null } = { live: null };
    const child = spawn(o.bin, [...o.args], { cwd: o.cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const now = (): Hearing | null => { const turn = at.live?.turn ?? null; return at.live === null || turn === null ? null : { ...at.live, turn }; };
    wire = connect(child, (method, params) => { const t = now(); if (t !== null) hear(t, o.front, method, params); }, (method, params) => {
      const t = now();
      if (method !== 'session/request_permission') return Promise.resolve(null);
      return Promise.resolve(t === null ? STOPPED : t.turn.own.permit(t.session, params, t.turn.abort));
    });
    turn.abort.addEventListener('abort', wire.close, { once: true });
    const initialized = await wire.call('initialize', { protocolVersion: VERSION, clientInfo: { name: 'briefy', version: '0.1.0' }, clientCapabilities: {} });
    agree(initialized, need);
    // The bridge's launch is every bridge's (`core/runtime.ts turnBridge`): it names the home with the owner file.
    const launch = turnBridge(owned.file, { ownTools: true });
    const made = await wire.call('session/new', { cwd: o.cwd, mcpServers: o.alone === true ? [] : [{ name: 'briefy', command: launch.command, args: launch.args, env: Object.entries(launch.env).map(([name, value]) => ({ name, value })) }] });
    await onModel(wire, made, o);
    turn.abort.removeEventListener('abort', wire.close);
    at.live = { wire, owned, session: z.string().min(1).parse(made['sessionId']), initialized, held: heldIn(), told: false, prompts: 0, fails: 0, turn };
    return at.live;
  } catch (error) {
    wire?.close();
    await owned.close();
    throw error;
  }
};

/** The session is kept from turn to turn, past one that was stopped or failed. An agent that does not answer a stop goes
 *  with its process, so nothing it started runs on, and the next turn opens a new one.
 *  `holds`: whether the session still has the chat, asked as a turn sits: where it has not, the turn's line brings the
 *  newest turns with it. */
export const acpProvider = (o: Options): AcpProvider => {
  let active: Active | null = null;
  let live: Live | null = null;
  let closed = false;
  /** Whether the next prompt counts on what the session holds (`holds`), why the next session is a new one, and what stands for the conversation as it is now. */
  let held = false, anew: string | null = null, conversation: object = {};
  /** The messages already sent: a turn's later rounds bring its earlier lines again. */
  const sent = new WeakSet<ChatMessage>();
  /** A stopped turn's agent, until it has answered or its process is ended: the next turn waits for it. */
  let settling: Promise<void> = Promise.resolve();
  const unavailable = (): string | null => closed ? 'ACP provider is closed' : active !== null ? 'ACP already has a turn in flight' : null;
  const letGo = async (why: string): Promise<void> => {
    const at = live;
    [live, conversation, anew] = [null, {}, why];
    await tryCatch(() => ended(at));
  };
  /** The conversation as it stands: another one from the moment its process is gone. */
  const mind = (): object => {
    if (live?.wire.alive() === false) void letGo(ENDED);
    return conversation;
  };
  const holds = async (): Promise<boolean> => {
    await settling;
    mind();
    return held = live?.told === true;
  };
  /** The session this turn is said in, and what it is sent there. */
  const sessionFor = async (req: ChatRequest, owner: string, turn: Turn): Promise<{ readonly at: Live; readonly said: Said }> => {
    const unsent = req.messages.filter((m) => m.role === 'user' && !sent.has(m)), lines = unsent.length > 0 ? unsent : req.messages.slice(-1);
    mind();
    const kept = live, said = saidOf(lines, kept === null ? opening(req) : ''), need = { images: said.images !== undefined && said.images.length > 0 };
    if (kept !== null) {
      agree(kept.initialized, need);
      await kept.owned.give(owner);
      kept.turn = turn;
    }
    const at = live = kept ?? await opened(o, owner, turn, need);
    for (const m of lines) sent.add(m);
    return { at, said };
  };
  /** What the session is sent, and whether it can go on after it. */
  const put = async (at: Live, said: Said, feed: Turn['feed']): Promise<boolean> => {
    const first = at.prompts === 0;
    at.prompts += 1;
    // A session opened after this turn was told it had the chat holds none of it: its next line says so.
    at.told ||= !held;
    held = true;
    at.held.sent(said);
    if (first && anew !== null) feed.push({ type: 'unmodeled', kind: 'session', text: anew });
    anew = null;
    const answer = await tryCatch(() => at.wire.call('session/prompt', { sessionId: at.session, prompt: blocks(said) }));
    if (answer.ok) {
      at.fails = 0;
      feed.push({ type: 'done', usageKnown: false, usage: { ...EMPTY_USAGE, cacheKnown: false }, finish: answer.value['stopReason'] === 'end_turn' ? 'stop' : 'unknown', providerTtftMs: null });
      return true;
    }
    // Counted as heard, never said again by itself: the agent may have acted on it before it failed.
    at.fails += 1;
    const cause = causeOf(answer.error);
    feed.push({ type: 'error', message: String(answer.error), ...withCause(cause) });
    return !first && cause === undefined && at.fails < FAILS;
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
      const { at, said } = await sessionFor(req, owner ?? '', turn);
      abort.throwIfAborted();
      ran.prompt = put(at, said, feed).finally(() => { ran.over = true; feed.close(); });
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
    const unowned = o.alone !== true && await at.owned.rest();
    const goesOn = unowned && (await answered) === true && at.wire.alive(), full = at.held.full();
    if ((!goesOn || full) && live === at) await letGo(goesOn ? FULL : ENDED);
  };
  return { id: 'acp', toolMode: 'managed', keepsHistory: true, ownEffort: true, holds, threadOf: mind, stream, close: async () => {
    closed = true;
    const turn = active;
    turn?.stop.abort();
    await turn?.finished;
    await ended(live);
    await settling;
    live = null;
  } };
};

const hear = ({ session, initialized, held, turn: { feed, own, beat } }: Hearing, front: string | undefined, method: string, params: Record<string, unknown>): void => {
  if (method !== 'session/update') return;
  const p = update.safeParse(params);
  if (!p.success || p.data.sessionId !== session) return;
  beat.stirred();
  const u = p.data.update;
  held.heard(u);
  own.observe(u);
  const content = textContent.safeParse(u['content']);
  if (u['sessionUpdate'] === 'agent_message_chunk' && content.success) feed.push({ type: 'delta', text: content.data.text });
  else if (u['sessionUpdate'] === 'agent_thought_chunk' && content.success) feed.push({ type: 'doing', text: content.data.text });
  const plain = plainOf(speakerOf(front, initialized), u);
  if (plain !== null) feed.push(plain);
};
