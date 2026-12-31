// A Codex room's hooks. Codex reads its hooks from files in its home, never a flag, and runs
// one only when the hash of its definition is recorded as trusted — or under `--dangerously-bypass-hook-trust`, which
// would run the repo's own hooks unreviewed as well. So the room writes its hooks into its private CODEX_HOME and
// records their hashes there, as Codex itself does once you trust a hook:
//
// - **The hash is Codex's own** (`config/src/fingerprint.rs version_for_toml`, unchanged from 0.154.0 to 0.157.1):
//   sha256 over the canonical JSON — keys sorted, no spaces — of the hook's normalized definition: its event's
//   snake name and its one handler. Measured against `codex app-server`'s `hooks/list`: the same hashes, trusted on
//   0.149.1, 0.154.0 and 0.157.1, and the hooks fired in a real turn on 0.154.0 and 0.157.1.
// - **Declared as Codex normalizes them**, or the hash reads "modified": it caps SessionEnd's and Interrupt's
//   timeout at 3 s. Every hook is waited on, as every room's is (`hooks.ts roomHookCommand`).
// - **Named outright**: Codex runs a hook with its environment cleared, so the command carries the facts folder.
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { attempt, err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { quoted } from '../core/shell.js';
import { folderOf, fromItsFolder } from '../providers/command-actions.js';
import type { SpawnOptions } from './adapter.js';
import { commandFor, LONGEST_S, roomHookCommand, roomWaitFor, watchHooks, type Hook, type HookAnswer, type RoomAsks } from './hooks.js';
import { callAsked } from './jail-calls.js';
import { writeMade } from './room-home.js';
import { commandOf, fieldOf, guardRefusal, PATCH_TOOL, patchChanges, patchedFiles } from './tool-calls.js';

/** What a Codex room hears: its turn and its calls, and Interrupt where another CLI has a
 *  failed stop — Codex has no notification and no stop failure. */
const CODEX_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'Stop', 'SessionEnd', 'Interrupt'] as const;
type CodexEvent = (typeof CODEX_EVENTS)[number];

/** Codex's own ceiling, in seconds, for the two hooks that run while a session ends or a turn is stopped. */
const SHORT_S = 3;
const SHORT: ReadonlySet<CodexEvent> = new Set(['SessionEnd', 'Interrupt']);

const HOOKS_FILE = 'hooks.json';
/** The room's hooks file in its home: what `writeRoomHooks` writes and the jail holds. */
export const hooksFileIn = (home: string): string => join(home, HOOKS_FILE);

type Handler = { readonly type: 'command'; readonly command: string; readonly timeout: number; readonly async: boolean };

/** The hook of a call is ended by its own clock (`hooks.ts LONGEST_S`). */
const limitOf = (event: CodexEvent, asks: RoomAsks): number => (event === 'PreToolUse' ? LONGEST_S : SHORT.has(event) ? SHORT_S : roomWaitFor(event, asks));

/** One event's handler, waited on: a hook left in the background could land after the stop it came before. */
const handlerOf = (facts: string, event: CodexEvent, { asks, cards }: { readonly asks: RoomAsks; readonly cards: boolean }): Handler => ({
  type: 'command',
  command: cards && event === 'PreToolUse' ? commandFor(facts, event) : roomHookCommand(facts, event, asks),
  timeout: limitOf(event, asks),
  async: false,
});

/** `SessionStart` as Codex keys a hook's state: `session_start`. */
const snakeOf = (event: string): string => event.replace(/(?<=[a-z])(?=[A-Z])/gu, '_').toLowerCase();

/** A value with every object's keys in order: the canonical map Codex serializes before it hashes. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
};

/** A hook's hash as Codex computes it: its event and its one handler, with no matcher. */
export const hookHash = (event: string, handler: Readonly<Record<string, unknown>>): string =>
  `sha256:${createHash('sha256').update(JSON.stringify(canonical({ event_name: snakeOf(event), hooks: [handler] }))).digest('hex')}`;

/** Trust as Codex records it, keyed by the hook's place: its file, its event, its group and its handler. */
export type HookTrust = Readonly<Record<string, { readonly trusted_hash?: string; readonly enabled?: boolean }>>;
/** A table as one line of TOML, for `-c`: every key quoted, a boolean as it is and every other leaf a string. */
export const inline = (table: Readonly<Record<string, unknown>>): string =>
  `{${Object.entries(table)
    .map(([key, value]) => `${JSON.stringify(key)} = ${isObject(value) ? inline(value) : typeof value === 'boolean' ? String(value) : JSON.stringify(String(value))}`)
    .join(', ')}}`;

/** The trust as one `--config` line: its keys are paths, which a dotted override cannot spell. */
const trustSetting = (trust: HookTrust): string => `hooks=${inline({ state: trust })}`;
/** The trust for one session, on its command line. */
export const trustFlags = (trust: HookTrust): readonly string[] => ['-c', trustSetting(trust)];
/** The user's own hooks file, which Briefy's are written after, so each of theirs keeps its place, and their trust. */
export type TheirHooks = { readonly file: Readonly<Record<string, unknown>>; readonly trust: HookTrust };
const NONE: TheirHooks = { file: {}, trust: {} };
type Written = { readonly events: readonly CodexEvent[]; readonly theirs?: TheirHooks | undefined; readonly asks?: RoomAsks; /** A worker's call waits as long as a card that is raised for it does. */ readonly cards?: boolean };

/** A hooks file of `events`, written into `home`, and their trust. The file is named by its real path: Codex resolves
 *  its home before it keys anything in it. Each is named on: Codex reads a hook's state field by field, the command line last,
 *  so a field left out here would be the config's. */
const writeHooks = (home: string, facts: string, { events, theirs = NONE, asks = {}, cards = false }: Written): HookTrust => {
  const file = hooksFileIn(home);
  const set = isObject(theirs.file['hooks']) ? theirs.file['hooks'] : {};
  const handlers = events.map((event) => { const said = set[event], before: readonly unknown[] = Array.isArray(said) ? said : []; return { event, before, handler: handlerOf(facts, event, { asks, cards }) }; });
  writeMade(file, JSON.stringify({ ...theirs.file, hooks: { ...set, ...Object.fromEntries(handlers.map((h) => [h.event, [...h.before, { hooks: [h.handler] }]])) } }));
  const real = attempt(() => realpathSync(file));
  const at = real.ok ? real.value : file;
  return { ...theirs.trust, ...Object.fromEntries(handlers.map((h) => [`${at}:${snakeOf(h.event)}:${String(h.before.length)}:0`, { trusted_hash: hookHash(h.event, h.handler), enabled: true }])) };
};

/** The room's hooks, written into `home`, and their trust. */
export const writeRoomHooks = (home: string, facts: string, o: Omit<Written, 'events'> = {}): HookTrust => writeHooks(home, facts, { ...o, events: CODEX_EVENTS });

/** The folder a Codex exec worker's call hook writes into: its own, beside its browser asks' (`browser-asks.ts`). */
export const CALLS_DIR = 'briefy-calls';

/** **A Codex exec worker asks Briefy before every call**. It runs with approvals off, and the jail holds paths alone,
 *  so "never run npm publish", the HEAD guard and a task's Constraint files are held here. Codex's own PreToolUse hook
 *  is the channel — the SDK has no per-call approval of its own — written into the worker's private home and trusted
 *  by hash, as the room's are. Measured on CLI 0.166.0 with `codex exec`, a stand-in model and a home of this shape:
 *  the shell call, the patch and the start of one of its own sub-agents each reached the hook, in code mode and out of
 *  it, each deny was obeyed, and a call the sub-agent made reached it too, carrying its `agent_id`. The hooks feature
 *  is turned on whatever the copied config says: off, every call would run unasked. **Terminal sessions are off**
 *  (`unified_exec_tty`): typed into a running shell, a line reached it with no hook asked — measured, `write_stdin`
 *  fed `injected` to a command's `read` — while with them off a command's input is closed and a `tty` call refused.
 *  `flags`: the arguments its CLI runs on. `settings`: the hook's trust, given with the CLI's other settings. */
export type HeldCalls = { readonly flags: readonly string[]; readonly settings: readonly string[]; readonly close: () => void };

/** Why a worker refuses its turns when its calls cannot be held. */
export const UNHELD = 'Briefy cannot hold this Codex worker’s calls to your never-rules';

/** One call as Briefy's guards read it: a tool's name as `forbid` knows it, and its input. */
export type HeldCall = readonly [string, unknown];
/** What a call is held to: the jail's lines and `forbid`, in the worker's checkout. */
export type CallHolder = Pick<SpawnOptions, 'forbid' | 'jail' | 'cwd'>;

type PreToolUse = Extract<Hook, { hook_event_name: 'PreToolUse' }>;
/** The files a patch writes, from the folder the hook names: the call's own from 0.166.0 on, as measured, the session's before. */
const patched = (hook: PreToolUse, cwd: string): readonly string[] =>
  patchedFiles(isObject(hook.tool_input) && typeof hook.tool_input['command'] === 'string' ? hook.tool_input['command'] : '', folderOf(hook, cwd));
const SHELL_TOOL = 'Bash';
/** A Codex call as Briefy's rules read it: a patch as an edit of each file it writes, a command from the folder it runs in,
 *  anything else as it came. */
const briefyCalls = (hook: PreToolUse, cwd: string): readonly HeldCall[] => {
  const { tool_name: tool, tool_input: input } = hook, command = tool === SHELL_TOOL ? commandOf(tool, input) : null;
  if (tool === PATCH_TOOL) return patched(hook, cwd).map((file) => ['Edit', { file_path: file }] as const);
  const placed = command === null ? null : fromItsFolder(hook, cwd, command);
  return [[tool, placed === command || !isObject(input) ? input : { ...input, command: placed }]];
};

/** A call as an open worker's is asked about: a patch as the edits it makes and a removal of the files it takes away. */
const askedCalls = (hook: PreToolUse, cwd: string): readonly HeldCall[] => {
  const patch = hook.tool_name === PATCH_TOOL ? fieldOf(hook.tool_input, 'command') : null;
  if (patch === null) return briefyCalls(hook, cwd);
  const { written, removed } = patchChanges(patch), from = folderOf(hook, cwd), placed = (path: string): string => resolve(from, path);
  return [...written.map((path) => ['Edit', { file_path: placed(path) }] as const), ...(removed.length === 0 ? [] : [[SHELL_TOOL, { command: `rm -- ${removed.map((path) => quoted(placed(path))).join(' ')}` }] as const])];
};

const denied = (reason: string): HookAnswer => ({ permissionDecision: 'deny', permissionDecisionReason: reason });

/** Why the first of `calls` is refused, as a terminal worker's call is without its card (`pty-worker.ts
 *  preToolVerdict`): the jail's lines, then `forbid` (with the call's own id, where its route gives one), each asked
 *  once per call. Null lets them all run. The native route's asks are answered here too (`native-asks.ts`). */
export const heldRefusal = async (o: CallHolder, calls: readonly HeldCall[], id?: string): Promise<string | null> => {
  for (const [name, args] of calls) {
    const walled = await callAsked({ rules: o.jail.rules, cwd: o.cwd }, name, args);
    if (walled !== null) return walled;
    const rule = o.forbid(name, args, id);
    if (rule !== null) return guardRefusal(rule);
  }
  return null;
};

/** **A call Briefy's hook refused, told to the turn it was refused in**, named as the worker's own items name
 *  one (`codex-events.ts callOf`): a patch as the files it would have changed. Codex's stream never carries it — CLI 0.177.1
 *  refuses the call before its tool starts (`tools/registry.rs`), and `codex exec --json` drops hook events
 *  (`event_processor_with_jsonl_output.rs`). Untold, a refused write shows nowhere: not in the pane, and not to Briefy's
 *  check of the hook (`harness/controls-check.ts`). */
type Refused = { readonly id: string; readonly name: string; readonly input: unknown; readonly why: string };
/** What a call its rules let run is asked about before Codex's own check: why it does not run, or null. */
export type AsksFirst = (calls: readonly HeldCall[], put: { readonly id: string | undefined; readonly signal: AbortSignal | undefined }) => Promise<string | null>;
/** `first`: the line an open worker's commands start with (`codex-commands.ts`). `asks`: an open worker's alone. */
type Holder = CallHolder & { readonly refused?: (call: Refused) => void; readonly first?: string | undefined; readonly asks?: AsksFirst | undefined };

/** Why one hooked call is refused, null to let it run; a patch that names no file it writes is refused. Codex's own
 *  sub-agents start where the rules and the fan-out budget let them (`subagents.ts`): what they spend is read from their
 *  own session logs (`codex-usage.ts`). */
const refusalOf = async (o: Holder, hook: PreToolUse, signal: AbortSignal | undefined): Promise<string | null> => {
  const calls = briefyCalls(hook, o.cwd), id = hook.tool_use_id;
  if (calls.length === 0) return 'briefy could not read which files this patch writes, so it was not applied';
  return await heldRefusal(o, calls, id) ?? await o.asks?.(askedCalls(hook, o.cwd), { id, signal }) ?? null;
};

/** An allowed command with the line put before it; null, nothing to say, for any other call. */
const startedWith = (first: string | undefined, { tool_name: tool, tool_input: input }: PreToolUse): HookAnswer | null => {
  const command = tool === SHELL_TOOL ? commandOf(tool, input) : null;
  return first === undefined || command === null || !isObject(input) ? null : { permissionDecision: 'allow', updatedInput: { ...input, command: `${first}${command}` } };
};

/** One hooked call's verdict, a refusal told to its turn (`Refused`). It judges the command as the model wrote it: the line is
 *  put before one that is let run. */
const codexVerdict = async (o: Holder, hook: PreToolUse, signal: AbortSignal | undefined): Promise<HookAnswer | null> => {
  const why = await refusalOf(o, hook, signal);
  if (why === null) return startedWith(o.first, hook);
  const patch = hook.tool_name === PATCH_TOOL;
  if (hook.tool_use_id !== undefined) o.refused?.({ id: hook.tool_use_id, name: patch ? 'file_change' : hook.tool_name, input: patch ? patched(hook, o.cwd).map((path) => ({ path })) : hook.tool_input, why });
  return denied(why);
};

/** The worker's call hook written into its private home, and answered while it lives: unanswered or late is denied. */
export const holdCodexCalls = (o: Holder & Pick<SpawnOptions, 'vendorHome'>): Result<HeldCalls, string> => {
  const home = o.vendorHome;
  if (home === null) return err(`${UNHELD}: it has no private home to hold its hook in.`);
  const facts = join(home, CALLS_DIR);
  const trust = attempt(() => writeHooks(home, facts, { events: ['PreToolUse'], cards: o.asks !== undefined }));
  if (!trust.ok) return err(`${UNHELD}: its hook could not be written (${trust.error.message}).`);
  const watch = attempt(() => watchHooks(facts, (hook, _at, waits) => (hook.hook_event_name === 'PreToolUse' ? codexVerdict(o, hook, waits?.signal) : Promise.resolve(null)), 'deny'));
  if (!watch.ok) return err(`${UNHELD}: its hook could not be watched (${watch.error.message}).`);
  return ok({ flags: ['--enable', 'hooks', '--disable', 'unified_exec_tty'], settings: [trustSetting(trust.value)], close: watch.value.close });
};
