// **What a worker with no sandbox is given in its place** (`SpawnOptions.asYou`, made by `tools/worker-launch.ts`).
import type { AsYou, OwnCall } from '../providers/types.js';
import type { PermissionRequest } from './adapter.js';

/** The shell a CLI hands each command to, with `-c`: `sh`, the bash or zsh its environment's `SHELL` names, or the one the
 *  user's account signs in with, whatever `SHELL` says. */
export type CommandShell = '/bin/sh' | '$SHELL' | 'account';

/** What the run a push belongs to hears of it. `waits`: its answer is awaited, and `refuse` ends that wait as a no, with why,
 *  and takes its card down. `refused`: it was not let go. `apart`: the run is no command of the worker's, so its pushes spend no yes
 *  one was given, and a yes to one of them ends with the run. */
export type PushAsking = { readonly waits: (answer: Promise<unknown>, refuse: (why: string) => void) => void; readonly refused?: () => void; readonly apart?: true };

/** What such a worker's commands start with, so git's pre-push hook asks at a push of theirs, and, for a CLI whose own
 *  permission mode may decide its calls, what Briefy asks about beside that mode. */
export type LaunchAsYou = {
  /** `over`: the environment it is laid over, whose git config stays. `asking` hears of each push; `person`: a push is the
   *  person's to answer on every dial. */
  readonly start: (over: Readonly<Record<string, string>>, o?: { readonly asking?: PushAsking; readonly person?: true }) => ReturnType<AsYou['start']>;
  /** Whether Briefy asks about a call before the CLI's own check. `drifted`: that check is not the dial's, or decides nothing.
   *  `made`: a command as the CLI made it, where the call names its folder first; whether it only looks is read of that. */
  readonly first: (...asked: readonly [...Parameters<AsYou['first']>, made?: string | undefined]) => Promise<boolean>;
  /** What that CLI asks, as the gate is to read it: the person's to answer on every dial, or a read of a secret. */
  readonly asked: (call: OwnCall, req: PermissionRequest) => Promise<PermissionRequest>;
  /** Its git asks from Briefy's hooks folder, which its CLI's own sandbox must let it read (`worker-git.ts pastSandbox`). */
  readonly hooksFolder?: true;
  /** The call whose id a request carried is over, or every call where none is given: a yes to one covers no later push. */
  readonly ended: (callId?: string) => void;
};
