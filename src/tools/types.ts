// Tools are data (R3): schema, handler, permission, cost. Generics are erased at definition time so the
// registry holds heterogeneous tools without a single cast.
import type { z } from 'zod';
import type { JoinTask } from '../harness/goal-stack.js';
import type { Off } from '../core/cut-off.js';
import type { StopBy } from '../core/undo.js';
import type { AsPerson, ByPhone, PlanFrom } from '../memory/work-origin.js'; import type { HeldBy } from '../memory/held.js';
/** A command refused as the user's to give, in the value a card asks from: what, and of which work. */
export type Refused = { readonly act: string; readonly id: string };
/** The stop and the hold a resume was refused on, as the row counted them (`stopRevision`, `heldRevision`). */
export type HoldRevision = { readonly stop: number; readonly hold: number };
/** A resume the user's stop or pause would refuse: what the card asks, and the words the resume is refused with. */
export type ResumeRefused = Refused & { readonly act: 'resume'; readonly revision: HoldRevision; readonly said: string };
/** The user's own resume: `true` at their own door, which lifts a stop too; `'hold'` where their typed line opened the
 *  chat's turn, which lifts their pause only; a `HoldRevision` at their yes on the card, which lifts what it asked about
 *  and nothing that came after it. */
export type OwnerResume = true | 'hold' | HoldRevision;
import type { Mode } from '../core/intent.js';
import type { Job } from '../core/job.js';
import type { Plan } from '../core/goal.js';
import type { Meter } from '../core/meter.js';
import type { HeldHere } from '../harness/held-work.js';
import type { Said } from '../harness/delegated.js';
import type { DriveRoute } from '../drive/worker.js';

/** How a task is put on a worker: the id, the line, the mode, and where it forks from · against whom it is read
 *  (A3, A11). The review depends on the same signature, so it is named once. */
export type StartTask = (taskId: string, line: string, mode: Mode, opts?: { readonly from?: string; readonly against?: string }) => void;
import type { Assign } from '../harness/assign.js';
import type { Review } from '../harness/review.js';
import type { AdapterId } from '../workers/adapter.js';
import type { RoomCliOffer } from '../harness/rooms-api.js';
import type { RoomWay } from '../harness/room-login.js';
import type { BoardRow, RoomPick, SwitchTo } from '../core/rpc.js';
import type { Effort } from '../harness/effort.js';
import type { effortSetter } from '../harness/effort-dial.js';
import type { SuggestMode } from '../harness/suggest-mode.js';
import type { Profile } from '../harness/modes.js';
import type { ShadowStatus } from '../harness/shadow.js';
import type { EventBus, TellBy, TurnKind } from '../core/events.js';
import type { AnswerEffects, CardWords } from '../core/card-effects.js';
import { GRANT } from '../core/budgets.js';
import type { Door } from '../core/relay.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { Size } from '../core/cell.js';
import type { FrameSince, FrameWire, ScreenView } from '../core/rpc.js';
import { toJsonSchema, type JsonSchema } from '../core/schema.js';
import type { Curator } from '../memory/curator.js';
import type { SitesAsked } from '../memory/grants.js';
import type { Store } from '../memory/store.js';

/** read: runs silently · yours: the act your own line named, so no second card · write: behind the dial — a card,
 *  unless the dial says nobody is asked · ask: the tool puts its own question · outward: a card on every dial,
 *  because it leaves the machine (R11; tasks 2026-09-17 row 1).
 *
 *  **`yours` is what `read` was covering for** (2026-09-22 row 1). A merge, a kill, a resume, a move of the dial
 *  all change something; they carded nobody because the line that asked for them was the developer's own, and
 *  that was written down as "runs silently". Then the front grew a turn nobody types — the daemon's own news
 *  (`front-wake.ts`) — and on one of those there is no line, so "you asked for it" is false and the silence was
 *  a model merging into a developer's checkout unasked. The two readings are now two words, and the gate can
 *  tell them apart (`dispatch.ts`). */
export type Permission = 'read' | 'yours' | 'write' | 'ask' | 'outward';

/** free: in-process · io: disk/network · llm: spends model tokens (shown in the tree, R16). */
type Cost = 'free' | 'io' | 'llm';

/** Everything a client may do to tasks (R25): start, switch, resume.
 *
 *  **Four fields left with the commands that were their only callers** (pass 4 §1): `policy` / `setPolicy` were
 *  `/policy`'s, and a repo declares its own in `.briefy.json`, which is read straight off the checkout
 *  (`repoPolicy`); `sessions` / `adopt` were `/sessions`' and `/adopt`'s, which the audit cut outright — one
 *  caller, no flow, no drive note. The pins are what decide a model now, and they stay. */
/** The pins that decide which model takes a task come straight from A6, not a second copy of it. */
/** Who asked for a pause, when nobody said otherwise. It lives beside the contract rather than inside the
 *  runner because more than one surface writes a pause, and a row that says "by you" about a park no person
 *  made is the one sentence this item cannot afford (R7, R29). */
export const BY_YOU = 'by you';
/** The chat's own pause, on a turn nobody typed: Briefy's, so Briefy may carry it on. */
export const BY_CHAT = 'by the chat';

export type TaskControls = Pick<Assign, 'pin' | 'pins' | 'roles'> & Pick<Review, 'reviewMode' | 'setReviewMode' | 'reviewing'> & {
  /** The loop's door, after the review on record is read against the branch as it stands (`findings.ts reviewRead`). */
  readonly review: Review['review'];
  readonly start: StartTask;
  /** A line begun in this repo's composer (task row 128): its spares warmed now, so a task the line files starts on an
   *  agent already up — and a daemon nobody is typing to holds none. */
  readonly warm: () => void;
  /** The pieces the chat listed for a line of several, as linked tasks on one goal: carded, then run in dependency
   *  order. `owner`: the user's own words that made it. */
  readonly plan: (line: string, plan: Plan, owner: string | undefined, from: PlanFrom) => Result<{ readonly goalId: string; readonly ack: string }, string>;
  /** One more task on a goal not merged yet: from its branch, landing back on it (`goal-stack.ts`). */
  readonly join: JoinTask;
  /** `/recheck gN` and `goal.recheck` (S151/S178): a failed goal's own checks again, nothing new filed (`goal-stack.ts`). */
  readonly recheck: (goalId: string) => Result<string, string>;
  /** Row 50: the task on another model — the same session where its adapter can, else at its next checkpoint — and
   *  at the effort chosen with it. A room is handed over to a new room on the other CLI. */
  readonly switch: (taskId: string, to: SwitchTo, off?: Off) => Promise<Result<string, string>>;
  /** What `s` offers a task: each adapter it can move to, with its models and their efforts (row 50). */
  readonly switchOffers: (taskId: string) => readonly RoomCliOffer[];
  /** The same as the switch form shows them (task row 113): an agent's CLIs each with where it stands on a login, as `+`'s
   *  form has them, so the form asks your OK, a sign-in or a key before the switch, never after. */
  readonly switchWays: (taskId: string) => Promise<readonly RoomCliOffer[]>;
  /** Where the CLI a switch goes to stands on a login for this task — a key typed in the form kept first — null where it
   *  can take the task now (`room-login.ts roomGate`). */
  readonly switchGate: (taskId: string, cli: string, key?: string) => Promise<Result<RoomWay | null, string>>;
  /** The models this repo can put on a task: what `s` on a worker row cycles, and what a pin may name. */
  readonly adapters: () => readonly AdapterId[];
  /** **Why no task can start in this folder yet, and what will run them once one can** (walk 2, 2026-11-28: `/status`
   *  said `tasks run on: nothing ready here` in a folder not yet a repo, while the doctor named the worker that then ran
   *  the first task): the pool's own reason and the workers this machine has signed in. Null where the pool runs. */
  readonly notHere: () => { readonly why: string; readonly installed: readonly AdapterId[] } | null;
  /** `settled`: what holds now, said to the worker as it goes on (plan step 3: a brief Briefy got wrong, put right).
   *  `by: 'briefy'` when Briefy wrote those words, as for `tell`: only the person's own ride above the brief (S97). */
  readonly resume: (taskId: string, settled?: string, by?: 'briefy', ownerResume?: OwnerResume) => Promise<Result<string, string>>;
  /** A task's resume as far as it is decided now, with no read of what moved since: the answer, or the refusal, with
   *  nothing kept or cleared for a refused one. `from`: whether it resumes from its checkpoint or goes back elsewhere. */
  readonly resumeNow: (taskId: string, settled?: string, by?: 'briefy', ownerResume?: OwnerResume) => Result<{ readonly said: string; readonly from: 'checkpoint' | 'elsewhere' }, string>;
  /** The user's stop or pause a resume with this authority would be refused for, as a card asks about it; null where it
   *  may go on, cannot start (the resume's words say why: a card never asks for a yes nothing can follow), or is refused
   *  for something no card lifts. It only reads, so a notice the resume writes is written once. Every caller of
   *  `resume` gets its words; only a door that may ask the user reads this first. */
  readonly refusedResume?: (taskId: string, ownerResume?: OwnerResume) => ResumeRefused | null;
  /** `by`: whose words they are where they are not the person's as typed. The worker reads them all the same. */
  readonly tell: (taskId: string, text: string, by?: TellBy) => Result<string, string>;
  /** A running worker's real terminal, as data (M17 17.2): the rows, the cursor, the size, the last line said.
   *  A headless worker has none until you attach, and the pane draws Briefy's own rendering instead (P1). */
  readonly screen: (taskId: string) => Promise<Result<ScreenView, string>>;
  /** The same terminal as what changed since the client's revision (rooms P1a): the rows it lacks, not all of them. */
  readonly frame: (taskId: string, since: FrameSince | null) => Promise<Result<FrameWire, string>>;
  /** Open the vendor's real terminal on this worker's own session (P1, `^A a`): it resumes the conversation the
   *  worker is having, and nothing about the worker changes. Idempotent — a second attach finds the first. */
  readonly attach: (taskId: string) => Result<string, string>;
  /** Close it again (Esc): the pane goes back to Briefy's rendering, the worker carries on where it was. */
  readonly detach: (taskId: string) => Result<string, string>;
  /** Raw keys into that terminal — what `a` on the floor sends (17.3); every byte lands as a keystroke. */
  /** `elsewhere`: from another sender than the user at this machine, who is told where they reach nothing. */
  readonly keys: (taskId: string, bytes: Uint8Array, how?: { readonly elsewhere: boolean }) => Result<string, string>;
  /** The floor's live pane sizes the worker's terminal (17.3). */
  readonly resize: (taskId: string, size: Size) => Result<string, string>;
  /** Stop after the next checkpoint, resumable by id. `why` is who asked, said in the row it leaves behind:
   *  the developer by default, or the goal or update that paused it. */
  readonly pause: (taskId: string, why?: string, by?: HeldBy) => Result<string, string>;
  /** Whether a pause was asked of its worker and has not landed: its row says `running` until the checkpoint. */
  readonly pausing?: (taskId: string) => boolean;
  /** `door` is the command the kill came through (`/kill`), named in the row's reason; none is the board. */
  readonly kill: (taskId: string, by: StopBy, door?: string) => Result<string, string>;
  /** The user's override (`/first`): a queued task goes ahead of every rank and starts when the next slot frees;
   *  it frees no slot and stops nothing running. */
  readonly first: (taskId: string) => Result<string, string>;
  /** A task waiting for a slot held where it stands, its row saying `held: <why>` (S197, `/pause gN`); '' lifts it.
   *  False for a task that is not waiting for one. */
  readonly hold: (taskId: string, why: string) => boolean;
  /** **A room** (rooms P1b, task row 4): your own agent CLI, named as you type it at your shell, on its real terminal in a
   *  worktree of its own — the task id it opened on, or why none did. `asPerson`: given where the person opens it, `byPhone` where a phone does. */
  readonly room: (cli: string, pick?: RoomPick, asPerson?: AsPerson, call?: { readonly off: Off; readonly byPhone?: ByPhone | undefined }) => Promise<Result<string, string>>;
  /** The CLIs a room opens on here, and what each can be started on — the `+` form's choices (2026-10-01). Absent where
   *  a runner has no rooms. */
  readonly roomClis?: (asPerson?: AsPerson) => Promise<readonly RoomCliOffer[]>;
  /** A room's opening, gated (sign in on the fly, 2026-10-05): a key typed in the form kept, then null where the room
   *  opens, or the way it waits on — its own login to run first, or a key to take (`room-login.ts roomGate`). */
  readonly roomGate?: (cli: string, key: string | undefined, asPerson?: AsPerson) => Promise<Result<RoomWay | null, string>>;
  /** You signed in for a room whose CLI showed its login screen: it opens again on its session, on that login. */
  readonly roomSignedIn?: (taskId: string) => Promise<Result<string, string>>;
  /** A room closed for good, its CLI ended and its row failed, awaited — `remove from the crew` on an agent you are done
   *  with (2026-10-05). Null where the task is no room held here. */
  readonly roomClose?: (taskId: string, why: string, by: StopBy) => Promise<Result<string, string>> | null;
  /** What a room's CLI last said it has left (task row 115): the board hands it to a client that connects later. */
  readonly roomMeter?: (taskId: string) => Meter | undefined;
  readonly roomTab?: (taskId: string) => Pick<BoardRow, 'tab'>;
  /** Whether one of this repo's rooms is mid-turn (task row 128): what an update waits on before the daemon restarts. */
  readonly roomsAtWork?: () => boolean;
  /** The tasks holding a worker or a program here now, what a stop would cut (`held-work.ts`): never the board's lanes. */
  readonly holding?: () => readonly HeldHere[];
  /** An update's deadline (scale step 4): the task left where it stands, its row paused for the next daemon to take up. */
  readonly leaveForUpdate?: (taskId: string) => Promise<void>;
  /** `/done` on a room: its work checked and read by another model, then the ready card; '' is the one room open. */
  readonly done: (taskId: string, off?: Off) => Promise<Result<string, string>>;
  /** `/room login <cli>`: a long-lived login for that CLI's rooms, asked on a card that echoes dots and kept sealed. */
  readonly roomLogin: (cli: string) => Promise<Result<string, string>>;
  /** What a room of this CLI says as it opens where it will ask you to sign in; empty where a login is there. */
  readonly roomSignIn: (cli: string, asPerson?: AsPerson) => Promise<string>;
  /** `/room race <cli> <cli> <prompt>` (rooms P4): two rooms on one prompt; the evidence picks the winner, whose card
   *  alone is shown. */
  readonly roomRace: (clis: readonly string[], prompt: string, asPerson?: AsPerson) => Promise<Result<string, string>>;
  /** **A room's turn ledger** (rooms P2, task row 6): `/turns [task] [n]` — every prompt you sent it and what each turn
   *  changed, or turn `n`'s own diff. '' is the one room open, and a turn is its number. */
  readonly turns: (taskId: string, turn: string) => Promise<Result<string, string>>;
  readonly turnChoices?: (taskId: string) => Promise<Result<readonly import('../core/command-options.js').CommandChoice[], string>>;
  /** `/undo [task] [n]`: the room's files back to how they were before a turn — its newest that changed a file, or
   *  turn `n` and every turn after it — what was there kept first. */
  readonly undo: (taskId: string, turn: string) => Promise<Result<string, string>>;
  /** `/again <cli> [task] [n]`: a room's turn tried again in another CLI — a new room from where the turn began, the
   *  same prompt its CLI's first. */
  readonly again: (cli: string, taskId: string, turn: string, asPerson?: AsPerson) => Promise<Result<string, string>>;
  /** **The effort chosen in this folder**, read by every worker's leg as it starts, so a change holds from the next
   *  leg of every running task. Null where none is chosen: every CLI keeps its own level. */
  readonly effort: () => Effort | null;
  /** Set it, or null for none, kept by folder; asks at the first `low` unless an unattended caller passes `askFast: false`. */
  readonly setEffort: ReturnType<typeof effortSetter>;
  /** The fast-mode answer changed after its card: `ask` · `yes` · `no` (`effort-dial.ts fastSetter`). */
  readonly setFast: (word: string) => Promise<string>;
  /** The `/suggest` word (task row 96): read live, kept in the config. */
  readonly suggestMode: () => SuggestMode;
  readonly setSuggestMode: (m: SuggestMode) => Promise<void>;
  /** The Shift+Tab dial for new tasks. */
  readonly profile: () => Profile;
  /** Whether the user last set it at this machine's own terminal, and no other client moved it since. */
  readonly dialledHere: () => boolean;
  /** Moves of the dial so far: the same count across a wait says nobody moved it meanwhile. */
  readonly dialMoves: () => number;
  /** `here`: the user sets it at this machine's own terminal. */
  readonly setProfile: (p: Profile, by?: { readonly here: boolean }) => void;
  /** Where this repo stands with full-auto, and the one sentence about it every surface prints. `full-auto` asked for
   *  on a repo that has not confirmed it is **shadow**: nobody is asked, as in live, but a worker acts under the
   *  position below and nothing merges on its own. */
  readonly shadow: () => ShadowStatus;
  /** The user takes the switch, with the rate on screen. Refuses before twenty answers. */
  readonly confirmFullAuto: (by?: { readonly here: boolean }) => Promise<Result<string, string>>;
  /** What a task filed here can hold (tasks 2026-09-17 row 2): a browser, when the daemon has one and a worker can
   *  host it. Filing reads it before it promises a page; nothing is promised and failed eleven minutes later. */
  readonly capabilities: () => Promise<{ readonly browser: boolean }>;
  /** Whether a task of this mode filed now would first run on a key paid per call (`assign.ts Placement.billed`): the one
   *  start that still waits on your card. No pool, nothing is billed. */
  readonly billedStart: (mode: Mode) => boolean;
};

/** The chat's one confirm on an undo (`act undo`): what it takes back, and the key's own confirm words or ''. */
export type UndoAsk = (undo: { readonly says: string; readonly confirm: string }) => Promise<boolean>;
/** Who asks it: `here`, the person's own session; `own`, whether a task is the person's own work. */
export type UndoBy = { readonly here?: true; readonly own?: (id: string) => boolean };

export type ToolContext = {
  /** The repo the front serves. `list_files` and `search` never leave it; `read_file` may — a person dropping
   *  in a file from elsewhere on their own machine is not the front wandering the filesystem on its own. */
  readonly cwd: string;
  /** That same repo as git names it — the key memory is scoped by, so recall answers about this repo (A8). */
  readonly repo: string;
  readonly bus: EventBus;
  readonly store: Store;
  /** What a browser or app goal reads, planned by a worker in the sandbox: every memory, where `store` shows the chat only
   *  the person's own. Absent, `store` is the whole of it. */
  readonly goalStore?: Store;
  readonly curator: Curator;
  /** Fire-and-forget: the brief travels to a warm worker while the front is still streaming (§3). */
  readonly tasks: TaskControls;
  readonly turnId: string;
  /** The chat's own run, new at each start: a `turnId` counts from one in every run and in every folder's chat, so
   *  only the two together name one turn (`core/undo.ts turnEdits`). */
  readonly run?: string;
  /** The id of the command the chat's CLI began on its own that this call is part of, while it works: what it changes
   *  is kept under that id, so `^Z` takes it back apart from any line of the user's. */
  readonly ownCommand?: string | undefined;
  /** **Who this turn belongs to** (2026-09-22 row 1). Every kind but `event` began with a line somebody typed;
   *  `event` is the daemon waking the front with what landed, and nobody asked for anything on it. The gate reads
   *  it to tell an act the developer's line named from one the model thought of on its own. */
  readonly turnKind: TurnKind;
  /** The line the person typed this turn, '' on an event turn: what a browser goal is held to (2026-09-24). */
  readonly turnLine?: string;
  /** Whether this turn was given to the chat to answer that task's own question (`front-follow.ts chatAnswers`). */
  readonly answering?: (taskId: string) => boolean;
  /** Where the turn was typed: a phone's (the relay, Telegram) runs no program on this machine (security pass 2026-09-25). */
  readonly turnDoor?: Door;
  /** Who sent the turn's line when it was not the person at their own composer — a `briefy say` script, an agent, a
   *  phone (`front-actions.ts lineFrom`): such a line gains none of the reach the dial gives the person's own. */
  readonly turnFrom?: string;
  /** The line came from a terminal client the daemon checked is at this machine (`core/hello.ts whoOf`). */
  readonly turnHere?: true;
  /** The turn runs in the person's own session, outside the sandbox (`providers/two-sessions.ts`). */
  readonly asYou?: true | undefined;
  /** The dial's position where this turn runs on a stricter one, as it was not set at this machine (`own.ts onOwnDial`). */
  readonly dialElsewhere?: (() => Profile | undefined) | undefined;
  /** Route a question to the user through the TUI; resolves with the chosen answer. */
  /** `kind: 'question'` draws the card as words to answer (S5); without it the card is a permission to run something. */
  readonly ask: (text: string, options: readonly string[], extra?: { readonly kind?: 'question'; /** What each answer does, keyed by the answer. */ readonly effects?: AnswerEffects; /** Its plain line and the CLI's words (`card-effects.ts cardWords`). */ readonly cardWords?: CardWords; /** More than one option may be picked. */ readonly several?: true; /** Its answer is typed as dots, and the bus and the transcript hold the mask. */ readonly secret?: true; /** The call the card asks leave for (task row 100): its row says it waits on you. */ readonly callId?: string; /** What the call would change, for the card to show (`ToolDef.shown`). */ readonly input?: unknown; /** Only the terminal at this machine answers it (`harness/ask.ts`). */ readonly here?: true; /** What the call was given, uncut: a registered phone may answer the card (`clients/phone-card.ts`). */ readonly whole?: () => unknown; /** Whoever asked stopped waiting: only this card comes down. */ readonly signal?: AbortSignal; /** The sites the card asks about. */ readonly sites?: SitesAsked }) => Promise<string>;
  /** **A long call's own step, said under its row as it goes** (task row 100): what a browser goal is doing now. Set by
   *  the dispatcher for the call in hand; absent outside one. */
  readonly progress?: (text: string, job?: Job) => void;
  /** Said by a tool that decides its call itself, where the answer was no: its error is a refusal, not a failed run. */
  readonly notRun?: () => void;
  /** The call this is (`dispatch.ts forCall`). */
  readonly callId?: string;
  /** When this call came in, in ms. */
  readonly calledAt?: number;
  /** The turn's own stop (the front's): Esc, the next line, or the turn over. A tool that waits — the browser on an
   *  extension being loaded — stops waiting on it. Absent where there is no turn to stop. */
  readonly signal?: AbortSignal;
  /** A chat browser or device goal's temporary browse lease, owned by this call and stopped with its turn. */
  readonly drive?: DriveRoute;
  /** File one line as a task through the front's own door — compiled, hashed, contracted, carded in plan mode —
   *  and answer with the ack (`harness/delegated.ts`). The `delegate` tool's whole handler, so a task the model
   *  files is the task the composer's `+` would have filed (fix 2). */
  readonly file: (line: string, said?: Omit<Said, 'origin'>) => Promise<string>;
  /** One of Briefy's own slash commands, run as the front and answered in the command's own words — the same
   *  handler the typed line reaches (`harness/front-commands.ts`), so `kill 77` from the model and `/kill 77` from
   *  the composer are one act (R7). The front is an operator, and these are its hands (row 1). */
  readonly command: (line: string, said?: { /** The call that runs it: every card the command raises names it, so its row waits on you. */ readonly callId?: string }) => Promise<Result<string, string>>;
  /** **`^Z` itself**: the daemon's one undo, answered in its words — `ask` is the one confirm, asked
   *  of every undo in place of the key's own. Absent where no daemon table serves the front. */
  readonly undo?: (ask: UndoAsk) => Promise<Result<string, string>>;
};

export type ToolDef<S extends z.ZodRawShape, O> = {
  readonly name: string;
  readonly description: string;
  readonly schema: z.ZodObject<S>;
  /** As `ToolSpec.alwaysLoaded`. */
  readonly alwaysLoaded?: true;
  readonly permission: Permission;
  /** The permission this one call needs, where the input decides it — `git log` is a read and `git reset` is a
   *  write, and one tool holds both. The folder lets an impossible checkout edit refuse without a card.
   *  Absent, `permission` stands for every call. */
  readonly permissionOf?: (input: z.output<z.ZodObject<S>>, place?: Pick<ToolContext, 'cwd' | 'answering'>) => Permission | Promise<Permission>;
  readonly cost: Cost;
  /** **The card's sentence for this call**, in words. Absent, the tool's name and its input. */
  readonly asked?: (input: z.output<z.ZodObject<S>>, place?: Pick<ToolContext, 'repo'>) => string | Promise<string>;
  /** **What the call would change, shown on its card** (the walk, 2026-12-08: manual mode asked "change
   *  public/index.html?" with no lines, where a plain agent CLI shows the diff in its prompt). An edit's file, old text
   *  and new, in the shape every diff here is drawn from (`ui/screens/edit-diff.ts editOf`); absent, the card is its words. */
  readonly shown?: (input: z.output<z.ZodObject<S>>) => unknown;
  /** **The typed line already asked for this very call**. An outward act the user's own line names is that
   *  line's yes; absent, every outward call is a card. */
  readonly named?: (input: z.output<z.ZodObject<S>>, line: string) => boolean;
  /** **Whether an outward call only brings something in** (a fetch, a clone): no card on full-auto. */
  readonly bringsIn?: (input: z.output<z.ZodObject<S>>, place?: Pick<ToolContext, 'cwd'>) => boolean | Promise<boolean>;
  /** **What this call runs as a program on this machine**, in words for the refusal (`a shell command`), or null.
   *  A phone's turn runs none (security pass 2026-09-25), and is refused before any card (`dispatch.ts`). */
  readonly program?: (input: z.output<z.ZodObject<S>>, place?: Pick<ToolContext, 'cwd'>) => string | null | Promise<string | null>;
  /** **The task this call carries on**, or null (plan step 3): a resume Briefy makes on its own news is its recovery —
   *  run on full-auto, a card below it, and no more than twice a task (`dispatch.ts recovering`). */
  readonly recovers?: (input: z.output<z.ZodObject<S>>) => string | null;
  /** **What an "always" on this call's card covers**: its card offers one, and no later call under the same words asks. Null: this call's
   *  card offers none. */
  readonly always?: (input: z.output<z.ZodObject<S>>) => string | null;
  /** **Whether this call sets files changing though it needs no leave**: work handed to a worker, a merge. Held while the chat's CLI plans. */
  readonly changes?: (input: z.output<z.ZodObject<S>>) => boolean;
  readonly handler: (input: z.output<z.ZodObject<S>>, ctx: ToolContext) => Promise<Result<O, string>>;
};

export type Tool = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly alwaysLoaded: boolean;
  /** The zod shape survives for providers whose vendor loop builds its own schema (MCP). */
  readonly shape: z.ZodRawShape;
  readonly permission: Permission;
  readonly cost: Cost;
  /** What this call needs: the input read, or `permission` where the tool is one thing for every call. An input
   *  the schema refuses is read as the tool's own permission, and the handler then refuses it in words.
   *  The dispatcher awaits this answer before deciding whether to raise a card. */
  readonly permissionOf: (raw: unknown, place?: Pick<ToolContext, 'cwd' | 'answering'>) => Permission | Promise<Permission>;
  /** What a card asking for this call says (`ToolDef.asked`). */
  readonly askedOf?: (raw: unknown, place?: Pick<ToolContext, 'repo'>) => string | Promise<string>;
  /** What that card shows of the call (`ToolDef.shown`). */
  readonly shownOf?: (raw: unknown) => unknown;
  /** Whether the typed line names this call (`ToolDef.named`). */
  readonly namedBy?: (raw: unknown, line: string) => boolean;
  /** Whether the call only brings something in (`ToolDef.bringsIn`). */
  readonly bringsIn?: (raw: unknown, place?: Pick<ToolContext, 'cwd'>) => boolean | Promise<boolean>;
  /** The program this call runs here, in words, or null (`ToolDef.program`). */
  readonly programOf?: (raw: unknown, place?: Pick<ToolContext, 'cwd'>) => string | null | Promise<string | null>;
  /** The task this call carries on, or null (`ToolDef.recovers`). */
  readonly recoversOf?: (raw: unknown) => string | null;
  /** What an "always" on this call's card covers, or null where it offers none (`ToolDef.always`). */
  readonly alwaysOf?: (raw: unknown) => string | null;
  /** That answer as the card offers it, where the bare word does not say what it covers. */
  readonly alwaysSaid?: string;
  /** The card's plain line by whether the call runs as the person, made from the call as data (`own.ts plainly`). */
  readonly plainFor?: (asYou: boolean) => string | undefined;
  /** Its plain line and the CLI's words, as its card is raised with them (`own.ts askedBy`). */
  readonly cardWords?: CardWords;
  /** Whether the call sets files changing (`ToolDef.changes`). */
  readonly changesFiles?: (raw: unknown) => boolean;
  readonly invoke: (raw: unknown, ctx: ToolContext) => Promise<Result<unknown, string>>;
};

/** **A call's input as a person reads it** (task row 102): `args: merge --no-ff main · message: Merge it`, never JSON's
 *  braces — a card for the model's `git` printed `{"args":["-C","/private/tmp/…","merge",…]}` in a filmed demo. All of
 *  it: a card asks leave for what it shows, and a tail cut off would be taken unread. */
export const inWords = (raw: unknown): string => {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) return raw.map(inWords).join(' ');
  if (typeof raw !== 'object' || raw === null) return String(raw);
  return Object.entries(raw).map(([k, v]) => `${k}: ${inWords(v)}`).join(' · ');
};

/** A call no card words were written for: its tool's name, and what it was given in words. */
export const calledAs = (name: string, raw: unknown): string => {
  const words = inWords(raw);
  return words === '' ? name : `${name} — ${words}`;
};

/** **A card raised in plan mode says so first**: the yes it asks for is to a change that mode does not make by itself. */
export const atPlan = (ctx: Pick<ToolContext, 'tasks'>, words: string): string =>
  ctx.tasks.profile() === 'plan' ? `Plan mode is on, so nothing changes unless you say yes here.\n${words}` : words;

/** The tools whose card a registered phone may answer: a command, a file or another tool's call. Briefy's own acts, a drop or
 *  the mode among them, are answered at the terminal. */
const BY_PHONE: ReadonlySet<string> = new Set(['shell', 'edit', 'edit_file', 'read_file', 'git', 'github', 'other']);
/** The rest of a card's ask where its call shows something (`ToolDef.shown`) or a phone may answer it: nothing more is passed
 *  where neither holds. */
export const shownOn = (tool: Pick<Tool, 'name' | 'shownOf' | 'alwaysOf' | 'alwaysSaid' | 'cardWords'>, raw: unknown): readonly [] | readonly [{ readonly input?: unknown; readonly whole?: () => unknown; readonly effects?: AnswerEffects; readonly cardWords?: CardWords }] => {
  const shown = tool.shownOf?.(raw), whole = BY_PHONE.has(tool.name), effects = effectsOf(tool, raw), words = tool.cardWords;
  return shown === undefined && !whole && effects === undefined && words === undefined ? [] : [{ ...(shown === undefined ? {} : { input: shown }), ...(whole ? { whole: () => raw } : {}), ...(effects === undefined ? {} : { effects }), ...(words === undefined ? {} : { cardWords: words }) }];
};
/** The word a card's lasting answer is offered as. */
export const alwaysWord = (tool: Pick<Tool, 'alwaysSaid'>): string => tool.alwaysSaid ?? 'always';
/** What each answer of a card that offers "always" does: the call once, nothing, or a grant kept for `GRANT.ttlMs`. */
function effectsOf(tool: Pick<Tool, 'alwaysOf' | 'alwaysSaid'>, raw: unknown): AnswerEffects | undefined {
  if ((tool.alwaysOf?.(raw) ?? null) === null) return undefined;
  return { allow: { does: 'once' }, deny: { does: 'none' }, [alwaysWord(tool)]: { does: 'lasting', until: new Date(Date.now() + GRANT.ttlMs).toISOString() } };
}

/** The turn what a call changes is kept under, for `^Z` (`core/undo.ts turnEdits`): the command's id where the chat's CLI
 *  began it on its own (`ToolContext.ownCommand`), else the turn's. */
export const keptUnder = ({ ownCommand, turnId }: Pick<ToolContext, 'ownCommand' | 'turnId'>): string => ownCommand ?? turnId;

export const defineTool = <S extends z.ZodRawShape, O>(def: ToolDef<S, O>): Tool => ({
  name: def.name,
  description: def.description,
  inputSchema: toJsonSchema(def.schema),
  alwaysLoaded: def.alwaysLoaded === true,
  shape: def.schema.shape,
  permission: def.permission,
  permissionOf: (raw, place) => {
    const parsed = def.permissionOf === undefined ? null : def.schema.safeParse(raw);
    return parsed?.success === true && def.permissionOf !== undefined ? def.permissionOf(parsed.data, place) : def.permission;
  },
  cost: def.cost,
  askedOf: (raw, place) => {
    const parsed = def.asked === undefined ? null : def.schema.safeParse(raw);
    return parsed?.success === true && def.asked !== undefined ? def.asked(parsed.data, place) : calledAs(def.name, raw);
  },
  shownOf: (raw) => {
    const parsed = def.shown === undefined ? null : def.schema.safeParse(raw);
    return parsed?.success === true ? def.shown?.(parsed.data) : undefined;
  },
  bringsIn: (raw, place) => {
    const parsed = def.bringsIn === undefined ? null : def.schema.safeParse(raw);
    return parsed?.success === true ? (def.bringsIn?.(parsed.data, place) ?? false) : false;
  },
  namedBy: (raw, line) => {
    const parsed = def.named === undefined ? null : def.schema.safeParse(raw);
    return parsed?.success === true && def.named?.(parsed.data, line) === true;
  },
  programOf: (raw, place) => {
    const parsed = def.program === undefined ? null : def.schema.safeParse(raw);
    return parsed?.success === true ? (def.program?.(parsed.data, place) ?? null) : null;
  },
  recoversOf: (raw) => {
    const parsed = def.schema.safeParse(raw);
    return parsed.success ? (def.recovers?.(parsed.data) ?? null) : null;
  },
  alwaysOf: (raw) => {
    const parsed = def.schema.safeParse(raw);
    return parsed.success ? (def.always?.(parsed.data) ?? null) : null;
  },
  changesFiles: (raw) => {
    const parsed = def.changes === undefined ? null : def.schema.safeParse(raw);
    return parsed?.success === true && def.changes?.(parsed.data) === true;
  },
  invoke: async (raw, ctx) => {
    const parsed = def.schema.safeParse(raw);
    if (!parsed.success) return err(`invalid input for ${def.name}: ${parsed.error.message}`);
    // A handler that throws stays inside the Result kernel (R9).
    const outcome = await tryCatch(() => def.handler(parsed.data, ctx));
    return outcome.ok ? outcome.value : err(`${def.name} threw: ${outcome.error.message}`);
  },
});

export const toolOk = <O>(value: O): Result<O, never> => ok(value);
