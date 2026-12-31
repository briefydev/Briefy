import type { CliRelease } from '../providers/cli-news.js'; import type { WorkerUsageLookup } from '../core/worker-usage.js';
// Every model is a peer (R13): an adapter declares what it can do, then spawns workers that all speak this contract.
import type { ContextServer } from './context-servers.js';
import type { TextFate } from '../core/words.js'; import type { Size } from '../core/cell.js'; import type { FrameSince, FrameWire, ScreenView } from '../core/rpc.js';
import type { Ground } from '../core/vt-talk.js';
import type { EventBus, Stamped, TestRun } from '../core/events.js'; import type { Meter } from '../core/meter.js'; import type { TabNote } from '../core/board-row.js'; import type { Cause, Fault } from '../core/fault.js'; import type { Mode } from '../core/intent.js';
import type { BrowserAccess } from './browser-tool.js'; import type { Profile } from '../core/profile.js'; import type { Result } from '../core/result.js';
import { bareModel, ownCodexChat } from '../providers/models.js';
import type { StreamEvent, Usage } from '../providers/types.js';
import type { Jail, WorkerNetwork } from './jail.js'; import type { CommandShell, LaunchAsYou } from './open-launch.js';
import type { ReportContext, WorkerOutput } from './report.js'; import type { Render } from './render.js'; import type { RoomState } from './room-signals.js'; import type { CallSaid, HeldPush, RoomPush, SessionCall, SessionCalls, SessionReads } from './session-calls.js';
import type { ToolBridge } from '../providers/mcp-rpc.js'; import type { OwnStart, SlowStart, TrustSaid } from './own-start.js'; import type { TerminalEnvironment } from './terminal-env.js';

export type AdapterId = 'claude-code' | 'claude-code-key' | 'codex' | 'codex-native' | 'raw-openai' | 'raw-anthropic' | 'raw-ollama' | RoomOnlyId | 'dry-run';

/** An effort word as the level this worker runs at, for a person to read; '' where none was chosen. */
export const levelSaid = ({ levelOf }: Pick<Worker, 'levelOf'>, effort: string): string => (effort === '' || levelOf === undefined ? effort : levelOf(effort) ?? 'its own level');

/** The CLIs Briefy opens as your own in a room and nothing else (rooms P3, task row 6): no headless worker of theirs. */
export type RoomOnlyId = 'gemini' | 'copilot' | 'cursor' | 'opencode' | 'amp' | 'aider' | 'kilo' | 'pi' | 'droid' | 'qwen' | 'kimi' | 'grok' | 'crush' | 'goose';

/** In a fixed order the evals name adapters by (`e63` snapshots, `e70`, `full-auto.ts`): a new one goes last (task row 126). */
export const ADAPTER_IDS: readonly AdapterId[] = ['claude-code', 'codex', 'raw-openai', 'raw-anthropic', 'raw-ollama', 'gemini', 'copilot', 'cursor', 'opencode', 'amp', 'aider', 'kilo', 'pi', 'droid', 'qwen', 'kimi', 'grok', 'crush', 'goose', 'dry-run', 'claude-code-key', 'codex-native'];

/** Briefy's own light worker (P16): a loop inside the daemon over an API model, with our tools — no process, no
 *  boot, no renderer. The `raw-` prefix is ours and the ids above are a closed union, so this is a fact about
 *  the list rather than a guess about a name. */
export const isRawAdapter = (id: AdapterId): boolean => id.startsWith('raw-');

/** Text from a command line, a config file or a plan, narrowed to an id we actually have (R9: parse, never cast). */
export const asAdapterId = (text: string): AdapterId | null => ADAPTER_IDS.find((id) => id === text) ?? null;

/** Stored identities outlive the offered registry. Never narrow a retired choice to a runnable adapter. */
export const retiredAdapterNotice = (text: string): string | null =>
  splitIdentity(text).adapter === 'vibe' ? 'Vibe is no longer offered.' : null;

/** Which adapter answers to the same vendor family a front session is talking to, so a task defaults toward
 *  the model already answering chat (R27) — null for a family with no task-capable counterpart (a raw API
 *  front, or nobody signed in yet). The family is a candidate id's part before its first colon. Your Claude key's
 *  is Claude Code's whole harness on that key (task row 126), which the plan's own worker ships with. */
const ADAPTER_OF_FAMILY: Readonly<Record<string, AdapterId>> = { 'claude-session': 'claude-code', 'anthropic-api': 'claude-code-key', 'codex-thread': 'codex', 'codex-native-thread': 'codex-native', 'openai-api': 'raw-openai', ollama: 'raw-ollama' };
/** Briefy's own light worker on that key is still the key's (`assign.ts` light): a pick of it is a pick of the family. */
const ALSO_OF_FAMILY: Readonly<Record<string, string>> = { 'raw-anthropic': 'anthropic-api' };
const adapterOfFamily = (family: string): AdapterId | null => ADAPTER_OF_FAMILY[family] ?? null;
/** The other way: the front family whose sign-in this adapter runs on, or null for one no front talks to. */
export const familyOfAdapter = (id: string): string | null => ALSO_OF_FAMILY[id] ?? Object.entries(ADAPTER_OF_FAMILY).find(([, adapter]) => adapter === id)?.[0] ?? null;

/** One string that names a model as precisely as this machine can: the adapter, and the model when it is known
 *  (`claude-code:claude-opus-5`). Two tasks are "the same model" only when both halves match (A11). A front
 *  candidate has the same shape with its family in front (`claude-session:claude-opus-5`). */
export type Identity = { readonly adapter: string; readonly model: string };
export const identityOf = (adapter: string, model: string | null): string => (model === null || model === '' ? adapter : `${adapter}:${model}`);
export const splitIdentity = (id: string): Identity => {
  const at = id.indexOf(':');
  return at < 0 ? { adapter: id, model: '' } : { adapter: id.slice(0, at), model: id.slice(at + 1) };
};
/** One model under its dated, windowed or bare name — the price table's reading (`providers/models.ts`
 *  `bareModel`), which the task budget and the discovered catalog need too, so it lives there. */
export const sameModel = (a: string, b: string): boolean => bareModel(a) === bareModel(b);
/** Does the identity that wrote something collide with the one reviewing it? A side whose model is unknown is a
 *  bare adapter, and a bare adapter collides with every model of that adapter — the gate fails closed. Two sides
 *  that both name a model collide only when the model matches: the one case where knowing more lets more through. */
export const collide = (wrote: string, reviews: string): boolean => {
  const w = splitIdentity(wrote);
  const r = splitIdentity(reviews);
  if (w.adapter !== r.adapter) return false;
  return w.model === '' || r.model === '' || sameModel(w.model, r.model);
};
/** A vendor's own "whatever the login defaults to" is not a model name; the identity is the bare adapter then. */
const UNNAMED = 'default';
/** The worker identity a front candidate stands for — the family's adapter, the same model — or null when the
 *  family has no worker (nobody signed in). What lets one picker choose for every role (16.5). */
export const workerOfFront = (candidate: string): string | null => {
  if (runsNoWorker(candidate)) return null;
  const { adapter: fam, model } = splitIdentity(candidate);
  // An installed CLI's row for one model (`claude-chat.ts claudeBinaryCandidates`) is that CLI's worker on that model;
  // its own `cli` row names none, and is `workerOfCliRow`'s.
  const adapter = adapterOfFamily(fam) ?? (model === 'cli' ? null : (CLI_ROWS[fam] ?? null));
  return adapter === null ? null : identityOf(adapter, model === UNNAMED ? '' : model);
};
/** The adapter an installed CLI's rows run (`providers/claude-chat.ts claudeBinaryCandidates`): the binary this adapter's
 *  plan workers run on your own calls (`claude-code.ts binaryQuery`). */
const CLI_ROWS: Readonly<Record<string, AdapterId>> = { 'claude-binary': 'claude-code' };

/** An installed CLI's own row is `<family>:cli` (`claude-chat.ts`, `providers/index.ts OWN_CLI_CHAT`): its login's model. */
const OWN_LOGIN = 'cli';
/** The adapter whose workers an installed CLI's own row runs; null for every other row. */
const cliAdapterOf = (candidate: string): AdapterId | null => {
  if (runsNoWorker(candidate)) return null;
  const { adapter: fam, model } = splitIdentity(candidate);
  return model === OWN_LOGIN ? (adapterOfFamily(fam) ?? CLI_ROWS[fam] ?? null) : null;
};

/** **The picker row that stands for a worker identity** (16.5): the candidate whose family and model spawn it, else the
 *  installed CLI's own row whose CLI runs that adapter. Those rows name no model, so a worker on `claude-code:<model>`
 *  would light no row and leave the bar on the first CLI listed, read as that one chosen. '' when none. */
export const rowOfWorker = (candidates: readonly { readonly id: string }[], identity: string): string => {
  const exact = candidates.find((c) => workerOfFront(c.id) === identity);
  if (exact !== undefined) return exact.id;
  const { adapter } = splitIdentity(identity);
  return candidates.find((c) => cliAdapterOf(c.id) === adapter)?.id ?? '';
};

/** **A pick of an installed CLI's own row for a role that spawns** — `rowOfWorker` the other way: the adapter that CLI
 *  runs, on what the role runs now where that is already this adapter, else the adapter alone, which the worker model's
 *  line names a model for, as `/role worker <adapter>` does. The row's own `cli` is no model: saved as one, the role
 *  would fall back as "not installed". Null for every other row. */
export const workerOfCliRow = (candidate: string, now: string): string | null => {
  const adapter = cliAdapterOf(candidate);
  if (adapter === null) return null;
  return splitIdentity(now).adapter === adapter ? now : adapter;
};

/** **A model server of yours** (`/model add`; its rows are `openai-compat:<name>:<model>`, `providers/index.ts`): it
 *  answers the chat, and no adapter talks to one. */
export const onModelServer = (candidate: string): boolean => splitIdentity(candidate).adapter === 'openai-compat';

/** Installed Codex chat owns the ambient login; native workers use a separate profile. ACP also has no task worker.
 *  Nor has a model server (2026-11-28): since its rows stand beside the installed CLIs, a worker's or reviewer's pick
 *  of one was saved as a choice nothing can run, and the picker did not say so. */
export const runsNoWorker = (candidate: string): boolean => ownCodexChat(candidate) || splitIdentity(candidate).adapter === 'acp' || onModelServer(candidate);

/** **What Briefy can do to a route's running work, declared by the route itself.** Each field is a closed list and
 *  each has a value that says "not here": a control a route lacks is stated, never left to a call that quietly does
 *  nothing (`Worker.interrupt` on a route with no interrupt resolves all the same). Declared from what the adapter's
 *  own code does; where that could not be established the unsupported value is the one declared. */
export type RouteControls = {
  /** `Worker.interrupt` ends the vendor's turn that is running, or does nothing at all. */
  readonly stop: 'turn' | 'none';
  /** A line taken into the turn that is running, rather than queued for the next one. */
  readonly steer: 'mid-turn' | 'none';
  /** Where a tool call meets Briefy's permission gate: every call, once for the whole session at spawn, or no universal permission gate. */
  readonly permissions: 'per-call' | 'at-spawn' | 'none';
  /** When what the route spent reaches the ledger: request by request inside a turn, once the turn has ended, or never. */
  readonly usage: 'during-turn' | 'after-turn' | 'none';
  /** `hard` only where the route itself enforces a maximum on what one action may spend; otherwise a spend limit is
   *  checked against usage already reported, and is advisory. */
  readonly spendCap: 'hard' | 'advisory';
  /** What of the route Briefy's jail holds while the daemon has one (`jail-backend.ts`): `jail`, the agent and all it
   *  starts; `commands`, the commands it runs, the agent itself outside (Claude Code's CLI, the shared native Codex
   *  server, Briefy's own loop); `none`, nothing. A route's own fact: with `BRIEFY_JAIL=off` no route is confined. */
  readonly confinement: 'jail' | 'commands' | 'none';
  /** Whose network that jail holds to Briefy's doors — the egress proxy, a login forwarder — or to none: `proxied`, every
   *  process of the route; `commands`, its commands, the agent's own calls leaving directly; `open`, none. Off, none is. */
  readonly egress: 'proxied' | 'commands' | 'open';
};
/** What becomes of a line steered into a turn: `taken`, a turn began it, so it is in the session's own transcript;
 *  `back`, no turn will begin it, and the runner hands it to the next leg. */
export type SteeredLine = { readonly taken: () => void; readonly back: () => void };
/** Nothing of a route's running work is Briefy's to control: what a route that drives itself declares. */
export const NO_CONTROLS: RouteControls = { stop: 'none', steer: 'none', permissions: 'none', usage: 'none', spendCap: 'advisory', confinement: 'none', egress: 'open' };
/** What each control reads as when a route cannot do it. */
const UNSUPPORTED: RouteControls = { ...NO_CONTROLS };
/** Whether a route can do this at all: its declared value is not the one that says it cannot. */
export const routeCan = (capability: Pick<Capability, 'controls'>, control: keyof RouteControls): boolean => capability.controls[control] !== UNSUPPORTED[control];

/** **The CLI versions a route's controls were tested on** (plan scenario 12: a CLI upgrade can change a stop signal, a
 *  usage record or a permission prompt while its stream still looks familiar), oldest and newest, as `--version` says
 *  them. One table: a new version joins it only with the evidence that proves it. A task whose worker runs a version
 *  outside its route's range says so on its start line, and where nobody is asked Briefy's own check of the route's
 *  controls is made first (`harness/route-proof.ts`); what it found is said there too, and the task starts. A route with no row spawns no CLI of its own for a task. */
export type TestedOn = { readonly cli: string; readonly oldest: string; readonly newest: string };
/** A range as the docs' table and the start line print it: one version, or the oldest to the newest. */
export const rangeOf = (t: TestedOn): string => (t.oldest === t.newest ? t.oldest : `${t.oldest} to ${t.newest}`);
/** The CLI marked ✳: the name it runs under, and the package a runner such as `npx` starts it from. */
export const MARKED_CLI = { program: 'claude', pkg: '@anthropic-ai/claude-code' };
export const TESTED_ON: Readonly<Partial<Record<AdapterId, TestedOn>>> = {
  // The driver's floor, its recorded control family replayed in its tests (`claude-binary.ts OLDEST`), to the last CLI
  // a bench ran this route on, worker and reviewer: 2.1.331, 8 of 8 verified with no usage issue, a stop mid-turn not
  // exercised. A version past this record is proved on the machine it runs on (`proven-versions.ts`), so the record
  // need not chase each update.
  'claude-code': { cli: 'claude', oldest: '2.1.310', newest: '2.1.331' },
  // The one whole run of this route, against a stand-in key on 2026-10-10 (`claude-key.ts`).
  'claude-code-key': { cli: 'claude', oldest: '2.1.296', newest: '2.1.296' },
  // 0.157.1's whole resume (`codex.ts`) through 0.166.0, proven 2026-11-18: owned commands stop; distinct usage
  // counts survive resume/recovery on 0.160.0 and 0.166.0 (#289). With the jail/proxy on, shell, patch, MCP, image
  // and live web (`webrun`) refusals hold; TTY input and native sub-agents stay unavailable. Two signed-in turns
  // confirm web denial/allow. No mid-turn steer or hard spend cap is claimed.
  // 0.177.1, the SDK's pin from 2026-12-12: a signed-in turn on a Plus plan had the hook refuse a write its Constraint
  // forbade, a command stay inside its jail, and usage reported (Briefy's own check, `route-proof.ts`, did not count the
  // refused write: the model edited through code mode's `exec`). A stop mid-turn was not exercised signed in; the suite's
  // other Codex tests passed on it against stand-ins (the `sdks` trial, 2026-12-11).
  codex: { cli: 'codex', oldest: '0.157.1', newest: '0.177.1' },
  // Pinned by its bytes (`native-runtime.ts`), so no other version runs: turns recorded 2026-11-09, the bench 2026-11-15.
  'codex-native': { cli: 'codex', oldest: '0.163.0', newest: '0.163.0' },
};

export type Capability = {
  readonly id: AdapterId;
  /** What of this route's running work Briefy can stop, steer, gate, meter and cap (`RouteControls`). */
  readonly controls: RouteControls;
  /** Context window in tokens: the CLI compacts its own session inside it. */
  readonly window: number;
  readonly toolReliability: 'high' | 'medium';
  readonly structuredOutput: boolean;
  readonly cacheSemantics: 'automatic' | 'explicit' | 'hidden';
  /** The rules file this vendor reads from the worktree root. */
  readonly rulesFile: string;
  /** The route loads that file as the CLI's own instructions, in front of the model before its first call, so the brief
   *  does not send the worker to read it again (`brief.ts RULES_REFERENCE`). On the 16 November bench all 8 Claude Code
   *  workers read AGENTS.md in their first call though the CLI had loaded it as CLAUDE.md. Absent: the brief names it. */
  readonly rulesLoaded?: true;
  readonly quota: 'plan' | 'api';
  /** Its workers may run with no sandbox (`sandbox-for.ts`): nothing a command of theirs can reach is a credential Briefy
   *  must keep from it, so it is no worse off than the vendor's plain CLI in the user's terminal. It names the
   *  shell those commands run in, where git is asked whether it asks at a push. Absent, always sandboxed. */
  readonly mayOpen?: CommandShell;
  /** With no sandbox its CLI may decide its own asks, by its permission mode as the user has it: each request says whether
   *  it does (`PermissionRequest.cliDecidesNow`). Absent where Briefy's dial is the one check a call meets. */
  readonly cliDecides?: true;
  /** Measured boot, so the pool knows how far ahead to warm. */
  readonly bootMs: number;
  /** Who makes the model calls — the daemon, or the worker process itself (a vendor CLI): decides its network (jail). */
  readonly network: WorkerNetwork;
  /** What a developer sees of this worker (M17 17.2): its real terminal on a pseudo-terminal in the jail, or the
   *  structured stream a raw or SDK worker emits. A `pty` worker carries a `screen`. */
  readonly screen: 'pty' | 'stream';
  /** The vendor's **real terminal** can be opened on this worker's own session, on demand (P1): `^A a` resumes
   *  that session in the pane and closes it again on Esc. A `stream` worker draws nothing of the vendor's until
   *  you ask for it, which is what leaves one composer on the screen by construction. */
  readonly attach: boolean;
  /** This adapter can host a tool of Briefy's inside the daemon's own process — the SDK worker's in-process MCP
   *  server — so the daemon's browser reaches its worker (tasks 2026-09-17 row 2). A CLI on a socket cannot, and
   *  its tasks are filed without a page. Absent means no. */
  readonly hostsTools?: boolean; /** A turn `interrupt` ends still says its usage; absent, that turn's spend is lost. */ readonly interruptedUsage?: true;
  /** How this vendor wants a brief said (A12). Structure travels to here; the phrasing is the adapter's. Absent
   *  means markdown, which is what every worker that reads a `.md` rules file already expects. On the capability
   *  rather than the adapter because it is the *spawned worker* that is handed a brief. */
  readonly render?: Render;
  /** This adapter's models, in the order a reviewer tries them (dated per vendor, R23); empty when the adapter
   *  has one model it cannot name. A role names one of these, and the spawn runs it (16.5). */
  readonly models: readonly string[];
  /** The binary its workers spawn now, where a refresh of the model lists may change it (`cli-bins.ts pickNewest`, task
   *  row 63): a spare spawned on another is respawned on its claim. Absent for an adapter that spawns no CLI.
   *  `unattended`, where nobody can be asked: a route may then run another of its installed binaries (`codex.ts`). */
  readonly bin?: (o?: { readonly unattended?: boolean }) => string | null;
  /** Your own CLI in a room, and nothing else (rooms P3): never a spare, never handed a task, never a reviewer. */
  readonly roomOnly?: true;
};

export type PermissionRequest = {
  readonly tool: string;
  readonly input: unknown;
  readonly what: string;
  readonly blastRadius: string;
  readonly reversible: boolean;
  /** The developer is at this worker's own terminal (task row 7): what would be a card of Briefy's is the vendor's
   *  own prompt, in the pane they are typing into, instead of a second ask beside it. Set by that terminal alone. */
  readonly present?: true;
  /** The call it is asked for, only from an adapter that says each call's end (`SpawnOptions.asYou.ended`). Without one, its
   *  worker is taken to have one call at a time. */
  readonly callId?: string;
  /** A digest of the call as it was made, where the rest holds less of it: two that are shown alike stay two. */
  readonly exact?: string;
  /** The CLI's own mode decides this call, which is then read as one of the chat's own session where the worker's CLI may
   *  decide (`WorkerRef.cliDecides`). Absent where it does not, or nobody knows: Briefy then reads the whole of it. */
  readonly cliDecidesNow?: true;
  /** What a yes may last for where the CLI itself suggests it, each with what it covers in the words of the CLI's own rules:
   *  until its session ends, or for the project, with the file that keeps it. */
  readonly lasts?: { readonly session: string; readonly project?: string } | undefined;
  // `plain` and `said`: the card's first line from the call's data, and what the CLI says it does (`plain-card.ts`).
} & Pick<Extract<Stamped, { readonly type: 'permission.request' }>, 'plain' | 'said'>;

/** session, project: allow, for as long as the request's `lasts` says. Only for a request that offers it.
 *  edit: allow, but with the input the user rewrote on the card (`e`). deny-with-words: the user typed what to do
 *  instead, and those words are the reason the worker reads (R27); only the card's own answer, by its text or its key, allows or denies bare.
 *  refused: no developer was involved — a rule, a mode or an unanswered card refused it, and the rule's own
 *  words are what the worker is told. Every one of those used to arrive as the bare `deny` below, so a task the
 *  developer never saw read "denied by the user" and retried eight times against it (2026-09-03, task #40). */
/** ask: the person at the vendor's own prompt decides — only ever answered for a request that was `present`, and
 *  only the terminal they are at can put that prompt in front of them. */
export type Decision = 'allow' | 'deny' | 'always' | 'session' | 'project' | 'ask' | { readonly edit: unknown } | { readonly deny: string } | { readonly refused: string };

/** Told for an `ask` that reached a path with no prompt of the vendor's to show: nothing runs that nobody allowed. */
const NO_PROMPT = 'only the developer at the worker’s own terminal can answer this, and it was asked where there is none';

/** The refusal a worker is told, or null when the decision lets it proceed. */
export const denialOf = (d: Decision): string | null => {
  if (d === 'deny') return 'denied by the user';
  if (d === 'ask') return NO_PROMPT;
  if (typeof d !== 'object') return null;
  if ('refused' in d) return d.refused;
  return 'deny' in d ? `denied by the user — they said: ${d.deny}` : null;
};

/** null: allowed; a string: the rule that forbids the call, told to the worker (never rules, fan-out budget).
 *  `id` is the call's own tool-use id where the path carries one, so what the call starts can be matched to the
 *  result that ends it — a sub-agent holds a unit of the fleet for exactly that long (P15). */
export type Forbid = (tool: string, input: unknown, id?: string) => string | null;

/** What a call still waiting on a person is told when its worker is parked (P15). Not a refusal — nobody has
 *  answered yet — and the resume is what carries the answer, once, on the same session. */
export const PARKED_CALL = 'this call is waiting for the developer: this session is being parked and will be resumed with their answer — stop here and do nothing else';

/** Said where the person edited the command a call was shown as: the call itself takes no command. */
export const SHOWN_AS_COMMAND = 'not run: it was shown as a command, and an edit of that command does not change this call. Make the call that is wanted instead.';
/** A call whose card timed out, or whose last client went: nobody refused it (`permissions.ts`), and the worker chooses
 *  whether to ask again, go another way or report it. */
export const UNANSWERED_CALL = 'nobody answered the card, so this was not run. It is not a refusal: you may make the call again when you need this step';

/** A question raised mid-turn whose card timed out, or whose last client went: the answer nobody gave (`answers.ts`). */
/** What a worker's question got: an answer, which says who gave it where that is not the user, or a bare line while
 *  there is none. */
export type AskSaid = string | { readonly answer: string }; /** `whose`: only the person can say, as a code sent to them or a CAPTCHA. `several`: more than one option may be the answer. */ export type HowAsked = { readonly whose?: 'owner' | undefined; readonly several?: true | undefined };
export const wordsOf = (said: AskSaid): string => (typeof said === 'string' ? said : said.answer);
export const UNANSWERED_ASK = 'no answer yet: take the safer option, keep the question in needs_answer, continue';

export type SpawnOptions = {
  readonly workerId: string;
  /** Process lifetime evidence, including exits between turns and during retirement. */
  readonly onExecutorExit?: (exit: import('./native-executor.js').ExecutorExit) => void;
  /** The binary the pool chose for this spawn, the one its lease records (`pool-room.ts binsOf`), so the start line's
   *  version check reads the binary that really runs. Absent or '', the adapter picks as it always has. */
  readonly bin?: string;
  /** The job is answered from its own text alone: the pool hands it no browser, servers or packs, and a CLI that can starts
   *  with no tools, no manual and none of your settings, so it is one model call. */
  readonly textOnly?: true;
  /** Register on the existing MCP door; the pool binds and revokes this worker's task lease. */
  readonly toolBridge?: Pick<ToolBridge, 'register'>;
  readonly cwd: string; /** The repository its checkout is of. */ readonly repo?: string;
  readonly mode: Mode;
  readonly bus: EventBus;
  /** `signal`: the vendor stopped waiting on this call — its turn was interrupted under the card, and its client
   *  cancelled the call (2026-10-01). The card comes down then, and a late answer is refused, not swallowed. Only the
   *  headless stream's calls carry one; a hook's call and an approval have none, and their cards wait as before. */
  readonly onPermission: (req: PermissionRequest, signal?: AbortSignal) => Promise<Decision>;
  /** A question the *worker* raised for the developer, with the options it offered (P1): answered from memory,
   *  by a card, or parked, and the words come back for the worker to read. It arrives on the worker's own
   *  stream, so the vendor never draws a question on a terminal nobody is sitting at. `signal`: as `onPermission`'s —
   *  a pause or a switch cut the turn under the card and it stayed up, answerable into nothing (row 41). */
  readonly onAsk: (question: string, options: readonly string[], signal?: AbortSignal, how?: HowAsked) => Promise<AskSaid>;
  /** Consulted before every tool call, ahead of any permission: what is never allowed. */
  readonly forbid: Forbid;
  /** Live admission for a CLI whose permission covers its whole session, not individual actions. */
  readonly nativeAssignment?: import('../core/native-assignment.js').NativeAssignmentRecorder;
  readonly sessionAuthority?: () => Result<void, string>;
  /** Whether the task this worker is on now is the user's own work, typed at this machine. */
  readonly typedHere?: () => boolean;
  /** A resident room asks its daemon for the current never-rule, failing closed while it is absent. */
  readonly judge?: (tool: string, input: unknown) => Promise<Result<string | null, string>>;
  /** What Briefy says of a call of a session with no sandbox before its CLI's own check. */
  readonly calls?: SessionCalls; /** Called at each event of this start's own that its hook tells. */ readonly hooked?: () => void;
  readonly answerBrowser?: (ask: import('./browser-asks.js').BrowserAsk, signal?: AbortSignal) => Promise<string>;
  readonly allowHost?: import('./egress.js').EgressPolicy;
  /** The work a call started has ended where that call's own result cannot say so (P15): a sub-agent sent to the
   *  background returns its result at launch and runs on, and a terminal's calls end with the terminal. `id` is the
   *  one `forbid` was handed for the call. An adapter whose every call ends at its result never calls it. */
  readonly ended?: (id: string) => void;
  /** Check saved result receipts before changing live usage accounting. */
  readonly usageSeen?: WorkerUsageLookup | undefined;
  /** A vendor session to take over instead of starting fresh: a park's, reopened on its own worker id (P15). */
  readonly resume?: string;
  /** A session an earlier worker of this adapter left (`Worker.kept`), taken up again where the adapter can carry it into
   *  this worker's home and the checkout is the one it ran in; the worker says so on `resumed`, else it starts fresh. */
  readonly kept?: KeptSession;
  /** The boundary every process this worker starts runs inside (M11-A): built per worktree by the pool. */
  readonly jail: Jail;
  /** What an open worker is given in place of its sandbox. Absent on a sandboxed worker, and where `BRIEFY_JAIL=off` confines none. */
  readonly asYou?: LaunchAsYou;
  /** The environment of the terminal an open worker's task was typed in, for each process it starts (`terminal-env.ts terminalEnv`).
   *  Absent on a sandboxed worker, and on an open one whose terminal's is no longer held. */
  readonly terminal?: TerminalEnvironment | undefined;
  /** This worker's private vendor home — its login seeded in, nothing shared — or null for a worker with none. */
  readonly vendorHome: string | null;
  /** The loopback port this worker's own server listens on, free when the task's first worker was spawned
   *  (`env.ts freePort`): `PORT` in every process it starts, and the brief names it. */
  readonly port: number;
  /** The jail's egress proxy, as every process this worker starts is told it (`egress.ts`); absent where its web
   *  traffic goes out directly. */
  readonly egress?: Readonly<Record<string, string>>;
  /** The environment this worker's processes start with in place of the daemon's own: an open session's. */
  readonly environment?: TerminalEnvironment | undefined;
  /** What git asks at a push with, laid over it, and the folder it writes the question in. */
  readonly pushes?: Readonly<Record<string, string>> | undefined; readonly asksIn?: string | undefined;
  /** This leg's mark (`owned.ts legMark`), carried by every process it starts and ended with it; absent outside a pool. */
  readonly leg?: string;
  /** The mark of an open session (`owned.ts sessionMark`), carried by every process it starts. */
  readonly session?: string;
  /** The model this worker runs, when a role named one; absent means the adapter's own tier for the mode. */
  readonly model?: string;
  /** **Fast mode** (the effort dial at `low`, after the user said yes once): the vendor serves this session at its
   *  faster, pricier speed. Set at the spawn — the vendor takes it at launch — and read from the repo's dial when the
   *  pool spawns, so a spare is warmed the way the next task will want it. */
  readonly fast?: boolean;
  /** The dial as it stands at this spawn (§4). It decides the permission mode the vendor CLI is started in, so
   *  the CLI never shows a dial of its own that Briefy would overrule — **the hook stays the enforcer in every
   *  mode**, and the flag only stops the vendor asking a question the hook has already answered. */
  readonly profile: Profile;
  /** The colours the pane is painted in, which a program on a real terminal is told when it asks (`vt-talk.ts`):
   *  a CLI picks its light or dark palette off the ground. Absent is a dark room. */
  readonly ground?: Ground;
  /** The daemon's browser, as the task this worker is on holds it (tasks 2026-09-17 row 2): an adapter that can
   *  host a tool in the daemon's own process offers `browser` through it (`browser-tool.ts`); one that cannot
   *  offers nothing, and its task is filed without a page. Absent on a spawn no pool made. */
  readonly browser?: BrowserAccess;
  /** The developer's code-context servers as they stand at this spawn (`context-servers.ts`); absent is none. */
  readonly context?: readonly ContextServer[];
  /** The folders of the packs this repo declares (`workers/packs.ts`), handed to the CLI the way it takes them:
   *  plugins, or skills in its home (`codex-skills.ts handSkills`). */
  readonly packs?: readonly string[];
  /** Every byte a terminal's program writes, as it writes it: the capture oracle's tape (E159), which records a
   *  vendor CLI as its room sees it. Absent on every spawn but that one. */
  readonly tape?: (bytes: string) => void;
};

export type SessionInfo = { readonly id: string; readonly summary: string; readonly at: number };

/** **A worker's session as a later worker takes it up again** (5a, 2026-10-29): the private home its CLI wrote it in, the
 *  checkout it ran in, and its id. A resume used to start every task on a cold session that read its way back into the
 *  code from a checkpoint: 1.7B of 2.66B tokens in two days went to resumed tasks. */
export type KeptSession = { readonly home: string; readonly cwd: string; readonly session: string };

/** `open`: this worker runs with no sandbox, as the user's own work does by their setting (`sandbox-for.ts`).
 *  `cliDecides`: its CLI may decide its own asks (`Capability.cliDecides`); each request says whether it does. */
export type WorkerRef = { readonly workerId: string; readonly taskId: string | null; readonly mode: Mode; readonly open?: true; readonly cliDecides?: true; /** An open one's: its git asks at a push from Briefy's hooks folder (`tools/push-hooks.ts`), where nothing can install a hook. */ readonly hooksFolder?: true; /** It can give its process back while a card of its waits (`Worker.park`). */ readonly parks?: true };

/** The status an API answers with when it takes no more requests for now, and the window a route it shut is named by. */
const TOO_MANY_REQUESTS = 429;
export const RATE_LIMIT = 'rate limit';
/** **A worker's API said 429** — the status on its own answer, as the SDK or CLI gives it, never the digits in an
 *  error's words: its route is held, and the failure that follows is that refusal (`harness/quota.ts`). The API names
 *  no reset here. */
export const rateLimited = (status: number | null | undefined): readonly WorkerEvent[] =>
  status === TOO_MANY_REQUESTS ? [{ type: 'quota', status: 'rejected', utilization: null, resetsAt: null, window: RATE_LIMIT }] : [];

export type WorkerEvent =
  | { readonly type: 'modelTime'; readonly sampleId: string; readonly source: 'api' | 'response-item'; readonly ms: number; readonly startedAt?: number }
  | { readonly type: 'text'; readonly text: string; /** Complete prose where the display text was filtered. Never painted or stored separately. */ readonly raw?: string }
  /** A vendor retry is availability news, never proof that the model answered or did work. */
  | Extract<StreamEvent, { type: 'retry' }>
  /** A stretch of thought opening, saying what it is about, or ending: said where it opens, where its subject
   *  changes and where it ends, never once a piece. `subject` is '' where the vendor says nothing of it. */
  | { readonly type: 'thinking'; readonly subject: string; readonly ended: boolean; /** The vendor's running estimate of the tokens thought so far in this stretch, where it says one: said as it moves, `subject` unchanged. */ readonly tokens?: number }
  /** The model writing a call, as the chat's own stream says it (`providers/calling.ts`); the call itself is the `tool`
   *  that follows. */
  | Extract<StreamEvent, { type: 'calling' }>
  /** A running call's latest output lines, where its vendor streams them (Codex's `outputDelta`): the pane draws them
   *  under the call until its `result` says the whole. */
  | { readonly type: 'progress'; readonly id: string; readonly lines: readonly string[] }
  /** parent: the tool-use id of the subagent that issued this call, so the tree can nest it.
   *  id: this call's **own** tool-use id, so its result finds it when several ran at once ('' where the path
   *  does not carry one — a hook payload has no id, and neither vendor's own stream but the SDK's). */
  | { readonly type: 'tool'; readonly id: string; readonly name: string; readonly input: unknown; readonly parent: string | null }
  /** What a call gave back, in one line (P1): the pane draws it under the call it belongs to, so a worker's
   *  rendering says what happened and not only what was tried. Only a path that carries tool ids emits it. */
  | { readonly type: 'result'; readonly id: string; readonly tail: string; readonly ok: boolean; /** …and its last lines (T18 row 2): the block the pane draws under a command, the error a failed call opens on. */ readonly lines: readonly string[]; /** The test run its whole output was (design #286 slice 9), read before its lines were cut. */ readonly tests?: TestRun; /** Only its launch (S136): the call runs on in the background, and its end is a second result. */ readonly background?: true; /** An edit's first changed line, in the file before and after, off the CLI's own patch: the pane numbers its hunk. */ readonly start?: { readonly old: number; readonly new: number }; /** A secret by where it came from that its whole output held, named (`filter.ts answerOf`). */ readonly secret?: string; /** The call was refused before it ran, and its lines are why. */ readonly refused?: true }
  /** A picture a call gave back (T18 row 9): the PNG, base64, with its size — drawn under the call in the pane. */
  | { readonly type: 'image'; readonly id: string; readonly png: string; readonly width: number; readonly height: number }
  /** Vendor output Briefy does not model (`plainly.ts`), or what the worker's setup left out (`setup-said.ts`): its kind
   *  and what it carried, shown as a plain row. `known`: Briefy knows it and it says nothing to a reader, so the pane
   *  leaves it out; it is still an event, a sign the worker is alive. */
  | { readonly type: 'unmodeled'; readonly kind: string; readonly text: string; readonly known?: true }
  /** contextTokens: the last request's context, when the path exposes it; null means unknown. */
  /** model: what the vendor says actually served the turn — null when it does not say (E13 compares it). */
  | { readonly type: 'usage'; readonly usage: Usage; readonly contextTokens: number | null; readonly costUsd: number; readonly window: number | null; readonly model: string | null; /** What the session was set to run on, where its vendor names no served model. */ readonly asked?: string; /** Durable producer identity for a completed headless result. */ readonly sourceKey?: string; readonly settlement?: import('../core/worker-usage.js').WorkerUsageSettlement; readonly invocationMetered?: string; readonly nativeMetered?: import('../core/native-usage.js').NativeUsageIdentity }
  /** How full the context is right now, from a request mid-turn: the row moves while the worker works; the
   *  ledger waits for the turn's `usage`, which is what is billed (AUDIT §2: `0% 0 ctx` for a whole run).
   *  `estimateUsd`: the turn so far at list price, where the path prices its requests as they go (a key worker,
   *  `claude-stream.ts`) — what the row says `≈` until the turn's `usage` gives the vendor's own figure. */
  | { readonly type: 'context'; readonly contextTokens: number; readonly model: string | null; readonly estimateUsd?: number }
  | { readonly type: 'quota'; readonly status: 'allowed' | 'allowed_warning' | 'rejected'; readonly utilization: number | null; readonly resetsAt: number | null; readonly window: string; /** Every window the CLI listed beside it, for the usage card alone. */ readonly windows?: import('../core/meter.js').HeardWindow[] }
  | { readonly type: 'output'; readonly output: WorkerOutput; /** `final-message`: a terminal/raw final message, as opposed to SDK or report-tool output, which nothing reads. `prose`: a report written from a worker's words (`report.ts proseReport`), taken on work left to judge, or where the answer is the leg's product (`report.ts answersOnly`). */ readonly source?: 'final-message' | 'prose' }
  | { readonly type: 'error'; readonly message: string; /** Bounded protocol metadata only; never agent text. */ readonly diagnostic?: string; /** What failed, why and what to do now, where the worker knows (`core/fault.ts`). */ readonly fault?: Fault; /** What ended the turn, where its vendor said it as data. */ readonly cause?: Cause };

/** A worker's real terminal (M17 17.2): the grid as it stands, its cursor, and raw keys into it. */
export type WorkerScreen = {
  readonly size: Size;
  /** The screen as what changed since the client's copy (`task.frame`, rooms P1a): worked out where the terminal
   *  lives, on a thread of its own (`vt-thread.ts`), so it is asked for and answered later (rooms task row 3). */
  readonly frame: (since: FrameSince | null) => Promise<Result<FrameWire, string>>;
  /** The whole screen and its scrollback (`task.screen`). */
  readonly view: () => Promise<Result<ScreenView, string>>;
  readonly type: (bytes: Uint8Array) => void;
  /** Whether it takes no keys as it starts again in the sandbox. */
  readonly restarts?: () => boolean;
  /** The program still runs: keys reach it. A finished worker's screen is kept to look at (17.3), not to type into. */
  readonly live: () => boolean;
  /** The floor's live pane changed size (17.3): the terminal follows, the program is told (SIGWINCH). False when
   *  the program cannot be told yet — the grid then stays as it was, and the caller asks again. */
  readonly resize: (size: Size) => boolean;
};

/** Only a caller that settles through git salvage may defer a missing-report problem. */
export type NativeRequestAuthority = { readonly expected: string; readonly current: () => Result<string, string> };
/** Whether a checkpoint asked after the request changed (a tell) is paid for under the request as it stands: on every
 *  route, the native one too, whose worker stays bound to the task's order and not to its tells (`actionRequest`). Where
 *  the order itself changed, the native turn is refused, and the next dispatch closes its claim as unknown. */
export const checkpointFollows = (checkpoint: boolean | undefined): boolean => checkpoint === true;
/** `callRoom`: for a route that bounds each call (`raw.ts`), asked before each call at its most tokens — '' to send it,
 *  else the words it is held in, and it is not sent. Controller-owned: no model text reaches it. */
export type SendOptions = { readonly invocation?: import('./worker-invocation.js').WorkerInvocation; readonly nativeRequest?: NativeRequestAuthority; readonly noReport?: 'defer'; readonly nativeUsage?: import('../core/native-usage.js').NativeUsageSink; readonly callRoom?: (tokens: number) => string };

export type Worker = {
  readonly id: string;
  /** Whether a session runs with no sandbox, as its holder answered: false until it has. */
  readonly open?: () => boolean;
  readonly capability: Capability;
  /** One turn: the brief (or a checkpoint request) in, events out; the last event is `output` or `error`. `signal`
   *  ends the vendor's turn, not only the read of it: the runner's next ask on the session is a checkpoint, and it
   *  must not queue behind a turn still running (tasks 184, 185, 188). */
  send(input: string, signal?: AbortSignal, report?: ReportContext, options?: SendOptions): AsyncIterable<WorkerEvent>;
  /** Stop the current leg early (the runner then asks for a checkpoint); no-op where the vendor has no interrupt.
   *  `soft`: a cut made to hand the worker a message, not a person's stop. A route whose usage is only known once the
   *  vendor reports it may hold a soft cut until the running turn has reported, so the cut loses no usage. */
  interrupt(o?: { readonly soft?: true }): Promise<void>;
  /** **A person's line taken into the turn that is running** (`RouteControls.steer`: `mid-turn`), as Claude Code and Codex
   *  take one typed while they work: the turn goes on and answers it. False where no turn took it, and the runner keeps
   *  it for the next. Once taken, each line ends in one of `line`'s two: a turn began it, or none will. Absent where the
   *  route has no way. */
  readonly steer?: (text: string, line: SteeredLine) => boolean;
  /** **How hard the next turn thinks** (the effort dial, 2026-09-25): set before a leg, on the session that is
   *  already warm, so a spare taken for a small task and one taken for a large one differ without a respawn. Null
   *  asks for the vendor's own default — a model its provider says takes no effort. Absent where the vendor has no
   *  way to be told; the leg then runs on whatever the spawn chose. */
  readonly tune?: (o: { readonly effort: string | null }) => Promise<void>;
  /** The level `tune` makes of a word, null for the CLI's own; absent where the word goes to the CLI as it is. */
  readonly levelOf?: (effort: string) => string | null;
  /** **Another model on the same session** (row 50, a switch): the next call is the new model's, every turn before it
   *  kept. An error is the vendor's refusal — a model its client does not know — and the switch rotates instead. */
  readonly retarget?: (model: string) => Promise<Result<string, string>>;
  /** A recoverable turn error exhausted the harness's retries. The adapter may raise its existing problem card. */
  readonly problem?: (error: string) => void;
  /** An accepted native turn awaiting its vendor, only while both owner and executor are alive. */
  readonly vendorWait?: () => { readonly model: string | null; readonly since: number } | null;
  /** Last startup step observed by this adapter; absence means diagnostics are unavailable. */
  readonly startup?: () => string | null;
  /** The leg waits its turn on a local model another conversation holds, or that model's first word
   *  (`providers/model-turns.ts`): it holds the leg's clocks, as a card does, for a wait is not silence. */
  readonly waitsTurn?: () => boolean;
  /** Native shutdown rejects if remote thread retirement cannot be confirmed. */
  close(): Promise<void>;
  /** The supervised native wrapper already drains this leg and propagates uncertain cleanup. */
  readonly closesLeg?: true;
  /** **Let go, not end** (scale step 3): a daemon's graceful stop leaves the process where it runs — a room held by the
   *  room holder keeps its CLI, its proxy and its forwarders, and the next daemon takes it up on the same session.
   *  Absent where the process ends with the daemon: `close` is the only way down. */
  readonly release?: () => Promise<void>;
  /** **Checkpoint and exit** (P15): a worker waiting on a person gives its process back. Every call it is waiting
   *  on is answered `PARKED_CALL` at once — so the live process can never be handed the person's answer, which
   *  the resume carries instead — the turn is interrupted so the session on disk ends whole, and the process has
   *  **exited** before this resolves, with the id a `resume` spawn takes. An error means nothing was cut and the
   *  worker waits on as it was. Absent where waiting holds no process: the other CLI starts one per turn and none
   *  while its card waits (measured 2026-09-13). */
  readonly park?: () => Promise<Result<string, string>>;
  /** The picture **right now**, for the pane and the attached screen: a `pty` worker's own terminal, or the
   *  terminal a `stream` worker has open because you attached to it (P1). Absent means Briefy draws the worker. */
  readonly screen?: WorkerScreen | undefined;
  /** A room's own (rooms task row 6): a draft put into its program's prompt and never sent — the ask typed as one line
   *  of yours, the evidence under it as one bracketed paste (a paste alone, a CLI reads as data, not as your words:
   *  measured on 2.1.283). False where the program asked for no bracketed paste, so a newline would be a submit. */
  readonly draft?: (d: { readonly ask: string; readonly evidence: string; /** Told once whether it was typed. */ readonly typed?: (was: boolean) => void }) => boolean | Promise<boolean>;
  /** Open the vendor's real terminal on this worker's session (P1), or say why there is none yet; a second
   *  attach answers with the one already open. Present only where the capability says the session can be
   *  resumed — the pane draws Briefy's rendering until this is called, and again after `detach`. */
  readonly attach?: () => Result<WorkerScreen, string>;
  /** Close that terminal again. The worker itself is untouched: it never had one. */
  readonly detach?: () => void;
  /** The dial moved (§4): a worker on a real terminal writes the new word where its own status line reads it,
   *  so a running CLI follows `/mode` on its next redraw with no respawn. Absent where a worker draws nothing. */
  readonly dial?: (profile: Profile) => void;
  /** What a later worker needs to take this session up again (`SpawnOptions.kept`), or null until the vendor names it.
   *  Absent where no other worker can: a task resumed off it starts fresh from its checkpoint. */
  readonly kept?: () => KeptSession | null;
  /** The session this worker was started on again — a park's or a kept one's — absent for a fresh one. */
  readonly resumed?: string;
};

/** The word you open a room with, as the adapter it names (`/room claude`): the CLI's own name, as you type it at your
 *  own shell. The first is what a bare `/room` opens. */
const ROOM_WORDS: Readonly<Record<string, AdapterId>> = { claude: 'claude-code', codex: 'codex', 'cursor-agent': 'cursor' };
export const roomAdapterOf = (word: string): AdapterId | null => ROOM_WORDS[word === '' ? 'claude' : word] ?? asAdapterId(word);

/** What a room hears (rooms P1b, task row 4), told as it happens: its reading (`room-signals.ts`), the session id a
 *  CLI names for itself in its own hook, what the developer asked it, what it said it did at the end of a turn — the
 *  claim `/done` holds against the checks — its CLI saying it is out of quota, in its own words (task row 52,
 *  `room-refusal.ts`), its CLI showing its own login screen (`room-signed-out.ts`), the model you chose inside it
 *  (`room-chosen.ts`), its program ending — and, in its own hook's word, that a turn ended: done, or failed on an API
 *  error (a turn its quota ended is `refused`). */
/** How a turn ended, in its CLI's own hook's word: done (`Stop`), or failed on an API error (`StopFailure`). */
type TurnEnd = 'done' | 'failed';

export type RoomNews =
  | { readonly kind: 'reading'; readonly state: RoomState; readonly line: string }
  | { readonly kind: 'ended'; readonly how: TurnEnd }
  | { readonly kind: 'session'; readonly id: string }
  | { readonly kind: 'asked'; readonly prompt: string }
  | { readonly kind: 'claimed'; readonly text: string }
  | { readonly kind: 'refused'; readonly words: string }
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'model'; readonly model: string; readonly effort?: string }
  /** What its CLI says it has left — its context and its plan's windows (task row 115, `room-meter.ts`). */
  | { readonly kind: 'meter'; readonly meter: Meter }
  /** `fate`: no program answered its start, and what became of text that was given with it. `waits`: it waits for what signs it
   *  in, so it is not started again by itself. */
  | { readonly kind: 'exit'; readonly code: number | null; readonly said: string; readonly fate?: TextFate; readonly waits?: true }
  /** What its home was made ready without (`RoomDoor.prepare`): kept on its row while its CLI runs. */
  | { readonly kind: 'setup'; readonly said: string; /** What its tab waits for or lacks from here on; absent, nothing. */ readonly tab?: TabNote | undefined }
  /** The room is closed where it runs and opened again on its session: it is idle on a holder of an older protocol
   *  (`keeper-move.ts`), or its holder starts it in the sandbox next, as its hook was not heard (`trust-asked.ts`). */
  | { readonly kind: 'move' };

/** The CLI a room runs, as it was checked when the room opened: where it is, its version, and a note about that
 *  version for the room's first line ('' when there is nothing to say). */
export type RoomCli = { readonly file: string; readonly version: string; readonly note: string; /** Checked startup catalog JSON, carried to the resident holder. */ readonly modelCatalog?: string | undefined; /** Why a session on this version of it is always in the sandbox. */ readonly boxed?: string | undefined };

/** A room's session: the vendor session the room owns and whether it is reopened. `session` is preset for a CLI that
 *  takes an id up front and '' for one that names its own, which then says it (`RoomNews` `session`). `told` hears the
 *  room's news, and what it returns for a prompt is waited on before the prompt's turn may start: the turn ledger
 *  keeps the checkout first (`room-ledger.ts`), and words it resolves to are told to the CLI with the prompt where its hook
 *  carries them (task row 123: where its work lands, as that changed). `token`: the key you made for this CLI's agents (`RoomLogin`), or null —
 *  the room then runs on its CLI's own sign-in, read by the CLI itself (task row 106), or on none. `first`: a prompt the CLI starts on, on its own command line — a turn tried again in another CLI
 *  (`/again`), or the words `/tell` gave a session taken up again (`RoomDoor` `toldOnResume`); never typed into its
 *  terminal. `effort`: the one the `+` form chose, for a session the room begins (`RoomDoor` `takesModel`) — the model
 *  rides `SpawnOptions` `model`, as a worker's does. `memory`: the folder of your own CLI's memory the room's jail
 *  opened (`RoomDoor` `memory`), which the CLI is pointed at. `retune`: the model and effort are a switch's (task row
 *  113), passed on a session taken up again too, over the ones it last ran on. `chat`: a switch's to a CLI that takes one
 *  (`RoomDoor` `chat`, task row 122) — the session `session` names begins on it, written in the CLI's own shape and
 *  taken up with its own resume. */
export type RoomSpawn = { readonly session: string; readonly resume: boolean; /** Started only to hear Briefy's hook from it, and closed: it takes up nothing. */ readonly proof?: true | undefined; readonly cli: RoomCli; readonly told: (news: RoomNews) => Promise<string | undefined> | undefined; /** Keeps the branch cut for it with its task, before its CLI starts: whether that was saved. */ readonly cut?: (branch: string) => boolean; /** Its CLI's own permission dialog, put as a card too (`hooks.ts PermissionAnswer`): your allow or deny, or null — not answered, or taken down — which leaves the dialog to the Mac alone. */ readonly permit?: RoomPermit; /** Asks about a push of a session with no sandbox: null lets it go, else why it did not. */ readonly push?: RoomPush<HeldPush>; /** Why Briefy asks about a call of such a session before its CLI's own permission mode decides it, or null. */ readonly asks?: (call: SessionCall) => Promise<CallSaid>; /** Puts such a call on Briefy's card, where its CLI keeps no record of its prompt: null lets it go. */ readonly card?: (call: SessionCall, signal?: AbortSignal) => Promise<CallSaid>; /** Asked for with no sandbox, in the environment of the terminal it was opened from where that is held. How it runs is `Worker.open`. */ readonly open?: OpenSession; /** Aborted once its task goes on in a program started after it: from then on nothing reaches the session or is done for it. */ readonly leaves?: AbortSignal; readonly token: string | null; readonly first?: string; readonly effort?: string; readonly memory?: string; readonly retune?: true; readonly chat?: RoomChat; /** What it starts with where it runs with no sandbox. */ readonly own?: OwnStart };

/** `here`: only the terminal at this machine answers it, as the session runs there as the user. */
export type RoomPermit = (req: PermissionRequest, signal: AbortSignal, o?: { readonly here?: true; /** Put as a question with these two answers, not as leave for a call: `what`, then `blastRadius` in words. */ readonly answers?: { readonly allow: string; readonly deny: string } }) => Promise<'allow' | 'deny' | null>;
/** `runs`: told, by its holder's answer, whether it runs open or was kept in the sandbox. `unsent`: told where no
 *  program was started for it. `answered`: given, as it is asked for, what ends once either was told or neither can be. `joins`: a program that runs open now is taken up, and a new one is sandboxed. */
type OpenSession = { readonly environment: TerminalEnvironment | undefined; readonly runs?: (open: boolean) => void; readonly unsent?: () => void; readonly answered?: (until: Promise<unknown>) => void; readonly joins?: boolean };
/** A room's chat so far, as a switch carries it to another CLI (task row 122): each ask of yours with the answer it got —
 *  '' where none was kept — oldest first. */
export type RoomChat = readonly { readonly asked: string; readonly said: string }[];

/** A conversation your own CLI kept, as `/drive <cli> resume` lists it (`own-chats.ts`). */
export type OwnChat = { readonly id: string; readonly title: string; readonly at: number; readonly branch: string };
/** One of them found for a room: what the room's first line says of it, and the copy into the room's home, made before its
 *  CLI starts. */
export type TakenChat = { readonly note: string; readonly copy: (home: string, session: string) => Promise<Result<void, string>> };

/** A key or token you make for a CLI's agents (task row 106: an API key, a fine-grained token — never a copy of your own
 *  sign-in): the variable the CLI reads it from, what the card that asks for it says, and its shape. Kept sealed, and a
 *  room holds a placeholder for it (`login-mask.ts`), but for Cursor's, which holds the key itself (`cursor-room.ts`). */
type RoomLogin = { readonly env: string; readonly asks: string; readonly shape: RegExp; /** The page that makes one, linked under the form (task row 107): a link in `asks` was cut at the line's end. */ readonly make?: string; /** What to know before a key is made, on the card and under the form. */ readonly note?: string; /** What a paste that fails `shape` is told, after "not kept — ", where its CLI's own login keeps a look-alike that will not work. */ readonly refused?: string };

/** **Sign in on the fly** (2026-10-05): the sign-in its vendor allows, run as you and outside the jail — Claude Code's own
 *  `claude auth login`, whose login every room reads after; for Codex, Briefy's own Sign in with ChatGPT (task row 106) —
 *  and the words of the login screen the CLI shows when it has none.
 *  `headless`: its arguments where no browser on this machine can take the sign-in's callback (over SSH, from the
 *  phone): a code typed on another device. `unattended`: a login that needs no terminal at all — it prints a link and a
 *  one-time code, then waits for the sign-in to finish elsewhere (RFC 8628's device grant) — which the daemon can run
 *  itself for a client with no terminal to hand over (the phone): `code` reads the code out of what it prints.
 *  `plan`: where the sign-in is Briefy's own OK to run the CLI on a plan of yours rather than the CLI's own login, that plan
 *  as the screen names it (task row 111: Codex said "isn't signed in on this machine" to someone signed in to it). */
export type RoomSignIn = { readonly command: string; readonly args: readonly string[]; readonly headless?: readonly string[]; readonly unattended?: { readonly args: readonly string[]; readonly code: RegExp }; readonly screen: RegExp; readonly plan?: string };

/** **Your own CLI in a room of its own** (rooms P1b): its real terminal in a worktree inside the jail, a session the
 *  room owns, hooks that watch. `ready` checks the CLI before anything is cut — missing, too old, or fine with a
 *  note — and `open` starts it; how its hooks are installed, and what a never-rule is answered with, are the CLI's. */
export type RoomDoor = {
  /** Its terminal can be held outside the daemon; custom and embedded doors stay in their caller. */
  readonly resident?: true;
  /** Made ready before it opens, in the room's `home`, as its jail reads (`reads`): your skills, where they live. Returns
   *  what it left out, and why (`RoomNews` `setup`). */
  readonly prepare?: (room: { readonly home: string; readonly cwd: string; /** The CLI. */ readonly file: string; readonly version?: string; /** What a program run in that home is held by. */ readonly jail: Pick<Jail, 'wrap' | 'backend'>; readonly reads: (path: string) => boolean; /** The variables of the terminal it was opened from, where it starts in them. */ readonly environment?: TerminalEnvironment | undefined; /** As `RoomSpawn.own`. */ readonly own?: OwnStart | undefined; /** The conversation it starts on. */ readonly opening?: Pick<RoomSpawn, 'session' | 'resume' | 'token'> & { readonly first?: string | null } }) => Promise<readonly string[]>; /** Reads what a session in `checkout` starts with where it has no sandbox. Absent: this CLI's sessions always have one. */ readonly own?: (checkout: string, env: NodeJS.ProcessEnv) => Promise<OwnStart>;
  /** Why the settings of a CLI that starts in `env` on `repo` would keep Briefy from asking about its calls, so that its
   *  sessions have the sandbox, or null. */
  readonly boxes?: (at: { readonly repo: string; readonly env: NodeJS.ProcessEnv; /** Asks the user, where the door needs an answer of theirs first. */ readonly ask?: RoomPermit | undefined; /** Whether Briefy has a key for it. */ readonly keyed?: boolean }) => Promise<string | null>; /** The CLI checked. */ readonly ready: () => Promise<Result<RoomCli, string>>;
  /** Where your own copy of the CLI is, and how it is updated: what the update notice reads (`providers/cli-news.ts`). */
  readonly release?: Omit<CliRelease, 'name'>;
  readonly open: (o: SpawnOptions, r: RoomSpawn) => Worker;
  /** How the calls of a session with no sandbox are read. */
  readonly reads?: SessionReads; /** How long its CLI may take to tell its first event through Briefy's hook, where it tells one before the user can give it a prompt. */ readonly firstHookMs?: number; /** Whether a start in `cwd` now takes longer than that, or null. */ readonly slowStart?: (at: { readonly cwd: string; readonly env: NodeJS.ProcessEnv }) => Promise<SlowStart | null>; /** Its CLI may ask the user a question before it runs a hook: whether they trust the folder, or one Briefy cannot read. Where one may be open, it is heard in an empty folder. */ readonly hooksAwaitTrust?: true; /** No line of the user's reaches it before its own start was heard in its checkout; where none is in time, it starts again in the sandbox. `answers`: the letters that its question before that takes. `unheard`: what the user can do where none was heard. */ readonly heardHere?: { readonly answers: string; readonly unheard?: string }; /** Whether its home holds a conversation brought into it, which goes on under its id alone. */ readonly brought?: (home: string) => boolean; /** What the CLI of a session with no sandbox goes by for its folder now. Absent: it is not known to ask as it starts. */ readonly trust?: (at: { readonly home: string; readonly cwd: string; readonly own: OwnStart; readonly env: NodeJS.ProcessEnv}) => TrustSaid; /** What the row of an open session says while the user has Briefy's hook switched off in its CLI, or null. */ readonly hookOff?: (at: { readonly env: NodeJS.ProcessEnv; readonly home: string; /** The calls its hook told of, by id. */ readonly heard: ReadonlySet<string>; /** The CLI's session, as it last named it. */ readonly session: () => string }) => Promise<string | null>; /** After a yes to its question about trust the program goes on, and tells no start of it. */ readonly goesOnTrusted?: true; /** Whether its CLI shows its sign-in first and starts no session before it; looked at again until the user has signed in. */ readonly signedOut?: (at: { readonly env: NodeJS.ProcessEnv; /** Briefy gives it a key. */ readonly keyed: boolean }) => Promise<boolean>;
  /** The key it runs on is swapped for a placeholder and put back by the proxy or forwarder its traffic goes through. */
  readonly masks?: true;
  /** Its sandbox gives no task port: a process that holds a credential runs in it, and no command there may read its memory. */
  readonly noTaskPort?: true;
  readonly login?: RoomLogin; /** Whether the version of the CLI that `ready` last read runs on a key. Absent: each does. */ readonly readsKey?: () => boolean; /** Whether its sessions with no sandbox run on the user's own sign-ins now. */ readonly ownLogin?: () => boolean; /** Its sessions with no sandbox start as the user starts the CLI: a key given to Briefy is not used there. */ readonly asStarted?: true; /** Such a session runs on the user's own sign-ins alone, with Briefy's hook: a key given to Briefy is not used there either. */ readonly ownKeys?: true; /** Whether the user's own CLI has something to run on, for one whose tab runs in the sandbox on Briefy's key where it has not. */ readonly paysOwn?: (env: NodeJS.ProcessEnv) => boolean;
  /** How you sign this CLI in its vendor's own way (`RoomSignIn`). Absent: it runs on a key you gave its agents. */
  readonly signIn?: RoomSignIn;
  /** **Signed in its vendor's own way, right now** (task row 106): Claude Code's own word on its login, Briefy's ChatGPT
   *  plan or your key for Codex — asked, never read out of a CLI's store. Absent: a key you gave its agents, or none. */
  readonly signedIn?: () => Promise<boolean>;
  /** Where words `/tell` gives a room this CLI's reach when it is taken up again: its own session, where absent; a new
   *  session of the CLI's, where the room never learns which session is its own; or nowhere — the CLI takes no first
   *  prompt on a session taken up again. What `/tell` says it did. */
  readonly toldOnResume?: 'new session' | 'dropped';
  /** False: the CLI takes no first words on its command line for a session it begins (Aider, Amp, Crush, Goose, Kimi):
   *  `/again` opens it empty, and a switch's hand-over is put in its prompt for you to send (task row 113). */
  readonly takesFirst?: false;
  /** The oldest version of this CLI proven to draw a chat Briefy wrote into its own session file as its own, and to send
   *  it to its model as history (task row 122, `room-chat.ts`): a switch to it carries the chat itself (`RoomSpawn`
   *  `chat`). Absent, or an older CLI: the hand-over goes in the room's word, unseen (`room-home.ts roomWord`). */
  readonly chat?: string;
  /** A conversation of your own this CLI's room can open on a copy of (`own-chats.ts`). Absent: it takes none. */
  readonly take?: (o: { readonly repo: string; readonly id: string }) => Promise<Result<TakenChat, string>>;
  /** False: the room's word is not the room's own — Amp and Cursor read it from a folder every room of the repo shares
   *  (`room-home.ts writeAboveWorktree`) — so a switch's hand-over is typed as its first words (task row 122). */
  readonly ownWord?: false;
  /** The `+` form's model and effort: flags this CLI takes on a session the room begins — the adapter's models, each
   *  with the efforts its provider said it takes. Absent: the form offers neither, and the CLI starts on its own. */
  readonly takesModel?: true;
  /** Whether the CLI is on your PATH at all, without running it: what a folder with no git greys on the `+` form
   *  (task row 64), where no room's own checks have run. Absent: a door with a worker behind it, known by its login. */
  readonly onPath?: () => boolean;
  /** The memory your own CLI keeps for this checkout's repo, which a room of this CLI reads and never writes (task row
   *  52): the pool opens it in the room's jail and hands it to `open`. Null, or absent: the room keeps a
   *  memory of its own. */
  readonly memory?: (checkout: string, cli: RoomCli) => string | null;
  /** **The room's own hooks, where its CLI reads them** (task row 119): Briefy's files in the room's home `home`, each
   *  read-only to the jail with nothing above it the jail can move (`pool-room.ts heldIn`) — and, where `owns` names a
   *  folder, that folder Briefy's too: what else the CLI would read there is cleared at every start. Absent for a CLI
   *  whose hooks ride its command line (the first CLI's `--settings`) or that has none. */
  readonly held?: (home: string) => readonly HeldHook[];
  /** **What the CLI reads as your say from the checkout itself** (task row 124): its settings, hooks and MCP servers in the
   *  repo's own files, which an agent in the worktree could write — the jail keeps each write-denied and readable, as a
   *  never-rule's path (`JailSpec.guarded`), and the room's word names them (`pool-room.ts guardNote`). Absent for a CLI
   *  that reads none of the repo's, or is told the worktree is untrusted. */
  readonly guarded?: RepoSay;
};

/** **A CLI's say in a checkout** (`RoomDoor.guarded`), by paths from its root: the files, and the folders whose every file
 *  it reads. Bubblewrap binds only a path that is there, so on Linux one that is not is held by an empty read-only folder
 *  where the CLI reads that as nothing there — every folder, and the files too where `folderForFile` says its binary was
 *  run with one (`JailSpec.blanks`); a file it would choke on is set aside before the next start instead
 *  (`set-aside.ts`). */
export type RepoSay = { readonly files: readonly string[]; readonly folders?: readonly string[]; readonly folderForFile?: true };

/** One of the room's hook files Briefy writes, and the folder it alone owns, if any (`RoomDoor.held`). */
export type HeldHook = { readonly file: string; readonly owns?: string };

export type WorkerAdapter = Pick<RoomDoor, 'noTaskPort'> & {
  readonly capability: Capability;
  spawn(o: SpawnOptions): Worker;
  /** **A worker's own hook files, where its CLI reads them** (2026-11-16): held in its jail as a room's are
   *  (`RoomDoor.held`) — the Codex exec worker's call hook, which every call of its is asked through. */
  readonly held?: (home: string) => readonly HeldHook[];
  /** Folders of yours its CLI's commands read in the jail though a hidden folder holds them, and never write (`jail.ts
   *  shared`), found before each spawn (`pool-shared.ts preparedFor`): the scripts your Claude Code hooks run and your
   *  skills where they live (`worker-setup.ts workerShares`), your Codex skills (`codex-skills.ts codexShares`). Absent
   *  for every other adapter. With no `home` named, each finds yours where your CLI does, moved or not. */
  readonly shares?: (home?: string) => Promise<readonly string[]>;
  /** How its CLI's own sandbox may be on in a worker of `repo` with none of Briefy's, as the row says it (`worker-git.ts
   *  pastSandbox`). Absent where its CLI has none there. */
  readonly ownSandbox?: (repo: string) => Promise<string | undefined>; /** Why its CLI's settings keep a command of an open worker from asking: `read` for one start, `why` for every start in `repo`. */ readonly unasked?: { readonly read?: (repo: string) => Promise<string | null>; readonly why: (repo: string) => string | null };
  /** A stamp of the setup of yours its workers' homes are laid out from, for `cwd`: a warm spare whose stamp is not
   *  today's is respawned on its claim (`setup-stamp.ts`). Absent where a home is laid out from none. */
  readonly setup?: (cwd: string, home?: string) => Promise<string>;
  /** Sessions the vendor's own tool left behind for this directory, newest first — what adoption can take over. */
  sessions?(dir: string): Promise<readonly SessionInfo[]>;
  /** Absent where the vendor's CLI cannot host a room yet. */
  readonly room?: RoomDoor;
};

/** The adapters a pool, the quota and assignment read (task row 109): fixed — a test's — or read again at every use, the
 *  daemon's, so a key given while it runs is a worker for the next task and one switched off takes none. */
export type AdapterList = readonly WorkerAdapter[] | (() => readonly WorkerAdapter[]);
export const listOf = (list: AdapterList): readonly WorkerAdapter[] => (typeof list === 'function' ? list() : list);
