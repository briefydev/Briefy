// **Whether a native Codex worker may start open.** With no sandbox behind it, each command of its thread has to ask Briefy
// and git has to ask at a push, so the settings this computer puts above the thread's are read before the start.
import { faulted } from '../core/fault.js';
import type { Result } from '../core/result.js';
import { ANOTHER_POLICY, asksEveryCall, commandsUnasked, imposedOn, variablesKept, type Imposed } from '../providers/codex-imposed.js';
import { briefyCodexProfile } from '../providers/login-homes.js';
import { nativeSession } from '../providers/native-session.js';
import type { WorkerAdapter } from './adapter.js';
import { codexSandbox } from './codex-switches.js';

/** Why no start in a repository opens, as one of its own found in the checkout: until Briefy restarts. */
const found = new Map<string, string>();
/** What a thread answered for itself once open, which holds for every repository. */
let thread: string | null = null;

const whyNot = async (o: Imposed): Promise<string | null> => await commandsUnasked(o) ?? variablesKept(o);
const readNow = async (repo: string): Promise<string | null> => {
  const session = await nativeSession();
  // One that does not start says so itself, in the sandbox or out of it.
  if (!session.ok) return null;
  const settings = await imposedOn(session.value.server, repo);
  return settings.ok ? whyNot(settings.value) : `Codex did not say which settings it runs under: ${settings.error}`;
};

export const nativeUnasked: NonNullable<WorkerAdapter['unasked']> = {
  read: readNow,
  why: (repo) => thread ?? found.get(repo) ?? null,
};

/** The task's next start, on the same CLI, is in the sandbox (`sandbox-for.ts startedIn`). */
export const startEnded = (why: string): Result<never, string> => faulted(`This start ended before its first turn, and the next runs in Briefy’s sandbox: ${why}`, { cause: { kind: 'sandbox', why } });
/** An open worker's start, ended where the settings of its own checkout leave a command that does not ask. */
export const openUnder = async (o: Imposed, repo: string): Promise<Result<never, string> | null> => {
  const why = await whyNot(o);
  // Requirements that could not be read say nothing of the next start.
  if (why !== null && o.required !== null) found.set(repo, why);
  return why === null ? null : startEnded(why);
};
/** …and where the thread itself answers another policy than the one it was opened with. */
export const openAnswered = (answer: Readonly<Record<string, unknown>>): Result<never, string> | null => {
  if (asksEveryCall(answer)) return null;
  thread = ANOTHER_POLICY;
  return startEnded(thread);
};

/** How its Codex's own sandbox may be on: by the settings of Briefy's own profile and the computer's. A thread is opened with
 *  the project untrusted, so none of a checkout's count. */
export const nativeSandbox: NonNullable<WorkerAdapter['ownSandbox']> = async () => {
  const profile = await briefyCodexProfile();
  // A start with no profile says so itself.
  return profile.ok ? codexSandbox([], { home: profile.value }) : undefined;
};
