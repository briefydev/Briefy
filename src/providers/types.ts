// One Provider contract for every model path (R13): raw APIs and plan-login sessions are peers.
import type { Profile } from '../core/profile.js';
import type { CliCommand } from '../core/cli-commands.js';
import type { SearchAllowance } from './search.js';
import { relative } from 'node:path';
import type { z } from 'zod';
import { inside } from '../core/files.js';
import { REPOS_CLOSED } from '../core/submodules.js';
import type { Result } from '../core/result.js';
import type { Cause, Fault } from '../core/fault.js';
import type { JsonSchema } from '../core/schema.js';
import { PHONE_FROM } from '../core/relay.js';
import type { Jail } from '../workers/jail.js';
import type { ChatTimer } from '../core/chat-timers.js';
import type { CliTask } from '../core/chat-work.js';

type ProviderId = 'openai' | 'anthropic' | 'claude-session' | 'codex-thread' | 'codex-native-thread' | 'acp';

/** **How the chat's CLI was started for a turn**: with its commands in Briefy's sandbox, or as the person (`yours`), for a
 *  line they typed at this machine and the work it led to (`two-sessions.ts`). */
export type Launch = 'sandbox' | 'yours';

/** Outside CLI chats snapshot this capability at the start of each turn, then hand it to Briefy's private MCP
 *  bridge in a file. It is never a command argument, environment value, prompt or vendor credential. */
export type CliTurnOptions = { readonly toolOwner?: () => string | undefined };

export type Effort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Who pays for a call on a path: a plan login ($0 inside its window), a metered API key, or a model on this
 *  machine ($0, D18). What the picker says beside a row, what the ladder orders by, what the ledger books. */
export type Billing = 'plan' | 'api' | 'local';

export type ToolSpec = { readonly name: string; readonly description: string; readonly inputSchema: JsonSchema; /** In the prompt from the start where a CLI would hold tools back until the model searches for them: that search is a model call. */ readonly alwaysLoaded?: boolean; /** Its answers may be longer than a CLI hands its model whole. */ readonly longAnswers?: boolean };

/** What a vendor-managed tool loop needs to host our tools itself (MCP): the zod shape and a way back into our dispatcher. */
export type ManagedTool = ToolSpec & { readonly shape: z.ZodRawShape };

/** `news`: Briefy's own words for the model, to go beside the answer in a block of their own (`core/tool-text.ts beside`). Read
 *  only as the answer is handed back: reading it marks it said. */
export type ToolAnswer = Result<unknown, string> & { readonly news?: () => string | undefined; /** Shown to the model after the answer's words, on a path that hosts our tools itself. */ readonly pictures?: readonly Image[] };
export type Dispatch = (name: string, input: unknown, signal?: AbortSignal) => Promise<ToolAnswer>;

/** A file deleted, or moved: from where, to where if its CLI says, and whether its text changes too. */
export type FileDoing = 'delete' | { readonly move: string; readonly to?: string; readonly changed?: true };

/** **One of the model's own tools, where its maker's harness runs it** (task row 99): the vendor's CLI reads, edits and
 *  runs commands itself, and Briefy only decides whether each call may run and shows it. Said the same way on every
 *  path: a read of a path, an edit of one, a command, or anything else by its name. */
export type OwnCall =
  | { readonly kind: 'read'; readonly path: string; /** As a command's. */ readonly from?: string; /** The files a search of `path` is held to, each as its glob names it. */ readonly files?: readonly string[]; /** The folder the harness keeps this session's own long tool outputs in: the model was given them once already. */ readonly saved?: string }
  | { readonly kind: 'edit'; readonly path: string; /** As a command's. */ readonly from?: string; /** The harness's own call as it made it — the old text and the new, or the whole file — for the card that asks leave for it to show. Absent where a maker's call has no such shape. */ readonly change?: unknown; /** What the call does to the file where that is no change of its text. */ readonly does?: FileDoing }
  | { readonly kind: 'shell'; readonly command: string; /** The folder it runs in, as the harness says it, where that is not the chat's own. */ readonly from?: string; /** Left running past its answer. */ readonly background?: true; /** Run in Briefy's sandbox (`tools/sandbox.ts`), whose code-host door refuses a publish at the request. */ readonly jailed?: true; /** As a read's. */ readonly saved?: string; /** Run as the person, in the launch their own line gets, where the CLI's own permission mode decides it. */ readonly asYou?: true }
  | { readonly kind: 'other'; readonly name: string; readonly input: unknown; /** A tool of the harness's own that Briefy does not know as a look: the dial decides it where the harness asks leave for it, and it runs on a line the person typed alone. */ readonly unknown?: true; /** A tool whose calls Briefy weighs, with an input it cannot read here: the user is asked. */ readonly unread?: true };

/** **A path as the chat pane shows it** (task row 99): from the folder where it is inside it, as Briefy's own tools
 *  name a file; whole where it is not. A harness names every file absolutely. */
export const shownPath = (cwd: string, path: string): string => {
  const at = inside(cwd, path);
  return at.ok ? relative(cwd, at.value) || '.' : path;
};

/** Briefy's tools a harness's own tools do again (task row 99): not given to a chat whose model holds its own, so it
 *  has one way to read. */
const OWN_DOES: ReadonlySet<string> = new Set(['read_file', 'search', 'list_files', 'edit_file']);
/** …and where it runs its own commands, Briefy's shell. Git stays Briefy's where those commands run in Briefy's sandbox:
 *  a push or a private fetch goes through its card, as the person. */
export const OWN_SHELLS: ReadonlySet<string> = new Set([...OWN_DOES, 'shell']);
/** …and git too, where its commands run as the person. */
export const OWN_RUNS: ReadonlySet<string> = new Set([...OWN_SHELLS, 'git']);

/** The sandbox a harness's own commands run in: the jail, what they alone are told (their proxy), and its end. `shut`:
 *  why the folder is read-only there, or null; `storeShut`: why its git store is, where the folder is written.
 *  `reposClosed`: the folder is in a repo, and those below its root are closed there; `late`: what a folder that did not
 *  answer in time left closed, '' where none did. */
export type OwnSandbox = { readonly jail: Jail; readonly env: Readonly<Record<string, string>>; readonly shut: string | null; readonly storeShut?: string; readonly reposClosed?: true; readonly late?: string; readonly done: () => void };
/** What a harness that runs inside the sandbox whole needs there past its commands' own: `vendor`, its own home, written
 *  and pinned, as a worker's is, since the daemon writes in it by its path; `doors`, Briefy's ports it reaches (its login forwarder, its tool bridge); `reads`, files of Briefy's home it reads;
 *  `programs`, the folders its own programs lie in, read where that is a hidden folder (`~/.codex/packages`). `turn`, for one line
 *  of the chat's: the folder of its turn in temp (`harness/turn-scratch.ts`). */
export type SandboxAlso = { readonly vendor?: readonly string[]; readonly doors?: readonly number[]; readonly reads?: readonly string[]; readonly programs?: readonly string[]; readonly turn?: readonly string[] };

/** What a harness's model is told of where its commands run: in Briefy's sandbox, or as the person where there is none.
 *  `commands`: what it calls them. */
export const whereCommandsRun = (box: Result<Pick<OwnSandbox, 'shut' | 'storeShut' | 'reposClosed'>, string>, commands: string): string => {
  if (!box.ok) return `${commands} run as the user, outside any sandbox: ${box.error}.`;
  const { shut, storeShut, reposClosed } = box.value;
  const store = storeShut === undefined ? ', its git store' : '';
  const why = shut !== null ? ` It keeps this folder read-only: ${shut}.` : storeShut === undefined ? '' : ` It keeps the git store read-only: ${storeShut}. Commit, stash, switch and the like with your git tool.`;
  return `${commands} run in Briefy’s sandbox: they write this folder${store} and temp, and nothing else of the user’s; the user’s logins and keys are hidden from them; code hosts and package registries take reads alone, with no login, so a push, a publish or a fetch of a private repo is refused there. Fetch, pull and push with your git tool, which asks the user and runs as them. A site off Briefy’s list asks the user first.${why}${reposClosed === true ? ` ${REPOS_CLOSED}` : ''}`;
};

/** Why the harness itself asks leave for a call: its reason as its card says it, '' where it gave none. `person`: its own safety
 *  check hands the call to the person, so nothing but their answer on a card is a yes. */
export type HarnessAsk = { readonly reason: string; readonly person: boolean; /** The harness is in its own plan mode: what the model reads where the call waits for the plan. */ readonly planning?: string; /** What the CLI says the call does (`plain-card.ts cliSaid`). */ readonly said?: { readonly by: string; readonly text: string } | undefined };

/** **The launch the person's own line gets** (`tools/own-launch.ts`): no sandbox, the CLI's own permission mode deciding. */
export type AsYou = {
  /** What the CLI is started with, read before it starts; it throws, with why, where git could not ask at a push.
   *  `ownSandbox`: how the CLI's own sandbox may be on, which can keep git from it (`workers/worker-git.ts pastSandbox`); asked
   *  only where git asks from a folder. */
  readonly start: (ownSandbox: () => Promise<string | undefined>) => Promise<{ readonly env: Readonly<Record<string, string>>; /** What the model is told of the git it has. */ readonly said?: string; /** Where git writes its question at a push. */ readonly asksIn?: string; readonly done: () => void }>;
  /** The dial as it stands, which sets the CLI's own permission mode. */
  readonly dial: () => Profile;
  /** The chat's turn as it stands, by its id. */
  readonly turn: () => string;
  /** Whether Briefy asks before the CLI's check sees this call; `drifted`: the CLI is in another mode than the dial's. A
   *  command that may write has the project kept first, for `^Z`. */
  readonly first: (id: string, call: OwnCall, drifted: boolean) => Promise<boolean>;
};

/** What a harness that runs its own tools reaches Briefy through (task row 99). */
export type OwnDoor = {
  /** null: the call may run. Else why not, in the words the model reads back: the dial's card said no, a phone's
   *  turn runs no program here, nobody typed this turn. `signal`: the call's own cancel, which takes its card down. */
  readonly permit: (call: OwnCall, signal?: AbortSignal, /** The call's own id (task row 100): its card names it, so its row says it waits on you. */ callId?: string, asked?: HarnessAsk) => Promise<string | null>;
  /** Why this call may not run from where its turn came (`tools/own.ts ownRefusal`), or null; `call` is what it reads. */
  readonly forbid: (tool: string, input: unknown, call?: OwnCall) => string | null | Promise<string | null>;
  /** Whether Briefy decides this call, a card or a copy kept first, even where the CLI's own settings allow it (`tools/weighed.ts asksFirst`). */
  readonly asks?: (tool: string, input: unknown, call: OwnCall) => Promise<boolean>;
  /** A question of the harness's own, put to the person as `ask_user` puts one: what they answered, or why nobody did. */
  readonly question?: (text: string, options: readonly string[], signal?: AbortSignal, /** More than one option may be the answer. */ several?: boolean) => Promise<Result<string, string>>;
  /** The same for a question whose answer is a secret: typed as dots, and kept nowhere. */
  readonly secret?: (text: string) => Promise<Result<string, string>>;
  /** A question of Briefy's own, whether it may change a file of the user's settings: put to them on full-auto too. */
  readonly theirs?: (text: string, options: readonly string[], signal: AbortSignal) => Promise<Result<string, string>>;
  /** Whether a call to one of Briefy's own tools waits while the harness plans (`tools/planning.ts heldInPlan`). */
  readonly held?: (tool: string, input: unknown) => Promise<boolean>;
  /** A finished plan, put to the person: null to go ahead with it, else why not, in the words the model reads. */
  readonly plan?: (plan: string, file: string) => Promise<string | null>;
  /** Whether the turn running now is a line the person typed at this machine, as the dial reads it. */
  readonly typed?: () => boolean;
  /** The launch the person's own line gets, where this door offers one. */
  readonly asYou?: AsYou;
  /** This door for one of the chat's two sessions: while the other's turn runs (`mine` false), its calls are nobody's. A
   *  card the person's own session raises is theirs to answer, at this machine (`harness/ask.ts here`). */
  readonly apart?: (mine: () => boolean, launch: Launch) => OwnDoor;
  /** Briefy's sandbox for the harness's own commands (`tools/sandbox.ts`), or why there is none on this machine. */
  readonly sandbox?: (also?: SandboxAlso) => Promise<Result<OwnSandbox, string>>;
  /** A call about to run, before it runs: drawn in the chat as Briefy's own tools' rows are — `shown` in Briefy's
   *  words (shell, read_file, edit, search), never the vendor's — and a file it edits is kept as it was, for `^Z`. */
  readonly seen: (id: string, call: OwnCall, shown: { readonly name: string; readonly input: unknown }) => void;
  /** …and its answer: an edit that went through is one `^Z` can take back; one that failed leaves nothing to undo.
   *  `refused`: the harness says it never ran, so its error is no run's failure. */
  readonly said: (id: string, output: unknown, failed: boolean, refused?: boolean) => void;
  /** An edit that went through, measured (`harness/made-here.ts`): one line of facts for the model's answer, or null. */
  readonly measured?: (id: string) => Promise<string | null>;
  /** What a tool of this turn answered in full for the user (`tools/whole-answer.ts`), taken once; null for nothing. */
  readonly answered?: () => string | null;
  /** What a command's model is told of a card for a site that held it (`tools/site-cards.ts`), or null. */
  readonly waited?: (id: string) => string | null;
  /** A command's harness moved it to the background by itself: it runs on past the answer that comes next. */
  readonly left?: (id: string) => void;
  /** A command left running past its answer has ended. */
  readonly over?: (id: string) => void;
};

export type ToolCall = { readonly id: string; readonly name: string; readonly input: unknown };

/** A picture in a user message (T6, the eye): base64 of a JPEG or PNG. Every path carries it in its own block
 *  shape; a path with no place for one says so. */
export type Image = { readonly mediaType: 'image/jpeg' | 'image/png' | 'image/webp'; readonly data: string };

/** A PDF in a user message: its file's name, base64, and its pages where they could be counted (`pdf.ts`). */
export type Pdf = { readonly name: string; readonly data: string; readonly pages: number | null };

/** One block of an answer as its vendor returned it (task row 52), in the Messages API's own shapes: the reasoning
 *  sealed by its signature, in its place among the words and the calls. Sent back unchanged on every later request —
 *  the vendor checks each seal against everything before it, refuses a block edited or with no seal, and the model
 *  loses its reasoning between tool calls when the blocks are dropped (its thinking docs, read 2026-10-03). */
export type ReplayBlock =
  /** A Responses API reasoning item, sealed by its encrypted content, and the model that wrote it: sent back to that
   *  model alone, so it keeps its reasoning. */
  | { readonly type: 'reasoning'; readonly id: string; readonly encrypted: string; readonly summary: readonly string[]; readonly model: string }
  | { readonly type: 'thinking'; readonly thinking: string; readonly signature: string }
  | { readonly type: 'redacted_thinking'; readonly data: string }
  | { readonly type: 'text'; readonly text: string; readonly citations?: readonly unknown[] }
  /** A search the vendor ran, and what it found: the vendor's own blocks, sent back as they came (`search.ts`). */
  | { readonly type: 'server_tool_use'; readonly id: string; readonly name: string; readonly input: unknown; readonly caller?: unknown }
  | { readonly type: 'web_search_tool_result'; readonly tool_use_id: string; readonly content: unknown; readonly caller?: unknown }
  | { readonly type: 'tool_use'; readonly id: string; readonly name: string; readonly input: unknown };

export type ChatMessage =
  /** `typed`: the line in `content` as the person typed it, where they did (`typedOf`); the rest is others' words. */
  | { readonly role: 'user'; readonly content: string; readonly typed?: string; readonly images?: readonly Image[]; readonly pdf?: Pdf }
  /** `replay`: the same answer as its vendor returned it, where the path keeps one — what that path sends back. */
  | { readonly role: 'assistant'; readonly content: string; readonly toolCalls: readonly ToolCall[]; readonly replay?: readonly ReplayBlock[] }
  | { readonly role: 'tool'; readonly callId: string; readonly name: string; readonly output: string; readonly isError: boolean };

export type ChatRequest = {
  readonly model: string;
  /** Stable, cacheable system prefix; byte-identical across turns (R1). */
  readonly prefix: string;
  /** Stateless providers send all of these; stateful ones (sessions, threads) keep history and send only the last. */
  readonly messages: readonly ChatMessage[];
  readonly tools: readonly ToolSpec[];
  /** none: tools stay declared but may not be called (the closing round). */
  readonly toolChoice?: 'auto' | 'none';
  readonly maxOutputTokens: number;
  /** Absent: the model's own default. */
  readonly effort?: Effort;
  /** How many of the oldest tool outputs the model is shown cleared (`workers/mask.ts` counts them, in steps so the
   *  cache holds). Read only by a path that `clearsOutputs`; every other is sent them masked already. */
  readonly clearOutputs?: number;
  /** The launch this turn runs on, on a path that `sits`: absent, the sandbox. */
  readonly launch?: Launch;
  /** …and what a session that holds none of the chat is told in front of this line: null where it is told nothing. */
  readonly anew?: () => string | null;
  /** The line is a command of the CLI's own, typed at this machine: it goes alone, as it is. */
  readonly bare?: true;
  /** The web searches the turn may make, on a path that bills each (`search.ts`); absent where none is asked for. */
  readonly search?: SearchAllowance;
};

export type Usage = {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** Web searches the vendor ran and bills beside the tokens. */
  readonly searches?: number;
  /** false: the vendor sent no cache count at all, so `cacheRead` and `cacheWrite` are 0 by default and say nothing
   *  — never a 0% hit that reads as a miss. Absent where it sent one. */
  readonly cacheKnown?: false;
};

/** stop: the model finished · length: cut by max tokens · tool: stopped to call tools · paused: its vendor stopped a long
 *  search midway, and goes on from the same answer sent back · unknown: the path does not say. */
export type Finish = 'stop' | 'length' | 'tool' | 'paused' | 'unknown';

/** What the vendor itself said of the turn's **last** request, where it says it: the context that request held with
 *  its answer, the model's window, and the model that served it — null where the vendor does not say. A `done`'s
 *  usage is the whole turn's, summed over its requests, so it is no context at all; the bar's gauge reads this, never a
 *  default. */
export type Reading = { /** As the vendor counted it, or Briefy's estimate where a server reported no usage (`openai.ts windowed`). */ readonly context: number; readonly window: number | null; /** The model the vendor said served it; null where it named none. */ readonly model: string | null; /** What it was asked to run on, where the path knows better than the request. */ readonly asked?: string };

/** A line said to a running turn, and the id its sender gave it. */
export type SaidLine = { readonly text: string; readonly ref?: string | undefined };

/** What a call used on one model beside its own: a sub-agent's, on the model its vendor names. */
export type ModelShare = { readonly model: string; readonly usage: Usage };
type UsageObservation = { /** The model `usage` is counted under, where the turn has no `reading` to name it. */ readonly model?: string; /** Each a part of `usage`, never more of it. */ readonly others?: readonly ModelShare[]; readonly usage: Usage | null; readonly completeness: 'partial' | 'complete' | 'unknown'; readonly terminal?: boolean; readonly coverage?: 'single-observed-fetch'; readonly incompleteReason?: string; /** How often its SDK sent the request again, where every fetch was one try of it (`fetch-observation.ts`). */ readonly retries?: number };
export type StreamEvent = (
  | { readonly type: 'delta'; readonly text: string }
  | { readonly type: 'tool_call'; readonly call: ToolCall }
  /** `replay`: the answer as the vendor will want it back (`ReplayBlock`), on a path that keeps one. */
  | { readonly type: 'done'; readonly usage: Usage; readonly others?: readonly ModelShare[]; readonly usageKnown?: false; readonly finish: Finish; readonly providerTtftMs: number | null; readonly reading?: Reading; readonly replay?: readonly ReplayBlock[]; /** The model requests a vendor's own loop made for this answer, where it says (`turn.ts requestsOf`). */ readonly requests?: number }
  /** The vendor's request failed and it is trying again by itself (`retry.ts`) — news, never the turn's end.
   *  `attempt`/`of`: its own count, null where it waits for the network with no count; `inMs`: its wait, where said;
   *  `why`: the vendor's own words, where `reason` sums them up in one. */
  | { readonly type: 'retry'; readonly attempt: number | null; readonly of: number | null; readonly inMs: number | null; readonly reason: string; readonly cause?: Cause; /** The wait said last, said again with how long it has lasted: the row's line moves, and nothing new is told. */ readonly again?: true }
  /** What the model says it is doing, which is not its answer (task row 81): a preamble its vendor marks as one ("I'll
   *  check the board first"). The status row's words, never the reply's. */
  | { readonly type: 'doing'; readonly text: string }
  /** **The model thinking, where its vendor says so** (task row 98): a stretch of thought opening (`tokens` 0), the
   *  vendor's running estimate of the tokens it has thought so far, and its end. A display hint for the status row,
   *  never a billed count; 0 throughout where the vendor gives none, as on the Responses API (`openai.ts thoughtOf`).
   *  Codex's app-server says its reasoning items, and their summary's headings come as `doing` (`codex-heard.ts
   *  thinkingStep`). */
  | { readonly type: 'thinking'; readonly tokens: number; readonly ended: boolean }
  /** **The vendor's loop at work where nothing of it is said** (2026-10-15): a tool still running (the session's own
   *  heartbeat, every 30 s), a sub-agent's turn. Nothing to draw; a managed round's clock hears it (`turn.ts`). */
  | { readonly type: 'alive' }
  /** **The model writing a call** (task row 100), where its vendor streams one: the tool and the input as far as it is
   *  whole, in Briefy's words, and the lines of a change written so far — said again each time either moves, from the
   *  call's first byte to its last. A display hint for the status row; the call itself is still `tool_call`. */
  | { readonly type: 'calling'; readonly id: string; readonly name: string; readonly input: Readonly<Record<string, string>>; readonly lines: number }
  /** A line steered into the turn (`Provider.steer`), taken in now: the vendor finishes the words it was writing first,
   *  so this is where the line stands in the conversation. */
  | ({ readonly type: 'steered' } & SaidLine)
  /** Output the vendor sent that Briefy does not model, said plainly and counted by CLI and version (`workers/plainly.ts`). */
  | { readonly type: 'unmodeled'; readonly kind: string; readonly text: string }
  /** `fault`: what failed, why and what to do now, where the code that caught it knows (`core/fault.ts`). `dropped`: the
   *  connection failed with no answer from the API at all, so the same request may well go through again. `status`: the
   *  HTTP status the API answered with, where its SDK or CLI gives one. `cause`: what ended the call, where the vendor
   *  says it as data. */
  | { readonly type: 'error'; readonly message: string; readonly fault?: Fault; readonly cause?: Cause; readonly dropped?: true; readonly status?: number }
) & { readonly usageObservation?: UsageObservation; /** What the vendor bills for the turn that ended here, where its row's price does not say it. */ readonly billedUsd?: number; /** The line that says who bills it. */ readonly billedSaid?: string };

/** dispatch: the harness runs tools between rounds · managed: the vendor loop runs them and we only observe · none. */
type ToolMode = 'dispatch' | 'managed' | 'none';

/** Who pays for a turn, where its row cannot say. `path`: what its spend is booked under, where not the row's own.
 *  `cost`: its price in dollars on `model`, null where nobody knows it. */
export type Billed = { readonly path?: string; readonly cost: (usage: Usage, model?: string) => number | null };

/** How a turn its CLI began on its own ended: its words ('' for none), why it failed, or that a stop ended it. */
export type OwnEnd = { readonly words: string } | { readonly failed: string } | { readonly stopped: true };
/** A turn its CLI began on its own, opened: `stop` stops it, false where it is over; the answer hears how it ended. */
export type Spoken = (stop: () => boolean) => (end: OwnEnd) => void;
export type Provider = {
  readonly id: ProviderId;
  readonly toolMode: ToolMode;
  /** true: the path holds the conversation itself (sessions, threads) and ignores history we send. */
  readonly keepsHistory: boolean;
  /** The vendor clears old tool outputs itself, on a request's `clearOutputs` (task row 52): the history is sent
   *  whole, because one edited on our side voids the reasoning the model sealed after the edit. */
  readonly clearsOutputs?: true;
  /** The path runs its vendor's own web search where a request allows some (`ChatRequest.search`). */
  readonly searches?: true;
  /** What a thread the path keeps holds after a turn that used this much — each vendor counts its cache in its
   *  own way. A turn of several requests is summed by the vendor, so this reads high, never low: the front's
   *  thread restarts early rather than late (T67 row 3). Only on a path that keeps history. */
  readonly heldTokens?: (u: Usage) => number;
  /** **The output cap this path really sends** for a request, where it raises the one asked (a request that reasons keeps
   *  room to, `roomToReason`): what a call held to its room reserves before it is sent (`workers/raw.ts mostOf`) reads it
   *  here, so the two cannot differ. Absent on a path that sends the cap asked, or none. */
  readonly outputCap?: (req: ChatRequest) => number;
  /** **A model server on this machine** (`LocalServer`): where it sends, so conversations on one of its models take
   *  turns (`model-turns.ts`). Absent on a vendor's API and an endpoint of the developer's own. */
  readonly local?: LocalServer & { readonly server: string };
  /** **No clock ends the wait for this path's first word**: a model server on this machine, `local` or at a loopback
   *  address, says nothing while it loads the model and reads the prompt, however long that takes. */
  readonly slowToStart?: true;
  /** The window its model server last said it runs a model at, read without asking, null until it has said one: the most
   *  one answer there may write (`models.ts roundRoom`). Absent on a vendor's API. */
  readonly windowSaid?: (model: string) => number | null;
  stream(req: ChatRequest, signal?: AbortSignal): AsyncIterable<StreamEvent>;
  /** **Who pays for the turn about to be sent**, on a path whose CLI may be signed in with a plan or with an API key.
   *  Null where its row says it. */
  readonly billed?: (req: ChatRequest, signal?: AbortSignal) => Promise<Billed | null>;
  /** Stops the model in the running turn, which is still read to its end, so what it used is said. Aborting `stream`
   *  loses that. Absent on a path that cannot. */
  readonly finish?: () => Promise<void>;
  /** Whether the session behind it has ended by itself, so that nothing can be asked of it. */
  readonly gone?: () => boolean;
  /** Set where the model thinks at a level its own CLI holds: with none chosen here, it is told none. */
  readonly ownEffort?: true;
  /** …and it is sent the word you chose, which it fits itself to the levels its CLI lists. */
  readonly fitsEffort?: true;
  /** **The slash commands its CLI runs itself**, as the CLI lists them: a line sent whole and alone runs one. Waits for its start. */
  readonly commands?: () => Promise<readonly CliCommand[]>;
  /** **The effort dial reaches the chat** (2026-09-25): a path whose session is fixed at creation takes a new level
   *  mid-session here. A path that is sent the effort on every request needs none of this and leaves it out. */
  readonly tune?: (effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max') => Promise<void>;
  /** **Which launch the next turn runs on**, on a path that has two: `yours` only where the turn is the person's own
   *  (`mine`) and the CLI took the dial's mode. `holds`: that launch's conversation holds its turns already. */
  readonly sits?: (turn: { readonly mine: boolean; /** Why a turn the chat takes by itself is not, where something said to its work is. */ readonly why?: string | undefined }, signal: AbortSignal) => Promise<{ readonly launch: Launch; readonly holds: boolean }>;
  /** …and the launch the turn running now was given: the sandbox where it was given none. */
  readonly seat?: () => Launch;
  /** …opened ahead of the first line: the person's own terminal is here. */
  readonly expects?: () => void;
  /** …and the person's own closed, with what it runs: their work goes on in the sandbox. */
  readonly unseats?: () => Promise<void>;
  /** …and each one's conversation, as a key: what one was told of the news, the other was not. */
  readonly threadOf?: (launch: Launch | undefined) => object;
  /** Start what the first turn would wait on (task row 81): a path on a warm process boots it while nobody waits. */
  readonly warm?: () => void;
  /** A line for the turn in flight, taken into it where the path can (task row 81): true when the turn took it.
   *  `ref` is its sender's id for it, said back when it is taken in (`steered`). */
  readonly steer?: (text: string, ref?: string) => Promise<boolean>;
  /** Pictures a tool of this turn opened, put in front of the model as the turn's own input: false where it could not. */
  readonly show?: (images: readonly Image[]) => Promise<boolean>;
  /** A line it took, taken back before the model read it; false where it was too late. */
  readonly unsteer?: (text: string) => Promise<boolean>;
  /** **The path's own guess at your next line** (task row 96), where its vendor makes one after a turn: who hears it.
   *  It comes after the turn's `done`, so it never holds the turn up. */
  readonly hears?: (listener: (line: string) => void) => void;
  /** **A turn the model's CLI began when no line asked** — a timer it set fired, a command it left running ended. The
   *  listener opens it, given its own stop, and answers how it ends to the function it gives back, once. */
  readonly speaks?: (listener: Spoken) => void;
  /** **A command its CLI began on its own is at work**: the listener hears its id as it begins, and null as it ends, is
   *  stopped or the CLI goes, with the seat it runs in where there are two. A card raised meanwhile is that command's. */
  readonly owns?: (listener: (id: string | null, launch?: Launch) => void) => void;
  /** **The timers its CLI has set**, heard each time that list changes after a turn: the session's id and the list. */
  readonly timers?: (listener: (session: string, timers: readonly ChatTimer[]) => void) => void;
  /** **What its CLI still runs in the background**, all of it each time the list changes, and none once it closes. */
  readonly work?: (listener: (tasks: readonly CliTask[]) => void) => void;
  /** **The conversation its CLI saved**, on a path opened to save one (`OpenedOn`): `named` hears its id as a turn first
   *  says it, and again with the CLI's running totals once a turn is counted; `kept` is what became of the one it was opened on, absent where it was opened on none: `new` where it is said to have been opened on none, `gone` only where the
   *  CLI itself says it has it no longer, `failed` where the CLI did not start for any other reason. */
  readonly saved?: { readonly named: (listener: (id: string, totals?: ModelTotals, /** Which session's it is, and the other's own, on a path that has two. */ of?: { readonly launch?: Launch; readonly other?: { readonly id: string; readonly totals?: ModelTotals | undefined } }) => void) => void; readonly kept?: () => Promise<'held' | 'gone' | 'failed' | 'new'>; /** Opens the sandbox's conversation again, on what it saved or on none (`blank`), and leaves the person's own as it is. */ readonly anew?: (o: { readonly blank: boolean }) => Promise<void> };
  close(): Promise<void>;
};

/** A model server on this machine: the name it lists a model by, so two names it reads as one model are one; and where it
 *  can say, whether it holds the model in memory now — null where it did not say. */
export type LocalServer = { readonly named: (model: string) => string; readonly loaded?: (model: string) => Promise<boolean | null> };

/** What the chat opens a path that saves its conversation on: the id its CLI saved it under, null for a new one, and
 *  the running totals already counted of it, where they were kept: the CLI counts on from those. */
export type OpenedOn = { readonly resume: string | null; readonly totals?: ModelTotals | undefined; /** The conversation of the person's own launch, which is another one. */ readonly yours?: { readonly resume: string; readonly totals?: ModelTotals | undefined } };

/** **Why a path whose tools are fixed when it opens cannot take this request as asked**, or null when it can
 *  (R20 pass 6, B7; 27.1 row 1.50). A session or a thread takes its tools at creation, so a request can neither
 *  withhold them for one turn nor bring tools of its own — and a path that ignored both is what made B7's first
 *  fix look like it worked. One reading for every such path, so a second one cannot drift from it. `tools: []`
 *  alone is no refusal: it is what these paths are sent on every conversation turn, because the harness hosts
 *  specs only for a `dispatch` path (`harness/front.ts`) — `toolChoice: 'none'` is the request's "no tool". */
export const fixedToolsRefusal = (req: Pick<ChatRequest, 'tools' | 'toolChoice'>, holds: 'tools' | 'nothing'): string | null => {
  if (req.toolChoice === 'none' && holds === 'tools') return 'its tools are fixed at creation and cannot be withheld for one turn';
  return req.tools.length > 0 ? 'its tools are fixed at creation, so a request cannot bring any' : null;
};

/** Stateful providers keep their own history and send only the newest user turn. */
/** A line's words as the person typed them, at a window of Briefy's or on their paired phone: what a reader may attach
 *  from them is theirs to name. A line any other sender gave is not (`harness/front-actions.ts lineFrom`). */
export const typedOf = (input: string, from: string | undefined): { readonly typed?: string } => (from === undefined || from === PHONE_FROM ? { typed: input } : {});
export const lastUserContent = (messages: readonly ChatMessage[]): string =>
  messages.findLast((m) => m.role === 'user')?.content ?? '';
/** …and its pictures, if any (T6). */
export const lastUserImages = (messages: readonly ChatMessage[]): readonly Image[] => messages.findLast((m) => m.role === 'user')?.images ?? [];

export const EMPTY_USAGE: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** The vendor's own usage block in our words, and the context it implies — input plus both cache halves, which is what
 *  the next request carries. One owner: the headless stream reports it on every result and the session log writes it on
 *  every message, and the two must never come to say different numbers. */
export const vendorUsage = (u: { readonly input_tokens: number; readonly output_tokens: number; readonly cache_read_input_tokens: number; readonly cache_creation_input_tokens: number }): { readonly usage: Usage; readonly contextTokens: number } => ({
  usage: { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens },
  contextTokens: u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens,
});

/** The CLI's cumulative token counters; cost, thinking and window metadata are not additional tokens. */
export type ModelTotals = Readonly<Record<string, {
  readonly inputTokens: number; readonly outputTokens: number;
  readonly cacheReadInputTokens: number; readonly cacheCreationInputTokens: number;
}>>;

/** The counters alone, without what else the CLI says of a model. */
export const tokensIn = (models: ModelTotals): ModelTotals => Object.fromEntries(Object.entries(models).map(([model, m]) =>
  [model, { inputTokens: m.inputTokens, outputTokens: m.outputTokens, cacheReadInputTokens: m.cacheReadInputTokens, cacheCreationInputTokens: m.cacheCreationInputTokens }]));

/** `provider` sending nothing and saying `message` as its error: a call that cannot be booked is not made. */
// eslint-disable-next-line @typescript-eslint/require-await
export const refusing = (provider: Provider, message: string): Provider => ({ ...provider, async *stream() { yield { type: 'error' as const, message }; } });
/** What a turn that failed is known to have used: no count at all is unknown, never zero. */
export const failedUsage = (usage: Usage, others?: readonly ModelShare[]): UsageObservation => {
  const unknown = usage.input === 0 && usage.output === 0 && usage.cacheRead === 0 && usage.cacheWrite === 0;
  return { usage: unknown ? null : usage, completeness: unknown ? 'unknown' : 'partial', terminal: true, ...(others === undefined ? {} : { others }) };
};

/** One reading for the installed driver and worker: difference each model, including a /clear reset, once. */
export const modelUsageDelta = (now: ModelTotals, previous: ModelTotals): Parameters<typeof vendorUsage>[0] => {
  const total = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  for (const [model, current] of Object.entries(now)) {
    const before = previous[model];
    const keys = ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens'] as const;
    const reset = before === undefined || keys.some((key) => current[key] < before[key]);
    const difference = (key: (typeof keys)[number]): number => current[key] - (reset ? 0 : before[key]);
    total.input_tokens += difference('inputTokens');
    total.output_tokens += difference('outputTokens');
    total.cache_read_input_tokens += difference('cacheReadInputTokens');
    total.cache_creation_input_tokens += difference('cacheCreationInputTokens');
  }
  return total;
};

/** Two usages summed, field by field: a leg's rounds, a terminal worker's turn. A sum with a part whose cache nobody
 *  counted has an uncounted cache too. */
export const addUsage = (a: Usage, b: Usage): Usage => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  ...(a.cacheKnown === false || b.cacheKnown === false ? { cacheKnown: false as const } : {}),
  ...((a.searches ?? 0) + (b.searches ?? 0) === 0 ? {} : { searches: (a.searches ?? 0) + (b.searches ?? 0) }),
});

/** A round's answer as the next request holds it: as its vendor returned it too, where the path keeps that, so its sealed
 *  reasoning goes back with its calls. */
export const answered = (r: { readonly text: string; readonly calls: readonly ToolCall[]; readonly replay?: readonly ReplayBlock[] | undefined }): ChatMessage =>
  ({ role: 'assistant', content: r.text, toolCalls: r.calls, ...(r.replay === undefined ? {} : { replay: r.replay }) });

/** Tool arguments arrive as JSON text from every vendor; a bad payload is the model's error, not a crash. */
export const parseToolInput = (json: string): unknown => {
  try {
    return json === '' ? {} : (JSON.parse(json) as unknown);
  } catch {
    return { __invalid_json: json };
  }
};
