// Codex as a worker through the Codex SDK: a thread per worktree, sandboxed writes, structured report via
// outputSchema. Codex exec has no per-action approvals, so the one card is the sandbox itself, asked at spawn; every
// call is still put to the never-rules before it runs, through the CLI's own hook (`codex-hooks.ts holdCodexCalls`).
import { withCause, withFault, type Known } from '../core/fault.js';
import { codexRetry } from '../providers/retry.js';
import { contextForCodex, type ContextServer } from './context-servers.js';
import { Codex, type ModelReasoningEffort, type Thread, type ThreadEvent, type ThreadItem, type ThreadOptions } from '@openai/codex-sdk';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { CODEX_SHELL_CONFIG, spawnEnv } from './env.js';
import { answerAsk, FACTS_DIR, factsEnv, watchAsks } from './browser-asks.js';
import type { SpawnOptions } from './adapter.js';
import { gitDirsOf } from './worktree.js';
import { codexCommands, type CodexCommands } from './codex-commands.js';
import { hooksFileIn, holdCodexCalls, type HeldCalls } from './codex-hooks.js';
import { carryInstructions, untrustedLine } from './codex-checkout.js';
import { codexSetup, codexShares, handSkills } from './codex-skills.js';
import { saidFirst } from './setup-said.js';
import { heldFile, writeMade } from './room-home.js';
import { attempt, ok, tryCatch, type Result } from '../core/result.js';
import { WORKER } from '../core/budgets.js';
import { answerOf, filterOutput, type Answer } from './filter.js';
import { CODEX_SPEAKER, plainly, typeIn } from './plainly.js';
import { discovered, mergeModels, newestOf } from '../providers/catalog.js';
import { codexBinary, type VersionRange } from '../providers/cli-bins.js';
import { codexUsage } from '../providers/codex-thread.js';
import { denialOf, TESTED_ON, type Capability, type PermissionRequest, type Worker, type WorkerAdapter, type WorkerEvent } from './adapter.js';
import { CODEX_NAMES, codexOnToken } from './openai-plan.js';
import { real } from './jail-paths.js';
import { jailScript, sessionEnded } from './jail-prefix.js';
import { codexHelpers, helperExplained } from './codex-program.js';
import { codexRoom } from './codex-room.js';
import { describeSession } from './describe.js';
import { NO_REPORT_ERROR, parseWorkerOutput, workerOutputStrictSchema, type ReportContext } from './report.js';
import { exitFault } from './codex-exit.js';
import { CODEX_MODELS } from './roles.js';
import { takenUp } from './session-carry.js';
import { readRoomCatalog, roomCatalogFile } from './codex-room-catalog.js';
import { codexTurnUsage } from './codex-usage.js';
import { codexTurn } from './codex-turn.js';

/** The developer's code-context servers (`/context`) in the CLI's own table; none leaves the table out. */
const contextConfig = (servers: readonly ContextServer[]): { readonly mcp_servers?: ReturnType<typeof contextForCodex> } => (servers.length === 0 ? {} : { mcp_servers: contextForCodex(servers) });
/** **A worker fetches no plugin** (task row 83): Codex downloads its plugin catalog and bundles into the home it starts
 *  in when your config turns plugins on — ~62 MB, 621 of 622 files the same in every home — and each worker has a home
 *  of its own, so each paid it again: ~1.0 GB of the 1.2 GB under Briefy's vendor homes on 2026-10-07. Off, as the
 *  front has them (`providers/codex-thread.ts`): in one home on 0.160.0, 0 plugin requests at start, against 7 with
 *  them on (`features.plugins` gates every one, `core-plugins manager.rs`). A room is your CLI as you run it, and keeps
 *  yours. */
const NO_PLUGINS = { features: { plugins: false, apps: false } } as const;
/** A worker searches through the vendor's cached index: a live page open would reach any site past the egress policy. */
export const WORKER_WEB_SEARCH = 'cached' as const;

/** **Where nobody can be asked, an installed codex inside this route's tested range** (2026-11-17). Attended work runs
 *  today's pick, the newer, and its start line warns (#240); unattended work on that pick was held before its first
 *  turn, every task, while the exec SDK's own 0.160.0 lay beside the developer's 0.166.0. The range is never widened
 *  here; with none inside, the pick stands and the hold says so (`route-versions.ts`). */
const unattendedPick = (o?: { readonly unattended?: boolean }): { readonly within?: VersionRange } => (o?.unattended === true && TESTED_ON.codex !== undefined ? { within: TESTED_ON.codex } : {});

const CAPABILITY: Capability = {
  id: 'codex',
  // `interrupt` aborts the turn's own signal; exec has no per-action approval, so the one card is the session's, at
  // spawn (`codexApproval`); usage arrives with the completed turn. Nothing steers it and nothing caps a turn.
  // The binary itself starts inside the jail (`jailedCodexPath`), so every process it starts does, on the proxy.
  controls: { stop: 'turn', steer: 'none', permissions: 'at-spawn', usage: 'after-turn', spendCap: 'advisory', confinement: 'jail', egress: 'proxied' },
  window: 200_000,
  toolReliability: 'medium',
  structuredOutput: true,
  cacheSemantics: 'automatic',
  rulesFile: 'AGENTS.md',
  quota: 'plan',
  bootMs: 9000,
  network: 'self',
  screen: 'stream',
  attach: false,
  models: CODEX_MODELS,
  bin: (o) => {
    const bin = codexBinary(unattendedPick(o));
    return bin.ok ? bin.value : null;
  },
};

/** The family's models: the dated slots, each the vendor's newest of its line (task row 63), the login's own default
 *  when it names one they do not, then what the login's catalog offers beyond both — read when asked, because the
 *  catalog lands behind the boot. */
const capabilityWith = (defaultModel: string | null): Capability => ({
  ...CAPABILITY,
  get models(): readonly string[] {
    const found = discovered('codex-thread');
    return mergeModels([...newestOf(CODEX_MODELS, found), ...(defaultModel === null ? [] : [defaultModel])], found);
  },
});

/** This adapter's final message *is* the structured report, and relaying it as prose put a wall of JSON in the
 *  conversation (§13, complaint 7). What parses as a report is a report; `send` turns it into an output event. */
const isReport = (text: string): boolean => parseWorkerOutput(text) !== null;

/** What a call gave back, in the one line the pane draws under it (P1), and whether it was refused before it ran. */
type Gave = Answer & { readonly refused?: true };

/** A call off its item: its id, the tool's name, what it was given, and what it gave back. */
export type Call = { readonly id: string; readonly name: string; readonly input: unknown; readonly gave: Gave | null };

/** A call and its answer, off the one completed item. **This adapter emitted the call and never the answer**, so
 *  a worker of this family had a pane of calls with nothing under any of them — what was tried, never what
 *  happened (W1). The item carries both, because it is only completed once the call is, so the two go out
 *  together and in that order: a result whose call the pane has not drawn yet is dropped (`live-worker.ts`). */
export const calling = (o: Call): readonly WorkerEvent[] => [
  { type: 'tool', id: o.id, name: o.name, input: o.input, parent: null },
  ...(o.gave === null ? [] : [{ type: 'result' as const, id: o.id, ...o.gave }]),
];

/** The vendor's own exit is the verdict, never the status word alone: a command that exited 1 failed, whatever
 *  else the item says about it. */
const ranOf = (item: Extract<ThreadItem, { type: 'command_execution' }>): Gave => {
  const ok = item.status !== 'failed' && (item.exit_code ?? 0) === 0;
  return answerOf(item.aggregated_output, { ok });
};

/** A patch is said as a count, never as a sample: the call itself already carries the paths (P3). */
const patchOf = (item: Extract<ThreadItem, { type: 'file_change' }>): Gave => ({ tail: `${String(item.changes.length)} file${item.changes.length === 1 ? '' : 's'}`, ok: item.status === 'completed', lines: [] });

/** A server's own words when it refused, and the first line of what it answered when it did not. */
const calledOf = (item: Extract<ThreadItem, { type: 'mcp_tool_call' }>): Gave => {
  const ok = item.error === undefined && item.status !== 'failed';
  return answerOf(item.error?.message ?? item.result?.content, { ok });
};

/** The vendor's final message is the structured report, and the relay keeps it out of the conversation. */
const spoke = (text: string): readonly WorkerEvent[] => (isReport(text) ? [] : [{ type: 'text', text: filterOutput(text, WORKER.relayedTextChars), raw: text }]);

/** The call an item is, where it is one: the app-server's reader (`native-heard.ts`) draws it from its start. */
export const callOf = (item: ThreadItem): Call | null => {
  if (item.type === 'command_execution') return { id: item.id, name: 'command', input: item.command, gave: ranOf(item) };
  if (item.type === 'file_change') return { id: item.id, name: 'file_change', input: item.changes, gave: patchOf(item) };
  if (item.type === 'mcp_tool_call') return { id: item.id, name: `mcp:${item.server}/${item.tool}`, input: item.arguments, gave: calledOf(item) };
  // The one call with no answer of its own: a result with nothing in it would be an empty row under it.
  if (item.type === 'web_search') return { id: item.id, name: 'web_search', input: item.query, gave: null };
  // Any other item, of any SDK, is no call drawn here.
  return null;
};

const fromItem = (item: ThreadItem): readonly WorkerEvent[] => {
  if (item.type === 'agent_message') return spoke(item.text);
  if (item.type === 'error') return [{ type: 'error', message: item.message }];
  const call = callOf(item);
  return call === null ? [plainly(CODEX_SPEAKER, `item/${typeIn(item)}`, item)] : calling(call);
};

/** Worker events another reader already made — the app-server's own items (`native-heard.ts`), which say more than
 *  the SDK's — passed through this one relay, so the report and the run's end are read the same way for both. */
export type Relayed = { readonly type: 'relayed'; readonly events: readonly WorkerEvent[]; /** A message's whole text, where its words came as they were written. */ readonly final?: string };

/** The raw text of a final message, whatever it turned out to be.
 *
 *  This has to be read off the event itself, never off what the relay decided to forward. The relay suppresses
 *  a structured report on purpose, so that a wall of JSON never lands in the conversation (§13, complaint 7) —
 *  and the outcome used to be read from the relayed event, so the moment codex did its job properly the report
 *  was dropped and the runner announced that it "produced nothing". It could not finish, ever. Three sessions
 *  read that as a vendor failing under concurrent spawn; it was this line (R27 session).
 *
 *  Reading the item also keeps the text whole: what the relay forwards is cut to `relayedTextChars`, and a
 *  checkpoint longer than that would have failed to parse for the same reason. */
export const finalTextOf = (ev: ThreadEvent | Relayed): string | null => {
  if (ev.type === 'relayed') return ev.final ?? null;
  return ev.type === 'item.completed' && ev.item.type === 'agent_message' ? ev.item.text : null;
};

/** What rides on an error beside its words, where its reader put it there (`codex-usage.ts`, `native-heard.ts`). */
const failure = (message: string, ev: Known): WorkerEvent => ({ type: 'error', message, ...withFault(ev.fault), ...withCause(ev.cause) });
const fromError = (ev: Extract<ThreadEvent, { type: 'error' }> & Known): WorkerEvent => codexRetry(ev.message) ?? failure(ev.message, ev);

/** The stream does not say which model served the turn, so its usage names none — never the one the worker was
 *  spawned on, which is what was asked for; the metered path says the one its session log was set to as asked (`codex-usage.ts`). */
const fromEvent = (ev: (ThreadEvent & Known) | Relayed): readonly WorkerEvent[] => {
  switch (ev.type) {
    case 'relayed':
      return ev.events;
    case 'item.completed':
      return fromItem(ev.item);
    case 'turn.completed':
      // Codex reports totals for the whole turn, not the last request's context: unknown.
      return [{ type: 'usage', usage: codexUsage(ev.usage), contextTokens: null, costUsd: 0, window: null, model: null }];
    case 'turn.failed':
      return [failure(ev.error.message, ev)];
    case 'error':
      return [fromError(ev)];
    case 'thread.started':
    case 'turn.started':
    case 'item.started':
    case 'item.updated':
      return [];
    default: return [plainly(CODEX_SPEAKER, `event/${typeIn(ev)}`, ev)];
  }
};

/** How a run ends when the stream ran to its end. A vendor that already said why it failed has said it: the
 *  generic complaint is for a run that finished with nothing to show and no reason given, and putting it on top
 *  of a real one is the same clobber as the exit-code wrapper below (the runner keeps the last error it sees). */
const endOf = (o: { readonly lastText: string; readonly failed: boolean; /** The vendor already put a reason on the stream. */ readonly said: boolean }, report?: ReportContext): WorkerEvent | null => {
  const structured = parseWorkerOutput(o.lastText);
  // Commentary from a failed turn cannot become a report merely because a report context accepts prose.
  if (o.failed && structured === null) return null;
  // A structured mismatch still reaches reportingEvents, which names the identity or checkpoint-kind error.
  const output = parseWorkerOutput(o.lastText, report) ?? structured;
  // Preserve structured evidence; a final message is marked as one.
  if (output) return { type: 'output', output, ...(report !== undefined && structured === null ? { source: 'final-message' as const } : {}) };
  return o.said ? null : NO_REPORT_ERROR;
};

/** One codex run as worker events: relay what belongs on screen, and end with what the task is judged on. Takes
 *  the stream rather than the thread so a test can drive it without a vendor. */
/** The calls the SDK announces before they run: drawn from their start, as the app-server's are (`native-heard.ts`). */
const STARTS: ReadonlySet<ThreadItem['type']> = new Set(['command_execution', 'file_change', 'mcp_tool_call']);
/** A running command's tail: the reference CLI's five lines, said at most this often. */
const TAIL_LINES = 5;
const TAIL_EVERY_MS = 250;

/** **A call from its start, its output as it runs** (the owner, 2026-10-23: a call showed only once it had ended): the
 *  call as `item.started` says it, its last lines as `item.updated` grows them, and only its answer at `item.completed`
 *  once its start was drawn. Null for any other event, which `fromEvent` reads as before. */
type Live = { readonly started: Set<string>; readonly told: Map<string, number>; readonly now: () => number };
type ItemEvent = Extract<ThreadEvent, { type: 'item.started' | 'item.updated' | 'item.completed' }>;

/** A running command's last lines, at most every `TAIL_EVERY_MS`. */
const tailOf = (item: ThreadItem, id: string, o: Live): readonly WorkerEvent[] => {
  const lines = (item.type === 'command_execution' ? item.aggregated_output : '').split('\n').filter((l) => l.trim() !== '').slice(-TAIL_LINES);
  const last = o.told.get(id);
  if (lines.length === 0 || (last !== undefined && o.now() - last < TAIL_EVERY_MS)) return [];
  o.told.set(id, o.now());
  return [{ type: 'progress', id, lines }];
};

/** A call's own item event: drawn at its start, its tail while it runs, its answer alone at its end where its start was. */
const callStep = (ev: ItemEvent, call: Call, o: Live): readonly WorkerEvent[] | null => {
  if (ev.type === 'item.started') {
    o.started.add(call.id);
    return calling({ ...call, gave: null });
  }
  if (ev.type === 'item.updated') return tailOf(ev.item, call.id, o);
  o.told.delete(call.id);
  return o.started.delete(call.id) ? calling(call).slice(1) : null;
};

const liveStep = (ev: ThreadEvent | Relayed, o: Live): readonly WorkerEvent[] | null => {
  if (ev.type !== 'item.started' && ev.type !== 'item.updated' && ev.type !== 'item.completed') return null;
  const call = STARTS.has(ev.item.type) ? callOf(ev.item) : null;
  if (call !== null) return callStep(ev, call, o);
  return ev.type === 'item.completed' ? null : [];
};

/** What one event says on the pane: a call as it runs (`liveStep`), else as `fromEvent` reads it. */
const eventsOf = (ev: ThreadEvent | Relayed, live: Live): readonly WorkerEvent[] => liveStep(ev, live) ?? fromEvent(ev);

/** Error items are non-fatal; only the turn or stream itself can reject final prose. */
const failedOn = (o: { readonly failed: boolean; readonly event: ThreadEvent | Relayed }): boolean => o.failed || o.event.type === 'turn.failed' || (o.event.type === 'error' && codexRetry(o.event.message) === null);

export async function* workerEvents(events: AsyncIterable<ThreadEvent | Relayed>, report?: ReportContext): AsyncGenerator<WorkerEvent> {
  let lastText = '';
  let said = false;
  let failed = false;
  const live: Live = { started: new Set<string>(), told: new Map<string, number>(), now: Date.now };
  // `codex exec` can die mid-stream (exit code, malformed line); the iterator then throws — that is an error event, not a crash.
  try {
    for await (const ev of events) {
      failed = failedOn({ failed, event: ev });
      const text = finalTextOf(ev);
      if (text !== null) lastText = text;
      for (const out of eventsOf(ev, live)) {
        said ||= out.type === 'error';
        yield out;
      }
    }
  } catch (cause: unknown) {
    // Codex puts its reason on the stream (`turn.failed`) and *then* exits non-zero, so the SDK's throw is a
    // wrapper around a reason we already have: it carries the exit code and codex's own startup banner and
    // nothing else. Yielding it too put "exited with code 1: Reading prompt from stdin…" on three tasks whose
    // real answer was "you've hit your usage limit, try again on the 27th" (2026-09-04, #42–#44), and the
    // runner keeps the last error it sees.
    const message = cause instanceof Error ? cause.message : String(cause);
    if (!said) yield { type: 'error', message, ...exitFault(message) };
    return;
  }
  const end = endOf({ lastText, said, failed }, report);
  if (end !== null) yield end;
}

/** The reasoning levels this SDK takes (0.149.1); a level it does not name is its default — the dial's `null`. */
const REASONING: readonly ModelReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const reasoningOf = (effort: string | null): ModelReasoningEffort | null => REASONING.find((l) => l === effort) ?? null;

async function* send(thread: Thread, input: string, o: { readonly report: ReportContext | undefined; readonly home: string | null; readonly asWritten: CodexCommands['asWritten'] }, signal?: AbortSignal): AsyncGenerator<WorkerEvent> {
  const metered = await codexTurnUsage({ home: o.home, session: thread.id });
  const started = await tryCatch(() => thread.runStreamed(input, { outputSchema: workerOutputStrictSchema, ...(signal ? { signal } : {}) }));
  if (!started.ok) {
    yield { type: 'error', message: started.error.message };
    return;
  }
  yield* workerEvents(o.asWritten(metered(started.value.events)), o.report);
}

async function* mapped(events: AsyncIterable<WorkerEvent>, as: (e: WorkerEvent) => Promise<WorkerEvent>): AsyncGenerator<WorkerEvent> {
  for await (const e of events) yield await as(e);
}

/** The SDK takes a path to a binary, not a command line: a one-line script under Briefy's home enters the jail
 *  and execs codex itself — the binary the model lists came from (`cli-bins.ts codexBinary`, task row 63): the SDK's
 *  own, or the developer's on the PATH where it is newer, which an npm install makes a node launcher in front of the
 *  same binary; the one the pool chose for this spawn where it names one (`SpawnOptions.bin`, the lease's own) — and
 *  every process codex starts is a child of the jail. A machine with no codex throws here, as the
 *  launcher's missing module used to, with the line that says so — its call hook let go first.
 *
 *  **The call hook is turned on here**, before the subcommand, for every Codex process this worker starts. `held`: its
 *  trust, and the checkout named untrusted (`codex-checkout.ts`), as settings that the SDK gives after the subcommand with
 *  its others, where every supported Codex reads them. */
const jailedCodexPath = (o: SpawnOptions, calls: Result<HeldCalls, string>): { readonly file: string; readonly script: string; readonly held: string[] } => {
  const codex = o.bin === undefined || o.bin === '' ? codexBinary() : ok(o.bin);
  if (!codex.ok) {
    if (calls.ok) calls.value.close();
    throw new Error(codex.error);
  }
  const { flags, settings } = calls.ok ? calls.value : { flags: [], settings: [] };
  // Codex keeps a copy of its shell's variables on disk for its commands; the terminal's are kept in memory alone.
  // By where it really is: its installer's link on the PATH leads through your Codex home, which the jail closes.
  return { file: codex.value, script: jailScript(o.workerId, o.jail.wrapWorker(real(codex.value), [...flags, ...(o.terminal === undefined ? [] : ['--disable', 'shell_snapshot'])]), '"$@"', { session: true }), held: [...settings, untrustedLine(o.cwd)] };
};

/** The same plan-compatible catalog as a room, written before the SDK starts any CLI process. */
const prepareCatalog = async (file: string, home: string | null): Promise<string | null> => {
  if (home === null) return 'Codex needs its private home to prepare its model settings.';
  const read = await readRoomCatalog(file);
  if (!read.ok) return read.error.replace('Reopen the agent tab to retry.', 'Resume the task to retry.');
  const written = attempt(() => { writeMade(roomCatalogFile(home), read.value); });
  return written.ok ? null : written.error.message;
};
const catalogConfig = (home: string | null): { readonly model_catalog_json?: string } => home === null ? {} : { model_catalog_json: roomCatalogFile(home) };

/** **The one card**: the whole session's shell, asked once at spawn — and, under a dial that already grants the
 *  worktree, granted by the dial and never asked at all (T61). The worktree *is* the sandbox: asking leave to
 *  write inside it contradicts both the profile and the jail, and it was asked three times in thirty minutes on
 *  the drive (2026-09-21, #2 #4 #7). Its words are one table — what the session may do, how far it reaches, and
 *  whether git takes it back (`describe.ts describeSession`); a read-only session is not irreversible and does
 *  not claim to edit anything.
 *
 *  **Not reversible** for an editing session: it covers every command the session runs, a push among them, which
 *  is what `describe.ts` says of any one shell call. `what` says "for the whole session", because a reader of
 *  the digest sees only that sentence, and the duration is what makes it a blanket. */
export const codexApproval = (o: Pick<SpawnOptions, 'cwd' | 'mode'>): PermissionRequest => describeSession('Codex', { tool: 'codex', cwd: o.cwd, readOnly: o.mode === 'review' });

export const codexAdapterFor = (defaultModel: string | null): WorkerAdapter => ({
  capability: capabilityWith(defaultModel),
  // Your own Codex on its real terminal, in a room of its own (rooms P1b, task row 5).
  room: codexRoom(CAPABILITY),
  // The worker's call hook, in its home as the room's is: read-only to its jail, so no call of its can rewrite the hook.
  held: heldFile(hooksFileIn),
  // Your own Codex skills, read where they live, and the helper program its commands run through.
  setup: codexSetup, shares: async (home) => [...await codexShares(home), ...await codexHelpers([{}, unattendedPick({ unattended: true })])],
  spawn: (given) => {
    const { o, carried } = takenUp(given, { folder: 'sessions', file: (id) => `${id}.jsonl`, nested: true });
    /** The turn running now, cut by `interrupt` (row 50): a thread aborted mid-turn resumes whole, measured on 0.157.1. */
    let turn: ReturnType<typeof codexTurn> | null = null;
    // Every call put to the never-rules before it runs; a worker whose calls cannot be held refuses its turns (below).
    // A call refused is told to the turn it was refused in, which the SDK's stream never says (`codex-hooks.ts Refused`).
    const commands = codexCommands(o), calls = holdCodexCalls({ ...o, first: commands.first, refused: (r) => { for (const e of calling({ ...r, gave: { ...answerOf(r.why, { ok: false }), refused: true } })) turn?.tell(e); } });
    // The scrubbed environment (E8), which this adapter had never been given: it inherited the daemon's whole one.
    const { file, script, held } = jailedCodexPath(o, calls), explained = helperExplained(file, o.jail.rules);
    // A thread on a socket hosts no tool of Briefy's, so its goals on the paired Chrome (T5) go by file: `briefy
    // browser do` in a command it runs writes into its facts directory, and the answer comes back beside it.
    const facts = o.vendorHome === null ? null : join(o.vendorHome, FACTS_DIR), asks = facts === null ? null : watchAsks(facts, (ask, signal) => answerAsk(o.browser, ask, signal));
    // On a token Briefy holds (task row 106, `openai-plan.ts`): the plan you consented to, or your key — a placeholder in
    // the process, the token in the daemon's forwarder alone. No `auth.json` of yours is read or copied.
    const login = codexOnToken(o.workerId), env = { ...spawnEnv(o, CODEX_NAMES), ...(o.vendorHome === null ? {} : { CODEX_HOME: o.vendorHome }), ...(facts === null ? {} : factsEnv(facts)), ...login.env };
    const codex = new Codex({ codexPathOverride: script, env, config: { ...catalogConfig(o.vendorHome), ...contextConfig(o.context ?? []), ...NO_PLUGINS, ...login.config, ...CODEX_SHELL_CONFIG }, configOverrides: held });
    const options = {
      workingDirectory: o.cwd,
      ...(o.model === undefined ? {} : { model: o.model }),
      // A reviewer must not be able to edit what it reviews, whatever it decides to try (A3).
      // Inside Briefy's restrictive jail the inner sandbox prevented every review command from running.
      // The pool guards the review checkout and pinned git roots in that outer jail (M11-A), leaving private
      // state and scratch writable. Without a real outer jail the vendor must still enforce read-only review.
      sandboxMode: o.jail.backend !== 'off' ? 'danger-full-access' : o.mode === 'review' ? 'read-only' : 'workspace-write',
      approvalPolicy: 'never',
      webSearchMode: WORKER_WEB_SEARCH,
      // A linked worktree keeps its refs and objects under the main repo's .git: commits need it writable.
      additionalDirectories: gitDirsOf(o.cwd),
    } as const;
    const threadFor = (id: string | undefined, at: ThreadOptions): Thread => id === undefined ? codex.startThread(at) : codex.resumeThread(id, at);
    let thread = threadFor(o.resume, options);
    /** The model and level the next turn runs on: a switch's or the dial's, else the spawn's. */
    let on: { model: string | undefined; effort: ModelReasoningEffort | null } = { model: o.model, effort: null };
    /** The thread again on its own id — the way this vendor takes a new level or model; one with no id yet simply
     *  starts on it. */
    const reopened = (next: typeof on): void => {
      on = next;
      const at = { ...options, ...(next.model === undefined ? {} : { model: next.model }), ...(next.effort === null ? {} : { modelReasoningEffort: next.effort }) };
      thread = threadFor(thread.id ?? undefined, at);
    };
    let gate: Promise<string | null> | null = null;
    let catalog: Promise<string | null> | null = null;
    /** What handing it your skills left out, said on its first turn (`setup-said.ts`). */
    let handed: Promise<readonly string[]> = Promise.resolve([]);
    const told = saidFirst(() => handed.then((lines) => [...commands.said(env), ...lines]));
    const refusal = (): Promise<string | null> => {
      gate ??= calls.ok ? o.onPermission(codexApproval(o)).then(denialOf) : Promise.resolve(calls.error);
      // The checkout's instructions, carried into the home before every turn, the task's rules as they now stand.
      return gate.then(async (refused) => {
        if (refused !== null) return refused;
        // The repo's packs and your own skills as skills of its home (`codex-skills.ts handSkills`), before its first turn.
        catalog ??= prepareCatalog(file, o.vendorHome).then(async (problem) => { if (problem === null) await (handed = handSkills(o.vendorHome, o.packs ?? [], { reads: o.jail.rules.reads })); return problem; });
        return await catalog ?? carryInstructions(o.vendorHome, o.cwd);
      });
    };
    const worker: Worker = {
      id: o.workerId,
      capability: capabilityWith(defaultModel),
      async *send(input, signal, report) {
        const refused = await refusal();
        if (refused !== null) {
          yield { type: 'error', message: refused };
          return;
        }
        await carried;
        await rm(`${script}.exit`, { force: true });
        const own = codexTurn((stopped) => mapped(send(thread, input, { report, home: o.vendorHome, asWritten: commands.asWritten }, stopped), explained), signal, () => sessionEnded(script));
        turn = own;
        try {
          yield* told(own.events);
        } finally {
          await own.interrupt();
          if (turn === own) turn = null;
        }
      },
      levelOf: reasoningOf, interrupt: async () => { await turn?.interrupt(); },
      kept: () => thread.id === null || o.vendorHome === null ? null : { session: thread.id, home: o.vendorHome, cwd: o.cwd },
      ...(o.resume === undefined ? {} : { resumed: o.resume }),
      // The effort dial (2026-09-25): the thread is opened again on its own id with the new reasoning level, which
      // this vendor takes per thread; before its first turn it has no id, and is simply started at that level.
      tune: ({ effort }) => {
        reopened({ ...on, effort: reasoningOf(effort) });
        return Promise.resolve();
      },
      // Row 50: the next turn on another model, the thread kept — measured: a thread resumed on another model and
      // effort answered from every turn before it.
      retarget: (model) => {
        reopened({ ...on, model });
        return Promise.resolve(ok(model));
      },
      // The launcher script is one per spawn; it goes with the worker (R20 review nit), and so does the ask watch.
      close: async () => {
        try { await turn?.interrupt(); }
        finally {
          asks?.close();
          if (calls.ok) calls.value.close();
          login.forget();
          await Promise.all([script, `${script}.exit`].map((path) => rm(path, { force: true })));
        }
      },
    };
    return worker;
  },
});
