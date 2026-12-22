// A ChatGPT plan login as a front, on the codex CLI's warm process (`codex-app.ts`, task row 81): a thread opened once
// and a turn on it per line, its words streamed as written (`codex-heard.ts`). It was `codex exec [resume]` through
// the SDK, a process a turn that sent its answer only whole — first word 8.7–19.8 s on the owner's front, and the turn
// open 1–2 s past its last word while the CLI exited and its log was read.
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Usage as CodexUsage } from '@openai/codex-sdk';
import { channel } from '../core/channel.js';
import { inside } from '../core/files.js';
import { makeHome, paths, writeOwnerOnly } from '../core/paths.js';
import { err, ok, toError, type Result } from '../core/result.js';
import { isObject, typeSaid } from '../core/schema.js';
import { turnBridge } from '../core/runtime.js';
import { LISTS_OURS, OWN_TOOLS_OFF } from './codex-alone.js';
import { factsOf } from './catalog.js';
import { codexBinary } from './cli-bins.js';
import { capabilityOf } from './models.js';
import { warmServer, type AppServer, type Notice } from './codex-app.js';
import { ABANDONED, NO_TOKENS, type Breakdown } from './codex-heard.js';
import { relayed, watchAgents } from './codex-agents.js';
import { codexHarness, HARNESS_SAID, KEPT_ON, personServers, type CodexHarness } from './codex-own.js';
import { frontFeaturesOff, onOwner, sealedConfig, untrusted, type Sealed } from './codex-sealed.js';
import { serveTools, type McpHttp } from './mcp-http.js';
import { failedEvent } from './stream.js';
import { codexDynamicAnswer, codexDynamicSettings } from './codex-dynamic.js';
import { fixedToolsRefusal, lastUserContent, lastUserImages, OWN_RUNS, type ChatRequest, type CliTurnOptions, type Dispatch, type Image, type ManagedTool, type OwnDoor, type Provider, type StreamEvent, type Usage } from './types.js';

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
  readonly own?: OwnDoor;
  /** An own-login connection, with no sharing/key fallback. `mcp` uses briefy mcp with this turn's owner;
   *  omitted, the explicit native profile keeps its dynamic tools and admission checks. */
  readonly native?: { readonly connect: () => Promise<Result<AppServer, string>>; readonly before: () => Promise<Result<void, string>>; readonly mcp?: true };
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
const OWNER_CHARS = 32;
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
type Thread = { readonly server: AppServer; readonly id: string; readonly model: string | null; before: Breakdown | null; readonly settings: Readonly<Record<string, unknown>>; readonly native: boolean; readonly bridge: string; /** Installed turns only: a dead process may leave its history unarchived. */ archived?: boolean; /** Stops its own harness answering for it (task row 99). */ unasked?: () => void; /** What each sub-agent its turns started came to (`codex-agents.ts`). */ readonly agents: Map<string, Breakdown> };

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A turn's input: the text, and — with pictures (T6) — the pictures as files beside it, since the thread takes a
 *  picture by path and nothing else; `done` takes the files away when the turn is over. */
const inputOf = async (said: string, images: readonly Image[]): Promise<{ readonly items: readonly unknown[]; readonly done: () => Promise<void> }> => {
  const words = { type: 'text', text: said, text_elements: [] };
  if (images.length === 0) return { items: [words], done: () => Promise.resolve() };
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'briefy-look-')));
  try {
  const paths = await Promise.all(images.map(async (i, n) => {
    const path = join(dir, `${String(n)}.${i.mediaType === 'image/png' ? 'png' : 'jpg'}`);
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
 *  turn and subsequent turns" (codex 0.160 app-server schema); a request at the path's fastest sends none, and the
 *  thread keeps what it was opened with. `xhigh` and `max` go as asked: the request carries them only where the
 *  model's catalog facts list them (`effort.ts levelFor`). */
const turnEffort = (req: ChatRequest): { readonly effort?: (typeof TURN_LEVELS)[number] } => {
  const level = TURN_LEVELS.find((l) => l === req.effort);
  return level === undefined ? {} : { effort: level };
};

/** The turn running on a thread, which a line typed while it answers is steered into (`turn/steer`). */
type Active = { current: { readonly t: Thread; readonly turnId: string } | null };
const steered = async ({ current: on }: Active, input: readonly unknown[]): Promise<boolean> =>
  on !== null && (await on.t.server.call('turn/steer', { threadId: on.t.id, input, expectedTurnId: on.turnId })).ok;

/** One turn on the thread; Esc interrupts it at once, and a server that does not end it is given up on. Every thread
 *  it starts is counted in its usage and stopped with it, on Esc and at its end (`codex-agents.ts`). */
async function* turnOn(t: Thread, req: ChatRequest, o: { readonly signal?: AbortSignal; readonly active: Active; readonly harness: CodexHarness | null }): AsyncGenerator<StreamEvent> {
  const { signal } = o;
  const inbox = channel<Notice>();
  const agents = watchAgents({ server: t.server, booked: t.agents, drainMs: DRAIN_MS, inbox, harness: o.harness });
  const off = t.server.listen(t.id, (n) => {
    o.harness?.observe(n);
    agents.observe(n);
    inbox.push(n);
  });
  let input: Awaited<ReturnType<typeof inputOf>> = { items: [], done: () => Promise.resolve() };
  let stop = (): void => undefined;
  try {
    input = await inputOf(lastUserContent(req.messages), lastUserImages(req.messages));
    // No reasoning summary: asked for, none came in 40 chat turns and the first word came ~0.4 s later (2026-10-07).
    const started = await t.server.call('turn/start', { threadId: t.id, input: input.items, summary: 'none', ...(t.native ? { environments: [] } : {}), ...turnEffort(req) });
    if (!started.ok) {
      yield { type: 'error', message: `codex-thread: ${started.error}` };
      return;
    }
    const turnId = isObject(started.value['turn']) ? text(started.value['turn']['id']) : '';
    o.active.current = { t, turnId };
    stop = (): void => {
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

/** The front's own tools, where this thread hosts them, and the server they are served on. */
type Hosting = { readonly tools: readonly ManagedTool[]; readonly dispatch: Dispatch; served: Promise<McpHttp> | null };
const hostingFor = (opts: CodexOptions, tools: readonly ManagedTool[]): Hosting | null =>
  opts.sealed !== true && opts.dispatch !== undefined && tools.length > 0 ? { tools, dispatch: opts.dispatch, served: null } : null;

/** Briefy's tools a thread is given: none its own harness does itself (`OWN_RUNS`). */
const toolsOf = (opts: CodexOptions): readonly ManagedTool[] => (opts.tools ?? []).filter((t) => opts.own === undefined || opts.sealed === true || !OWN_RUNS.has(t.name));

const installedMcp = (opts: CodexOptions): boolean => opts.native?.mcp === true;
const dynamicNative = (opts: CodexOptions): boolean => opts.native !== undefined && !installedMcp(opts);
/** Tables merge recursively: the person's servers as the thread's harness runs them (`codex-own.ts`), and a random
 *  name reserved for the thread's bridge. Inspect all layers on start/resume; refuse a collision rather than inherit
 *  launch fields or rename resumed tools.
 *  The bridge's launch — the verb, its owner file, its home — is every bridge's (`core/runtime.ts turnBridge`): left
 *  to inherit a home, this one went to the daemon in `~/.briefy` (2026-11-15, eight of eight bench chat turns failed). */
const installedSettings = async (opts: CodexOptions, req: ChatRequest, bridge: { readonly name: string; readonly file: string }, server: AppServer): Promise<Readonly<Record<string, unknown>>> => {
  const own = opts.own !== undefined, servers = await personServers(server, opts.cwd, { asked: own }); if (!servers.ok) throw new Error(servers.error);
  if (Object.hasOwn(servers.value, bridge.name)) throw new Error('owned MCP bridge name is already configured');
  const launch = turnBridge(bridge.file, own ? { ownTools: true } : {});
  const h = own ? HARNESSED : BRIDGED;
  return { cwd: opts.cwd, sandbox: h.sandbox, approvalPolicy: h.approvalPolicy, allowProviderModelFallback: false, ...(own ? {} : { environments: [] }),
    developerInstructions: [req.prefix, toolsSaid(toolsOf(opts), bridge.name), ...h.said].join('\n\n'),
    config: { ...LISTS_OURS, features: offFor(LISTS_OURS.features, { own }), web_search: h.webSearch, project_doc_max_bytes: 0, projects: untrusted(opts.cwd),
      mcp_servers: { ...servers.value, [bridge.name]: { ...launch, cwd: opts.cwd, required: true, tool_timeout_sec: TOOL_SECONDS, startup_timeout_sec: STARTUP_SECONDS, default_tools_approval_mode: 'approve' } },
    } };
};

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
/** What the thread is opened with: its instructions are the first request's prefix, as they were its first message. */
const settingsOf = async (opts: CodexOptions, hosting: Hosting | null, { req, launch, server }: { readonly req: ChatRequest; readonly launch: Launch; readonly server: AppServer }): Promise<Result<Settings, string>> => {
  if (dynamicNative(opts)) return ok(codexDynamicSettings({ cwd: opts.cwd, prefix: req.prefix, tools: hosting?.tools ?? [], effort: namedEffort(opts), config: launch.config }));
  const servers = await personServers(server, opts.cwd, { asked: harnessed(opts) }); if (!servers.ok) return servers;
  const mcp = hosting === null ? null : await (hosting.served ??= serveTools(hosting.tools, hosting.dispatch));
  // The token comes through the helper, never the config: the config is the CLI's command line (`mcp-http.ts`).
  const config = mcp === null ? launch.config : { features: launch.features, mcp_servers: { briefy: { url: mcp.url, http_headers_helper: mcp.headersHelper, tool_timeout_sec: TOOL_SECONDS, startup_timeout_sec: STARTUP_SECONDS, default_tools_approval_mode: 'approve' } } };
  const h = harnessed(opts) ? HARNESSED : LOOKING;
  return ok({
    cwd: opts.cwd,
    sandbox: h.sandbox,
    approvalPolicy: h.approvalPolicy,
    developerInstructions: [req.prefix, ...(hosting === null ? [] : [toolsSaid(hosting.tools)]), ...h.said].join('\n\n'),
    // The repo's AGENTS.md is the prefix's to carry (`prefix-segments.ts` notes, task row 95), on every path alike:
    // codex read it a second time from `cwd` (measured 2026-10-08: its codeword answered; with 0, "NONE").
    config: { model_reasoning_effort: modelEffort(opts), web_search: h.webSearch, project_doc_max_bytes: 0, ...config, mcp_servers: { ...servers.value, ...mcpServersOf(config) } },
  });
};

type Settings = Readonly<Record<string, unknown>>;
const START_ONLY = new Set(['dynamicTools', 'environments', 'allowProviderModelFallback']);
const nativeResumeSettings = (base: Settings): Settings => Object.fromEntries(Object.entries(base).filter(([name]) => !START_ONLY.has(name)));
/** A dead process has already unloaded its bridge; keep the archive state so its history can still resume. */
const installedArchive = async (server: AppServer, thread: Thread): Promise<Result<Settings, string>> => {
  const archived = await server.call('thread/archive', { threadId: thread.id }); thread.archived = archived.ok; return server.alive() ? archived : ok({});
};

/** Restore the archived history; a failed resume must unload its partial MCP setup before another turn retries. */
const installedResume = async (server: AppServer, base: Settings, gone: Thread): Promise<Result<Settings, string>> => {
  const restored = gone.archived === true ? await server.call('thread/unarchive', { threadId: gone.id }) : ok({});
  if (!restored.ok) return restored;
  const resumed = await server.call('thread/resume', { threadId: gone.id, ...nativeResumeSettings(base), excludeTurns: true });
  if (resumed.ok) return resumed;
  const archived = await installedArchive(server, gone);
  return archived.ok ? resumed : err(`${resumed.error}; could not archive the failed resume: ${archived.error}`);
};

/** A thread taken up again on a new process where the old one went (`kept`), else a new thread. An aside's is never
 *  taken up: it was never kept on disk, and its one call is over. */
const begun = async (server: AppServer, opts: CodexOptions, o: { readonly base: Settings; readonly gone: Thread | null }): Promise<{ readonly r: Result<Settings, string>; readonly kept: boolean }> => {
  if (o.gone !== null && opts.sealed !== true) {
    if (installedMcp(opts)) return { r: await installedResume(server, o.base, o.gone), kept: true };
    const resumed = await server.call('thread/resume', { threadId: o.gone.id, ...(opts.native === undefined ? o.base : nativeResumeSettings(o.base)) });
    if (resumed.ok) return { r: resumed, kept: true };
    if (opts.native !== undefined) return { r: resumed, kept: true };
  }
  return { r: await server.call('thread/start', { ...(opts.model === null ? {} : { model: opts.model }), ephemeral: opts.sealed === true, ...o.base }), kept: false };
};

/** The thread an answer names, with its known usage baseline; installed turns retain it across archive/resume. */
const threadOf = (server: AppServer, answer: Settings, o: { readonly kept: boolean; readonly gone: Thread | null; readonly base: Settings; readonly bridge: string }): Result<Thread, string> => {
  const id = isObject(answer['thread']) ? text(answer['thread']['id']) : '';
  const model = text(answer['model']);
  return id === '' ? err('codex app-server opened no thread') : ok({ server, id, model: model === '' ? null : model, before: o.kept ? o.gone?.before ?? null : NO_TOKENS, settings: o.base, native: 'dynamicTools' in o.base || 'environments' in o.base, bridge: o.bridge, agents: new Map(o.kept ? o.gone?.agents : undefined) });
};

const answererFor = (opts: CodexOptions, hosting: Hosting | null, harness: CodexHarness | null) =>
  dynamicNative(opts) && hosting !== null ? codexDynamicAnswer(hosting.tools, hosting.dispatch) : harness?.answer ?? null;

type Opening = { readonly req: ChatRequest; readonly gone: Thread | null; readonly harness: CodexHarness | null; readonly connection?: AppServer; readonly ownerFile: string | undefined };
const baseFor = async (opts: CodexOptions, hosting: Hosting | null, launch: Launch, o: Opening & { readonly connection: AppServer; readonly bridge: string }): Promise<Result<Settings, string>> =>
  o.ownerFile !== undefined ? ok(await installedSettings(opts, o.req, { name: o.bridge, file: o.ownerFile }, o.connection)) : o.gone === null ? settingsOf(opts, hosting, { req: o.req, launch, server: o.connection }) : ok(o.gone.settings);
/** The installed chat's bridge: a random name reserved for it, kept across a resume. */
const bridgeName = (opts: CodexOptions, gone: Thread | null): string => (!installedMcp(opts) ? '' : gone?.bridge ?? `briefy_${randomUUID().replaceAll('-', '')}`);
/** The thread, on this binary's warm process — a sealed one on its own (`codex-sealed.ts`): its asks answered by its own harness, where it runs in one. */
const openThread = async (opts: CodexOptions, hosting: Hosting | null, o: Opening): Promise<Result<Thread, string>> => {
  const launch = await launchOf(opts, o.connection); if (!launch.ok) return launch;
  const server = o.connection === undefined ? await warmServer(launch.value.bin, launch.value.server) : ok(o.connection); if (!server.ok) return server;
  const bridge = bridgeName(opts, o.gone), settings = await baseFor(opts, hosting, launch.value, { ...o, connection: server.value, bridge }); if (!settings.ok) return settings;
  const base = settings.value, { r, kept } = await begun(server.value, opts, { base, gone: o.gone });
  const thread = r.ok ? threadOf(server.value, r.value, { kept, base, bridge, gone: installedMcp(opts) ? o.gone : null }) : r;
  const answerer = answererFor(opts, hosting, o.harness);
  if (thread.ok && answerer !== null) thread.value.unasked = server.value.asks(thread.value.id, answerer);
  return thread;
};

const currentThread = (kept: Thread | null, connection: AppServer | null, o: { readonly refresh: boolean }): Thread | null =>
  !o.refresh && kept?.server.alive() === true && (connection === null || kept.server === connection) ? kept : null;

export const codexThreadProvider = (opts: CodexOptions): Provider => {
  const sealed = opts.sealed === true;
  const harness = !sealed && !dynamicNative(opts) && opts.own !== undefined ? codexHarness(opts.own, opts.cwd) : null;
  const tools = harness === null ? opts.tools ?? [] : toolsOf(opts);
  const hosting = hostingFor(opts, tools);
  let open: Promise<Result<Thread, string>> | null = null;
  const active: Active = { current: null };
  let last: Thread | null = null;
  const mcp = installedMcp(opts);
  let closed = false;
  let running: { readonly stop: AbortController; readonly finished: Promise<undefined> } | null = null;
  const canStart = (owner: string | undefined): owner is string => !closed && running === null && owner !== undefined && owner.trim().length >= OWNER_CHARS;
  const threadFor = async (req: ChatRequest, ownerFile?: string): Promise<Result<Thread, string>> => {
    const previous = open;
    const next = (async (): Promise<Result<Thread, string>> => {
      try {
        const was = previous === null ? null : await previous;
        const kept = was?.ok === true ? was.value : last;
        const connection = opts.native === undefined ? ok(null) : await opts.native.connect();
        if (!connection.ok) return connection;
        const current = currentThread(kept, connection.value, { refresh: ownerFile !== undefined });
        if (current !== null) return ok(current);
        return await openThread(opts, hosting, { req, gone: kept, harness, ownerFile, ...(connection.value === null ? {} : { connection: connection.value }) });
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
  async function* installedTurn(req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
    const owner = opts.toolOwner?.();
    if (!canStart(owner)) { yield { type: 'error', message: 'codex-thread: needs an idle, open provider and this turn’s tool-owner capability' }; return; }
    const done = Promise.withResolvers<undefined>();
    const stop = new AbortController();
    const abort = signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal]);
    running = { stop, finished: done.promise };
    let directory: string | null = null;
    let thread: Thread | null = null;
    try {
      abort.throwIfAborted();
      await makeHome(paths.toolOwners);
      const root = await realpath(paths.toolOwners);
      if (inside(await realpath(opts.cwd), root).ok) throw new Error('Codex tool-owner files must be outside the project');
      directory = await mkdtemp(join(root, 'codex-'));
      const ownerFile = join(directory, 'owner');
      await writeOwnerOnly(ownerFile, owner);
      try {
        abort.throwIfAborted();
        const opened = await threadFor(req, ownerFile);
        if (!opened.ok) { yield { type: 'error', message: `codex-thread: ${opened.error}` }; return; }
        thread = opened.value;
        abort.throwIfAborted();
        yield* turnOn(thread, req, { signal: abort, active, harness });
      } finally {
        // Unsubscribe keeps MCP alive for 30 minutes. Archive unloads only this front's thread.
        const archived = thread === null ? ok(undefined) : await installedArchive(thread.server, thread);
        if (!archived.ok) { closed = true; throw new Error(archived.error); }
      }
    } catch (cause) { yield failedEvent(`codex-thread: ${toError(cause).message}`, cause); } finally {
      try { if (directory !== null) await rm(directory, { recursive: true, force: true }); }
      finally { running = null; done.resolve(undefined); }
    }
  }
  return {
    id: opts.native === undefined ? 'codex-thread' : 'codex-native-thread',
    // With the front's tools the thread runs them itself, through our server and our dispatcher; without, it talks.
    toolMode: hosting === null && !mcp ? 'none' : 'managed',
    keepsHistory: true,
    // The cached part is inside `input_tokens` on this path (`codexUsage`).
    heldTokens: (u) => u.input + u.cacheWrite + u.output,
    async *stream(req, signal) {
      // **It read neither `tools` nor `toolChoice`** (27.1 row 1.50), the defect `claude-session` had until B7:
      // a turn asking for no tool ran with the CLI's own shell, plugins and MCP servers. None of those can be
      // taken off one turn, so it refuses before a word reaches the thread.
      // Sealed, it holds nothing, so a no-tools turn is what it is for.
      const fixed = fixedToolsRefusal(req, sealed ? 'nothing' : 'tools');
      if (fixed !== null) { yield { type: 'error', message: `codex-thread: ${fixed}` }; return; }
      if (mcp) { yield* installedTurn(req, signal); return; }
      if (opts.native !== undefined) {
        const admitted = await opts.native.before();
        if (!admitted.ok) { yield { type: 'error', message: admitted.error }; return; }
      }
      const thread = await threadFor(req);
      if (!thread.ok) { yield { type: 'error', message: `codex-thread: ${thread.error}` }; return; }
      yield* turnOn(thread.value, req, { ...(signal === undefined ? {} : { signal }), active, harness });
    },
    // A line typed while the thread answers goes into the answer itself (task row 81), as the turn's own input.
    steer: (said) => steered(active, [{ type: 'text', text: said, text_elements: [] }]),
    show: (images) => steered(active, images.map((i) => ({ type: 'image', url: `data:${i.mediaType};base64,${i.data}` }))),
    // The process and the thread are warm before the first line (task row 81): their boot is paid while nobody waits.
    // The thread opens on the provider's own prefix, which is the front's.
    warm: () => {
      if (mcp) { if (!closed) void opts.native?.connect(); return; }
      void threadFor({ model: '', prefix: opts.prefix, messages: [], tools: [], maxOutputTokens: 0, effort: 'none' });
    },
    close: async () => {
      if (mcp) { closed = true; running?.stop.abort(); await running?.finished; return; }
      const thread = open === null ? null : await open;
      if (thread?.ok === true) { thread.value.unasked?.(); void thread.value.server.call('thread/unsubscribe', { threadId: thread.value.id }); }
      if (hosting !== null && hosting.served !== null) await (await hosting.served).close();
    },
  };
};
