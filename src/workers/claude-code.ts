// Claude Code as a **headless** worker (P1, reversing M17 D3): the CLI runs with no terminal of its own, its
// messages arrive as a structured stream, and Briefy draws them. That is what leaves one composer on the
// screen — a worker on a real terminal draws the vendor's own `›` box and its own status line into the pane,
// and those are the picture, not decoration on top of it.
//
// The real terminal is still one key away: `^A a` resumes **this same session** on a pseudo-terminal in the
// jail (`attach`), and Esc closes it again. That path is the terminal worker of 17.2 kept whole — its hooks,
// its facts directory, its status line — because a developer typing in it is still inside Briefy's boundary.
import { contextForClaude, OWN_SERVER, workerMcpBridge } from './context-servers.js';
import { effortFlag, flagSettings, NO_SETUP, permissionsOf, pluginDirs, settingsWith, workerArguments, type Setup } from './claude-arguments.js';
import { textOnlyReach } from './claude-reach.js';
import type { PermissionMode, SDKUserMessage, SpawnedProcess, Options as SdkOptions, SpawnOptions as SdkSpawn } from '@anthropic-ai/claude-agent-sdk';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { WORKER } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { channel, type Channel } from '../core/channel.js';
import { err, ok, tryCatch } from '../core/result.js';
import { sleep } from '../core/time.js';
import { isObject } from '../core/schema.js';
import type { Capability, SpawnOptions, Worker, WorkerAdapter, WorkerEvent, WorkerScreen } from './adapter.js';
import { ASK_TOOL, forbidHook, refusalOf, sendOn, steerOn, type Session } from './claude-stream.js';
import { spawnEnv } from './env.js'; import { openFirst, pathCarried } from './terminal-env.js'; import { claudeApart, CLAUDE_NAMES, flagLevel, typedLevel } from './claude-terminal.js';
import { ownSandbox } from './claude-switches.js';
import { hookSettings } from './hooks.js';
import { plansFirst, PLAN_NAMED } from './claude-plan.js';
import { killGroup, quoted } from '../core/shell.js';
import { DIAL_MARK, type Profile } from '../core/profile.js';
import { ptyWorker, ROOM_TERMINAL } from './pty-worker.js';
import { cuttable, exited } from './parking.js';
import { attachable } from './terminal-attach.js';
import { BROWSER_TOOL, BROWSER_TOOL_DESCRIPTION, browserToolShape, runBrowserTool, type BrowserAccess } from './browser-tool.js';
import { answerAsk, factsEnv, watchAsks } from './browser-asks.js';
import { GOAL_SPECS, goalInputOf, runGoalTool } from './goal-tools.js';
import { OUTSIDE_SPEC, runOutside } from './outside.js'; import { workerOutputJsonSchema } from './report.js';
import { claudeCodeWindow, CLAUDE_CODE_MODELS } from './roles.js';
import { discovered, mergeModels, newestOf, type Family } from '../providers/catalog.js';
import { claudeExecutable, onPath } from '../providers/cli-bins.js';
import { mcpConfigFile, mcpFolder } from './own-config.js';
import { ruledAgain } from './final-call.js';
import { REWRITES, type Hooks } from './own-programs.js'; import { callsOf } from './claude-open.js';
import { openRules } from './claude-local.js'; import { carryRepo, carrySetup, projectSetup, setupStamp, workerShares, type ProjectSetup } from './worker-setup.js'; import { saidFirst } from './setup-said.js';
import { nestedNotes } from './nested-notes.js';
import { claudeRoom } from './claude-room.js';
import { cacheLife, CLIENT_APP, HEADLESS_SHELL, INSTRUCTIONS_ONLY, NO_MARKETPLACE, NO_MEMORY, QUIET_CLI, seededHome, SESSIONS, WORKER_TOOLS_OFF } from './claude-home.js';
import { takenUp } from './session-carry.js';
import { claudeOnKey } from './claude-key.js';
import { claudeHome, sharedLogin } from '../providers/login-homes.js';
import { outside, type Jail } from './jail.js';
import { jailedCommands } from './jail-prefix.js';
import { serversStartIn } from './plugin-languages.js';
import { wallHook } from './wall-hook.js';
import { lineWritten } from './jail-written.js';
import { readyInOrder, walledInbox, wallOf, withClosed } from './mention-wall.js';
import { claudeBinaryDriver, claudeWorkerTransport } from '../providers/claude-binary.js';
import { claudeWorkerQuery, lazyClaudeQuery, type ClaudeQuery } from '../providers/claude-protocol.js';
import { loadClaudeSdk, sdkClaudeQuery } from '../providers/claude-sdk.js';
import { claudeControls } from '../providers/claude-controls.js';
import { claudeSessions } from './claude-sessions.js';
import { gitIn } from './worktree.js';
import { checkoutsIn } from './slots.js';

/** Claude Code's worker as one way of paying for it sees it (task row 126): its id, whose quota it spends, and the catalog
 *  its models come from — your plan's sign-in, or your key. */
const capabilityOn = (id: 'claude-code' | 'claude-code-key', quota: 'plan' | 'api', family: Family): Capability => ({
  // `interrupt` is the session's own (`q.interrupt`); the forbid hook sees every call, but permission prompts
  // skip allowed reads and may be answered by the vendor's auto mode. No universal Briefy permission gate.
  // Usage is one event at the result (`claude-stream.ts usageEvent`); a line steers the running turn (`steerOn`), and
  // nothing caps its spend.
  // The CLI itself runs outside the jail (`ownSpawn`, task row 106); only its commands enter it (`jailedCommands`).
  id, controls: { stop: 'turn', steer: 'mid-turn', permissions: 'none', usage: 'after-turn', spendCap: 'advisory', confinement: 'commands', egress: 'commands' },
  window: 200_000,
  toolReliability: 'high',
  structuredOutput: true,
  cacheSemantics: 'hidden',
  rulesFile: 'CLAUDE.md',
  // Loaded as the CLI's own instructions off the worktree, named as an added directory (`INSTRUCTIONS_ONLY`).
  rulesLoaded: true,
  quota,
  bootMs: 5000,
  network: 'self',
  screen: 'stream', attach: true,
  // With no sandbox its own permission mode decides each call, and Briefy asks first at its hard limits (`claude-open.ts`).
  mayOpen: '$SHELL', cliDecides: true,
  hostsTools: true, interruptedUsage: true,
  // Read when asked, not fixed at boot: the login's own catalog lands behind the boot (`catalog.ts`), and a model chosen
  // on the picker must be one this adapter declares, or the role row says it fell back. Each dated slot is the vendor's
  // newest of its line (task row 63), then the rest the login offers.
  get models(): readonly string[] {
    const found = discovered(family);
    return mergeModels(newestOf(CLAUDE_CODE_MODELS, found), found);
  },
  // The binary that runs, which the pool's spares and the tested-version check read (`Leased.bin`): a plan worker's driver
  // runs the CLI on your PATH (`claude-binary.ts installed`), not the one a refresh picked; your key's, the one the SDK is
  // told. `onPath` finds the first `claude` there, the driver the first executable one: a file that is not makes the
  // check read no version, which says so, and holds where nobody is asked.
  bin: () => {
    const exe = claudeExecutable();
    return quota === 'plan' ? onPath('claude') : 'pathToClaudeCodeExecutable' in exe ? exe.pathToClaudeCodeExecutable : null;
  },
});

const CAPABILITY = capabilityOn('claude-code', 'plan', 'claude-session');

/** How a worker of Claude Code is paid for (task row 126): your plan's sign-in, which the CLI reads itself
 *  (`sharedLogin`), with your own CLI's room beside it — or your key, through the daemon's forwarder (`claude-key.ts`). */
type Pay = { readonly capability: Capability; readonly room: boolean; readonly login: (who: string) => { readonly env: Readonly<Record<string, string>>; readonly forget: () => void } | null };
const ON_PLAN: Pay = { capability: CAPABILITY, room: true, login: () => ({ env: sharedLogin(), forget: () => undefined }) };
const ON_KEY: Pay = { capability: capabilityOn('claude-code-key', 'api', 'anthropic-api'), room: false, login: claudeOnKey };

/** The CLI on the developer's path — the same binary they run; the login is the plan's. */
const CLI = 'claude';
const REPORT = 'report.json';
/** Tools of the vendor's that report rather than act: they reach neither the worktree nor the network, so a card
 *  for one is friction, not a decision (verified 2026-09-03, R23 — a review's own `ReportFindings` raised a card
 *  mid-review carrying its whole findings payload as the question). **The invariant, before adding a name:** it
 *  reads nothing outside the worker's own session, writes no file, opens no socket. A rule still binds first. */
const REPORTING_TOOLS: ReadonlySet<string> = new Set(['ReportFindings', 'TodoWrite']);

/** Tools whose whole purpose is to hand the screen to the developer, and what a worker on its terminal is told instead:
 *  nobody is there to answer. The headless session plans first on its own word (`claude-plan.ts`), and its
 *  `AskUserQuestion` is a card (`claude-stream.ts`). */
const ASKS_DEVELOPER: ReadonlyMap<string, string> = new Map([
  ['EnterPlanMode', 'plan mode is Briefy’s dial, not yours, and nobody is at this terminal to approve a plan: do the work now, and put anything you would have asked into your report’s needs_answer'],
  ['ExitPlanMode', 'you are not in a plan session Briefy opened, and nobody is at this terminal to approve one: carry on with the work and report what you did'],
]);

/** The CLI's own permission mode for each of Briefy's dial positions, as the flag's own words. Read off
 *  `--help` on **2.1.263**: `acceptEdits · auto · bypassPermissions · manual · dontAsk · plan` (R23 — a dated
 *  vendor fact, asserted rather than assumed).
 *
 *  **Briefy stays the enforcer in every one of them**: on the attach terminal that is the hook, which sees every call.
 *  The word only stops the CLI showing a dial of its own that Briefy would overrule. The headless session is not
 *  started in these words where it is sandboxed — see `sdkMode`. */
export const PERMISSION_MODE: Readonly<Record<Profile, string>> = { manual: 'manual', 'auto-edits': 'acceptEdits', plan: 'plan', 'full-auto': 'auto' };

/** The mode a **sandboxed** headless session is started in: `default` on every position but plan (with no sandbox, the
 *  dial's own: `claude-open.ts`). The flag's words above are for
 *  the terminal, whose hook sends every call to the gate whatever the mode; headless the gate is `canUseTool`, and
 *  a call the SDK's own mode approves never raises it. Probed live on 2026-09-13 on the real adapter, jailed:
 *
 *  - under `auto` the vendor's classifier answered every call itself — the gate was asked for **0 of 8** shell
 *    commands; with the commands in the brief it allowed all eight, a push and a remote branch delete among them,
 *    and read from a file it refused three and still allowed the push;
 *  - under `acceptEdits` the gate was asked for every command but for **no** write or edit inside the worktree, so a
 *    review task on auto-edits or full-auto could write where Briefy's ruling refuses it;
 *  - under `default` it was asked for all of them.
 *
 *  So Briefy's ruling decides every position, as the hook does on the terminal. `plan` stays the SDK's own, and
 *  `bypassPermissions` is never used: it is a dial Briefy could not overrule. */
export const sdkMode = (profile: Profile): PermissionMode => (profile === 'plan' ? 'plan' : 'default');

/** Where the attach terminal reads the developer's dial: a file in this worker's facts directory, rewritten by
 *  the daemon on every change, so `/mode` reaches an open terminal with no respawn — and nothing is ever
 *  scraped back off its picture (§7.8 D3). */
const DIAL_FILE = 'dial';
export const dialLine = (profile: Profile): string => `${DIAL_MARK[profile]} ${profile} · briefy decides`;
const statusLine = (facts: string): Readonly<Record<string, unknown>> => ({ type: 'command', command: `cat ${quoted(join(facts, DIAL_FILE))} 2>/dev/null` });

/** Where every CLI of this worker starts, headless or on the terminal: the scrubbed env, the private home, the
 *  facts directory, and the repo's instructions without its settings. */
/** **Your own login, read by the CLI alone** (task row 106): its private home holds its settings and sessions, and the
 *  CLI's own switch (`sharedLogin`) points it at the login your own `claude` keeps — nothing of it copied, masked or read
 *  here. `commands`: its every command in the jail (`jail-prefix.ts`), the CLI itself outside it. `login`: on your key, the
 *  placeholder and the forwarder instead, and no sign-in of yours in reach (task row 126). */
const cliEnv = (o: SpawnOptions, w: { readonly home: string; readonly facts: string; readonly commands: Readonly<Record<string, string>> }, login: Readonly<Record<string, string>> = sharedLogin(), started = spawnEnv(o, CLAUDE_NAMES)): Record<string, string> => ({ ...started, ...pathCarried(o, started), ...INSTRUCTIONS_ONLY, ...QUIET_CLI, ...NO_MARKETPLACE, CLAUDE_CONFIG_DIR: w.home, ...login, ...factsEnv(w.facts), ...w.commands });

/** The one process the SDK starts: the CLI itself outside the jail, so it reads its own login (task row 106), every
 *  command it runs inside it through its prefix (`cliEnv`). `started` hands the process back, so a park can wait for it
 *  to be gone (P15). It leads a session of its own, as a terminal's program does (`pty.ts`): the daemon's own signals
 *  never reach it, and what it starts carries its leg's mark and ends with the leg (`pool-room.ts closeLeg`). */
const ownSpawn =
  (o: SpawnOptions, started: (child: ChildProcess) => void, cleaned: (ending: Promise<void>) => void) =>
  (s: SdkSpawn): SpawnedProcess => {
    const { file, args } = outside(o.jail).wrapWorker(s.command, s.args);
    const child = spawn(file, [...args], { cwd: s.cwd ?? o.cwd, env: s.env, stdio: ['pipe', 'pipe', 'pipe'], signal: s.signal, detached: true });
    child.once('exit', () => { cleaned(killGroup(child, 'SIGKILL')); });
    // Stderr is not part of the SDK's contract; drained so a chatty CLI never blocks on a full pipe.
    child.stderr.resume();
    started(child);
    return child;
  };

const NOT_NAMED = 'the vendor has not named this session yet, so there is nothing on disk to resume';
/** A turn in flight, so a park interrupts only what is running and waits for it to end before the process goes. */
const turns = (): { readonly track: (turn: AsyncGenerator<WorkerEvent>) => AsyncGenerator<WorkerEvent>; readonly over: () => Promise<void> | null } => {
  let running: Promise<void> | null = null;
  return {
    track: async function* track(turn) {
      let done = (): void => undefined;
      running = new Promise((resolve) => { done = resolve; });
      try {
        yield* turn;
      } finally {
        running = null;
        done();
      }
    },
    over: () => running,
  };
};

/** **A turn its signal stops** (`Worker.send`; tasks 184, 185, 188). `sendOn` races only our read of the stream
 *  against the signal, so the leg's clock left the CLI's turn running, the checkpoint ask queued behind it past its own
 *  clock, and the task failed on the clock's words. Heard only while this turn runs: the clock fires at its full length
 *  whether or not the turn ended first, and must never stop a later one. */
async function* stoppedBy(turn: AsyncGenerator<WorkerEvent>, signal: AbortSignal | undefined, stop: () => Promise<void>): AsyncGenerator<WorkerEvent> {
  const onAbort = (): void => {
    void stop();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    yield* turn;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/** The flags the attach terminal is started with: the same boundary the headless session runs inside, and the
 *  session to resume. Never a fresh conversation — a terminal that opens on a blank session is not this
 *  worker's terminal, it is a second worker loose in its worktree. */
export const attachArgs = (o: SpawnOptions, facts: string, at: { readonly session: string; readonly mcp: string | null; readonly wall?: readonly Readonly<Record<string, unknown>>[]; readonly plugins?: readonly string[]; readonly hooks?: Hooks; readonly rules?: Setup['rules'] }): readonly string[] => [
  // The hooks handed on beside Briefy's, but those that may change a call: here nothing rules on it again (`final-call.ts`).
  '--settings', hookSettings(facts, { ...permissionsOf(at.rules), disableRemoteControl: true, statusLine: statusLine(facts) }, at.wall, Object.fromEntries(Object.entries(at.hooks ?? {}).filter(([event]) => event !== REWRITES))),
  '--permission-mode', PERMISSION_MODE[o.profile],
  // The developer's own settings, as the private home holds them (`worker-setup.ts`) — never the repo's project or
  // local ones (the security pass of 2026-09-25). Briefy's hooks and status line above are flag settings, which
  // outrank the user's: both sets of hooks run, and a refusal from either stands.
  '--setting-sources=user',
  '--add-dir', o.cwd,
  // The servers and plugins the headless session opened with, and no others (`worker-setup.ts projectSetup`).
  '--strict-mcp-config',
  ...(at.mcp === null ? [] : ['--mcp-config', at.mcp]), ...pluginDirs(at.plugins ?? []),
  ...(o.model === undefined ? [] : ['--model', o.model]), ...effortFlag(typedLevel(o)),
  '--resume', at.session,
];

/** The vendor's real terminal on this worker's session, opened only when the developer asks (P1 accept 4). It is
 *  the 17.2 terminal worker in full — its hooks are the enforcer, its status line says Briefy's dial — and only
 *  its screen is used: Briefy never types into it, and its `send` is never called. */
const attachTerminal = (o: SpawnOptions, w: { readonly facts: string; readonly home: string; readonly sessionId: string; readonly commands: Readonly<Record<string, string>>; readonly jail: Jail; readonly setup: Setup }): Worker => {
  // Its file tools held by a wall the CLI itself asks over HTTP, which nothing in the jail can answer (`wall-hook.ts`).
  const wall = wallHook({ rules: w.jail.rules, cwd: o.cwd });
  const terminal = ptyWorker({
    ...o,
    // The CLI outside the jail, as the headless session is (task row 106): its commands are the jail's through `commands`.
    jail: outside(w.jail),
    capability: CAPABILITY,
    file: CLI,
    // The developer at their own CLI (task row 7), on what the headless session of this home opened with: their settings,
    // skills, plugins and servers, and the repo's where they trusted it, less what `worker-setup.ts` keeps out; and the CLI's own prompts are theirs to answer, in this pane — never a card of Briefy's beside it.
    args: attachArgs(o, w.facts, { session: w.sessionId, mcp: w.setup.servers.path, wall: wall.hooks, plugins: [...(o.packs ?? []), ...w.setup.plugins], hooks: w.setup.hooks, rules: withClosed(w.setup.rules, w.jail, { open: o.asYou !== undefined }) }),
    present: true,
    // What the CLI draws for on the attach terminal: its own colours at truecolor, its own key protocol.
    env: { ...cliEnv(o, w), ...ROOM_TERMINAL },
    factsDir: w.facts,
    reportPath: join(w.facts, REPORT),
    reporting: REPORTING_TOOLS,
    asksDeveloper: ASKS_DEVELOPER,
    askTool: ASK_TOOL,
    windowOf: claudeCodeWindow,
    dialFile: join(w.facts, DIAL_FILE),
    dialLine,
  });
  return { ...terminal, close: async () => { wall.close(); await terminal.close(); } };
};

/** **The daemon's browser, as this worker's tool** (tasks 2026-09-17 row 2): one in-process MCP server, so the call
 *  runs here — outside the jail, on the daemon's own Chromium — and the worker's process never touches a browser.
 *  Named `mcp__briefy__browser` on the wire, which is what the gate reads as a browser tool (`harness/modes.ts`). */
/** The worker's MCP servers and plugin: the file of those its CLI starts, and Briefy's browser, answered here, where the pool handed one. */
const workerServers = (o: SpawnOptions, sdk: typeof import('@anthropic-ai/claude-agent-sdk'), setup: Setup): Partial<Pick<SdkOptions, 'mcpServers' | 'allowedTools' | 'plugins' | 'extraArgs'>> => ({
  ...(o.browser === undefined ? {} : { mcpServers: { [OWN_SERVER]: briefyTools(o.browser, sdk) } }), ...(setup.servers.path === null ? {} : { extraArgs: { 'mcp-config': setup.servers.path } }),
  allowedTools: contextForClaude(o.context ?? []).allowedTools, ...(setup.plugins.length === 0 ? {} : { plugins: setup.plugins.map((path) => ({ type: 'local', path, skipMcpDiscovery: true })) }),
});

/** SDK handler metadata is untyped; accept only its real MCP request signal. */
const toolSignal = (extra: unknown): AbortSignal | undefined => isObject(extra) && extra['signal'] instanceof AbortSignal ? extra['signal'] : undefined;

const briefyTools = (browser: BrowserAccess, { createSdkMcpServer, tool }: typeof import('@anthropic-ai/claude-agent-sdk')) =>
  createSdkMcpServer({ name: 'briefy', version: '1',
    tools: [
      tool(BROWSER_TOOL, BROWSER_TOOL_DESCRIPTION, browserToolShape, (input, extra) => runBrowserTool(browser, input, toolSignal(extra))),
      // …and the user's own paired Chrome (T5): a goal, a claim, a page — the same three specs a raw worker holds.
      ...GOAL_SPECS.map((g) => tool(g.name, g.description, g.shape, (input, extra) => runGoalTool(g, browser, goalInputOf(input), toolSignal(extra)))),
      // …and one command outside the sandbox, on the person's yes (`outside.ts`).
      ...(browser.outside === undefined ? [] : [tool(OUTSIDE_SPEC.name, OUTSIDE_SPEC.description, OUTSIDE_SPEC.shape, (input, extra) => runOutside(browser.outside, input.command, toolSignal(extra)))]),
    ],
  });

const NO_PROJECT: ProjectSetup = { plugin: null, servers: {} };

const workerFeatures = (o: SpawnOptions, { binary }: { readonly binary: boolean }): Partial<SdkOptions> => ({
  ...(binary ? { allowedTools: contextForClaude(o.context ?? []).allowedTools } : {}),
  ...(o.model === undefined ? {} : { model: o.model }),
  ...(o.resume === undefined ? {} : { resume: o.resume }),
});

const binaryQuery = (o: SpawnOptions, options: SdkOptions, inbox: Channel<SDKUserMessage>, setup: Setup): ReturnType<typeof claudeWorkerQuery> => {
  const bridge = workerMcpBridge(o);
  return claudeWorkerQuery(inbox, (observer) => {
    const controls = { ...claudeControls(options), ...(bridge.mcp === undefined ? {} : { mcp: bridge.mcp }) };
    const driver = claudeBinaryDriver({ cwd: o.cwd, ...(o.resume === undefined ? {} : { resume: o.resume }), controls, observer }, claudeWorkerTransport(options));
    return { ...driver, ready: driver.open((id) => workerArguments(options, { own: Object.fromEntries(Object.entries(bridge.servers).filter(([, s]) => isObject(s) && s['type'] === 'sdk')), file: setup.servers }, id, [...(o.packs ?? []), ...setup.plugins])), closed: bridge.close };
  });
};

/** On demand: the existing transcript reader, including every linked checkout, without a CLI history request. */
const projectSessions = async (dir: string) => {
  const worktrees = await gitIn(dir, ['worktree', 'list', '--porcelain']);
  if (!worktrees.ok) throw worktrees.error;
  return claudeSessions(claudeHome(process.env), [...new Set([dir, ...checkoutsIn(worktrees.value).map((w) => w.path)])], { workers: join(paths.home, 'vendor') });
};

const claudeCodeOn = (pay: Pay): WorkerAdapter => ({
  // Your hooks run in its jail, so the jail reads their scripts, and your skills, read where they live.
  capability: pay.capability, shares: workerShares, setup: setupStamp,
  // A worker reads no project's settings for it.
  ownSandbox: () => ownSandbox(),
  // Your own CLI in a room of its own (rooms P1b, task row 4): `claude-room.ts` — on your plan's sign-in alone.
  ...(pay.room ? { room: claudeRoom(CAPABILITY) } : {}),
  sessions: async (dir) => pay.capability.quota === 'plan'
    ? projectSessions(dir)
    : (await (await loadClaudeSdk()).listSessions({ dir })).map((s) => ({ id: s.sessionId, summary: s.summary, at: s.lastModified })),
  spawn: (given) => {
    // A session an earlier worker of this task left, resumed here once its transcript is carried in (5a, `takenUp`).
    const { o, carried } = takenUp(given, SESSIONS);
    // Every command this worker's CLI runs, in its jail, and its file tools held to the same lines (task row 106): written
    // once, read by the session and the terminal.
    const { home, facts, jail } = seededHome(o);
    const first = openFirst(o, CLAUDE_NAMES), commands = jailedCommands(jail, o.workerId, { first }, o.terminal);
    // `briefy browser do` from the attach terminal, or a shell the worker runs, lands its ask here (T5).
    const asks = watchAsks(facts, (ask, signal) => answerAsk(o.browser, ask, signal));
    const redial = lineWritten(join(facts, DIAL_FILE));
    let profile = o.profile;
    redial(dialLine(profile));
    // The two channels a person answers through, cuttable by a park (P15), and the process a park waits out.
    const held = cuttable(o);
    const login = pay.login(o.workerId);
    let child: ChildProcess | null = null;
    let cleanupError: Error | null = null, cleanup = Promise.resolve();
    const turn = turns();
    // What reaches this CLI outside the jail names no file the jail keeps as one to attach (`mention-wall.ts`).
    const walled = wallOf(jail.rules, o.cwd, { open: o.asYou !== undefined });
    const inbox = walledInbox(channel<SDKUserMessage>(), walled);
    // A plan login runs the installed CLI, own calls on or off: Anthropic allows no Agent SDK on it unless approved
    // (`providers/index.ts sessionCandidates`). Your key keeps the SDK.
    const binary = pay.capability.quota === 'plan';
    let rewrites = false, setup = NO_SETUP, ownEnv: Readonly<Record<string, string>> = {};
    const forbids = { ...o, jail }, { allowedTools } = contextForClaude(o.context ?? []), flags = flagSettings(o), typed = typedLevel(o), notes = nestedNotes(o.cwd);
    const calls = callsOf({ o, held, walls: { reporting: REPORTING_TOOLS, own: home }, boxed: sdkMode(o.profile), rewrites: () => rewrites, dial: () => profile, query: () => q, cli: pay.capability.id });
    const env = { ...cliEnv(o, { home, facts, commands }, login?.env ?? {}), ...HEADLESS_SHELL, ...NO_MEMORY, ...cacheLife(), ...CLIENT_APP };
    const options: SdkOptions = {
        ...claudeExecutable(),
        cwd: o.cwd,
        tools: { type: 'preset', preset: 'claude_code' },
        // **The CLI's own system prompt**. Left out, the SDK sends a minimal prompt with no working directory and no
        // git status — measured live: "NONE / NO" where the preset says the checkout and its status — so every worker
        // would begin by asking the shell `pwd && ls && git status`. `excludeDynamicSections` moves that per-checkout
        // context into the first message, which leaves the system prompt byte-identical across worktrees: parallel
        // workers read one prompt cache instead of each paying for its own (the docs' own words: worktrees otherwise
        // "miss each other's cache").
        systemPrompt: { type: 'preset', preset: 'claude_code', excludeDynamicSections: true },
        // Not in its tool list (row 9): a worker starts no agents of its own — the hook refuses the call too, for a
        // session that names the tool anyway — nor is it offered the CLI's tools that are no worker's (decision 26).
        disallowedTools: [...WORKER_TOOLS_OFF],
        // …and the browser in it, where the pool handed one (row 2): the task decides at the call whether it holds a page.
        // …and the developer's code-context servers (`/context`), each whole server allowed by name.
        ...workerFeatures(o, { binary }),
        // The dial in the CLI's own words, so the two never disagree.
        //
        // **The hook reaches every call; `canUseTool` does not** — this comment used to claim both, and that
        // half-wrong sentence is what hid a dead safety feature from three sessions (§25.66). `canUseTool` is
        // the vendor's *ask* surface: a call that resolves to allow never raises one, a plain read is never
        // prompt-worthy, and `auto` is documented as answering prompts with the vendor's own classifier. So
        // anything that must see **every** call — the never-rules, and what a task has touched — belongs on the
        // hook or on the announced-call stream, never here.
        // With no sandbox the CLI's own mode does decide, and Briefy asks first at its hard limits (`claude-open.ts`).
        permissionMode: calls.mode, ...(typed === null ? {} : { effort: typed }),
        canUseTool: ruledAgain(plansFirst(() => profile, calls.gate), { refuse: refusalOf(forbids), rewrites: () => rewrites && !calls.decides(), allowed: allowedTools }),
        hooks: { PreToolUse: [{ hooks: [forbidHook(forbids), calls.hook] }], ...notes, PostToolUse: [...PLAN_NAMED, ...notes.PostToolUse ?? []] },
        spawnClaudeCodeProcess: ownSpawn(o, (started) => { child = started; }, (ending) => { cleanup = Promise.all([cleanup, tryCatch(() => ending)]).then(([, killed]) => { if (!killed.ok) cleanupError ??= killed.error; }); }),
        // The role table is the only thing that names a model for a spawn (16.5b): absent means absent, and the
        // row says the table named nothing rather than a tier silently becoming the strongest one.
        outputFormat: { type: 'json_schema', schema: workerOutputJsonSchema },
        // Five minutes of cache: a worker's calls come seconds apart (row 79). The attach terminal keeps the CLI's hour.
        // And no memory of the CLI's own (decision 26): nothing a worker saves reaches a later task.
        env,
        // Your own settings, as a worker takes them, never the repo's, but its rules that narrow for one with no sandbox
        // (`worker-setup.ts`).
        settingSources: ['user'],
        ...(o.textOnly === true ? textOnlyReach(o.model) : {}),
        additionalDirectories: [o.cwd],
        // Fast mode is a launch setting on this path (the vendor's `-p` rule); the account may still refuse it, and
        // the session's init says why (such as `extra_usage_disabled`).
        includePartialMessages: true,
        strictMcpConfig: true,
        // **No `maxBudgetUsd`**. The CLI holds a plan login to it at list price — `--max-budget-usd
        // 0.0001` on a Max login ended `error_max_budget_usd` (2.1.291) — so a ceiling here would stop a session nobody
        // pays for. Money is the ledger's to judge, billed turns only (`claude-stream.ts paid`).
    };
    // The CLI starts only once your setup, and a kept session's transcript, are in its home: copied off the loop, awaited.
    const opened = (): ClaudeQuery => { const on = { ...options, env: { ...env, ...ownEnv }, ...settingsWith(flags, { ...setup, rules: withClosed(setup.rules, jail, { open: o.asYou !== undefined }) }) }; return binary ? binaryQuery(o, on, inbox, setup) : sdkClaudeQuery(inbox, (sdk) => ({ ...on, ...workerServers(o, sdk, setup) })); };
    // What your setup left out heads the first turn; a setup that failed fails that turn through the session instead.
    const yours = Promise.resolve(carried).then(() => carrySetup(home, jail.rules.reads, serversStartIn(jail, o.workerId, first), { open: o.asYou !== undefined })), rules = o.asYou === undefined ? undefined : openRules(o.cwd), told = saidFirst(() => Promise.all([yours, rules]).then(([mine, held]) => [...claudeApart(o, env), ...mine.said, ...held?.said ?? []], () => []));
    // …and the servers its CLI starts itself, yours here, your plugins' and the context ones, in their file. A job answered
    // from its own text starts none, and no hook.
    const q = lazyClaudeQuery(async () => {
      const [mine, project, ofProject] = await Promise.all([yours, o.textOnly === true ? NO_PROJECT : projectSetup(o.cwd).then((found) => carryRepo(home, found)), rules]);
      rewrites = mine.rewrites === true;
      [ownEnv] = await Promise.all([calls.env(env), mcpFolder()]);
      const plugins = [...(project.plugin === null ? [] : [project.plugin]), ...mine.plugins];
      setup = o.textOnly === true ? { ...NO_SETUP, plugins } : { plugins, hooks: mine.hooks, rules: ofProject?.rules, servers: mcpConfigFile({ ...mine.servers, ...project.servers, ...contextForClaude(o.context ?? []).mcpServers }) };
      return opened();
    });
    // The session is persisted into the worker's own home on purpose: `--resume` is what opens a real terminal
    // on it, and a session that was never written cannot be resumed at all (the SDK's own note).
    // A resumed one's running total starts from what its transcript saved, which is not this worker's to bill (S161).
    const session: Session = { q, inbox, ready: readyInOrder(walled), usageSeen: o.usageSeen, costSoFar: 0, sessionId: '', context: null, ended: o.ended, modelTotals: {}, ...(o.resume === undefined ? {} : { resumed: true }) };
    const at = attachable(o, {
      session: () => session.sessionId,
      // The terminal reads your own `claude`'s login, at the moment it needs it — on your key too: a terminal is interactive
      // Claude Code, which a plan's API credit does not cover (`claude-key.ts`).
      open: (spawned, id) => attachTerminal(spawned, { facts, home, sessionId: id, commands: { ...commands, ...ownEnv }, jail, setup }),
    });
    const close = async (): Promise<void> => {
      const detached = at.detach();
      asks.close();
      inbox.close();
      const closing = q.close();
      login?.forget();
      await closing;
      await exited(child, WORKER.parkExitMs); await cleanup; await calls.close(); const terminal = await detached; await setup.servers.remove(); if (!terminal.ok) throw new Error(terminal.error);
      if (cleanupError !== null) throw cleanupError;
    };
    // A stop cancels the lines steered into the send that no turn has begun (`steerOn`): none runs after it, and each
    // one's words go back to the runner. Read at once, before the send it stops can end.
    const interrupt = async (): Promise<void> => { const cancelQueued = (session.steered?.size ?? 0) > 0; await tryCatch(() => q.interrupt({ cancelQueued })); };
    return {
      id: o.workerId,
      capability: pay.capability,
      send: (input, signal, report) => turn.track(stoppedBy(told(calls.turn(sendOn(session, input, signal, report), signal)), signal, interrupt)),
      dial: (to) => { profile = to; redial(dialLine(to)); calls.redial(); }, levelOf: flagLevel,
      interrupt, steer: (text, line) => steerOn(session, walled(text), line),
      // Where this session is on disk, for the worker that takes it up after a stop (5a): its transcript is in this home.
      kept: () => (session.sessionId === '' ? null : { home, cwd: o.cwd, session: session.sessionId }),
      ...(o.resume === undefined ? {} : { resumed: o.resume }),
      // The level the next turn thinks at, on this warm session: a flag setting, which the CLI applies mid-session
      // (streaming input) and which the prompt cache survives on Opus 5.5. Null clears it back to the vendor's own.
      tune: async ({ effort }) => {
        await tryCatch(() => q.applyFlagSettings({ effortLevel: flagLevel(effort) ?? typed }));
      },
      // Row 50: the model of the next call on this live session, measured at 0.9 s with every turn kept. A model the
      // bundled CLI does not know is refused here in its own words, and the switch rotates instead.
      retarget: async (model) => {
        const set = await tryCatch(() => q.setModel(model));
        return set.ok ? ok(model) : err(set.error.message);
      },
      close,
      // Measured on 2.1.270 (2026-09-13): the waiting call answered, the turn interrupted, the client gone in 2 s,
      // and the transcript ending on the call's result and the interrupt — a session `resume` reopened whole.
      park: async () => {
        if (session.sessionId === '') return err(NOT_NAMED);
        held.cut();
        const running = turn.over();
        // The clock starts as the interrupt is sent: a CLI that has stopped answering never says it took it.
        if (running !== null) await Promise.race([Promise.all([interrupt(), running]), sleep(WORKER.parkExitMs)]);
        await close();
        return ok(session.sessionId);
      },
      // A getter, not a field: what the pane shows changes when the terminal opens and closes, and a value
      // copied at spawn would say "no terminal" for the whole life of the worker.
      get screen(): WorkerScreen | undefined {
        return at.screen();
      },
      attach: at.attach,
      detach: () => { void at.detach(); },
    };
  },
});

export const claudeCodeAdapter = claudeCodeOn(ON_PLAN);

/** Claude Code on your key (task row 126): offered where your Claude key is on (`index.ts`). */
export const claudeCodeKeyAdapter = claudeCodeOn(ON_KEY);
