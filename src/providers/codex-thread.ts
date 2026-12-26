// A ChatGPT plan login as a front, on the codex CLI's warm process (`codex-app.ts`, task row 81): a thread opened once
// and a turn on it per line, its words streamed as written (`codex-heard.ts`). It was `codex exec [resume]` through
// the SDK, a process a turn that sent its answer only whole — first word 8.7–19.8 s on the owner's front, and the turn
// open 1–2 s past its last word while the CLI exited and its log was read.
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Usage as CodexUsage } from '@openai/codex-sdk';
import { channel } from '../core/channel.js';
import { err, ok, toError, type Result } from '../core/result.js';
import { causeIn, withCause } from '../core/fault.js';
import { isObject, typeSaid } from '../core/schema.js';
import { named } from './command-actions.js';
import { turnBridge } from '../core/runtime.js';
import { LISTS_OURS, OWN_TOOLS_OFF } from './codex-alone.js';
import { factsOf } from './catalog.js';
import { codexBinary } from './cli-bins.js';
import { limited } from './context-size.js';
import { capabilityOf } from './models.js';
import type { Answerer, AppServer, Notice } from './codex-app.js';
import type { Jailing } from './codex-jail.js';
import { chatHost, servedOf, toolsOf, type Hosting } from './codex-hosting.js';
import { ABANDONED, NO_TOKENS, type Breakdown } from './codex-heard.js';
import { relayed, watchAgents } from './codex-agents.js';
import { installedArchive, installedResume, installedTurns, type Held } from './codex-installed.js';
import { codexHarness, HARNESS_SAID, KEPT_ON, type CodexHarness } from './codex-own.js';
import { chatPolicy, underWay, type On, type Way } from './codex-policy.js';
import { toolsAlone } from './codex-servers.js';
import { frontFeaturesOff, onOwner, sealedConfig, untrusted, type Sealed } from './codex-sealed.js';
import { codexDynamicAnswer, codexDynamicSettings } from './codex-dynamic.js';
import { fixedToolsRefusal, lastUserContent, lastUserImages, type ChatRequest, type CliTurnOptions, type Dispatch, type Image, type ManagedTool, type OwnDoor, type Provider, type StreamEvent, type Usage } from './types.js';

/** `tools` and `dispatch`: the front's own, served to the thread over MCP (`mcp-http.ts`) — none for a thread that
 *  only talks. `sealed`: the aside (B7) — no tool of ours, none of the CLI's, no MCP server of the person's. */
export type CodexOptions = CliTurnOptions & {
  readonly model: string | null;
  /** The model the thread answers on, named even where it is spawned without one — the login's own default — so its
   *  reasoning is one the model takes (`zeroReasoning`). */
  readonly answersOn?: string;
  readonly prefix: string;
  readonly cwd: string;
  readonly tools?: readonly ManagedTool[];
  readonly dispatch?: Dispatch;
  readonly sealed?: boolean;
  /** The door its own tools reach Briefy through (task row 99, `codex-own.ts`): given, the thread keeps its own shell,
   *  edits and web search, writes in its folder, and asks of every call. Never on a sealed thread. */
  readonly own?: OwnDoor | undefined;
  /** An own-login connection, with no sharing/key fallback. `mcp` uses briefy mcp with this turn's owner;
   *  omitted, the explicit native profile keeps its dynamic tools and admission checks. */
  readonly native?: { readonly connect: () => Promise<Result<AppServer, string>>; readonly before: () => Promise<Result<void, string>>; readonly mcp?: true; /** Told what this computer's Codex settings change of the thread, as it opens. */ readonly said?: (rows: readonly string[]) => void };
};

/** **The least reasoning the thread's model takes** (task row 63). 'none' is the only zero the API takes for gpt-5.6 —
 *  400 on 'minimal' (measured 2026-08-26) — and gpt-6.1-sol refuses it: "Unsupported value: 'none' is not supported with
 *  the 'gpt-6.1-sol' model. Supported values are: 'low', …" (2026-10-04; gpt-6-astra too, gpt-6-luna takes it). So: the
 *  fastest effort the dated table or the fetched price list names for the model — those lists matched the server on all
 *  four asked — else the first the CLI's own catalog lists (it leaves 'none' out even where it is taken, so its first is
 *  one every listed model takes), else 'none', as before. */
export const zeroReasoning = (model: string | undefined): string => {
  if (model === undefined) return 'none';
  return capabilityOf(model)?.fastestEffort ?? factsOf(model)?.efforts[0] ?? 'none';
};

/** How long one of our tools may take inside the thread: a browser goal waits on a person loading the extension
 *  (three minutes) and a delegate files a task; the CLI's own default is a minute. */
const TOOL_SECONDS = 900;
const STARTUP_SECONDS = 10;
/** After Esc, how long the server has to end the turn before it is given up on; at a turn's end, how long the
 *  sub-agents it left running have to stop and say their last usage (`codex-agents.ts`). */
const DRAIN_MS = 10_000;

/** Codex's usage object in our shape; the worker adapter reads the same fields. */
export const codexUsage = (u: CodexUsage): Usage => ({ input: u.input_tokens, output: u.output_tokens, cacheRead: u.cached_input_tokens, cacheWrite: u.cache_write_input_tokens });

/** Where the front's tools are, said with the thread's instructions. The gpt-5.6 family reaches every tool through code
 *  (`"tool_mode": "code_mode_only"` in the CLI's own catalog, 0.149.1): an MCP tool is `tools.mcp__briefy__<name>`
 *  inside `exec`, and a thread not told so listed `exec`, `wait` and its agents as all it had and answered "Browser
 *  unavailable" (measured 2026-09-24). Each tool's argument follows, one line each, written from the schema it is
 *  served with (`typeSaid`): in code mode the thread is handed their names and nothing more — no argument, no field —
 *  until it reads one inside `exec` (CLI 0.166.0, 2026-11-16, on a stand-in server); 1,453 characters for the 17. */
const toolsSaid = (tools: readonly ManagedTool[], namespace = 'briefy'): string => `Briefy's tools are yours on this thread: ${tools.map((t) => t.name).join(', ')}. They are how you reach Briefy's board, tasks, browser, the user's GitHub and phone${tools.some((t) => t.name === 'shell') ? ', git, and how you run a command on this machine (shell)' : ''}. Where your tools sit inside \`exec\`, call them there as \`await tools.mcp__${namespace}__<name>({...})\`. Never say one is unavailable without calling it. What each one takes:\n${tools.map((t) => `${t.name}(${typeSaid(t.inputSchema)})`).join('\n')}`;

/** What the thread is spawned as: the codex binary `cli-bins.ts` finds — the SDK's own finder reads a package off
 *  the disk, which a compiled Briefy has not got — and a sealed thread's config and its process's, read off that binary. */
type Launch = { readonly bin: string; readonly config: Readonly<Record<string, unknown>>; /** Its process's: a sealed thread's catalog. */ readonly server: Readonly<Record<string, unknown>>; /** What a front holding our tools turns off. */ readonly features: Readonly<Record<string, boolean>> };
/** What a front turns off: every feature the CLI has on — but, in its own harness, its own tools (`KEPT_ON`). */
const offFor = (off: Readonly<Record<string, boolean>>, o: { readonly own: boolean }): Readonly<Record<string, boolean>> => (o.own ? Object.fromEntries(Object.entries(off).filter(([name]) => !KEPT_ON.has(name))) : off);
/** `shared`: the native owner a thread opens on, which its workers share: every thread on it starts from all it names
 *  (`codex-sealed.ts onOwner`). A bridged one's config is its own (`installedSettings`). */
const launchOf = async (opts: CodexOptions, shared?: AppServer): Promise<Result<Launch, string>> => {
  if (opts.native !== undefined) return launched('', installedMcp(opts) ? ok({ config: {}, server: {} }) : await onOwner(shared, { sealed: opts.sealed === true }), { sealed: opts.sealed === true });
  const bin = codexBinary();
  if (!bin.ok) return bin;
  if (opts.sealed !== true) return ok({ bin: bin.value, config: {}, server: {}, features: offFor((await frontFeaturesOff(bin.value)) ?? OWN_TOOLS_OFF, { own: opts.own !== undefined }) });
  return launched(bin.value, await sealedConfig(bin.value), { sealed: true });
};
const launched = (bin: string, made: Result<Sealed, string>, o: { readonly sealed: boolean }): Result<Launch, string> => (made.ok ? ok({ bin, ...made.value, features: {} }) : err(`${made.error}${o.sealed ? ', so no sealed thread is opened — `/role supervisor <model>` picks another' : ', so the chat is not opened on it'}`));

/** A thread on its process: the model it answers on, and its usage so far, which prices each turn on it. */
type Thread = Held & { readonly model: string | null; /** The level it was opened at, as Codex said it: your own, where nothing here names one. */ readonly level: string | null; before: Breakdown | null; readonly settings: Readonly<Record<string, unknown>>; readonly native: boolean; readonly bridge: string; readonly way: Way; /** What Codex said of it as it opened. */ readonly answer: Settings; /** Stops its own harness answering for it (task row 99). */ unasked?: () => void; /** What each sub-agent its turns started came to (`codex-agents.ts`). */ readonly agents: Map<string, Breakdown> };

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A turn's input: the text, and — with pictures (T6) — the pictures as files beside it, since the thread takes a
 *  picture by path and nothing else; `done` takes the files away when the turn is over. */
const inputOf = async (said: string, images: readonly Image[]): Promise<{ readonly items: readonly unknown[]; readonly done: () => Promise<void> }> => {
  const words = { type: 'text', text: said, text_elements: [] };
  if (images.length === 0) return { items: [words], done: () => Promise.resolve() };
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'briefy-look-')));
  try {
  const paths = await Promise.all(images.map(async (i, n) => {
    const path = join(dir, `${String(n)}.${i.mediaType.replace('image/', '')}`);
    await writeFile(path, Buffer.from(i.data, 'base64'), { flag: 'wx', mode: 0o600 });
    const canonical = await realpath(path);
    if (!canonical.startsWith(`${dir}/`)) throw new Error('Briefy’s attachment escaped its private temporary folder. Attach the image again.');
    return canonical;
  }));
  return { items: [...paths.map((path) => ({ type: 'localImage', path })), words], done: () => rm(dir, { recursive: true, force: true }) };
  } catch (cause) { await rm(dir, { recursive: true, force: true }); throw cause; }
};

const TURN_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
/** **The chat's level on its turn** (task row 95): a thread opened at the least reasoning its model takes
 *  (`zeroReasoning`) answered every chat line there, whatever the dial said. `turn/start` takes an `effort` "for this
 *  turn and subsequent turns" (codex 0.160 app-server schema); so a request at the path's fastest sends the level the
 *  thread was opened with, or it would stay at the last one chosen. `xhigh` and `max` go as asked: the request carries them only where the
 *  model's catalog facts list them (`effort.ts levelFor`). */
const turnEffort = (req: ChatRequest, t: Thread): { readonly effort?: string } => {
  const level = TURN_LEVELS.find((l) => l === req.effort) ?? t.level;
  return level === null ? {} : { effort: level };
};

/** The turn running on a thread, which a line typed while it answers is steered into (`turn/steer`). */
type Active = { current: { readonly t: Thread; readonly turnId: string } | null };
const steered = async ({ current: on }: Active, input: readonly unknown[], ref?: string): Promise<boolean> =>
  on !== null && (await on.t.server.call('turn/steer', { threadId: on.t.id, input, expectedTurnId: on.turnId, ...(ref === undefined ? {} : { clientUserMessageId: ref }) })).ok;

/** One turn on the thread; Esc interrupts it at once, and a server that does not end it is given up on. Every thread
 *  it starts is counted in its usage and stopped with it, on Esc and at its end (`codex-agents.ts`). */
async function* turnOn(t: Thread, req: ChatRequest, o: { readonly signal?: AbortSignal; readonly active: Active; readonly harness: CodexHarness | null; readonly told: () => readonly string[] }): AsyncGenerator<StreamEvent> {
  const { signal } = o;
  const inbox = channel<Notice>();
  const agents = watchAgents({ server: t.server, model: t.model, booked: t.agents, drainMs: DRAIN_MS, inbox, harness: o.harness });
  const off = t.server.listen(t.id, (n) => {
    o.harness?.observe(n, t.server);
    agents.observe(n);
    inbox.push(n);
  });
  let input: Awaited<ReturnType<typeof inputOf>> = { items: [], done: () => Promise.resolve() };
  let stop = (): void => undefined;
  try {
    yield* o.told().map((said) => ({ type: 'unmodeled', kind: 'setup', text: said }) as const);
    input = await inputOf(lastUserContent(req.messages), lastUserImages(req.messages));
    // No reasoning summary: asked for, none came in 40 chat turns and the first word came ~0.4 s later (2026-10-07).
    const started = await t.server.call('turn/start', { threadId: t.id, input: input.items, summary: 'none', ...(t.native ? { environments: [] } : {}), ...turnEffort(req, t) });
    if (!started.ok) {
      yield { type: 'error', message: `codex-thread: ${started.error}` };
      return;
    }
    const turnId = isObject(started.value['turn']) ? text(started.value['turn']['id']) : '';
    o.active.current = { t, turnId };
    stop = (): void => {
      o.active.current = null;
      void t.server.call('turn/interrupt', { threadId: t.id, turnId });
      void agents.stop();
      setTimeout(() => { inbox.push({ method: ABANDONED, params: {} }); }, DRAIN_MS).unref();
    };
    if (signal?.aborted === true) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    if (yield* relayed(inbox, t, turnId, agents)) void t.server.call('turn/interrupt', { threadId: t.id, turnId });
  } finally {
    o.active.current = null;
    signal?.removeEventListener('abort', stop);
    // A reader that leaves the turn early leaves no sub-agent of it running.
    void agents.stop();
    agents.close();
    off();
    inbox.close();
    await input.done();
  }
}

const installedMcp = (opts: CodexOptions): boolean => opts.native?.mcp === true;
const dynamicNative = (opts: CodexOptions): boolean => opts.native !== undefined && !installedMcp(opts);
/** Tables merge recursively: the person's servers as the thread's harness runs them (`codex-servers.ts`), and a random
 *  name reserved for the thread's bridge. Inspect all layers on start/resume; refuse a collision rather than inherit
 *  launch fields or rename resumed tools.
 *  The bridge's launch — the verb, its owner file, its home — is every bridge's (`core/runtime.ts turnBridge`): left
 *  to inherit a home, this one went to the daemon in `~/.briefy` (2026-11-15, eight of eight bench chat turns failed). */
const installedSettings = async (opts: CodexOptions, req: ChatRequest, bridge: { readonly name: string; readonly file: string }, on: On): Promise<Readonly<Record<string, unknown>>> => {
  const own = opts.own !== undefined, under = await underWay(opts.cwd, on, { asked: own }); if (!under.ok) throw new Error(under.error);
  const servers = mcpServersOf(under.value);
  if (Object.hasOwn(servers, bridge.name)) throw new Error('owned MCP bridge name is already configured');
  const launch = turnBridge(bridge.file, own ? { ownTools: true } : {});
  const h = own ? HARNESSED : BRIDGED;
  return { cwd: opts.cwd, sandbox: h.sandbox, approvalPolicy: h.approvalPolicy, approvalsReviewer: 'user', allowProviderModelFallback: false, ...(own ? {} : { environments: [] }),
    developerInstructions: [req.prefix, toolsSaid(toolsOf(opts), bridge.name), ...h.said].join('\n\n'),
    config: { ...LISTS_OURS, features: offFor(LISTS_OURS.features, { own }), web_search: h.webSearch, project_doc_max_bytes: 0, projects: untrusted(opts.cwd), ...shellOf(on.way), ...under.value,
      mcp_servers: { ...servers, [bridge.name]: { ...launch, cwd: opts.cwd, required: true, tool_timeout_sec: TOOL_SECONDS, startup_timeout_sec: STARTUP_SECONDS, default_tools_approval_mode: 'approve' } },
    } };
};

const shellOf = ({ shell }: Way): Settings => (shell === null ? {} : { shell_environment_policy: shell });
/** What its own harness changes of a thread (task row 99, `codex-own.ts`): it asks of every call and runs what is allowed
 *  as it would in its own terminal, searches the web, and is told so. Else it only looks, or reaches Briefy's tools alone. */
const HARNESSED = { sandbox: 'danger-full-access', approvalPolicy: 'untrusted', webSearch: 'live', said: [HARNESS_SAID] } as const;
const BRIDGED = { sandbox: 'read-only', approvalPolicy: 'untrusted', webSearch: 'disabled', said: [] } as const;
const LOOKING = { sandbox: 'read-only', approvalPolicy: 'never', webSearch: 'disabled', said: [] } as const;
const modelEffort = (opts: CodexOptions): string => zeroReasoning(opts.answersOn ?? opts.model ?? undefined);
/** None for the login's own default where its model is not known here: it keeps its own. */
const namedEffort = (opts: CodexOptions): string | undefined => (opts.model === null && opts.answersOn === undefined ? undefined : modelEffort(opts));

const mcpServersOf = (config: Settings): Settings => (isObject(config['mcp_servers']) ? config['mcp_servers'] : {});
/** A thread in its own harness, whose asks its door answers. */
const harnessed = (opts: CodexOptions): boolean => opts.own !== undefined && opts.sealed !== true;
type Opened = { readonly req: ChatRequest; readonly launch: Launch; readonly server: AppServer };
/** The native owner's thread, on Briefy's tools alone. */
const nativeSettings = async (opts: CodexOptions, tools: readonly ManagedTool[], { req, launch, server }: Opened): Promise<Result<Settings, string>> => {
  const alone = await toolsAlone(server, opts.cwd);
  if (!alone.ok) return alone;
  opts.native?.said?.(alone.value.said);
  return ok(codexDynamicSettings({ cwd: opts.cwd, prefix: req.prefix, tools, effort: namedEffort(opts), config: { ...launch.config, ...alone.value.config } }));
};

/** What the thread is opened with: its instructions are the first request's prefix, as they were its first message, and
 *  what it is `said` of where its commands run. */
const settingsOf = async (opts: CodexOptions, hosting: Hosting | null, { req, launch, server, said, way, heard }: Opened & On & { readonly said: readonly string[] }): Promise<Result<Settings, string>> => {
  if (dynamicNative(opts)) return nativeSettings(opts, hosting?.tools ?? [], { req, launch, server });
  const under = await underWay(opts.cwd, { server, way, heard }, { asked: harnessed(opts) }); if (!under.ok) return under;
  const mcp = await servedOf(hosting);
  // The token comes through the helper, never the config: the config is the CLI's command line (`mcp-http.ts`).
  const config = mcp === null ? launch.config : { features: launch.features, mcp_servers: { briefy: { url: mcp.url, http_headers_helper: mcp.headersHelper, tool_timeout_sec: TOOL_SECONDS, startup_timeout_sec: STARTUP_SECONDS, default_tools_approval_mode: 'approve' } } };
  const h = harnessed(opts) ? HARNESSED : LOOKING;
  return ok({
    cwd: opts.cwd,
    sandbox: h.sandbox,
    approvalPolicy: h.approvalPolicy,
    approvalsReviewer: 'user', ...(way.alone ? { environments: [] } : {}),
    developerInstructions: [req.prefix, ...(hosting === null ? [] : [toolsSaid(hosting.tools)]), ...h.said, ...said].join('\n\n'),
    // The repo's AGENTS.md is the prefix's to carry (`prefix-segments.ts` notes, task row 95), on every path alike:
    // codex read it a second time from `cwd` (measured 2026-10-08: its codeword answered; with 0, "NONE").
    config: { ...(harnessed(opts) ? {} : { model_reasoning_effort: modelEffort(opts) }), web_search: h.webSearch, project_doc_max_bytes: 0, ...shellOf(way), ...under.value, ...config, mcp_servers: { ...mcpServersOf(under.value), ...mcpServersOf(config) } },
  });
};

type Settings = Readonly<Record<string, unknown>>;
const START_ONLY = new Set(['dynamicTools', 'environments', 'allowProviderModelFallback']);
const nativeResumeSettings = (base: Settings): Settings => Object.fromEntries(Object.entries(base).filter(([name]) => !START_ONLY.has(name)));
/** An installed chat's thread, or one archived to be opened on other settings, taken up again; null where it is neither,
 *  or an archived one could not be. */
const unarchived = async (server: AppServer, opts: CodexOptions, o: { readonly base: Settings; readonly gone: Thread }): Promise<Result<Settings, string> | null> => {
  if (!installedMcp(opts) && o.gone.archived !== true) return null;
  const r = await installedResume(server, nativeResumeSettings(o.base), o.gone);
  return r.ok || installedMcp(opts) ? r : null;
};
/** A thread taken up again on a new process where the old one went (`kept`), else a new thread. An aside's is never
 *  taken up: it was never kept on disk, and its one call is over. */
const begun = async (server: AppServer, opts: CodexOptions, o: { readonly base: Settings; readonly gone: Thread | null }): Promise<{ readonly r: Result<Settings, string>; readonly kept: boolean }> => {
  if (o.gone !== null && opts.sealed !== true) {
    const again = await unarchived(server, opts, { base: o.base, gone: o.gone });
    if (again !== null) return { r: again, kept: true };
    const resumed = await server.call('thread/resume', { threadId: o.gone.id, ...nativeResumeSettings(o.base) });
    if (resumed.ok) return { r: resumed, kept: true };
    if (opts.native !== undefined) return { r: resumed, kept: true };
  }
  return { r: await server.call('thread/start', { ...(opts.model === null ? {} : { model: opts.model }), ephemeral: opts.sealed === true, ...o.base }), kept: false };
};

/** The level a thread was opened at. One taken up again keeps what it had: Codex then names the last one asked for. */
const openedAt = (answer: Settings, o: { readonly kept: boolean; readonly was: Thread | null }): string | null => (o.kept ? o.was?.level : null) ?? named(answer['reasoningEffort']);

/** The thread an answer names, with its known usage baseline; installed turns retain it across archive/resume. */
const threadOf = (server: AppServer, answer: Settings, o: { readonly kept: boolean; readonly gone: Thread | null; readonly base: Settings; readonly bridge: string; readonly way: Way; readonly was: Thread | null }): Result<Thread, string> => {
  const id = isObject(answer['thread']) ? text(answer['thread']['id']) : '';
  return id === '' ? err('codex app-server opened no thread') : ok({ server, id, model: named(answer['model']), level: openedAt(answer, o), before: o.kept ? o.gone?.before ?? null : NO_TOKENS, settings: o.base, native: 'dynamicTools' in o.base || 'environments' in o.base, bridge: o.bridge, way: o.way, answer, agents: new Map(o.kept ? o.gone?.agents : undefined) });
};

const answererFor = (opts: CodexOptions, hosting: Hosting | null, harness: CodexHarness | null, server: AppServer): Answerer | null =>
  dynamicNative(opts) && hosting !== null ? codexDynamicAnswer(hosting.tools, hosting.dispatch) : harness === null ? null : (method, params) => harness.answer(method, params, server);

type Given = { readonly base: Settings; readonly bridge: string };
/** What an installed chat's thread opens on for `req`: your servers and settings as they are now, and its bridge under a
 *  random name reserved for it, kept as long as the thread. */
const installedBase = async (opts: CodexOptions, req: ChatRequest, o: { readonly file: string; readonly kept: Thread | null } & On): Promise<Given> => {
  const bridge = o.kept?.bridge ?? `briefy_${randomUUID().replaceAll('-', '')}`;
  return { bridge, base: await installedSettings(opts, req, { name: bridge, file: o.file }, o) };
};
/** `jailing`: the sandbox the process starts in, where the thread runs in one (`codex-jail.ts`). */
type Opening = { readonly req: ChatRequest; readonly gone: Thread | null; readonly harness: CodexHarness | null; readonly connection?: AppServer; /** What an installed chat's thread opens on (`installedBase`). */ readonly given: Given | null; readonly jailing: Jailing } & Omit<On, 'server'>;
const baseFor = async (opts: CodexOptions, hosting: Hosting | null, launch: Launch, o: Opening & { readonly connection: AppServer; readonly said: readonly string[] }): Promise<Result<Settings, string>> =>
  o.given !== null ? ok(o.given.base) : o.gone?.way === o.way ? ok(o.gone.settings) : settingsOf(opts, hosting, { ...o, launch, server: o.connection, said: o.way.alone ? [] : o.said });
/** The thread, on this binary's warm process (in its sandbox, where it has one) — a sealed one on its own (`codex-sealed.ts`): its asks answered by its own harness, where it runs in one. */
const openThread = async (opts: CodexOptions, hosting: Hosting | null, o: Opening): Promise<Result<Thread, string>> => {
  const launch = await launchOf(opts, o.connection); if (!launch.ok) return launch;
  const started = await o.jailing.start(launch.value, o.connection); if (!started.ok) return started; const { server, said } = started.value;
  const settings = await baseFor(opts, hosting, launch.value, { ...o, connection: server, said }); if (!settings.ok) return settings;
  const base = settings.value, { r, kept } = await begun(server, opts, { base: limited(base), gone: o.gone });
  const thread = r.ok ? threadOf(server, r.value, { kept, base, bridge: o.given?.bridge ?? '', way: o.way, gone: installedMcp(opts) ? o.gone : null, was: o.gone }) : r;
  const answerer = answererFor(opts, hosting, o.harness, server);
  if (thread.ok && answerer !== null) thread.value.unasked = server.asks(thread.value.id, answerer);
  return thread;
};

type Wanted = { readonly given: Given | null; readonly way: Way };
/** The open thread, where it still serves: on the live process, and — an installed chat's — opened on what it would be
 *  opened on now. */
const currentThread = (kept: Thread | null, connection: AppServer | null, { given, way }: Wanted): Thread | null =>
  kept?.server.alive() === true && kept.way === way && kept.archived !== true && (connection === null || kept.server === connection) && (given === null || isDeepStrictEqual(given.base, kept.settings)) ? kept : null;
/** Unloads a thread that is to be opened again on other settings: loaded, it keeps the ones it has. */
const unloadedFor = async (kept: Thread | null, { given, way }: Wanted): Promise<Result<unknown, string>> =>
  kept === null || (given === null && kept.way === way) || kept.archived === true || !kept.server.alive() ? ok(undefined) : installedArchive(kept.server, kept);

/** The door the thread's own harness reaches Briefy through, where it runs in one: never sealed, nor on a native profile. */
const ownOf = (opts: CodexOptions): OwnDoor | null => (opts.sealed === true || dynamicNative(opts) ? null : opts.own ?? null);

export const codexThreadProvider = (opts: CodexOptions): Provider => {
  const own = ownOf(opts), bare: CodexOptions = { ...opts, own: undefined };
  const host = chatHost(opts, own === null ? opts.tools ?? [] : toolsOf(opts)), { hosting } = host;
  const harness = own === null ? null : codexHarness(own, opts.cwd, host.inside);
  const policy = chatPolicy(own, { cwd: opts.cwd, inside: host.inside });
  const running = (thread: Thread, signal: AbortSignal | undefined) => ({ ...(signal === undefined ? {} : { signal }), active, harness: thread.way.alone ? null : harness, told: () => (own === null ? [] : policy.told(thread.way)) });
  let open: Promise<Result<Thread, string>> | null = null;
  const active: Active = { current: null };
  let last: Thread | null = null;
  const mcp = installedMcp(opts);
  type At = { readonly connection: AppServer | null; readonly ownerFile: string | undefined };
  const openedOn = async (req: ChatRequest, kept: Thread | null, { connection, ownerFile, way }: At & { readonly way: Way }): Promise<Result<Thread, string>> => {
    const on = way.alone ? { opts: bare, hosting: host.bare(), harness: null } : { opts, hosting, harness };
    const given = ownerFile === undefined || connection === null ? null : await installedBase(on.opts, req, { file: ownerFile, kept, server: connection, way, heard: policy.heard });
    const current = currentThread(kept, connection, { given, way });
    if (current !== null) return ok(current);
    const unloaded = await unloadedFor(kept, { given, way });
    if (!unloaded.ok) return unloaded;
    kept?.unasked?.();
    return openThread(on.opts, on.hosting, { req, gone: kept, harness: on.harness, given, ...(connection === null ? {} : { connection }), jailing: host.jailing(), way, heard: policy.heard });
  };
  const opened = async (req: ChatRequest, kept: Thread | null, at: At): Promise<Result<Thread, string>> => {
    const thread = await openedOn(req, kept, { ...at, way: await policy.way() });
    if (!thread.ok || policy.known() || !(await policy.changed(thread.value.server, thread.value.answer))) return thread;
    // Opened again before its first turn, on what this computer's settings leave it.
    const left = await installedArchive(thread.value.server, thread.value);
    if (!left.ok) return left;
    await host.widened();
    return opened(req, thread.value, at);
  };
  const threadFor = async (req: ChatRequest, ownerFile?: string): Promise<Result<Thread, string>> => {
    const previous = open;
    const next = (async (): Promise<Result<Thread, string>> => {
      try {
        const was = previous === null ? null : await previous;
        const kept = was?.ok === true ? was.value : last;
        const connection = opts.native === undefined ? ok(null) : await opts.native.connect();
        if (!connection.ok) return connection;
        return await opened(req, kept, { connection: connection.value, ownerFile });
      } catch (cause) {
        if (!installedMcp(opts)) throw cause;
        return err(toError(cause).message);
      }
    })();
    open = next;
    const result = await next;
    if (result.ok) last = result.value;
    else if (open === next) open = null;
    return result;
  };
  const native = opts.native;
  const turns = native === undefined || !mcp ? null : installedTurns<Thread>({
    cwd: opts.cwd, owner: () => opts.toolOwner?.(), connect: native.connect, open: threadFor, held: () => last,
    run: (thread, req, signal) => turnOn(thread, req, running(thread, signal)),
  });
  return {
    id: opts.native === undefined ? 'codex-thread' : 'codex-native-thread',
    // With the front's tools the thread runs them itself, through our server and our dispatcher; without, it talks.
    toolMode: hosting === null && !mcp ? 'none' : 'managed', ...(own === null ? {} : { ownEffort: true }),
    keepsHistory: true,
    // The cached part is inside `input_tokens` on this path (`codexUsage`).
    heldTokens: (u) => u.input + u.cacheWrite + u.output,
    async *stream(req, signal) {
      // **It read neither `tools` nor `toolChoice`** (27.1 row 1.50), the defect `claude-session` had until B7:
      // a turn asking for no tool ran with the CLI's own shell, plugins and MCP servers. None of those can be
      // taken off one turn, so it refuses before a word reaches the thread.
      // Sealed, it holds nothing, so a no-tools turn is what it is for.
      const fixed = fixedToolsRefusal(req, opts.sealed === true ? 'nothing' : 'tools');
      if (fixed !== null) { yield { type: 'error', message: `codex-thread: ${fixed}` }; return; }
      if (turns !== null) { yield* turns.stream(req, signal); return; }
      const admitted = await opts.native?.before();
      if (admitted?.ok === false) { yield { type: 'error', message: admitted.error, ...withCause(causeIn(admitted)) }; return; }
      const thread = await threadFor(req);
      if (!thread.ok) { yield { type: 'error', message: `codex-thread: ${thread.error}` }; return; }
      yield* turnOn(thread.value, req, running(thread.value, signal));
    },
    // A line typed while the thread answers goes into the answer itself (task row 81), as the turn's own input.
    // On Codex's own tools with no ask, one waits for a turn of its own: that turn reads who sent it.
    steer: async (said, ref) => active.current?.t.way.joins !== false && steered(active, [{ type: 'text', text: said, text_elements: [] }], ref),
    show: (images) => steered(active, images.map((i) => ({ type: 'image', url: `data:${i.mediaType};base64,${i.data}` }))),
    // The process and the thread are warm before the first line (task row 81): their boot is paid while nobody waits.
    // The thread opens on the provider's own prefix, which is the front's.
    warm: () => {
      if (turns !== null) { turns.warm(); return; }
      void threadFor({ model: '', prefix: opts.prefix, messages: [], tools: [], maxOutputTokens: 0, effort: 'none' });
    },
    close: async () => {
      if (turns !== null) { await turns.close(); await policy.close(); return; }
      const thread = open === null ? null : await open;
      if (thread?.ok === true) { thread.value.unasked?.(); void thread.value.server.call('thread/unsubscribe', { threadId: thread.value.id }); }
      await host.close();
      await policy.close();
    },
  };
};
