// **A Codex worker with no Briefy sandbox** (`sandbox-for.ts`): one app-server of its own, since `codex exec` never asks. It runs
// on the user's own Codex settings, and on Codex's defaults where they set nothing: its approval policy and its sandbox
// decide each call, and what it asks is the person's to answer (`codex-open-calls.ts`).
import { realpath, rm } from 'node:fs/promises';
import { onAbort } from '../core/abort.js';
import { channel } from '../core/channel.js';
import { causeIn, withCause } from '../core/fault.js';
import type { Profile } from '../core/profile.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { newer } from '../core/update-check.js';
import { cliVersion } from '../providers/cli-bins.js';
import { NO_QUESTION } from '../providers/codex-alone.js';
import { releaseServer, warmServer, type AppServer, type Notice } from '../providers/codex-app.js';
import type { Breakdown } from '../providers/codex-heard.js';
import { givenTo, hookUnrun, imposedOn, keepsIn, projectFolders, valueAt, variablesKept, type Imposed } from '../providers/codex-imposed.js';
import { entriesHidden } from '../providers/codex-servers.js';
import { limitGiven } from '../providers/context-size.js';
import type { Usage } from '../providers/types.js';
import type { SpawnOptions, WorkerAdapter, WorkerEvent } from './adapter.js';
import { serverAsWritten } from './codex-commands.js';
import type { CodexSession, RunsOn } from './codex-exec.js';
import { hooksFileIn } from './codex-hooks.js';
import type { OpenCalls } from './codex-open-calls.js';
import { threadsOf, type Threads } from './codex-open-threads.js';
import { reachesNetwork } from './codex-own.js';
import { codexSandbox } from './codex-switches.js';
import { savedBefore } from './codex-usage.js';
import { sessionEnded } from './jail-prefix.js';
import { nativeAsks } from './native-asks.js';
import { nativeWorkerEvents } from './native-heard.js';
import { drainNative, nativeIdOf } from './native-lease.js';
import { startEnded } from './native-open.js';
import { withWhy } from './native-turn.js';
import { startedOnce } from './open-env.js';
import { workerOutputStrictSchema, type ReportContext } from './report.js';
import { serverStarts } from './server-starts.js';
import { pastSandbox } from './worker-git.js';

type Table = Readonly<Record<string, unknown>>;
type Given = {
  /** What starts the CLI, and the environment and config it starts with. */
  readonly script: string; readonly env: Readonly<Record<string, string>>; readonly config: Table;
  /** Its call hook's trust and the checkout's distrust, given after the subcommand. */
  readonly held: readonly string[];
  /** The CLI that script starts. */
  readonly codex: string;
  /** The worker's home, with the hook its calls go through first. */
  readonly home: string;
  /** The line each of its commands starts with. */
  readonly first: string | undefined;
  readonly calls: OpenCalls;
};
/** `said`: what the worker's first turn says of how it runs. */
export type OpenSession = CodexSession & { readonly said: () => Promise<readonly string[]>; readonly dial: (dial: Profile) => void; readonly close: () => Promise<void> };
/** `asked` and `sandbox`: the approval policy and the sandbox the thread opened on; `narrowed`: a plan's turn is on another. */
type Thread = { readonly id: string; readonly asked: unknown; readonly sandbox: unknown; /** Codex's words without the credentials of its tool servers. */ readonly hidden: (said: string) => string };
type Live = Thread & { readonly server: AppServer; narrowed: boolean; readonly threads: Threads; readonly asks: ReturnType<typeof nativeAsks> };

/** Why no Codex worker opens in a repository, once one that started there has read it: until Briefy restarts. */
const unopened = new Map<string, string>();
export const codexUnasked: NonNullable<WorkerAdapter['unasked']> = { why: (repo) => unopened.get(repo) ?? null };

/** The first Codex whose hook names the folder a command runs in, as measured; the session's own is all an older one names. */
const PLACES_CALLS = '0.166.0';
/** Codex's own default where the user's settings name none: it asks where a command has to leave its sandbox. */
const POLICY = 'on-request', SANDBOX = 'workspace-write';
const MODES: Readonly<Record<string, string>> = { workspaceWrite: SANDBOX, readOnly: 'read-only', dangerFullAccess: 'danger-full-access', externalSandbox: 'external-sandbox' };
/** What a stopped turn ends as. */
const INTERRUPTED: WorkerEvent = { type: 'error', message: 'interrupted' };
const LOOKS_ONLY = { type: 'readOnly', networkAccess: false } as const;

const howItRuns = (sandbox: unknown): string => {
  const at = isObject(sandbox) ? sandbox : {}, type = typeof at['type'] === 'string' ? at['type'] : '';
  const offline = type === 'workspaceWrite' || type === 'readOnly' ? at['networkAccess'] !== true : false;
  return `this worker runs with no sandbox of Briefy’s, on your own Codex settings: Codex’s sandbox mode is ${MODES[type] ?? 'one it did not name'}${offline ? ', with no network until you allow it' : ''}`;
};
const settingsOf = async (server: AppServer, cwd: string): Promise<Result<Imposed, string>> => {
  const read = await imposedOn(server, cwd);
  return read.ok ? read : err(`Codex did not say which settings it runs under: ${read.error}`);
};
/** What in the settings keeps Briefy from asking about this worker's calls, or null. */
const unheldBy = async (read: Imposed, at: { readonly server: AppServer; readonly cwd: string; readonly home: string; readonly hooksFolder: boolean }): Promise<string | null> =>
  variablesKept(read) ?? await hookUnrun(at.server, at.cwd, await realpath(hooksFileIn(at.home))) ?? (at.hooksFolder ? await boxed(read, at.home) : null);
/** Why Codex's own sandbox may keep git from the folder it asks from, by the settings this Codex says it reads in the checkout. */
const boxed = async (read: Imposed, home: string): Promise<string | null> => {
  const way = pastSandbox(ok('folder'), await codexSandbox(projectFolders(read), { home }));
  return way.ok ? null : way.error;
};
/** So that git can ask at a push from inside that sandbox. */
const asksFrom = async (config: Table, asksIn: string | undefined): Promise<Table> => {
  if (asksIn === undefined || !reachesNetwork({ ...config, sandbox_mode: config['sandbox_mode'] ?? SANDBOX })) return {};
  const at = await realpath(asksIn), named = config['default_permissions'];
  if (typeof named === 'string') return { permissions: { [named]: { filesystem: { [at]: 'write' } } } };
  const roots: unknown = valueAt(config, ['sandbox_workspace_write', 'writable_roots']), theirs: readonly unknown[] = Array.isArray(roots) ? roots : [];
  return { sandbox_workspace_write: { writable_roots: [...theirs, at] } };
};
/** A thread taken up again keeps the sandbox of its last turn unless it is given one; a permission profile says its own. */
const sandboxIn = (config: Table): Table => ((config['default_permissions'] ?? null) === null ? { sandbox: config['sandbox_mode'] ?? SANDBOX } : {});
const breakdownOf = (u: Usage): Breakdown => ({ inputTokens: u.input, cachedInputTokens: u.cacheRead, cacheWriteInputTokens: u.cacheWrite, outputTokens: u.output });

export const openSession = (o: SpawnOptions, asYou: NonNullable<SpawnOptions['asYou']>, given: Given): OpenSession => {
  const { script, env, home, calls, codex } = given, owner = {}, started = startedOnce((over) => asYou.start(over, { person: true })), starts = serverStarts();
  let live: Live | null = null, joining: Promise<Result<Live, string>> | null = null, id = o.resume ?? null, on: RunsOn = { model: o.model, effort: null }, dial = o.profile;
  const release = async (): Promise<void> => {
    live?.asks.unasked(); live?.threads.close(); live = null;
    releaseServer(owner);
    await sessionEnded(script);
  };
  /** Why no worker opens in this repository from here on: this start is made again in the sandbox. */
  const notHere = (why: string): Result<never, string> => { unopened.set(o.repo ?? o.cwd, why); return startEnded(why); };
  /** The thread, opened or taken up again on what the user's own settings say. */
  const threadOn = async (server: AppServer, pushes: Readonly<Record<string, string>>, asksIn: string | undefined): Promise<Result<Thread, string>> => {
    const read = await settingsOf(server, o.cwd);
    // What could not be read keeps this start alone from opening.
    if (!read.ok) return startEnded(read.error);
    const why = await unheldBy(read.value, { server, cwd: o.cwd, home, hooksFolder: asYou.hooksFolder === true });
    if (why !== null) return notHere(why);
    const { config } = read.value, asked = config['approval_policy'] ?? POLICY;
    const settings = { cwd: o.cwd, approvalPolicy: asked, ...(on.model === undefined ? {} : { model: on.model }), config: { ...NO_QUESTION, ...limitGiven(), ...await asksFrom(config, asksIn), shell_environment_policy: givenTo(keepsIn(config), pushes) } };
    const opened = id === null ? await server.call('thread/start', settings) : await server.call('thread/resume', { ...settings, ...sandboxIn(config), threadId: id, excludeTurns: true });
    if (!opened.ok) return opened;
    const thread = nativeIdOf(opened.value['thread']);
    return thread === null ? err('Codex opened no thread for this worker. Resume the task to retry.') : ok({ id: thread, asked, sandbox: opened.value['sandbox'], hidden: entriesHidden(read.value) });
  };
  const connect = async (): Promise<Result<Live, string>> => {
    if (live?.server.alive() === true) return ok(live);
    const version = await cliVersion(codex);
    if (!version.ok) return startEnded(`Codex did not say its version: ${version.error}`);
    if (newer(PLACES_CALLS, version.value)) return notHere(`Codex ${version.value} does not tell Briefy which folder a command runs in; ${PLACES_CALLS} and later do`);
    await release();
    await rm(`${script}.exit`, { force: true });
    const pushes = await started.env(env), asksIn = await started.asksIn();
    const up = await warmServer(script, given.config, { owner, person: true, confined: { key: o.workerId, who: o.workerId, jail: o.jail, env: { ...env, ...pushes }, program: script, held: given.held } });
    if (!up.ok) return up;
    const server = serverAsWritten(up.value, given.first), threads = threadsOf(server);
    starts.hear(server);
    // Answered from here: a thread with no answer has every ask refused (`codex-app.ts`).
    const asks = nativeAsks(server, null, { ...o, asYou: { ...asYou, ended: calls.ended }, rules: calls.rules });
    const thread = await tryCatch(() => threadOn(server, pushes, asksIn)), opened = thread.ok ? thread.value : err(thread.error.message);
    if (!opened.ok) { asks.unasked(); threads.close(); await release(); return opened; }
    id = opened.value.id;
    live = { ...opened.value, server, threads, asks, narrowed: false };
    return ok(live);
  };
  /** One start for the turn and for what its first row says. */
  const joined = (): Promise<Result<Live, string>> => (joining ??= connect().finally(() => { joining = null; }));
  /** The dial over the user's settings, for this turn alone: a plan changes nothing, and on `manual` each call asks. */
  const dialled = (at: Live): Table => {
    const plans = dial === 'plan', sandbox = plans ? LOOKS_ONLY : at.narrowed ? at.sandbox : undefined;
    at.narrowed = plans;
    return { approvalPolicy: dial === 'manual' ? 'untrusted' : at.asked, ...(sandbox === undefined ? {} : { sandboxPolicy: sandbox }) };
  };
  /** One turn's notices, from its start to its end. */
  async function* eventsOf(at: Live, turn: { readonly input: string; readonly report: ReportContext | undefined; readonly signal: AbortSignal; readonly before: Breakdown | null; readonly resumed: boolean }): AsyncGenerator<WorkerEvent> {
    const inbox = channel<Notice>(), offs = [at.server.listen(at.id, (n) => { inbox.push(n); }), at.server.watch((n) => { if (n.method === 'account/rateLimits/updated') inbox.push(n); })];
    try {
      const run = await at.server.call('turn/start', { threadId: at.id, input: [{ type: 'text', text: turn.input }], outputSchema: workerOutputStrictSchema, ...(on.model === undefined ? {} : { model: on.model }), ...(on.effort === null ? {} : { effort: on.effort }), ...dialled(at) });
      const turnId = run.ok ? nativeIdOf(run.value['turn']) : null;
      if (turnId === null) { yield { type: 'error', message: run.ok ? 'Codex started no turn. Retry the task.' : run.error }; return; }
      // Ending the turns ends the stream; a Codex that does not end them is stopped, which ends it too.
      offs.push(onAbort(turn.signal, () => { void at.threads.end().then((quiet) => { if (!quiet) releaseServer(owner); }); }));
      for await (const event of nativeWorkerEvents(inbox, { turnId, asked: on.model ?? null, before: turn.before, plan: 'codex', report: turn.report, resumed: turn.resumed }, () => undefined)) yield withWhy(event, at.asks.takeRefusal);
    } finally { for (const off of offs) off(); inbox.close(); }
  }
  /** A turn's events, its end last: said once nothing of the turn runs on and what its sub-agents used is counted. */
  async function* whole(at: Live, events: AsyncIterable<WorkerEvent>, used: Awaited<ReturnType<typeof savedBefore>>): AsyncGenerator<WorkerEvent> {
    const last: WorkerEvent[] = [];
    for await (const event of events) {
      if (event.type === 'output' || event.type === 'error') last.push(event); else yield event;
    }
    if (!at.server.alive() || !await at.threads.end()) await release();
    for await (const each of used.subagents(at.id)) yield* each.events;
    yield* last;
  }
  async function* turned(input: string, report: ReportContext | undefined, signal: AbortSignal): AsyncGenerator<WorkerEvent> {
    calls.ended();
    const resumed = id !== null && live === null, used = await savedBefore({ home, session: id }), opened = await joined();
    if (!opened.ok) { yield { type: 'error', message: opened.error, ...withCause(causeIn(opened)) }; return; }
    if (signal.aborted) { yield INTERRUPTED; return; }
    const at = opened.value, events = eventsOf(at, { input, report, signal, before: used.before === null ? null : breakdownOf(used.before), resumed });
    yield* whole(at, starts.along(events, at), used);
    calls.ended();
  }
  return {
    id: () => id,
    said: async () => { const at = await tryCatch(joined); return at.ok && at.value.ok ? [howItRuns(at.value.value.sandbox)] : []; },
    turn: async function* turn(input, report, signal) {
      const was = { silent: false };
      let over = (): void => undefined;
      const ended = new Promise<void>((resolve) => { over = resolve; });
      // A Codex that is alive but answers nothing hears no interrupt: stopped itself, it ends every request it was sent.
      const off = onAbort(signal, () => { void drainNative(ended).then((quiet) => { if (!quiet) { was.silent = true; releaseServer(owner); } }); });
      try { for await (const event of turned(input, report, signal)) yield was.silent && event.type === 'error' ? INTERRUPTED : event; }
      finally { off(); over(); }
    },
    settled: () => (live?.server.alive() === true ? Promise.resolve() : sessionEnded(script)),
    reopen: (next) => { on = next; },
    dial: (next) => { dial = next; },
    close: async () => { starts.close(); try { await release(); } finally { await started.done(); } },
  };
};
