// What Briefy says of a call of a session with no sandbox before the CLI's own permission mode decides it. The daemon is
// asked about each; without one, a read of a secret and a command that publishes are refused, and the rest is the CLI's.
import { tryCatch, type Result } from '../core/result.js';
import { MOVED_CALL } from '../core/words.js';
import type { OwnCall } from '../providers/types.js';
import type { Push } from '../tools/push-ask.js';
import type { CommandShell } from './open-launch.js';
import type { SessionsHeld } from './keeper-start.js';

/** One tool call of a session: its id, and the log the CLI keeps of the session, as its hook names both. */
export type SessionCall = { readonly tool: string; readonly input: unknown; readonly id: string; readonly log: string };
export type SessionReads = {
  /** The shell the CLI hands its commands to. */
  readonly shell: CommandShell;
  /** The call as Briefy weighs one, or null for one it never asks about first. */
  readonly callOf: (tool: string, input: unknown, log: string) => OwnCall | null;
  /** Whether the log says that this call was allowed, and has no result of it yet. */
  readonly runs: (log: string, id: string) => Promise<boolean>;
  /** Has a CLI that starts in these variables say who answered its prompts, or why it cannot. */
  readonly answers: (variables: Readonly<Record<string, string>>) => Promise<CallAnswers | { readonly unheard: string }>;
};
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
/** Why a call is refused, why the CLI is to ask about it, or null for one that is the CLI's own to decide. */
export type SessionCalls = (call: SessionCall) => Promise<{ readonly refused: string } | { readonly asks: string } | null>;

/** A push as it is shown and asked about: the address as git has it stays with git. */
export type StartedPush = Omit<Push, 'to'> & { /** Whether `url` is that address, with nothing of it left out. */ readonly whole: boolean; /** What tells it from another (`PermissionRequest.exact`). */ readonly exact: string };
export type RoomPush<P extends StartedPush = StartedPush> = (push: P, signal?: AbortSignal) => Promise<string | null>;
/** …with the call the user allowed in the CLI's own prompt as it came, or null. */
export type HeldPush = StartedPush & { readonly allowed: string | null };

type Given = {
  readonly workerId: string;
  readonly ask: (method: string, value: unknown) => Promise<Result<unknown, string>>;
  readonly reads: SessionReads;
  readonly weigh: ReturnType<SessionsHeld['weigh']>;
  /** Told each call the CLI is to ask about. */
  readonly asks: (id: string) => void;
};
const NOBODY = 'Briefy could not be asked. Open Briefy, then try again.';
/** What is said of a call that could not be read, where there is no daemon to ask. */
const UNREAD = { why: 'not run yet: Briefy could not read this call, which is no rule against it', held: true };

export const sessionCalls = ({ workerId, ask, reads, weigh, asks }: Given): SessionCalls => async ({ tool, input, id, log }) => {
  const said = await ask('judge', { workerId, tool, input, call: { id, log } });
  if (said.ok && said.value === null) return null;
  if (said.ok && typeof said.value === 'string') { asks(id); return { asks: said.value }; }
  if (!said.ok && said.error === MOVED_CALL) return { refused: MOVED_CALL };
  const read = await tryCatch(async () => { const call = reads.callOf(tool, input, log); return call === null ? null : weigh(call); });
  const found = read.ok ? read.value : UNREAD;
  if (found === null) return null;
  return found.held ? { refused: `${found.why}, and ${NOBODY}` } : { asks: found.why };
};
