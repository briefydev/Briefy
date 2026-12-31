// One ACP connection for installed CLIs. The CLI owns its login; Briefy speaks only JSON-RPC and its own MCP.
import { withCause, type Cause } from '../core/fault.js';
import { basename, isAbsolute } from 'node:path';
import { channel } from '../core/channel.js';
import { tryCatch } from '../core/result.js';
import { within } from '../core/time.js';
import { modelsOf } from './acp-models.js';
import { acpOwn } from './acp-own.js';
import { agree, cleared, ended, opening, pictured, saidOf, sayHooked, type AcpOptions, type Live, type Said, type Shown, type Turn } from './acp-session.js';
import { AcpError, signedOut } from './acp-wire.js';
import { prompted, type Line } from './acp-prompt.js';
import { resumesBy, SessionLost } from './acp-resume.js';
import { onPathAsync } from './cli-bins.js';
import { cursorCli, cursorNow } from './cursor-cli.js';
import { heartbeat } from './heartbeat.js';
import { acpChat } from './acp-chat.js';
import { COPILOT_FIRST } from '../workers/copilot-room.js';
import { CURSOR_FIRST } from '../workers/cursor-own.js';
import { CURSOR_TRUST, opensOn, Untrusted } from './acp-trust.js';
import type { Candidate, CandidateContext } from './index.js';
import { EMPTY_USAGE, fixedToolsRefusal, lastUserContent, lastUserImages, type ChatMessage, type ChatRequest, type Provider, type Spoken, type StreamEvent } from './types.js';

/** Later ACP fronts add data here, never another provider. `mode`: the one its new sessions start in, where that is known. */
const FRONTS = [
  { id: 'cursor', name: 'Cursor', command: 'agent', args: ['acp'], login: ['login'], mode: 'agent', first: CURSOR_FIRST, trust: CURSOR_TRUST },
  { id: 'copilot', name: 'Copilot', command: 'copilot', args: ['--acp'], login: ['login'], mode: undefined, first: COPILOT_FIRST, trust: undefined },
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
    ready: () => pending ??= Promise.all(FRONTS.map(async (f) => {
      const kept = bins.get(f.id), bin = f.id === 'cursor' ? (await (kept === undefined ? cursorCli() : cursorNow(kept))).file : kept ?? await onPathAsync(f.command);
      if (bin === null) bins.delete(f.id); else bins.set(f.id, bin);
    })).then(() => { pending = null; }),
  };
};

export const acpCandidates = (ctx: CandidateContext): Candidate[] => FRONTS.flatMap((f) => {
  const bin = ctx.acpBin?.(f.id) ?? null;
  if (bin === null) return [];
  const row = (at: Pick<Candidate, 'id' | 'model' | 'short' | 'named' | 'apart'>, pick?: string): Candidate => ({
    ...at, mark: '◇',
    effort: 'none', cacheMinTokens: null, quota: 'plan', priced: false, sealed: null, signIn: { command: basename(bin), args: f.login }, saves: f.id,
    open: acpChat(ctx, (its) => acpProvider({ ...ctx, ...its, bin, args: f.args, front: f.id, pick, mode: f.mode, first: f.first, trust: f.trust })),
    proof: () => acpProvider({ bin, args: f.args, cwd: ctx.cwd, prefix: '', alone: true, front: f.id, pick, trust: f.trust }),
  });
  return [
    row({ id: `acp:${f.id}`, model: 'default', short: `${f.name} · installed CLI` }),
    ...[...modelsOf(f.id)].map(([model, { name, apart }]) => row({ id: `acp:${f.id}:${model}`, model, short: name, named: true, ...(apart === '' ? {} : { apart }) }, model)),
  ];
});

const causeOf = (error: unknown): Cause | undefined => (signedOut(error) ? { kind: 'login' } : undefined);
const failedOn = (error: unknown): StreamEvent => ({ type: 'error', message: error instanceof Untrusted ? error.message : `ACP: ${String(error)}`, ...withCause(causeOf(error)) });
/** How long a stopped agent has to answer the prompt it was on, as the protocol has it do, before its process is ended. */
const STOP_MS = 3000;

const refusal = (o: AcpOptions, req: ChatRequest, owner: string): string | null => {
  if (!isAbsolute(o.cwd) || !isAbsolute(o.bin)) return 'ACP needs an absolute folder and installed executable';
  if (o.alone !== true && owner.trim().length < OWNER_CHARS) return 'ACP needs this turn’s tool-owner capability';
  if (req.prefix !== o.prefix) return 'ACP prefix differs from the front';
  if (lastUserContent(req.messages).trim() === '' && lastUserImages(req.messages).length === 0) return 'ACP needs a user message';
  return otherModel(o, req) ?? fixedToolsRefusal(req, 'tools');
};
const otherModel = (o: AcpOptions, req: ChatRequest): string | null => (req.model === (o.pick ?? 'default') ? null : `ACP answers on ${o.pick ?? 'the installed CLI’s default model'}`);
const OWNER_CHARS = 32;

const doneOn = (stopReason: unknown): StreamEvent => ({ type: 'done', usageKnown: false, usage: { ...EMPTY_USAGE, cacheKnown: false }, finish: stopReason === 'end_turn' ? 'stop' : 'unknown', providerTtftMs: null });

export type AcpProvider = Provider & { readonly holds: (turn?: AbortSignal) => Promise<boolean> };
type Active = { readonly stop: AbortController; readonly finished: Promise<void> };

/** Why the chat goes on in a new session, said once as it does. */
const ENDED = 'The session with this CLI had ended, so the chat goes on in a new one, on its newest turns. Commands it left running may have ended with it.';
const BACK = 'The session with this CLI had ended and was opened again with its whole conversation. Commands it left running may have ended with it.';
const lostFor = (why: string | undefined): string => `The chat’s saved session with this CLI could not be taken up again on today’s settings${why === undefined ? '' : ` (${why})`}, so the chat goes on in a new one, on its newest turns.`;
const refusedFor = (why: string): string => `The session with this CLI did not take this line (${why}), so the line is asked once more in a new one, on the chat’s newest turns. If that one takes it, the chat goes on there, and commands the old one left running end with it.`;
/** A session whose newest prompts failed this many times in a row is let go, so what it holds never keeps a chat from going on. */
const FAILS = 2;

/** How long an agent may take to start and take up a saved session, before the chat goes on in a new one: less than a line
 *  waits for its session (`two-sessions.ts`). */
const RESUME_MS = 25_000;

/** The session is kept from turn to turn, past one that was stopped or failed, at whatever size: the agent compacts its
 *  own context. An agent that does not answer a stop goes with its process, so nothing it started runs on, and the next
 *  turn opens a new one: on the conversation the agent saved, where it takes that up again.
 *  `holds`: whether the session still has the chat, asked as a turn sits: where it has not, the turn's line brings the
 *  newest turns with it. */
export const acpProvider = (given: AcpOptions): AcpProvider => {
  const shown: Shown = given.shown ?? { commands: [], effort: null, unasked: null }, o = { ...given, shown };
  let active: Active | null = null;
  /** The session the chat is on, and the one it was on while a line that one refused is asked in a new one. */
  let live: Live | null = null, spare: Live | null = null;
  let closed = false;
  /** Whether the next prompt counts on what the session holds (`holds`), why the next session is a new one, and what stands for the conversation as it is now. */
  let held = false, anew: string | null = null, conversation: object = {};
  /** How many of the newest prompts failed, in a row. */
  let fails = 0;
  /** The conversation the agent saved last, the one to go on with once the process has ended; and why the CLI could not be
   *  asked for it as this turn sat, which is the turn's answer: a line on a session that holds nothing would look whole. */
  let resume = o.on?.resume ?? null, stuck: Error | null = null;
  let rejoining: Promise<void> | null = null, told = false, named: Parameters<NonNullable<Provider['saved']>['named']>[0] = () => undefined;
  const shut = new AbortController(), opens = opensOn(o);
  let spoke: Spoken = () => () => undefined;
  // Its words come whole, at once: a turn opened and answered together, with nothing left to stop.
  const speak = (words: string): void => { spoke(() => false)({ words }); };
  /** The messages already sent: a turn's later rounds bring its earlier lines again. */
  const sent = new WeakSet<ChatMessage>();
  /** A stopped turn's agent, until it has answered or its process is ended: the next turn waits for it. */
  let settling: Promise<void> = Promise.resolve();
  const unavailable = (): string | null => closed ? 'ACP provider is closed' : active !== null ? 'ACP already has a turn in flight' : null;
  /** The session ended, and the chat back on the one a line was being asked again beside, where there is one. */
  const letGo = async (): Promise<void> => {
    const at = live;
    if (spare === null) [live, conversation, anew] = [null, {}, ENDED];
    else [live, spare] = [spare, null];
    await tryCatch(() => ended(at));
  };
  /** The conversation as it stands: another one from the moment its process is gone. */
  const mind = (): object => {
    if (live?.wire.alive() === false) void letGo();
    return conversation;
  };
  const rejoin = async (saved: string): Promise<void> => {
    const signal = AbortSignal.any([shut.signal, AbortSignal.timeout(RESUME_MS)]), back = await tryCatch(() => opens.open({ signal, saved, speak }));
    if (back.ok) live = back.value;
    if (back.ok && back.value.resumed) { anew = anew === null ? null : BACK; return; }
    if (back.ok || signal.aborted || back.error instanceof SessionLost) [resume, anew, fails] = [null, lostFor(back.ok ? back.value.why : undefined), 0];
    else stuck = back.error;
  };
  /** The saved conversation taken up, where no process has the chat. */
  const rejoined = async (): Promise<void> => {
    mind();
    if (live === null && resume !== null && !closed) await (rejoining ??= rejoin(resume).finally(() => { rejoining = null; }));
  };
  const begin = async (signal: AbortSignal): Promise<void> => {
    const made = await tryCatch(() => opens.open({ signal, speak }));
    if (made.ok) [live, fails] = [made.value, 0];
    else stuck = made.error;
  };
  /** The session there before the line is said, where its CLI may have a question about the folder: why it is not, or null. */
  const ahead = async (line: AbortSignal): Promise<Error | null> => {
    await rejoined();
    if (o.trust !== undefined && live === null && stuck === null && !closed) await (rejoining ??= begin(line).finally(() => { rejoining = null; }));
    return stuck;
  };
  /** …once the user has answered what the CLI, and Briefy for its hook, ask first: on their line, before any clock of its runs. */
  const readied = async (line: AbortSignal): Promise<Error | null> => {
    const no = await opens.before(line);
    if (no !== null) return no;
    await cleared(o, opens.agreed() ? undefined : line);
    const failed = line.aborted ? null : await ahead(line);
    if (failed === null) return null;
    const still = await opens.asked(failed, line);
    stuck = null;
    return still ?? ahead(line);
  };
  const holds = async (turn = shut.signal): Promise<boolean> => {
    await settling;
    stuck = null;
    mind();
    if (live === null && !closed) stuck = await readied(AbortSignal.any([shut.signal, turn]));
    if (turn.aborted) return held = false;
    return held = live?.told === true;
  };
  /** The session this turn is said in, and what it is sent there. */
  const sessionFor = async (req: ChatRequest, owner: string, turn: Turn): Promise<{ readonly at: Live; readonly said: Said }> => {
    const unsent = req.messages.filter((m) => m.role === 'user' && !sent.has(m)), lines = unsent.length > 0 ? unsent : req.messages.slice(-1);
    // Told that its session has the chat, the line brings none of it.
    if (held) await rejoined(); else mind();
    if (stuck !== null) throw stuck;
    const kept = live, words = saidOf(lines, '');
    if (kept !== null) {
      agree(kept.initialized, pictured(words));
      await kept.owned.give(owner);
      kept.between.flush();
      [kept.turn, kept.idle] = [turn, false];
    } else fails = 0;
    const at = live = kept ?? await opens.open({ owner, turn, signal: turn.abort, speak, ...pictured(words) });
    sayHooked(at);
    // A command goes as it was typed; the first line after it brings the opening.
    const said = at.begun || req.bare === true ? words : saidOf(lines, opening(at, req));
    at.begun ||= req.bare !== true;
    for (const m of lines) sent.add(m);
    return { at, said };
  };
  /** Kept from its first answer on: an agent may save no session that had none. Said again by each provider, so the rows
   *  say whose conversation the turns of this model are in (`thread-carry.ts`). */
  const keep = ({ initialized, session, begun }: Live): void => {
    if (o.on === undefined || !begun || (told && resume === session) || resumesBy(initialized) === null) return;
    [resume, told] = [session, true];
    named(session);
  };
  /** The session sent its prompt: null once it answered, else why it did not. */
  const put = async (at: Live, line: Line): Promise<Error | null> => {
    const { req: { bare }, turn: { feed, abort } } = line;
    // A session opened after this turn was told it had the chat holds none of it: its next line says so.
    if (bare !== true) at.told ||= !held;
    held = true;
    if (anew !== null) feed.push({ type: 'unmodeled', kind: 'session', text: anew });
    anew = null;
    const answer = await prompted(at, line, o);
    [at.turn, at.idle] = [null, !abort.aborted];
    // Not sent, it leaves the session as it was, and what it says of that is the turn's answer.
    if (answer === null) { feed.push(doneOn('end_turn')); return null; }
    if (!answer.ok) return answer.error;
    const { stopReason } = answer.value;
    fails = 0;
    if (stopReason !== 'cancelled') { at.answered = true; keep(at); }
    feed.push(doneOn(stopReason));
    return null;
  };
  /** **A line its session refused before anything came of it**, asked once in a new session on the chat's newest turns:
   *  whether the chat goes on there. Where the new one gives nothing either, the chat stays on the session it had. */
  const askedAnew = async (old: Live, { req, owner, said, turn }: Line, recap: string): Promise<boolean> => {
    await old.owned.rest();
    const made = await tryCatch(() => opens.open({ owner, turn, signal: turn.abort, speak, ...pictured(said) }));
    if (!made.ok) return false;
    const next = made.value;
    if (turn.abort.aborted) { await ended(next); return false; }
    [live, spare] = [next, old];
    [next.told, next.begun] = [true, true];
    const failed = await put(next, { req, owner, turn, said: { ...said, content: `${opening(next, req)}${recap}\n\n${said.content}` } });
    // Let go already, at a stop it did not answer.
    if (live !== next) return false;
    const stays = next.answered || turn.came;
    [live, spare] = [stays ? next : old, null];
    await tryCatch(() => ended(stays ? old : next));
    if (!stays) return false;
    [conversation, next.answered, fails] = [{}, true, failed === null ? 0 : 1];
    if (resume !== next.session) resume = null;
    if (failed !== null) turn.feed.push({ type: 'error', message: String(failed), ...withCause(causeOf(failed)) });
    return true;
  };
  /** What a new session would be told of the chat, where this one refused the line in its own words before anything came of
   *  it; null where the line is not asked again. A process that ended says nothing of what it did first. */
  const recapFor = (at: Live, { req, turn }: Line, error: Error): string | null =>
    (at.answered && !turn.came && error instanceof AcpError && !signedOut(error) ? req.anew?.() ?? null : null);
  /** The line put to its session, and whether that one can go on after it. */
  const asked = async (at: Live, line: Line): Promise<boolean> => {
    const { turn: { abort, feed } } = line, error = await put(at, line);
    if (error === null) return true;
    const lost = signedOut(error), recap = recapFor(at, line, error);
    // An agent may answer a stop with an error: it has answered.
    if (abort.aborted) return error instanceof AcpError && !lost;
    if (recap !== null) {
      feed.push({ type: 'unmodeled', kind: 'session', text: refusedFor(error.message) });
      if (await askedAnew(at, line, recap)) return true;
    } else fails += 1;
    // Never said again by itself once anything came: the agent may have acted on it before it failed.
    feed.push({ type: 'error', message: String(error), ...withCause(causeOf(error)) });
    if (fails >= FAILS) resume = null;
    return at.answered && !lost && fails < FAILS;
  };
  async function* stream(req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
    const owner = o.toolOwner?.() ?? '';
    const no = unavailable() ?? refusal(o, req, owner);
    if (no !== null) { yield { type: 'error', message: no }; return; }
    const stop = new AbortController();
    const abort = AbortSignal.any([stop.signal, ...(signal === undefined ? [] : [signal])]);
    const done = Promise.withResolvers<undefined>();
    active = { stop, finished: done.promise };
    const feed = channel<StreamEvent>(), own = acpOwn(o.own, o.cwd);
    const turn: Turn = { feed, own, beat: heartbeat(own.busy, () => { feed.push({ type: 'alive' }); }), abort, came: false };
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
      const { at, said } = await sessionFor(req, owner, turn);
      abort.throwIfAborted();
      ran.prompt = asked(at, { req, owner, said, turn }).finally(() => { ran.over = true; feed.close(); });
      yield* feed;
    } catch (error) {
      yield failedOn(opens.worded(error));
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
    const goesOn = unowned && (await answered) === true && at.wire.alive();
    if (goesOn) at.idle = true;
    else if (live === at) await letGo();
  };
  const saved: NonNullable<Provider['saved']> = {
    named: (listener) => { named = listener; },
    // A session opened ahead of the user's answer would go on without the hook.
    kept: async () => { if (stuck === null && await cleared(o)) await rejoined(); return live?.resumed === true ? 'held' : 'new'; },
  };
  return { id: 'acp', toolMode: 'managed', keepsHistory: true, ownEffort: true, fitsEffort: true, commands: () => Promise.resolve(shown.commands), holds, threadOf: mind, stream, speaks: (listener) => { spoke = listener; }, ...(o.on === undefined ? {} : { saved }), close: async () => {
    closed = true;
    shut.abort();
    const turn = active;
    turn?.stop.abort();
    await turn?.finished;
    await rejoining;
    await Promise.all([live, spare].map(ended));
    await settling;
    live = null;
  } };
};
