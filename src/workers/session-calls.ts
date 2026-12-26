// What Briefy says of a call of a session with no sandbox before the CLI's own permission mode decides it. The daemon is
// asked about each; without one, a read of a secret and a command that publishes are refused, and the rest is the CLI's. So it
// goes with one that does not answer in time, where the holder read the call to its end.
import { z } from 'zod';
import { tryCatch, type Result } from '../core/result.js';
import { MOVED_CALL, NOT_ANSWERING } from '../core/words.js';
import { placedIn } from '../providers/command-actions.js';
import type { OwnCall } from '../providers/types.js';
import type { Push } from '../tools/push-ask.js';
import type { CommandShell } from './open-launch.js';
import type { SessionsHeld } from './keeper-start.js';

/** Work that a call hands to an agent whose own calls reach no hook of Briefy's, or a page it has the CLI publish. */
export type HandOver = { readonly agent: string; /** What tells this definition of the agent from another. */ readonly by: string; readonly why: string; /** What works without it. */ readonly instead: string; /** A yes is for the next call that is the same, once. */ readonly once?: true | undefined };
/** One tool call of a session: its id, the log the CLI keeps of the session and the folder the call runs in, as its hook names
 *  them; '' for one it does not name. */
export type SessionCall = { readonly tool: string; readonly input: unknown; readonly id: string; readonly log: string; readonly cwd: string; /** The command that this call is a part of, where the CLI asks about both. */ readonly parent?: string | null | undefined; readonly handOver?: HandOver | undefined };
/** Where a session runs, and the variables its CLI started with. */
export type SessionAt = { readonly cwd: string; readonly env: NodeJS.ProcessEnv };
export type SessionReads = {
  /** The shell the CLI hands its commands to; absent where it may be any. */
  readonly shell?: CommandShell;
  /** The folder in the temp folder that the CLI's own sandbox lets a command write, where git's question at a push goes. */
  readonly asksUnder?: string;
  /** What a call does, as Briefy weighs it; none for one it never asks about first. */
  readonly callsIn: (tool: string, input: unknown, log: string) => readonly OwnCall[];
  /** The CLI ends a hook before the user can be expected to answer, so Briefy's card stays open after it, and its answer is
   *  for the next call that is the same. */
  readonly cardOutlasts?: true;
  /** The CLI asks the user by its own rules and takes a yes of Briefy's hook, so the hook says it where full-auto is set at this
   *  machine, and after a yes on Briefy's card. */
  readonly takesYes?: true;
  /** Whether the user has rules of their own that the CLI is to go by alone, read at each call: Briefy then gives it no yes. */
  readonly keepsRules?: (at: SessionAt) => boolean;
  /** The most seconds the hook of a call may wait for its card, for a CLI that ends a hook sooner than a card would. */
  readonly hookEndsS?: number;
  /** A call that the daemon is late to judge is refused, whatever mode the CLI is in. */
  readonly refusesLate?: true;
  /** With `takesYes`: whether Briefy cannot tell what a call does that `callsIn` names nothing of, so that full-auto leaves it
   *  to the CLI's own question. */
  readonly unread?: (tool: string, input: unknown) => boolean;
  /** What a call hands to an agent that Briefy does not see, or publishes by a setting of the user's, in a session in this
   *  folder and environment, so that it is asked about on a card that outlasts the hook. Null for every other. */
  readonly handsTo?: (call: SessionCall, at: SessionAt) => Promise<HandOver | null>;
  /** What the CLI's log says of its own prompt. Absent: it does not say in time that a call was allowed, so Briefy asks on a
   *  card of its own and the call waits for the answer. */
  readonly record?: {
    /** Whether the log says that this call was allowed, and has no result of it yet. */
    readonly runs: (log: string, id: string) => Promise<boolean>;
    /** Has a CLI that starts in these variables say who answered its prompts, or why it cannot. */
    readonly answers: (variables: Readonly<Record<string, string>>) => Promise<CallAnswers | { readonly unheard: string }>;
  } | undefined;
  /** With `record`: whether the CLI may be set to refuse a call that it would have to ask the user about. */
  readonly refusesToAsk?: (at: SessionAt) => Promise<boolean>;
};
/** How a session that starts here is read: one whose CLI may refuse rather than ask has Briefy's card. */
export const readsAt = async (reads: SessionReads | undefined, at: SessionAt): Promise<SessionReads | undefined> => {
  const onCard = await reads?.refusesToAsk?.(at) === true;
  return reads !== undefined && onCard ? { ...reads, record: undefined } : reads;
};
/** What a call does, in the folder it runs in: the one its hook names, or the one the call names from there. */
export const callsAt = ({ callsIn }: Pick<SessionReads, 'callsIn'>, { tool, input, log, cwd }: SessionCall): readonly OwnCall[] => {
  const from = cwd === '' ? undefined : cwd;
  return callsIn(tool, input, log).map((call) => placedIn(call, from));
};
/** Whether a call that Briefy asks about waits for a card of its own. */
export const asksOnCard = (reads: Pick<SessionReads, 'record'> | undefined): boolean => reads !== undefined && reads.record === undefined;
/** The daemon's card for a call that `judge` said is asked about, for as long as the user takes. */
export const ON_CARD = 'judgeOnCard';
/** What a daemon that has not answered yet is taken to have said (`keeper-peer.ts`). */
export const LATE = 'the room holder call timed out';
export type CallAnswers = {
  /** What the CLI is started with to say it. */
  readonly env: Readonly<Record<string, string>>;
  /** Whether the user allowed this call in the CLI's own prompt. No word of it in time is no. */
  readonly byUser: (id: string) => Promise<boolean>;
  /** Told a call before the CLI is to ask about it, with the log its hook names. */
  readonly asked?: (id: string, log: string) => Promise<void>;
  readonly close: () => void;
};
/** The call the CLI was last to ask about, and whether the user then allowed it there. */
export const lastAsked = (): { readonly asks: (id: string, log?: string) => Promise<void>; readonly hears: (from: CallAnswers) => void; readonly allowed: () => Promise<string | null> } => {
  let last: string | null = null, heard: CallAnswers | null = null;
  return {
    asks: async (id, log = '') => { last = id; await heard?.asked?.(id, log); },
    hears: (from) => { heard = from; },
    allowed: async () => { const id = last; return id !== null && await heard?.byUser(id) === true ? id : null; },
  };
};
const refused = z.object({ refused: z.string() }).readonly();
const allowed = z.object({ allowed: z.literal(true) }).readonly();
/** The CLI is not to ask about a call: the daemon's word alone, and only to a CLI that takes it (`SessionReads.takesYes`). */
export const ALLOWED: z.infer<typeof allowed> = { allowed: true };
/** What the daemon answers of a call: null for one that is the CLI's own to decide, a yes to it, why the CLI is to ask about it,
 *  or why it does not go. */
const callSaid = z.union([z.null(), z.string(), refused, allowed]);
export type CallSaid = z.infer<typeof callSaid>;
/** A hook that waits for its answer. `signal`: it no longer does, for it gave up or its CLI ended it. `asked`: tells it that
 *  its call is taken, so it waits for the answer for as long as a question may take. */
export type Waiting = { readonly signal: AbortSignal; readonly asked: () => void };
/** The same, as the holder acts on it. */
export type SessionCalls = (call: SessionCall, waiting?: Waiting) => Promise<z.infer<typeof refused> | z.infer<typeof allowed> | { readonly asks: string } | null>;

/** A push as it is shown and asked about: the address as git has it stays with git. */
export type StartedPush = Omit<Push, 'to'> & { /** Whether `url` is that address, with nothing of it left out. */ readonly whole: boolean; /** What tells it from another (`PermissionRequest.exact`). */ readonly exact: string };
export type RoomPush<P extends StartedPush = StartedPush> = (push: P, signal?: AbortSignal) => Promise<string | null>;
/** …with the call the user allowed in the CLI's own prompt as it came, or null. */
export type HeldPush = StartedPush & { readonly allowed: string | null };

type Given = {
  readonly workerId: string;
  readonly ask: (method: string, value: unknown, signal?: AbortSignal) => Promise<Result<unknown, string>>;
  readonly reads: SessionReads;
  readonly at?: SessionAt;
  readonly weigh: ReturnType<SessionsHeld['weigh']>;
  readonly whole: SessionsHeld['whole'];
  /** Told once, when a call first went on with no answer of a daemon that is there. */
  readonly slow: () => void;
  /** Told each call the CLI is to ask about. */
  readonly asks: (id: string, log: string) => Promise<void> | void;
};
const NOBODY = 'Briefy could not be asked. Open Briefy, then try again.';
/** What is said of a call that could not be read, where there is no daemon to ask. */
const UNREAD = { why: 'not run yet: Briefy could not read this call, which is no rule against it', held: true };

/** What is said of each of these calls that anything is said of. */
export const eachSaid = async <T>(calls: readonly OwnCall[], weigh: (call: OwnCall) => Promise<T | null>): Promise<readonly T[]> => {
  const said: T[] = [];
  for (const call of calls) { const one = await weigh(call); if (one !== null) said.push(one); }
  return said;
};
export const whyAll = (said: readonly { readonly why: string }[]): string => [...new Set(said.map(({ why }) => why))].join('; ');

type Weighed = readonly { readonly why: string; readonly held: boolean }[];
/** `toEnd`: the holder read all of the call, so nothing found is nothing there that the daemon would find. */
type Reading = { readonly found: Weighed; readonly toEnd: boolean };
/** Well inside the time a hook waits for a sign that its call is taken (`hooks.ts`). */
const TAKEN_MS = 1000;
/** What the holder itself finds in a call that Briefy asks about. Its hook hears of it before the daemon answers, so a
 *  daemon that does not answer holds no other call back. */
const weighed = async ({ reads, weigh, whole }: Pick<Given, 'reads' | 'weigh' | 'whole'>, call: SessionCall, waiting: Waiting | undefined): Promise<Reading> => {
  const read = await tryCatch(async () => { const calls = callsAt(reads, call), toEnd = whole(calls); return { found: await eachSaid(calls, weigh), toEnd }; });
  const handed = call.handOver === undefined ? [] : [{ why: call.handOver.why, held: true }];
  const found = [...handed, ...(read.ok ? read.value.found : [UNREAD])];
  if (found.length > 0) waiting?.asked();
  return { found, toEnd: read.ok && read.value.toEnd };
};
/** With no daemon to ask. */
const alone = (reads: SessionReads, found: Weighed): Awaited<ReturnType<SessionCalls>> => {
  if (found.length === 0) return null;
  return asksOnCard(reads) || found.some(({ held }) => held) ? { refused: `${whyAll(found)}, and ${NOBODY}` } : { asks: whyAll(found) };
};
const isLate = (said: Result<unknown, string>): boolean => !said.ok && said.error === LATE;
/** Of a call that the holder did not read to its end the daemon may know what the holder does not. */
const goesOnLate = (reads: SessionReads, { toEnd }: Reading): boolean => toEnd && reads.refusesLate !== true;
/** Why a call the daemon has judged is asked about, or its word on one that is not. What the holder found, and the daemon did not, is
 *  the CLI's to ask about, over a yes. */
const weighing = (said: CallSaid, { found, handOver }: Pick<Reading, 'found'> & Pick<SessionCall, 'handOver'>): CallSaid =>
  said === null || typeof said === 'string' || 'refused' in said ? said ?? handOver?.why ?? null : handOver?.why ?? (found.length === 0 ? said : null);
const callAnswer = ({ workerId, ask, asks, ...by }: Given): SessionCalls => async (call, waiting) => {
  const { tool, input, id, log, cwd, parent, handOver } = call, reading = weighed(by, call, waiting);
  const put = async (method: string): Promise<CallSaid | undefined> => {
    const said = await ask(method, { workerId, tool, input, call: { id, log, cwd, parent, handOver } }, waiting?.signal), answer = callSaid.safeParse(said.ok ? said.value : undefined);
    if (isLate(said) && (await reading).found.length === 0) {
      if (method !== 'judge' || !goesOnLate(by.reads, await reading)) return { refused: NOT_ANSWERING };
      by.slow();
    }
    return !said.ok && said.error === MOVED_CALL ? { refused: MOVED_CALL } : answer.data;
  };
  const [{ found }, said] = await Promise.all([reading, put('judge')]);
  if (said === undefined) return alone(by.reads, found);
  const why = weighing(said, { found, handOver });
  if (typeof why !== 'string') return why;
  // The daemon knows of secrets that the holder does not, so its word too has the hook wait, before there is a card.
  waiting?.asked();
  if (asksOnCard(by.reads)) {
    const answer = await put(ON_CARD);
    return answer === undefined || typeof answer === 'string' ? { refused: `${why}, and ${NOBODY}` } : answer;
  }
  await asks(id, log);
  return { asks: why };
};
/** A yes, but where the user's own rules are to be gone by. */
const unlessRules = (said: Awaited<ReturnType<SessionCalls>>, { reads, at }: Pick<Given, 'reads' | 'at'>): typeof said =>
  (said !== null && 'allowed' in said && at !== undefined && reads.keepsRules?.(at) === true ? null : said);
/** Its hook is told, where there is no answer yet, that the call is taken: the call then goes by its answer alone, and never
 *  by the time that took. */
export const sessionCalls = (o: Given): SessionCalls => {
  let told = false;
  const answer = callAnswer({ ...o, slow: () => { if (!told) { told = true; o.slow(); } } });
  return async (call, waiting) => {
    const slow = setTimeout(() => { waiting?.asked(); }, TAKEN_MS);
    try {
      const handOver = o.at === undefined ? null : await o.reads.handsTo?.(call, o.at) ?? null;
      const said = unlessRules(await answer(handOver === null ? call : { ...call, handOver }, waiting), o);
      return handOver !== null && said !== null && 'refused' in said ? { refused: `${said.refused} ${handOver.instead}` } : said;
    } finally { clearTimeout(slow); }
  };
};
