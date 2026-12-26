// **The chat on the Codex you installed**, on its default model and login. It has two threads: the user's own lines are
// answered on one, and every other line on the other. Both run as the user; what differs is whose words a thread holds,
// and so whose work its turns file. Each has a process, a bridge and an owner file of its own.
import { isDeepStrictEqual } from 'node:util';
import { ok, type Result } from '../core/result.js';
import { inTime, releaseServer, warmServer } from './codex-app.js';
import { codexThreadProvider, type CodexOptions, type CodexThread } from './codex-thread.js';
import type { Candidate, CandidateContext } from './index.js';
import { twoSeats, type Seat, type SeatWords } from './two-sessions.js';
import type { Launch, OpenedOn, Provider } from './types.js';

type Native = NonNullable<CodexOptions['native']>;
type Given = Omit<CodexOptions, 'model' | 'cwd' | 'native'> & Pick<Native, 'mcp' | 'told' | 'unlearnt'> & { /** Its process, where it is not the one every other thread shares. */ readonly process?: string };

/** A thread and what lets go of its process, at once where the thread is still being opened. */
const threadOn = (ctx: CandidateContext, bin: string, { mcp, told, unlearnt, process, ...o }: Given): CodexThread & { readonly release: () => void } => {
  const owner = {}, release = (): void => { releaseServer(owner); };
  const thread = codexThreadProvider({
    model: null, cwd: ctx.cwd, ...o,
    native: {
      connect: () => warmServer(bin, {}, { ownLogin: true, owner, ...(process === undefined ? {} : { name: process }) }), before: () => Promise.resolve(ok(undefined)),
      ...(mcp === undefined ? {} : { mcp }), ...(told === undefined ? {} : { told }), ...(unlearnt === undefined ? {} : { unlearnt }),
    },
  });
  return { ...thread, release, close: async () => { try { await thread.close(); } finally { release(); } } };
};

const WORDS: SeatWords = {
  boxed: (why) => `The tasks this turn files start in Briefy’s sandbox: ${why}`,
  refused: (_mode, why) => why,
};
const refusedFor = (why: string): string => `Codex did not open the thread your own lines have, so the chat’s other thread answers them (${why}). It is tried again when Briefy restarts or your Codex settings change`;

/** How long a line waits for its thread. Codex goes on opening it, and a later line finds it open. */
const OPEN_S = 20;

/** The thread of the user's own lines, opened before their line is put to it: one Codex refuses has then heard nothing
 *  of the line, which goes to the other thread. Refused once, it is not tried again on the same settings. */
const yours = (thread: ReturnType<typeof threadOn>, prefix: () => string): Seat => {
  let opening: Promise<Result<void, string>> | null = null, refusal: { readonly why: string; readonly on: unknown } | null = null;
  const opened = async (): Promise<Result<void, string>> => {
    const r = await thread.ready?.(prefix()) ?? ok(undefined);
    refusal = r.ok ? null : { why: r.error, on: await thread.settings?.() };
    return r;
  };
  const stands = async (): Promise<boolean> => refusal !== null && (opening !== null || isDeepStrictEqual(refusal.on, await thread.settings?.()));
  return {
    permits: async () => {
      if (refusal !== null && await stands()) return refusedFor(refusal.why);
      const r = await inTime(OPEN_S, opening ??= opened().finally(() => { opening = null; }));
      if (r.ok) return null;
      refusal ??= { why: r.error, on: undefined };
      return refusedFor(refusal.why);
    },
    provider: {
      ...thread,
      stream: (req, signal) => thread.stream({ ...req, prefix: prefix() }, signal),
      close: () => { if (opening !== null) thread.release(); return thread.close(); },
    },
  };
};

export const codexChat = (ctx: CandidateContext, bin: string): Pick<Candidate, 'open'> & Required<Pick<Candidate, 'proof'>> => {
  const shared = { tools: ctx.tools, dispatch: ctx.dispatch, mcp: true, ...(ctx.toolOwner === undefined ? {} : { toolOwner: ctx.toolOwner }) } as const;
  const open = (on?: OpenedOn): Provider => {
    const { own } = ctx, asYou = own?.asYou, apart = own?.apart;
    if (on === undefined || asYou === undefined || apart === undefined) return threadOn(ctx, bin, { ...shared, prefix: ctx.prefix, ...(own === undefined ? {} : { own }) });
    const told = new Set<string>(), prefix = (): string => ctx.prefixFor?.('yours') ?? ctx.prefix;
    const seat = (launch: Launch, mine: () => boolean): Seat => {
      const door = apart(mine, launch);
      if (launch === 'yours') return yours(threadOn(ctx, bin, { ...shared, told, prefix: prefix(), own: door, process: 'own-lines' }), prefix);
      return { permits: () => Promise.resolve(null), provider: threadOn(ctx, bin, { ...shared, told, prefix: ctx.prefix, own: door, unlearnt: true }) };
    };
    return twoSeats({ mode: asYou.dial, turn: asYou.turn, words: WORDS, open: (launch, _from, mine) => seat(launch, mine) }, on);
  };
  // A pick's one-word check has no turn behind it, so no tools: the chat's own door refuses a call that names no turn.
  return { open, proof: () => threadOn(ctx, bin, { prefix: '', sealed: true }) };
};
