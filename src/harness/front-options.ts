// What a front is handed (`front.ts createFront`): out of `front.ts`, which is at its line cap. The attachment hands these
// as live reads (`boot.ts`): what depends on the folder being a repo — its store, asker, offer, tasks — is read through
// to the body it has now, so a folder grown into a repo answers through the same front (`attach-body.ts`).
import type { AsPerson, Heard } from '../memory/work-origin.js';
import type { FileIn } from './delegated.js';
import type { ContextDeps } from './context-said.js';
import type { EventBus } from '../core/events.js';
import type { Theme } from '../core/theme.js';
import type { Result } from '../core/result.js';
import type { Role } from './roles.js';
import type { Curator } from '../memory/curator.js';
import type { Store } from '../memory/store.js';
import type { AuthStatus, ConfiguredEndpoint } from '../providers/auth.js'; import type { Candidate } from '../providers/index.js'; import type { Provider } from '../providers/types.js';
import type { KeyDoor } from './front-refit.js';
import type { Registry } from '../tools/registry.js';
import type { TaskControls, ToolContext, UndoBy } from '../tools/types.js';
import type { Asker } from './ask.js';
import type { Offer } from './offer-init.js';
import type { Elsewhere } from './repo-rows.js';
import type { FleetStatus } from './limits.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { ChatTurn } from './chat-browse-owner.js';
import type { ChatChoice } from './choices.js'; import type { Off } from '../core/cut-off.js'; import type { MoveOpen, Mover } from '../workers/sandbox-move.js';

/** A folder's growth into a repo, as the front waits on it (`boot.ts grow`): the one in flight, and the folder read again —
 *  joining the one in flight, where there is one. */
type Growing = { readonly now: () => Promise<Result<unknown, string>> | null; readonly grow: () => Promise<Result<unknown, string>> };

export type FrontOptions = {
  /** A picked model asked one word before it is called ready (`providers/answers.ts`), booked through `meter`, and `late` told a word past its clock; absent, a pick is not asked. */ readonly answers?: (c: Candidate, late: (said: string) => void, meter: (door: Provider) => Provider) => Promise<Result<number, string>>;
  readonly parentRequest?: RequestIdentity;
  readonly auth: AuthStatus;
  readonly cwd: string;
  /** The repo this front serves, as git names it: what its memory, its files and its results are about (A8). */
  readonly repo: string;
  readonly store: Store;
  readonly curator: Curator;
  readonly bus: EventBus;
  readonly registry: Registry;
  readonly asker: Asker;
  /** The offer to make this folder a repo — what `/init` runs, and what a task with no pool raises (§27.1 1.33). */
  readonly offer: Offer;
  readonly tasks: TaskControls; /** Moves the workers open on work somebody else speaks to, in every attached repo (`workers/sandbox-move.ts`). */ readonly moves?: MoveOpen;
  /** A command the chat runs by itself on full-auto, on news nobody typed: its merge is an automatic one. */
  readonly unasked?: boolean; /** Why what this line asks for is not begun once its wait is over (`core/cut-off.ts`). */ readonly off?: Off | undefined;
  /** What a command of anybody's but the person's here says to a task or a goal goes through (`memory/work-origin.ts`). */
  readonly heard?: Heard;
  /** On a turn of the person's own, how the work this command files says so. */
  readonly asPerson?: AsPerson; /** Whether the command is the user's own, from their own terminal (`front-doors.ts`); absent is no. */ readonly setHere?: boolean;
  /** Each repository's part of a move: this chat's is added. */ readonly movers?: Set<Mover>;
  /** The pooled continuation for a chat browser or phone goal, when workers are available. */
  readonly chatDrive?: ((turn: ChatTurn) => NonNullable<ToolContext['drive']>) | undefined;
  /** Prefix segments in their fixed order: profile, rules, project card (§3.2). */
  readonly segments: readonly { readonly name: string; readonly text: string }[];
  /** The user's persisted choice, if any (R22). */
  readonly preferred: string | null;
  /** Live global keep/move consent; its setter is shared by attached repos. */
  readonly chat?: ChatChoice;
  /** Called after a successful switch so the choice survives restarts. */
  readonly remember: (id: string) => Promise<void>;
  /** This repo's saved per-role choices (16.5b), and the way to change one. Empty on a machine where nothing
   *  has been configured, which is the normal case — every role still answers. */
  readonly roles: () => Readonly<Partial<Record<Role, string>>>;
  readonly chooseRole: (role: Role, model: string) => Promise<void>;
  /** The theme every client paints in (M17 17.0), and the way to change it — through the daemon's live config,
   *  never the file directly, so a test boot with `preferred` writes nothing and `status` reads what `/theme` wrote.
   *  The choice answers with how many running agents keep their old colours (`room-vt.ts regroundAll`). */
  readonly theme: () => Theme;
  readonly chooseTheme: (theme: Theme) => Promise<number>;
  /** The code-context servers every worker gets (`/context`). */
  readonly context: ContextDeps;
  /** The fleet as it stands: how many workers are running, how many wait, and the six limits behind
   *  those numbers — including the ceiling this machine imposes over whatever the user asked for. */
  readonly fleet: () => FleetStatus;
  /** The repos this daemon knows besides this one, for the one command that speaks about all of them (§P4):
   *  `store` is scoped to a single repo, so `/repo` cannot reach the gone ones through it. */
  readonly elsewhere: Elsewhere;
  /** `/model add` (D18): an OpenAI-compatible server of the developer's own, written to the config and asked
   *  for its models now — what it listed, or why it is written and not listed. */
  readonly addEndpoint: (e: ConfiguredEndpoint) => Promise<Result<readonly string[], string>>;
  /** Your own API keys (`/key`, task row 109): kept, switched and forgotten by the daemon — absent on a boot that holds none. */
  readonly keys?: KeyDoor;
  /** The folder growing into a repo under this front, where it can (`boot.ts grow`): a filing that raised the git card
   *  waits on it and files again on the repo (`delegated.ts moved`). Absent on a front no folder can grow under. */
  readonly growth?: Growing;
  /** The daemon's door into another folder (`boot.ts Shared.fileIn`): a line a project was made for is filed there. */
  readonly fileIn?: FileIn;
  /** `^Z`, as the key runs it (`undo-door.ts undoHandler`): the chat's `act undo`. Absent on a front no table serves. */
  readonly undo?: (...asked: [...Parameters<NonNullable<ToolContext['undo']>>, by?: UndoBy]) => ReturnType<NonNullable<ToolContext['undo']>>;
};
