// One session of an agent on a process of its own: how it is opened, what it is sent, and what is heard of it while a
// turn runs on it.
import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { Channel } from '../core/channel.js';
import { err, ok, type Result } from '../core/result.js';
import { turnBridge } from '../core/runtime.js';
import { between, type Between } from './acp-between.js';
import { hookedIn, settled, type Cards, type First, type Hooked, type Told } from './acp-first.js';
import { acpOwn, STOPPED } from './acp-own.js';
import { commandsOf } from './acp-commands.js';
import { levelOf } from './acp-effort.js';
import { sessionOn, standsAfter } from './acp-resume.js';
import type { Speaker } from '../workers/plainly.js';
import { acts, plainOf, speakerOf } from './acp-said.js';
import type { Trust } from './acp-trust.js';
import { connect, type Wire } from './acp-wire.js';
import { cursorNow } from './cursor-cli.js';
import type { Heartbeat } from './heartbeat.js';
import { pdfsWithin } from './pdf.js';
import type { CliCommand } from '../core/cli-commands.js';
import { toolOwner, type ToolOwner } from './tool-owner.js';
import type { ChatMessage, ChatRequest, CliTurnOptions, OpenedOn, OwnDoor, StreamEvent } from './types.js';

/** `alone`: asked with no tools of Briefy's and no turn behind it, as a pick's one-word check is (`answers.ts`). */
export type AcpOptions = CliTurnOptions & { readonly alone?: true; /** Whose CLI it is, and the model you chose of it; none is its own default. */ readonly front?: string; readonly pick?: string | undefined; /** The mode its new sessions start in, by name. */ readonly mode?: string | undefined; /** Its question about the folder, where it has one. */ readonly trust?: Trust | undefined; readonly bin: string; readonly args: readonly string[]; readonly cwd: string; readonly prefix: string; readonly own?: OwnDoor; /** The conversation its agent saved, on a path opened to save one. */ readonly on?: OpenedOn; /** It is the user's own session: what it asks for with no line open is put to them as in a turn. */ readonly yours?: true; /** Kept by the chat's two sessions between them. */ readonly shown?: Shown; /** How Briefy's hook is put in this CLI, where it has one. */ readonly first?: First | undefined };
/** What the chat shows of its CLI: the commands it lists, and the last word on the effort in force. */
export type Shown = Told & { commands: readonly CliCommand[]; effort: string | null };
const object = z.record(z.string(), z.unknown());
const update = z.object({ sessionId: z.string(), update: object });
const textContent = z.object({ type: z.literal('text'), text: z.string() });
/** What the agent says it reads in a prompt (ACP `initialize`): images only where `promptCapabilities.image` is true,
 *  which the spec makes the client's to check and the SDK defaults to false. Read off Cursor's installed agent
 *  (2026.10.22-27dcf5f, 7096.index.js): `promptCapabilities:{audio:!1,embeddedContext:!1,image:!0}`, and it turns each
 *  prompt `{type:'image', data, mimeType}` block into its own `selectedImages` (`Buffer.from(e.data,"base64")`). */
const reads = z.object({ agentCapabilities: z.object({ promptCapabilities: z.object({ image: z.boolean() }).partial() }).partial() }).partial();
const VERSION = 1;

/** What the agent's `initialize` must agree to before a session opens: this protocol version, and pictures only where
 *  it reads them — an agent that does not is refused in words, never sent a block it would drop. */
export const agree = (initialized: Readonly<Record<string, unknown>>, o: { readonly images: boolean }): void => {
  if (initialized['protocolVersion'] !== VERSION) throw new Error('unsupported ACP protocol version');
  if (o.images && reads.safeParse(initialized).data?.agentCapabilities?.promptCapabilities?.image !== true) throw new Error('images are not supported by this agent');
};

// Where the CLI offers no effort setting, the one chosen goes as guidance.
export const opening = ({ stands }: Pick<Live, 'stands'>, req: ChatRequest): string => `${req.prefix}\n\nYour own tools are yours to use. The briefy MCP tools reach the board, the workers and the browser.${req.effort === undefined || req.effort === 'none' || levelOf(stands) !== null ? '' : ` Effort preference: ${req.effort}.`}\n\nThe conversation starts here:\n\n`;

export type Said = Extract<ChatMessage, { readonly role: 'user' }>;
/** What a session is sent, as one message: the lines it has not heard, behind its opening where it is new (`opens`), and
 *  their pictures, each as the agent's own image block and never as base64 in the text. */
export const saidOf = (lines: readonly ChatMessage[], opens: string): Said => {
  const users = pdfsWithin(lines, 0).flatMap((m) => (m.role === 'user' ? [m] : [])), images = users.flatMap((m) => m.images ?? []);
  const words = users.map((m) => m.content).filter((said) => said.trim() !== '').join('\n\n'), content = words === '' && images.length > 0 ? 'Look at the attached images.' : words;
  return { role: 'user', content: `${opens}${content}`, images };
};
export const pictured = ({ images = [] }: Said): { readonly images: boolean } => ({ images: images.length > 0 });
export const blocks = ({ content, images = [] }: Said): readonly Record<string, string>[] => [{ type: 'text', text: content }, ...images.map((i) => ({ type: 'image', mimeType: i.mediaType, data: i.data }))];

/** `came`: whether anything the agent said or did has come of this turn. */
export type Turn = { readonly feed: Channel<StreamEvent>; readonly own: ReturnType<typeof acpOwn>; readonly beat: Heartbeat; readonly abort: AbortSignal; came: boolean };
/** **One CLI process and its session, kept from turn to turn.** `told`: it was opened on what the chat held before it, or
 *  on a chat that held nothing. `answered`: it has answered a line. `resumed`: it goes on with a conversation it saved.
 *  `begun`: it was sent its opening. `idle`: no line is open on it, so what it says is said by itself (`between`).
 *  `after`: the door of the calls it asks for then, which stays with each until it ends, past the next line.
 *  `stands`: what it says it can be set to and stands on. `ownLevel`: its effort where you chose none. `why`: why it is not the saved one. */
export type Live = { stands: Readonly<Record<string, unknown>>; readonly ownLevel: string | null; readonly why: string | undefined; readonly wire: Wire; readonly owned: ToolOwner; readonly session: string; readonly initialized: Readonly<Record<string, unknown>>; readonly resumed: boolean; begun: boolean; told: boolean; answered: boolean; turn: Turn | null; readonly between: Between; idle: boolean; /** Briefy's hook in this session. */ readonly hooked: Hooked; readonly after?: { readonly own: ReturnType<typeof acpOwn>; readonly stop: AbortController } };

export const ended = async (live: Live | null): Promise<void> => {
  live?.between.flush();
  live?.after?.stop.abort();
  live?.after?.own.close();
  live?.wire.close();
  await live?.hooked.close();
  await live?.owned.close();
};

type Update = Readonly<Record<string, unknown>>;
/** What the user is to be told of the session's hook, in the turn it comes up in, or else in the next. */
export const sayHooked = ({ hooked, turn }: Pick<Live, 'hooked' | 'turn'>): void => {
  const said = turn === null ? null : hooked.says();
  if (said !== null) turn?.feed.push({ type: 'unmodeled', kind: 'session', text: said });
};
const hear = (live: Live, front: string | undefined, u: Update): void => {
  const { turn, after } = live;
  live.stands = standsAfter(live.stands, u);
  live.hooked.sees(u, { refused: (turn?.own ?? after?.own)?.refused(u) === true });
  sayHooked(live);
  if (after?.own.asked(u) === true) after.own.observe({ ...u });
  else if (turn !== null) hearIn(turn, speakerOf(front, live.initialized), u);
  else if (live.idle) {
    after?.own.follow(u);
    live.between.heard(u);
  }
};
const hearIn = (turn: Turn, from: Speaker, u: Update): void => {
  const { feed, own, beat } = turn;
  beat.stirred();
  turn.came ||= acts(u);
  own.observe({ ...u });
  const content = textContent.safeParse(u['content']);
  if (u['sessionUpdate'] === 'agent_message_chunk' && content.success) feed.push({ type: 'delta', text: content.data.text });
  else if (u['sessionUpdate'] === 'agent_thought_chunk' && content.success) feed.push({ type: 'doing', text: content.data.text });
  const plain = plainOf(from, u);
  if (plain !== null) feed.push(plain);
};
/** The update a notification holds, where it is of this session. */
const updateIn = (live: Live | null, method: string, params: unknown): Update | null => {
  const p = method === 'session/update' ? update.safeParse(params).data : undefined;
  return p === undefined || p.sessionId !== live?.session ? null : p.update;
};
const asksAlone = ({ session, idle, after, between: said }: Live, params: Record<string, unknown>): unknown => {
  if (!idle) return STOPPED;
  if (after !== undefined) return after.own.permit(session, params, after.stop.signal);
  said.refused(params);
  return STOPPED;
};
const asks = (live: Live | null, params: Record<string, unknown>): unknown => {
  if (live === null) return STOPPED;
  const { turn } = live;
  if (turn === null) return asksAlone(live, params);
  turn.came = true;
  return turn.own.permit(live.session, params, turn.abort);
};

/** Where a card goes up now: in the open turn, or on what the user's own session left running after it. */
const cardsOf = (live: Live | null): Cards | null => {
  if (live === null) return null;
  if (live.turn !== null) return { own: live.turn.own, signal: live.turn.abort };
  return live.after === undefined ? null : { own: live.after.own, signal: live.after.stop.signal };
};

/** The program a session starts, looked at as it starts: the chat may have found it days before. Or why there is none. */
const programOf = async ({ bin, front }: AcpOptions): Promise<Result<string, string>> => {
  if (front !== 'cursor') return ok(bin);
  const { file, instead } = await cursorNow(bin);
  return file === null ? err(instead?.('chat') ?? 'The Cursor CLI is no longer installed.') : ok(file);
};
/** Whether nothing about the CLI's hook is left to ask the user (`settled`). Another CLI's program under its name is asked
 *  nothing about: the session says so as it opens. */
export const cleared = async (o: AcpOptions, line?: AbortSignal): Promise<boolean> => (await programOf(o)).ok && settled(o, line);

/** `turn` and its `owner`: absent where a saved session is taken up between two turns. */
type Opening = { readonly turn?: Turn; readonly owner?: string; readonly images?: boolean; readonly signal: AbortSignal; readonly saved?: string; /** Hears what the agent says with no line open. */ readonly speak: (words: string) => void };
const hookFor = (o: AcpOptions, file: string, at: { readonly live: Live | null }): Promise<Hooked> =>
  hookedIn(o, { file, told: o.shown ?? { unasked: null }, cards: () => cardsOf(at.live) });
/** A new process, on the session it `saved` where its agent takes that one up, else on a new one. Nothing the agent says or
 *  asks before the session is open is heard: a history said back is no turn. Its bridge is told the turn it serves by the owner file, read at each call
 *  (`clients/mcp.ts`), so one bridge serves every turn and holds none between them. */
export const opened = async (o: AcpOptions, { owner = '', turn, images = false, signal, saved, speak }: Opening): Promise<Live> => {
  const owned = await toolOwner('acp', o.cwd);
  const at: { live: Live | null } = { live: null };
  let wire: Wire | null = null, hooked: Hooked | null = null;
  try {
    const program = await programOf(o);
    if (!program.ok) throw new Error(program.error);
    hooked = await hookFor({ ...o, bin: program.value }, owned.file, at);
    await owned.give(owner);
    signal.throwIfAborted();
    const child = spawn(program.value, [...o.args, ...hooked.args], { cwd: o.cwd, ...hooked.start, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    wire = connect(child, (method, params) => {
      // Said as a session opens, before it is the chat's; both of the chat's sessions are one CLI's.
      const listed = commandsOf(o.front, update.safeParse(params).data?.update ?? {}), u = updateIn(at.live, method, params);
      if (o.shown !== undefined && listed !== null) o.shown.commands = listed;
      if (at.live !== null && u !== null) hear(at.live, o.front, u);
    },
      (method, params) => Promise.resolve(method === 'session/request_permission' ? asks(at.live, params) : null));
    signal.addEventListener('abort', wire.close, { once: true });
    const initialized = await wire.call('initialize', { protocolVersion: VERSION, clientInfo: { name: 'briefy', version: '0.1.0' }, clientCapabilities: {} });
    agree(initialized, { images });
    // The bridge's launch is every bridge's (`core/runtime.ts turnBridge`): it names the home with the owner file.
    const launch = turnBridge(owned.file, { ownTools: true });
    const setup = { cwd: o.cwd, mcpServers: o.alone === true ? [] : [{ name: 'briefy', command: launch.command, args: launch.args, env: Object.entries(launch.env).map(([name, value]) => ({ name, value })) }] };
    const { session, resumed, stands, ownLevel, why } = await sessionOn(wire, { initialized, setup, saved, front: o.front, pick: o.pick, mode: o.mode });
    signal.removeEventListener('abort', wire.close);
    at.live = { wire, owned, session, stands, ownLevel, why, initialized, resumed, begun: resumed, told: resumed, answered: resumed, turn: turn ?? null, between: between(speakerOf(o.front, initialized), speak), idle: false, hooked, ...(o.yours === true ? { after: { own: acpOwn(o.own, o.cwd), stop: new AbortController() } } : {}) };
    return at.live;
  } catch (error) {
    wire?.close();
    await hooked?.close();
    await owned.close();
    throw error;
  }
};
