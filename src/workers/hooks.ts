// The facts are the hooks (M17 17.2, plan.md 7.8 D3): a vendor CLI on a pseudo-terminal is a picture, and
// nothing is scraped from it. What the worker *did* arrives through the CLI's own hook events — a session
// started, a tool is about to run, the turn stopped, a notification — each a shell command the CLI runs with the
// event's JSON on stdin. That command runs inside the jail, where the daemon's socket is out of reach, so the
// channel is a directory both sides can see: the hook writes the event to a file and renames it whole; the
// daemon watches the directory. A hook that needs an answer (the tool call, which is a card) waits for the
// answer the daemon writes for its request and prints it, which is how the vendor's own prompt never appears: the
// card lands first, and the hook's verdict is the CLI's. The answers lie where the jail reads and never writes
// (`answersOf`, task row 116).
import { mkdirSync, renameSync, rmSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { PTY, WORKER } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { log } from '../core/log.js';
import { attempt, tryCatch } from '../core/result.js';
import { NOT_ANSWERING } from '../core/words.js';
import { quoted } from '../core/shell.js';
import { foldersMade, jailWritten, pendingOf } from './jail-written.js';
import { joinedHooks, type Hooks } from './own-programs.js';
import { asksOnCard, type SessionReads, type Waiting } from './session-calls.js';

const HOOK_EVENTS = ['SessionStart', 'PreToolUse', 'Stop', 'Notification'] as const;

/** **A room's hooks watch** (rooms P1b, task row 4): the developer answers the CLI's own dialogs, so every event is
 *  told and nothing is decided — but the tool call's, and only for a never-rule, which is answered `ask`: the CLI's
 *  own dialog in front of the developer with the rule's words, even in its bypass mode (measured on 2.1.283, the
 *  reference's open test). `PermissionRequest` is "needs you" the moment the dialog is drawn, where the notification
 *  waits six seconds; the two `PostToolUse` say the call went on; `StopFailure` is a turn an API error ended, which
 *  `Stop` never says.
 *
 *  **Each is waited on**, and answered with nothing at once: run in the background they landed out of order — a
 *  call's news after the turn's stop, the room left "working" for good — because each hook is a process of its own
 *  whose start the machine's load decides (measured 2026-09-27: a file's own time only moved the race). Waited on,
 *  they arrive in the order the CLI made them, for about one look each (`PTY.roomPollS`) — what the tool call's
 *  hook already paid. Where the daemon does not answer in `PTY.roomHookS`, a tool call is refused and any other event
 *  goes on without it. */
export const ROOM_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopFailure', 'SessionEnd'] as const;
export type HookEvent = (typeof ROOM_EVENTS)[number];

// Codex declares the transcript a nullable string (its `pre-tool-use.command.input` schema, CLI 0.166.0): a null read as
// unreadable would refuse every call a Codex worker makes.
const base = { transcript_path: z.string().nullish().transform((path) => path ?? ''), session_id: z.string().optional(), /** The folder the event is of: for a call, the one it runs in. */ cwd: z.string().optional() };
const call = { tool_name: z.string(), tool_input: z.unknown() };

/** The events, parsed rather than trusted: a field the CLI stops sending becomes a default, never a crash. */
const hookSchema = z.discriminatedUnion('hook_event_name', [
  z.object({ hook_event_name: z.literal('SessionStart'), ...base, source: z.string().default('') }),
  z.object({ hook_event_name: z.literal('UserPromptSubmit'), ...base, prompt: z.string().default('') }),
  z.object({ hook_event_name: z.literal('PreToolUse'), ...base, ...call, agent_id: z.string().optional(), tool_use_id: z.string().optional(), parent_tool_use_id: z.string().nullish(), /** Of a CLI that a command of the tab started. */ nested: z.boolean().optional() }),
  z.object({ hook_event_name: z.literal('PermissionRequest'), ...base, ...call }),
  z.object({ hook_event_name: z.literal('PostToolUse'), ...base, ...call }),
  z.object({ hook_event_name: z.literal('PostToolUseFailure'), ...base, ...call, error: z.string().default('') }),
  z.object({ hook_event_name: z.literal('Stop'), ...base, last_assistant_message: z.string().optional() }),
  z.object({ hook_event_name: z.literal('StopFailure'), ...base, error: z.unknown().optional(), error_details: z.string().default(''), last_assistant_message: z.string().optional() }),
  z.object({ hook_event_name: z.literal('Notification'), ...base, message: z.string().default(''), notification_type: z.string().default('') }),
  z.object({ hook_event_name: z.literal('SessionEnd'), ...base, reason: z.string().default('') }),
  // The other CLI's own: a turn you interrupted, which this one never says (task row 5 installs it).
  z.object({ hook_event_name: z.literal('Interrupt'), ...base }),
]);
export type Hook = z.infer<typeof hookSchema>;

/** What a tool-call hook answers: the CLI's own shape, built in one place. */
export type HookAnswer = { readonly permissionDecision: 'allow' | 'deny' | 'ask'; readonly permissionDecisionReason?: string; readonly updatedInput?: Record<string, unknown> };
export const answerJson = (a: HookAnswer): string => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...a } });

/** **What a prompt's hook tells the model before the turn** (task row 123): words its CLI adds beside the prompt. Proven on
 *  this machine, 2026-10-10, against a local stand-in: Claude Code 2.1.296 sends them as "UserPromptSubmit hook additional
 *  context: …", Codex 0.160 as a developer message right after the prompt — the same shape for both. */
export type HookContext = { readonly context: string };
const contextJson = (words: string): string => JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: words } });

/** A CLI's own hook shape, read the way a room reads the first CLI's (rooms P3): the payload as the CLI wrote it, named by
 *  the room's event its hook was installed for, turned into the room's own; and a room's answer, said in that CLI's words.
 *  The second CLI shares the first one's shape, and the default is that shape. */
export type HookDialect = { /** Marks a request as seen once it is read, for a hook that may not ask after this process (`Answerer`). */ readonly seen?: true; readonly read: (event: string, raw: unknown) => unknown; readonly answer: (a: HookAnswer) => string; /** Words for the model, where this CLI's prompt hook is proven to carry them. */ readonly context?: (words: string) => string; /** A permission dialog's answer, where this CLI's hook is proven to settle it (`PermissionAnswer`). */ readonly permission?: (behavior: PermissionAnswer['permission']) => string };

/** **A room's permission dialog, answered from a card**, so that an agent's question reaches the phone: the CLI draws
 *  its own dialog while its `PermissionRequest` hook waits, and the hook's decision settles it — measured on
 *  Claude Code 2.1.333: the dialog stood at the Mac all through a 20 s wait, and the hook's `allow` closed it ("Allowed by
 *  PermissionRequest hook"); answered at the Mac first, the CLI ended the hook with a signal it could trap. */
export type PermissionAnswer = { readonly permission: 'allow' | 'deny' };
const permissionJson = (behavior: PermissionAnswer['permission']): string => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior } } });
const OWN: HookDialect = { read: (_event, raw) => raw, answer: answerJson, context: contextJson, permission: permissionJson };

/** The events whose answer decides something: the tool call's. */
const ANSWERED: ReadonlySet<string> = new Set<HookEvent>(['PreToolUse']);
const REQUEST = '.req';
const ANSWER = '.ans';
/** Beside the answer to come: the request was read (`HookDialect.seen`). */
const SEEN = '.seen';
/** The request as the daemon judged it, beside its answer (task row 116). */
export const JUDGED = '.judged';
/** Beside them once Briefy has taken a call of a session with no sandbox and has no answer to it yet. */
export const ASKED = '.asked';
/** The refusal a hook says when it cannot stand behind an answer, in its CLI's words: written beside the answers when
 *  the daemon starts watching. */
export const HELD = 'held';
const HELD_REASON = 'briefy held this call back: its request was changed or taken before briefy answered it, or briefy did not answer in time — try it again';
const HELD_ANSWER: HookAnswer = { permissionDecision: 'deny', permissionDecisionReason: HELD_REASON };
/** …and the two for a call of a session with no sandbox: Briefy gave no sign of having taken it, or could not read it. */
export const UNTAKEN = { silent: NOT_ANSWERING, unread: 'Briefy could not read this call, so it was not made — try it again', unanswered: 'the user has not answered Briefy’s question about this call yet, so it was not made. They have not said no to it: run it again to ask them again' } as const;
const POLL_S = '0.05';
/** A hook looks at its own pace this long — the daemon answers most at once — then every `SLOW_S`: each look is a
 *  `sleep` process, and 100 a second for an hour of a card nobody answers is a core's worth of forks. */
const QUICK_S = 1;
const SLOW_S = '0.25';
/** A hook gives up this long before the time its event is given, which for most is also its CLI's limit, so that it says so
 *  itself. Two seconds: its clock counts whole ones, and a loaded machine is slow to start each look. */
const BEFORE_S = 2;
const MS_PER_S = 1000;
/** How long the hook of a call of a session with no sandbox waits for a sign that Briefy has taken it. */
export const QUIET_S = PTY.roomHookS - BEFORE_S;

/** **Where the daemon answers a worker's hooks** (task row 116, 2026-10-10): under `paths.answers`, in a folder named by
 *  the worker's own home — the one its hooks' folder `facts` lies in. The answers lay beside the requests, in a folder the
 *  jail writes: a hijacked agent's own background command could write "allow" before the daemon did, change a request
 *  before the daemon read it, or take it away so the wait ran out and the call went on. This folder the jail reads and
 *  never writes (`JailSpec.answers`), and nothing above it is the jail's to move or replace. */
export const answersOf = (facts: string): string => join(paths.answers, basename(dirname(facts)));

/** What a hook does when it cannot stand behind an answer — its request changed, taken, or not answered in time: a tool
 *  call is refused, in its CLI's words (`HELD`), or, with not even those to read, by the first CLI's blocking exit with
 *  the reason beside it; any other event goes on without one. */
const giveUp = (answers: string, event: string): string => (ANSWERED.has(event) ? refusing(join(answers, HELD), HELD_REASON) : 'exit 1');
/** The blocking exit, with the reason beside it. */
const reasoned = (reason: string): string => `{ printf '%s' ${quoted(reason)} >&2; exit 2; }`;
/** The refusal kept at `path`, printed; its reason and the blocking exit where nothing was read there or printed. A hook
 *  that ends well and says nothing has no objection. */
const refusing = (path: string, reason: string): string => `{ o=$(cat ${quoted(path)} 2>/dev/null); [ -n "$o" ] && printf '%s' "$o" && exit 0; ${reasoned(reason)}; }`;

const untaken = (answers: string, why: keyof typeof UNTAKEN): string => refusing(join(answers, why), UNTAKEN[why]);

/** The shell each hook runs: its stdin to a file, renamed whole so the watcher never reads half of it. POSIX sh,
 *  because the CLI picks the shell. */
const writing = (dir: string, event: Hook['hook_event_name']): string => `f=$(mktemp ${quoted(join(dir, `${event}.XXXXXX`))}) && cat >"$f" && mv "$f" "$f${REQUEST}"`;

/** Who answers a hook that may outlive them: their process id, how long a hook that may not ask after that process waits for
 *  its request to be seen, and what it prints once nobody can answer. A sandbox may refuse asking though they are there. */
export type Answerer = { readonly pid: number; readonly seenS: number; readonly gone: string };
/** Whether the answerer is still there, at each look: by its process where that could be asked after at the start, else by
 *  the request having been seen (`HookDialect.seen`). */
const stillThere = ({ pid, seenS, gone }: Answerer): { readonly start: string; readonly look: string } => {
  const over = `{ rm -f "$f${REQUEST}"; printf '%s' ${quoted(gone)}; exit 0; }`, asked = `kill -0 ${String(pid)} 2>/dev/null`;
  return {
    start: `k=; ${asked} && k=1; s=; e=$(($(date +%s)+${String(seenS)}))`,
    look: `if [ -n "$k" ]; then ${asked} || ${over}; elif [ -z "$s" ]; then if [ -f "$a${SEEN}" ]; then s=1; elif [ "$(date +%s)" -gt $e ]; then ${over}; fi; fi; `,
  };
};

type Quiet = { readonly heard: string; readonly unread: string; readonly late: string; readonly clock: string };
/** A wait for a sign within `quietS` that Briefy has taken the call (`ASKED`). With one it waits on for the answer (`w`), and
 *  with none the call is refused, so that no call goes on because time passed. */
const quietly = (quietS: number, { waitS, answers }: { readonly waitS: number; readonly answers: string }): Quiet => {
  const heard = `[ -f "$a${ASKED}" ] && w=1; `;
  return {
    heard, unread: untaken(answers, 'unread'),
    // A sign that comes as the clock ends counts too.
    late: `${heard}if [ -z "$w" ]; then rm -f "$f${REQUEST}"; ${untaken(answers, 'silent')}; elif [ $d -lt $l ]; then d=$l; else rm -f "$f${REQUEST}"; ${untaken(answers, 'unanswered')}; fi`,
    clock: `d=$(($(date +%s)+${String(quietS)})); w=; l=$((d+${String(waitS - quietS)}))`,
  };
};
/** …and, for a hook the CLI waits on, the wait for the answer, printed. `poll`: how often it looks at first — a
 *  card's wait on a worker, a room's answer that is ready at once — for `QUICK_S`, then every `SLOW_S`: each look
 *  starts a `sleep`, and a card nobody has answered yet must not start one every 10 ms.
 *
 *  **The wait ends with the CLI that started it** (row 41, 2026-10-01). A room's CLI killed under a hook left this
 *  loop polling for ever, handed to launchd — one was found 7 h 41 min old, starting 100 `sleep`s a second. So
 *  the loop ends by its own clock, read at every look, `BEFORE_S` ahead of `timeoutS`, and takes its request back. It does
 *  not ask after the CLI: the sandbox refuses `kill -0` even to a live parent.
 *
 *  **Only the answer to the request it wrote** (task row 116): the hook keeps its request, and prints an answer only
 *  where the daemon's copy of what it judged is that request; one taken from under it, or left unanswered, is
 *  `giveUp`. The answer is read before the request goes — its going is what tells the daemon to take the answer back.
 *
 *  `quietS`, for a session with no sandbox: how long it waits for a sign that Briefy has taken its call (`quietly`). */
const waiting = (dir: string, event: Hook['hook_event_name'], poll: string, o: { readonly timeoutS: number; readonly quietS?: number | undefined; readonly ended?: true; readonly answerer?: Answerer }): string => {
  const quick = Math.max(1, Math.round(QUICK_S / Number(poll)));
  const answers = answersOf(dir);
  const there = o.answerer === undefined ? null : stillThere(o.answerer);
  // A request folder that is gone is a run that was closed.
  const fail = o.answerer === undefined ? giveUp(answers, event) : `{ o=${quoted(o.answerer.gone)}; [ -d ${quoted(dir)} ] && { o=$(cat ${quoted(join(answers, HELD))} 2>/dev/null); [ -n "$o" ] || o=${quoted(HELD_REASON)}; }; printf '%s' "$o"; exit 0; }`;
  const waitS = Math.max(1, o.timeoutS - BEFORE_S), over = `rm -f "$f${REQUEST}"; ${fail}`;
  const { heard, unread, late, clock } = o.quietS === undefined ? { heard: '', unread: fail, late: over, clock: `d=$(($(date +%s)+${String(waitS)}))` } : quietly(o.quietS, { waitS, answers });
  const look = `${there?.look ?? ''}n=$((n+1)); [ "$(date +%s)" -lt $d ] || { ${late}; }; if [ $n -gt ${String(quick)} ]; then sleep ${SLOW_S}; else sleep ${poll}; fi`;
  return [
    // `ended`: a wait its CLI may end itself — its dialog answered at the Mac — takes its request back as it goes, so the
    // card it raised comes down at once (`watchHooks` hears the request go).
    ...(o.ended === true ? [`trap '[ -n "$f" ] && rm -f "$f${REQUEST}"; exit 1' TERM INT HUP`] : []),
    `{ r=$(cat) && f=$(mktemp ${quoted(join(dir, `${event}.XXXXXX`))}) && printf '%s' "$r" >"$f" && mv "$f" "$f${REQUEST}"; }${there === null ? '' : ' 2>/dev/null'} || ${unread}`,
    `a=${quoted(answers)}/\${f##*/}; n=0; ${clock}`,
    ...(there === null ? [] : [there.start]),
    `while [ ! -f "$a${ANSWER}" ]; do ${heard}[ -f "$f${REQUEST}" ] || ${unread}; ${look}; done`,
    // An answer that could not be read is none, never an empty one.
    `o=$(cat "$a${ANSWER}") && j=$(cat "$a${JUDGED}") || j=; rm -f "$f${REQUEST}"`,
    `[ -n "$j" ] && [ "$j" = "$r" ] || ${unread}`,
    `printf '%s' "$o"${ANSWERED.has(event) ? ` || ${reasoned(HELD_REASON)}` : ''}`,
  ].join('; ');
};

/** How long a CLI waits on a worker's hook, in seconds: on a card where the event takes an answer. */
const timeoutFor = (event: HookEvent): number => (ANSWERED.has(event) ? Math.ceil(WORKER.askTimeoutMs / MS_PER_S) + PTY.hookSlackS : PTY.hookPlainS);

export const commandFor = (dir: string, event: HookEvent, answerer?: Answerer): string => (ANSWERED.has(event) ? waiting(dir, event, POLL_S, { timeoutS: timeoutFor(event), ...(answerer === undefined ? {} : { answerer }) }) : writing(dir, event));

/** A hook handler as a CLI's settings carry one. */
type Handler = Readonly<Record<string, unknown>>;

/** The most whole seconds a timer takes. A CLI that takes a limit this long gets it for the hook of a call, which its own
 *  clock ends: that clock refuses the call. */
export const LONGEST_S = 2_147_483;
/** Said with the hook of a call to a CLI that knows it: a hook that fails refuses the call. */
export const REFUSES = 'block';
const commandHook = (event: HookEvent, command: string, timeout: number): Handler => ({ type: 'command', command, ...(event === 'PreToolUse' ? { timeout: LONGEST_S, onFailure: REFUSES } : { timeout }) });

/** An event's handlers: its command, and for the tool call the wall's own beside it (`wall-hook.ts`, task row 106). */
const handlersFor = (event: HookEvent, command: Handler, wall: readonly Handler[]): readonly Handler[] => (event === 'PreToolUse' ? [command, ...wall] : [command]);

/** The settings a vendor CLI takes on its command line: every hook a command into `dir`, plus whatever else the
 *  adapter wants said there — and the wall's HTTP hook beside the tool call's, where the CLI runs outside the jail; then
 *  `own`, the hooks of yours it runs beside them. */
export const hookSettings = (dir: string, extra: Readonly<Record<string, unknown>> = {}, wall: readonly Handler[] = [], own: Hooks = {}): string =>
  JSON.stringify({ ...extra, hooks: joinedHooks([Object.fromEntries(HOOK_EVENTS.map((event) => [event, [{ hooks: handlersFor(event, commandHook(event, commandFor(dir, event), timeoutFor(event)), wall) }]])), own]) });

/** The command a room's hook runs for `event`, writing into `dir` and waiting on its answer — the one every CLI's
 *  room installs, however it installs its hooks (a flag for one, a file in its home for another). */
export const roomHookCommand = (dir: string, event: Hook['hook_event_name'], o: RoomAsks = {}): string => waiting(dir, event, PTY.roomPollS, { timeoutS: roomWaitFor(event, o), ...(event === 'PreToolUse' && o.reads !== undefined ? { quietS: QUIET_S } : {}), ...(asksOn(event, o) ? { ended: true as const } : {}) });

/** How long a room's hook for `event` waits: a permission dialog a card may answer waits as long as a card does
 *  (`asks`), every other hook the moment a busy daemon is allowed. */
/** A dialog a card may answer waits as long as a card does (`WORKER.askTimeoutMs`), plus the slack any card's hook has;
 *  its dialog stays answerable at the Mac all the while. */
const ROOM_ASK_S = Math.ceil(WORKER.askTimeoutMs / MS_PER_S) + PTY.hookSlackS;
const asksOn = (event: Hook['hook_event_name'], o: RoomAsks): boolean => (o.asks === true && event === 'PermissionRequest') || (asksOnCard(o.reads) && event === 'PreToolUse');
export const roomWaitFor = (event: Hook['hook_event_name'], o: RoomAsks): number => (asksOn(event, o) && o.reads?.cardOutlasts !== true ? Math.min(ROOM_ASK_S, o.reads?.hookEndsS ?? ROOM_ASK_S) : event === 'PreToolUse' && o.reads !== undefined ? PTY.askedHookS : PTY.roomHookS);
/** `asks`: its permission dialog is also a card (`PermissionAnswer`), for a CLI whose hook is proven to settle it. */
export type RoomAsks = { readonly asks?: boolean; /** How its calls are read where it runs with no sandbox: one that is asked about may wait for a card of Briefy's, and the rest wait for nothing. */ readonly reads?: Pick<SessionReads, 'record' | 'cardOutlasts' | 'hookEndsS'> | undefined };

/** A room's hooks (`ROOM_EVENTS`) as the settings a flag carries — and the wall's beside the tool call's, as above.
 *  `o.asks`: its permission dialog is also a card (`RoomAsks`). */
export const roomHookSettings = (dir: string, extra: Readonly<Record<string, unknown>> = {}, wall: readonly Handler[] = [], o: RoomAsks = {}): string =>
  JSON.stringify({ ...extra, hooks: Object.fromEntries(ROOM_EVENTS.map((event) => [event, [{ hooks: handlersFor(event, commandHook(event, roomHookCommand(dir, event, o), roomWaitFor(event, o)), wall) }]])) });

export type HookWatch = { readonly close: () => void };

/** A request as the room's own event: its payload through the CLI's dialect, under the event its file is named by. */
const hookIn = (bytes: Buffer, name: string, dialect: HookDialect): Hook | null => {
  const raw = attempt((): unknown => JSON.parse(bytes.toString('utf8')));
  const parsed = raw.ok ? hookSchema.safeParse(dialect.read(name.slice(0, name.indexOf('.')), raw.value)) : null;
  return parsed?.success === true ? parsed.data : null;
};

/** Written whole: to a new pending file (`wx` never opens a link), then renamed, so the other side never reads half a
 *  file. For a folder the writer owns; into one a jail writes the daemon goes through `jailWritten`. */
export const writeWhole = (path: string, text: string | Uint8Array): void => {
  const pending = pendingOf(path);
  writeFileSync(pending, text, { flag: 'wx' });
  renameSync(pending, path);
};

/** Watches `dir`: every name `list` returns is handled once, in `list`'s order — and `gone` told of each once it is no
 *  longer listed. fs.watch first, a sweep behind it, so a lost notification costs a poll and never a hung worker. The
 *  hooks' channel and the browser asks' (T5, `browser-asks.ts`) are both this. One look at a time: a notification
 *  that lands during a look starts the next one when it ends. `dir` is there already: its side made it. */
export const watchNamed = (dir: string, list: () => readonly string[] | Promise<readonly string[]>, handle: (name: string) => Promise<void>, gone?: (name: string) => void): HookWatch => {
  const seen = new Set<string>();
  let [looking, again, closed] = [false, false, false];
  const look = async (): Promise<void> => {
    const present = await list();
    if (closed) return;
    // A name that is gone may come round again (mktemp's space is finite): forget it, or the next hook to draw it hangs.
    for (const name of seen) {
      if (present.includes(name)) continue;
      seen.delete(name);
      gone?.(name);
    }
    for (const name of present) {
      if (seen.has(name)) continue;
      seen.add(name);
      void tryCatch(() => handle(name)).then((done) => { if (!done.ok) log(`${name} in ${dir} was not handled: ${done.error.message}`); });
    }
  };
  const sweep = (): void => {
    again = looking;
    if (looking) return;
    looking = true;
    void tryCatch(look).then((looked) => {
      if (!looked.ok) log(`a look at ${dir} failed: ${looked.error.message}`);
      looking = false;
      if (again) sweep();
    });
  };
  const watcher = attempt((): FSWatcher => watch(dir, sweep));
  const timer = setInterval(sweep, PTY.hookPollMs);
  timer.unref();
  sweep();
  return {
    close: () => {
      closed = true;
      clearInterval(timer);
      if (watcher.ok) watcher.value.close();
    },
  };
};

/** Watches `dir`; `on` is given every parsed event, with when its hook wrote it, and returns the answer for one that
 *  takes an answer, null for the rest. **In a room null is an answer too** (`pass`): every hook there waits, and is
 *  answered with nothing — the tool call goes on to the CLI's own permissions — and a request nobody can read is
 *  passed the same way, never refused for the developer's own agent, but for a tool call of a session with no sandbox
 *  (`judged`), which only Briefy's reading of it guards. */
/** An answer in its CLI's words: a tool call's decision, or words for the model where its prompt hook carries them. */
const answerText = (answer: HookAnswer | HookContext | PermissionAnswer | null, dialect: HookDialect): string => {
  if (answer === null) return '';
  if ('permission' in answer) return dialect.permission?.(answer.permission) ?? '';
  return 'context' in answer ? (dialect.context?.(answer.context) ?? '') : dialect.answer(answer);
};

type Unanswered = 'deny' | 'pass' | 'judged';
/** What a waiting hook's request that nobody can read is answered: a worker's tool call is refused, and so is that of a session
 *  whose calls are read here (`judged`); any other hook of a session is passed. */
const unreadable = (name: string, unanswered: Unanswered): HookAnswer | null => {
  if (unanswered === 'deny') return { permissionDecision: 'deny', permissionDecisionReason: 'the hook sent something briefy could not read' };
  return unanswered === 'judged' && name.startsWith('PreToolUse.') ? { permissionDecision: 'deny', permissionDecisionReason: UNTAKEN.unread } : null;
};

export const watchHooks = (dir: string, on: (hook: Hook, at: number, waiting?: Waiting) => Promise<HookAnswer | HookContext | PermissionAnswer | null>, unanswered: Unanswered = 'deny', dialect: HookDialect = OWN): HookWatch => {
  const answers = answersOf(dir);
  const requests = jailWritten(dir);
  foldersMade(dir);
  mkdirSync(answers, { recursive: true });
  writeWhole(join(answers, HELD), dialect.answer(HELD_ANSWER));
  for (const [why, permissionDecisionReason] of Object.entries(UNTAKEN)) writeWhole(join(answers, why), dialect.answer({ permissionDecision: 'deny', permissionDecisionReason }));
  const stemOf = (name: string): string => join(answers, name.slice(0, -REQUEST.length));
  /** The requests whose answer is still being decided: a card may be up for one. */
  const deciding = new Map<string, AbortController>();
  /** A request gone is its hook done: what was written for it goes too, and anything still deciding it stops. */
  const takeBack = (name: string): void => {
    deciding.get(name)?.abort();
    deciding.delete(name);
    for (const end of [ANSWER, JUDGED, SEEN, ASKED]) rmSync(`${stemOf(name)}${end}`, { force: true });
  };
  return watchNamed(
    dir,
    () => requests.names((name) => name.endsWith(REQUEST)),
    async (name) => {
      // Read once, as bytes: what is judged is what is echoed back, to the byte — the jail's own file and no other
      // (`jailWritten`). Taken before it could be read, its hook refuses a tool call by itself (`giveUp`).
      const read = await requests.read(name);
      if (!read.ok) {
        log(`${name} in ${dir} was not read, so its event is not told: ${read.error.message}`);
        return;
      }
      const bytes = read.value.bytes;
      if (dialect.seen === true) writeWhole(`${stemOf(name)}${SEEN}`, '');
      const parsed = hookIn(bytes, name, dialect);
      // A room's hooks all wait; a worker's, only the tool call's.
      const waits = unanswered !== 'deny' || [...ANSWERED].some((event) => name.startsWith(`${event}.`));
      // A request the schema cannot read is still a hook waiting on its answer: a tool call is refused with the
      // reason, so the CLI's own prompt never fills the silence; anything else is dropped (R20 review).
      const decided = new AbortController();
      deciding.set(name, decided);
      const answer = parsed !== null ? await on(parsed, read.value.stat.mtimeMs, { signal: decided.signal, asked: () => { if (!decided.signal.aborted) writeWhole(`${stemOf(name)}${ASKED}`, ''); } }) : waits ? unreadable(name, unanswered) : null;
      if (deciding.get(name) === decided) deciding.delete(name);
      if (!waits) {
        await requests.remove(name);
        return;
      }
      // What was judged first, then the answer: the hook waits on the answer and prints it only for the request it wrote.
      writeWhole(`${stemOf(name)}${JUDGED}`, bytes);
      writeWhole(`${stemOf(name)}${ANSWER}`, answerText(answer, dialect));
      // A hook that gave up while a card was out left nobody to read these.
      if (!(await requests.has(name))) takeBack(name);
    },
    takeBack,
  );
};
