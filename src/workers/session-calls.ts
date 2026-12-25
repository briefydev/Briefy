// What Briefy says of a call of a session with no sandbox before the CLI's own permission mode decides it. The daemon is
// asked about each; without one, a read of a secret and a command that publishes are refused, and the rest is the CLI's.
import { z } from 'zod';
import { tryCatch, type Result } from '../core/result.js';
import { MOVED_CALL } from '../core/words.js';
import { placedIn } from '../providers/command-actions.js';
import type { OwnCall } from '../providers/types.js';
import type { Push } from '../tools/push-ask.js';
import type { CommandShell } from './open-launch.js';
import type { SessionsHeld } from './keeper-start.js';

/** One tool call of a session: its id, the log the CLI keeps of the session and the folder the call runs in, as its hook names
 *  them; '' for one it does not name. */
export type SessionCall = { readonly tool: string; readonly input: unknown; readonly id: string; readonly log: string; readonly cwd: string };
export type SessionReads = {
  /** The shell the CLI hands its commands to; absent where it may be any. */
  readonly shell?: CommandShell;
  /** What a call does, as Briefy weighs it; none for one it never asks about first. */
  readonly callsIn: (tool: string, input: unknown, log: string) => readonly OwnCall[];
  /** What the CLI's log says of its own prompt. Absent: it does not say in time that a call was allowed, so Briefy asks on a
   *  card of its own and the call waits for the answer. */
  readonly record?: {
    /** Whether the log says that this call was allowed, and has no result of it yet. */
    readonly runs: (log: string, id: string) => Promise<boolean>;
    /** Has a CLI that starts in these variables say who answered its prompts, or why it cannot. */
    readonly answers: (variables: Readonly<Record<string, string>>) => Promise<CallAnswers | { readonly unheard: string }>;
  };
};
/** What a call does, in the folder it runs in. */
export const callsAt = ({ callsIn }: Pick<SessionReads, 'callsIn'>, { tool, input, log, cwd }: SessionCall): readonly OwnCall[] => {
  const from = cwd === '' ? undefined : cwd;
  return callsIn(tool, input, log).map((call) => placedIn(call, from));
};
/** Whether a call that Briefy asks about waits for a card of its own. */
export const asksOnCard = (reads: Pick<SessionReads, 'record'> | undefined): boolean => reads !== undefined && reads.record === undefined;
/** The daemon's card for a call that `judge` said is asked about, for as long as the user takes. */
export const ON_CARD = 'judgeOnCard';
export type CallAnswers = {
  /** What the CLI is started with to say it. */
  readonly env: Readonly<Record<string, string>>;
  /** Whether the user allowed this call in the CLI's own prompt. No word of it in time is no. */
  readonly byUser: (id: string) => Promise<boolean>;
  readonly close: () => void;
};
/** The call the CLI was last to ask about, and whether the user then allowed it there. */
export const lastAsked = (): { readonly asks: (id: string) => void; readonly hears: (from: CallAnswers) => void; readonly allowed: () => Promise<string | null> } => {
  let last: string | null = null, heard: CallAnswers | null = null;
  return {
    asks: (id) => { last = id; },
    hears: (from) => { heard = from; },
    allowed: async () => { const id = last; return id !== null && await heard?.byUser(id) === true ? id : null; },
  };
};
const refused = z.object({ refused: z.string() }).readonly();
/** What the daemon answers of a call: null for one that is the CLI's own to decide, why the CLI is to ask about it, or why
 *  it does not go. */
const callSaid = z.union([z.null(), z.string(), refused]);
export type CallSaid = z.infer<typeof callSaid>;
/** A hook that waits for its answer. `signal`: it no longer does, for it gave up or its CLI ended it. `asked`: tells it that
 *  its call is asked about, so it waits for as long as the question may take. */
export type Waiting = { readonly signal: AbortSignal; readonly asked: () => void };
/** The same, as the holder acts on it. */
export type SessionCalls = (call: SessionCall, waiting?: Waiting) => Promise<z.infer<typeof refused> | { readonly asks: string } | null>;

/** A push as it is shown and asked about: the address as git has it stays with git. */
export type StartedPush = Omit<Push, 'to'> & { /** Whether `url` is that address, with nothing of it left out. */ readonly whole: boolean; /** What tells it from another (`PermissionRequest.exact`). */ readonly exact: string };
export type RoomPush<P extends StartedPush = StartedPush> = (push: P, signal?: AbortSignal) => Promise<string | null>;
/** …with the call the user allowed in the CLI's own prompt as it came, or null. */
export type HeldPush = StartedPush & { readonly allowed: string | null };

type Given = {
  readonly workerId: string;
  readonly ask: (method: string, value: unknown, signal?: AbortSignal) => Promise<Result<unknown, string>>;
  readonly reads: SessionReads;
  readonly weigh: ReturnType<SessionsHeld['weigh']>;
  /** Told each call the CLI is to ask about. */
  readonly asks: (id: string) => void;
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
/** What the holder itself finds in a call that Briefy asks about. Its hook hears of it before the daemon answers, so a
 *  daemon that does not answer holds no other call back. */
const weighed = async ({ reads, weigh }: Pick<Given, 'reads' | 'weigh'>, call: SessionCall, waiting: Waiting | undefined): Promise<Weighed> => {
  const read = await tryCatch(() => eachSaid(callsAt(reads, call), weigh)), found = read.ok ? read.value : [UNREAD];
  if (found.length > 0) waiting?.asked();
  return found;
};
/** With no daemon to ask. */
const alone = (reads: SessionReads, found: Weighed): Awaited<ReturnType<SessionCalls>> => {
  if (found.length === 0) return null;
  return asksOnCard(reads) || found.some(({ held }) => held) ? { refused: `${whyAll(found)}, and ${NOBODY}` } : { asks: whyAll(found) };
};
export const sessionCalls = ({ workerId, ask, asks, ...by }: Given): SessionCalls => async (call, waiting) => {
  const { tool, input, id, log, cwd } = call;
  const put = async (method: string): Promise<CallSaid | undefined> => {
    const said = await ask(method, { workerId, tool, input, call: { id, log, cwd } }, waiting?.signal), answer = callSaid.safeParse(said.ok ? said.value : undefined);
    return !said.ok && said.error === MOVED_CALL ? { refused: MOVED_CALL } : answer.data;
  };
  const [found, said] = await Promise.all([weighed(by, call, waiting), put('judge')]);
  if (said === undefined) return alone(by.reads, found);
  if (typeof said !== 'string') return said;
  // The daemon knows of secrets that the holder does not, so its word too has the hook wait, before there is a card.
  waiting?.asked();
  if (asksOnCard(by.reads)) {
    const answer = await put(ON_CARD);
    return answer === undefined || typeof answer === 'string' ? { refused: `${said}, and ${NOBODY}` } : answer;
  }
  asks(id);
  return { asks: said };
};
