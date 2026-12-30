// **The chat on the Codex you installed**, on its default model and login. It has two threads: the user's own lines are
// answered on one, and every other line on the other. Both run as the user; what differs is whose words a thread holds,
// and so whose work its turns file. Each has a process, a bridge and an owner file of its own.
import { isDeepStrictEqual } from 'node:util';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { inTime, releaseServer, warmServer, type AppServer } from './codex-app.js';
import { folderAlone, folderOf } from './codex-folder.js';
import { billedOn } from './codex-login.js';
import { modelsOn, unlisted } from './codex-models.js';
import { skillCommands } from './codex-skills.js';
import { codexThreadProvider, type CodexOptions, type CodexThread } from './codex-thread.js';
import type { Candidate, CandidateContext } from './index.js';
import { filingSeats, type Seat } from './two-sessions.js';
import type { Launch, OpenedOn, Provider } from './types.js';

type Native = NonNullable<CodexOptions['native']>;
type Given = Omit<CodexOptions, 'model' | 'cwd' | 'native'> & Pick<Native, 'mcp' | 'told' | 'folder' | 'unlearnt' | 'on' | 'plans'> & { /** Its process, where it is not the one every other thread shares. */ readonly process?: string };

/** The process of the user's own lines. */
const OWN_LINES = 'own-lines';

/** The skills as the menu and the help list them, read on the process of the user's own lines: the other threads' is not
 *  started for a menu. */
const listedOn = (ctx: CandidateContext, bin: string): { readonly commands: NonNullable<Provider['commands']>; readonly release: () => void } => {
  const owner = {};
  let shut = false;
  return {
    commands: async () => {
      if (shut) return [];
      const server = await warmServer(bin, {}, { ownLogin: true, owner, name: OWN_LINES });
      return server.ok ? skillCommands(server.value, ctx.cwd) : [];
    },
    release: () => { shut = true; releaseServer(owner); },
  };
};

/** A thread and what lets go of its process, at once where the thread is still being opened. */
const threadOn = (ctx: CandidateContext, bin: string, { mcp, told, folder, unlearnt, on, plans, process, ...o }: Given): CodexThread & { readonly release: () => void; readonly strays: () => Promise<boolean> } => {
  const owner = {}, release = (): void => { releaseServer(owner); };
  let reached: AppServer | null = null;
  const connect = async (): ReturnType<typeof warmServer> => {
    const server = await warmServer(bin, {}, { ownLogin: true, owner, ...(process === undefined ? {} : { name: process }) });
    // Learned for the picker while the line goes on.
    if (server.ok) { reached = server.value; void tryCatch(() => modelsOn(server.value)); }
    return server;
  };
  const thread = codexThreadProvider({
    model: null, cwd: ctx.cwd, ...o,
    native: {
      connect, picks: true, before: () => Promise.resolve(ok(undefined)),
      ...(mcp === undefined ? {} : { mcp }), ...(told === undefined ? {} : { told }), ...(folder === undefined ? {} : { folder }), ...(unlearnt === undefined ? {} : { unlearnt }), ...(on === undefined ? {} : { on }), ...(plans === undefined ? {} : { plans }),
    },
  });
  const strays = async (): Promise<boolean> => reached !== null && unlisted(reached, ctx.cwd);
  return { ...thread, release, strays, billed: (req, signal) => billedOn(connect, req.model, signal), close: async () => { try { await thread.close(); } finally { release(); } } };
};

const refusedFor = (why: string): string => `Codex did not open the thread your own lines have, so the chat’s other thread answers them (${why}). It is tried again when Briefy restarts or your Codex settings change`;
const lateFor = (why: string): string => `Codex has not opened the thread your own lines have yet, so the chat’s other thread answers this one (${why}). Your next lines go to yours once it is open`;

/** How long a line waits for its thread. Codex goes on opening it, and a later line finds it open. */
const OPEN_S = 20;

/** The thread of the user's own lines, opened before their line is put to it: one Codex refuses has then heard nothing
 *  of the line, which goes to the other thread. Refused once, it is not tried again on the same settings. */
const yours = (thread: ReturnType<typeof threadOn>, prefix: () => string): Seat => {
  type Refusal = { readonly said: string; readonly on: unknown };
  let opening: Promise<Result<void, string>> | null = null, refusal: Refusal | null = null;
  const opened = async (): Promise<Result<void, string>> => {
    const r = await thread.ready?.(prefix()) ?? ok(undefined);
    refusal = r.ok ? null : { said: refusedFor(r.error), on: await thread.settings?.() };
    return r;
  };
  const stands = async (r: Refusal): Promise<boolean> => opening !== null || isDeepStrictEqual(r.on, await thread.settings?.());
  return {
    ...(thread.holds === undefined ? {} : { tookUp: thread.holds }),
    permits: async () => {
      const held = refusal;
      if (held !== null && await stands(held)) return held.said;
      const r = await inTime(OPEN_S, opening ??= opened().finally(() => { opening = null; }));
      if (r.ok) return null;
      refusal ??= { said: lateFor(r.error), on: undefined };
      return refusal.said;
    },
    provider: {
      ...thread,
      stream: (req, signal) => thread.stream({ ...req, prefix: prefix() }, signal),
      close: () => { if (opening !== null) thread.release(); return thread.close(); },
    },
  };
};

type Kept = Awaited<ReturnType<NonNullable<NonNullable<Provider['saved']>['kept']>>>;
/** The thread of every other line. Its process, bridge and tool servers start at its first line, never ahead of one: a
 *  saved one is opened as that line asks what became of it. One that did not open answers no turn, so none is told the
 *  chat on top of a whole conversation: it is opened again for the next (`anew`). */
const others = (thread: ReturnType<typeof threadOn>, prefix: string, { resume }: OpenedOn): Seat => {
  let kept: Promise<Kept> | null = null, shut: string | null = null;
  const taken = async (): Promise<Kept> => {
    const tried = await tryCatch(async () => thread.ready?.(prefix)), r = tried.ok ? tried.value ?? ok(undefined) : err(tried.error.message);
    shut = r.ok ? null : r.error;
    if (!r.ok) return 'failed';
    return thread.holds?.() === true ? 'held' : 'gone';
  };
  return {
    permits: () => Promise.resolve(null),
    provider: {
      ...thread,
      warm: () => undefined,
      async *stream(req, signal) {
        if (shut === null) yield* thread.stream(req, signal);
        else yield { type: 'error', message: `codex-thread: ${shut}` };
      },
      saved: {
        named: (listener) => { thread.saved?.named((id, totals) => { listener(id, totals, { launch: 'sandbox' }); }); },
        kept: () => (resume === null ? Promise.resolve('new') : kept ??= taken()),
      },
    },
  };
};

/** A pick's check. Codex goes on with a model the user's settings name though their sign-in does not have it: its refusal
 *  is said with the way to another one, and the setting stays the user's. */
const checked = (thread: ReturnType<typeof threadOn>): Provider => ({
  ...thread,
  async *stream(req, signal) {
    for await (const e of thread.stream(req, signal)) yield e.type === 'error' && await thread.strays() ? { ...e, message: `${e.message} — choose one with /model` } : e;
  },
});

export const codexChat = (ctx: CandidateContext, bin: string): Pick<Candidate, 'open'> & Required<Pick<Candidate, 'proof'>> => {
  const shared = { tools: ctx.tools, dispatch: ctx.dispatch, mcp: true, ...(ctx.toolOwner === undefined ? {} : { toolOwner: ctx.toolOwner }) } as const;
  const open = (on?: OpenedOn): Provider => {
    const folder = on === undefined ? folderAlone() : folderOf(ctx.cwd, { goesOn: typeof on.resume === 'string' || on.yours !== undefined }), { told } = folder;
    const { own } = ctx, asYou = own?.asYou, apart = own?.apart;
    if (on === undefined || asYou === undefined || apart === undefined) return threadOn(ctx, bin, { ...shared, told, folder, prefix: ctx.prefix, ...(own === undefined ? {} : { own }) });
    const prefix = (): string => ctx.prefixFor?.('yours') ?? ctx.prefix;
    const seat = (launch: Launch, from: OpenedOn, mine: () => boolean): Seat => {
      const door = apart(mine, launch);
      if (launch === 'yours') return yours(threadOn(ctx, bin, { ...shared, told, folder, prefix: prefix(), own: door, process: OWN_LINES, on: from, plans: () => asYou.dial() === 'plan' }), prefix);
      return others(threadOn(ctx, bin, { ...shared, told, folder, prefix: ctx.prefix, own: door, unlearnt: true, on: from }), ctx.prefix, from);
    };
    const chat = filingSeats(asYou, seat, on), { commands, release } = listedOn(ctx, bin);
    return { ...chat, commands, close: async () => { release(); await chat.close(); } };
  };
  // A pick's one-word check has no turn behind it, so no tools: the chat's own door refuses a call that names no turn.
  return { open, proof: () => checked(threadOn(ctx, bin, { prefix: '', sealed: true })) };
};
