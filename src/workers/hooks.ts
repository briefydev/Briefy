// The facts are the hooks (M17 17.2, plan.md 7.8 D3): a vendor CLI on a pseudo-terminal is a picture, and
// nothing is scraped from it. What the worker *did* arrives through the CLI's own hook events — a session
// started, a tool is about to run, the turn stopped, a notification — each a shell command the CLI runs with the
// event's JSON on stdin. That command runs inside the jail, where the daemon's socket is out of reach, so the
// channel is a directory both sides can see: the hook writes the event to a file and renames it whole; the
// daemon watches the directory. A hook that needs an answer (the tool call, which is a card) waits for the
// answer the daemon writes for its request and prints it, which is how the vendor's own prompt never appears: the
// card lands first, and the hook's verdict is the CLI's. The answers lie where the jail reads and never writes
// (`answersOf`, task row 116).
import { randomBytes } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher, type Stats } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { PTY, WORKER } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { attempt, type Result } from '../core/result.js';
import { quoted } from '../core/shell.js';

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
 *  hook already paid — and a daemon that cannot answer in `PTY.roomHookS` lets the CLI go on without it. */
export const ROOM_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopFailure', 'SessionEnd'] as const;
export type HookEvent = (typeof ROOM_EVENTS)[number];

// Codex declares the transcript a nullable string (its `pre-tool-use.command.input` schema, CLI 0.166.0): a null read as
// unreadable would refuse every call a Codex worker makes.
const base = { transcript_path: z.string().nullish().transform((path) => path ?? ''), session_id: z.string().optional() };
const call = { tool_name: z.string(), tool_input: z.unknown() };

/** The events, parsed rather than trusted: a field the CLI stops sending becomes a default, never a crash. */
const hookSchema = z.discriminatedUnion('hook_event_name', [
  z.object({ hook_event_name: z.literal('SessionStart'), ...base, source: z.string().default('') }),
  z.object({ hook_event_name: z.literal('UserPromptSubmit'), ...base, prompt: z.string().default('') }),
  z.object({ hook_event_name: z.literal('PreToolUse'), ...base, ...call, agent_id: z.string().optional(), tool_use_id: z.string().optional() }),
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
export type HookDialect = { readonly read: (event: string, raw: unknown) => unknown; readonly answer: (a: HookAnswer) => string; /** Words for the model, where this CLI's prompt hook is proven to carry them. */ readonly context?: (words: string) => string; /** A permission dialog's answer, where this CLI's hook is proven to settle it (`PermissionAnswer`). */ readonly permission?: (behavior: PermissionAnswer['permission']) => string };

/** **A room's permission dialog, answered from a card** (owner 2026-12-02: an agent's question never reached the phone):
 *  the CLI draws its own dialog while its `PermissionRequest` hook waits, and the hook's decision settles it — measured on
 *  Claude Code 2.1.333: the dialog stood at the Mac all through a 20 s wait, and the hook's `allow` closed it ("Allowed by
 *  PermissionRequest hook"); answered at the Mac first, the CLI ended the hook with a signal it could trap. */
export type PermissionAnswer = { readonly permission: 'allow' | 'deny' };
const permissionJson = (behavior: PermissionAnswer['permission']): string => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior } } });
const OWN: HookDialect = { read: (_event, raw) => raw, answer: answerJson, context: contextJson, permission: permissionJson };

/** The events whose answer decides something: the tool call's. */
const ANSWERED: ReadonlySet<string> = new Set<HookEvent>(['PreToolUse']);
const REQUEST = '.req';
const ANSWER = '.ans';
/** The request as the daemon judged it, beside its answer (task row 116). */
export const JUDGED = '.judged';
/** The refusal a hook says when it cannot stand behind an answer, in its CLI's words: written beside the answers when
 *  the daemon starts watching. */
export const HELD = 'held';
const HELD_ANSWER: HookAnswer = { permissionDecision: 'deny', permissionDecisionReason: 'briefy held this call back: its request was changed or taken before briefy answered it, or briefy did not answer in time — try it again' };
const PENDING = '.tmp';
const POLL_S = '0.05';
/** A hook looks at its own pace this long — the daemon answers most at once — then every `SLOW_S`: each look is a
 *  `sleep` process, and 100 a second for an hour of a card nobody answers is a core's worth of forks. */
const QUICK_S = 1;
const SLOW_S = '0.25';
/** A hook gives up this long before its CLI's own timeout would end it: what a timeout leaves is the CLI's, and the
 *  first CLI lets a tool call go on past a hook it timed out (task row 116). Two seconds: the clock it reads counts
 *  whole ones, and a loaded machine is slow to start each look. */
const BEFORE_S = 2;
const MS_PER_S = 1000;

/** **Where the daemon answers a worker's hooks** (task row 116, 2026-10-10): under `paths.answers`, in a folder named by
 *  the worker's own home — the one its hooks' folder `facts` lies in. The answers lay beside the requests, in a folder the
 *  jail writes: a hijacked agent's own background command could write "allow" before the daemon did, change a request
 *  before the daemon read it, or take it away so the wait ran out and the call went on. This folder the jail reads and
 *  never writes (`JailSpec.answers`), and nothing above it is the jail's to move or replace. */
export const answersOf = (facts: string): string => join(paths.answers, basename(dirname(facts)));

/** What a hook does when it cannot stand behind an answer — its request changed, taken, or not answered in time: a tool
 *  call is refused, in its CLI's words (`HELD`), or, with not even those to read, by the first CLI's blocking exit; any
 *  other event goes on without one, as it always did. */
const giveUp = (answers: string, event: string): string => (ANSWERED.has(event) ? `{ cat ${quoted(join(answers, HELD))} 2>/dev/null || exit 2; exit 0; }` : 'exit 1');

/** The shell each hook runs: its stdin to a file, renamed whole so the watcher never reads half of it. POSIX sh,
 *  because the CLI picks the shell. */
const writing = (dir: string, event: Hook['hook_event_name']): string => `f=$(mktemp ${quoted(join(dir, `${event}.XXXXXX`))}) && cat >"$f" && mv "$f" "$f${REQUEST}"`;

/** …and, for a hook the CLI waits on, the wait for the answer, printed. `poll`: how often it looks at first — a
 *  card's wait on a worker, a room's answer that is ready at once — for `QUICK_S`, then every `SLOW_S`: each look
 *  starts a `sleep`, and a card nobody has answered yet must not start one every 10 ms.
 *
 *  **The wait ends with the CLI that started it** (row 41, 2026-10-01). A room's CLI killed under a hook left this
 *  loop polling for ever, handed to launchd — one was found 7 h 41 min old, starting 100 `sleep`s a second. A live
 *  CLI ends a hook at `timeoutS`; so the loop gives up `BEFORE_S` ahead of that, by the clock once its quick looks are
 *  done — a count of looks ran a second past it, each `sleep` slower to start than it sleeps (task row 116) — taking its
 *  request back. Timed, not signalled: the jail refuses `kill -0` even to a live parent, so asking after the CLI would
 *  have ended every card at once (measured, 2026-10-01).
 *
 *  **Only the answer to the request it wrote** (task row 116): the hook keeps its request, and prints an answer only
 *  where the daemon's copy of what it judged is that request; one taken from under it, or left unanswered, is
 *  `giveUp`. The answer is read before the request goes — its going is what tells the daemon to take the answer back. */
const waiting = (dir: string, event: Hook['hook_event_name'], poll: string, o: { readonly timeoutS: number; readonly ended?: true }): string => {
  const quick = Math.max(1, Math.round(QUICK_S / Number(poll)));
  const answers = answersOf(dir);
  const fail = giveUp(answers, event);
  const look = `n=$((n+1)); if [ $n -gt ${String(quick)} ]; then [ "$(date +%s)" -lt $d ] || { rm -f "$f${REQUEST}"; ${fail}; }; sleep ${SLOW_S}; else sleep ${poll}; fi`;
  return [
    // `ended`: a wait its CLI may end itself — its dialog answered at the Mac — takes its request back as it goes, so the
    // card it raised comes down at once (`watchHooks` hears the request go).
    ...(o.ended === true ? [`trap '[ -n "$f" ] && rm -f "$f${REQUEST}"; exit 1' TERM INT HUP`] : []),
    `{ r=$(cat) && f=$(mktemp ${quoted(join(dir, `${event}.XXXXXX`))}) && printf '%s' "$r" >"$f" && mv "$f" "$f${REQUEST}"; } || ${fail}`,
    `a=${quoted(answers)}/\${f##*/}; n=0; d=$(($(date +%s)+${String(Math.max(1, o.timeoutS - BEFORE_S))}))`,
    `while [ ! -f "$a${ANSWER}" ]; do [ -f "$f${REQUEST}" ] || ${fail}; ${look}; done`,
    `o=$(cat "$a${ANSWER}"); j=$(cat "$a${JUDGED}"); rm -f "$f${REQUEST}"`,
    `[ "$j" = "$r" ] || ${fail}`,
    `printf '%s' "$o"`,
  ].join('; ');
};

const timeoutFor = (event: HookEvent): number => (ANSWERED.has(event) ? Math.ceil(WORKER.askTimeoutMs / MS_PER_S) + PTY.hookSlackS : PTY.hookPlainS);

const commandFor = (dir: string, event: HookEvent): string => (ANSWERED.has(event) ? waiting(dir, event, POLL_S, { timeoutS: timeoutFor(event) }) : writing(dir, event));

/** A hook handler as a CLI's settings carry one. */
type Handler = Readonly<Record<string, unknown>>;

/** An event's handlers: its command, and for the tool call the wall's own beside it (`wall-hook.ts`, task row 106). */
const handlersFor = (event: HookEvent, command: Handler, wall: readonly Handler[]): readonly Handler[] => (event === 'PreToolUse' ? [command, ...wall] : [command]);

/** The settings a vendor CLI takes on its command line: every hook a command into `dir`, plus whatever else the
 *  adapter wants said there — and the wall's HTTP hook beside the tool call's, where the CLI runs outside the jail. */
export const hookSettings = (dir: string, extra: Readonly<Record<string, unknown>> = {}, wall: readonly Handler[] = []): string =>
  JSON.stringify({ ...extra, hooks: Object.fromEntries(HOOK_EVENTS.map((event) => [event, [{ hooks: handlersFor(event, { type: 'command', command: commandFor(dir, event), timeout: timeoutFor(event) }, wall) }]])) });

/** The command a room's hook runs for `event`, writing into `dir` and waiting on its answer — the one every CLI's
 *  room installs, however it installs its hooks (a flag for one, a file in its home for another). */
export const roomHookCommand = (dir: string, event: Hook['hook_event_name']): string => waiting(dir, event, PTY.roomPollS, { timeoutS: PTY.roomHookS });

/** How long a room's hook for `event` waits: a permission dialog a card may answer waits as long as a card does
 *  (`asks`), every other hook the moment a busy daemon is allowed. */
/** A dialog a card may answer waits as long as a card does (`WORKER.askTimeoutMs`), plus the slack any card's hook has;
 *  its dialog stays answerable at the Mac all the while. */
const ROOM_ASK_S = Math.ceil(WORKER.askTimeoutMs / MS_PER_S) + PTY.hookSlackS;
const asksOn = (event: HookEvent, o: RoomAsks): boolean => o.asks === true && event === 'PermissionRequest';
const roomWaitFor = (event: HookEvent, o: RoomAsks): number => (asksOn(event, o) ? ROOM_ASK_S : PTY.roomHookS);
/** `asks`: its permission dialog is also a card (`PermissionAnswer`), for a CLI whose hook is proven to settle it. */
type RoomAsks = { readonly asks?: boolean };

/** A room's hooks (`ROOM_EVENTS`) as the settings a flag carries — and the wall's beside the tool call's, as above.
 *  `o.asks`: its permission dialog is also a card (`RoomAsks`). */
export const roomHookSettings = (dir: string, extra: Readonly<Record<string, unknown>> = {}, wall: readonly Handler[] = [], o: RoomAsks = {}): string =>
  JSON.stringify({ ...extra, hooks: Object.fromEntries(ROOM_EVENTS.map((event) => [event, [{ hooks: handlersFor(event, { type: 'command', command: waiting(dir, event, PTY.roomPollS, { timeoutS: roomWaitFor(event, o), ...(asksOn(event, o) ? { ended: true as const } : {}) }), timeout: roomWaitFor(event, o) }, wall) }]])) });

export type HookWatch = { readonly close: () => void };

/** The request files in `dir`, oldest first: two hooks that fire together still arrive in the order they landed. */
const requests = (dir: string): readonly string[] => {
  const listed = attempt(() => readdirSync(dir));
  if (!listed.ok) return [];
  return listed.value
    .filter((name) => name.endsWith(REQUEST))
    .map((name) => ({ name, at: attempt(() => statSync(join(dir, name)).mtimeMs) }))
    .sort((a, b) => (a.at.ok ? a.at.value : 0) - (b.at.ok ? b.at.value : 0))
    .map((e) => e.name);
};

/** A file a jail wrote, read only where it is a plain file with one name: never through a link or from a pipe. */
export const readOwn = (path: string): Result<{ readonly bytes: Buffer; readonly stat: Stats }, Error> => attempt(() => {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error(`${path} is not a plain file`);
    return { bytes: readFileSync(fd), stat };
  } finally {
    closeSync(fd);
  }
});

/** The file at `path` as the schema reads it, or null: unreadable, not JSON, not the shape. */
export const readShaped = <T>(path: string, schema: z.ZodType<T>): T | null => {
  const read = readOwn(path);
  const text = read.ok ? { ok: true as const, value: read.value.bytes.toString('utf8') } : read;
  const json = text.ok ? attempt((): unknown => JSON.parse(text.value)) : text;
  const parsed = json.ok ? schema.safeParse(json.value) : null;
  return parsed?.success === true ? parsed.data : null;
};

/** A request as the room's own event: its payload through the CLI's dialect, under the event its file is named by. */
const hookIn = (bytes: Buffer, name: string, dialect: HookDialect): Hook | null => {
  const raw = attempt((): unknown => JSON.parse(bytes.toString('utf8')));
  const parsed = raw.ok ? hookSchema.safeParse(dialect.read(name.slice(0, name.indexOf('.')), raw.value)) : null;
  return parsed?.success === true ? parsed.data : null;
};

const PENDING_BYTES = 6;
/** Written whole: to a new pending file, never through a link, then renamed, so the other side never reads half a file. */
export const writeWhole = (path: string, text: string | Uint8Array): void => {
  const pending = `${path}.${randomBytes(PENDING_BYTES).toString('hex')}${PENDING}`;
  const fd = openSync(pending, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW);
  try {
    writeFileSync(fd, text);
  } finally {
    closeSync(fd);
  }
  renameSync(pending, path);
};

/** Watches `dir`: every name `list` returns is handled once, in `list`'s order — and `gone` told of each once it is no
 *  longer listed. fs.watch first, a sweep behind it, so a lost notification costs a poll and never a hung worker. The
 *  hooks' channel and the browser asks' (T5, `browser-asks.ts`) are both this. */
export const watchNamed = (dir: string, list: () => readonly string[], handle: (name: string) => Promise<void>, gone?: (name: string) => void): HookWatch => {
  mkdirSync(dir, { recursive: true });
  const seen = new Set<string>();
  const sweep = (): void => {
    const present = list();
    // A name that is gone may come round again (mktemp's space is finite): forget it, or the next hook to draw it hangs.
    for (const name of seen) {
      if (present.includes(name)) continue;
      seen.delete(name);
      gone?.(name);
    }
    for (const name of present) {
      if (seen.has(name)) continue;
      seen.add(name);
      void handle(name);
    }
  };
  const watcher = attempt((): FSWatcher => watch(dir, sweep));
  const timer = setInterval(sweep, PTY.hookPollMs);
  timer.unref();
  sweep();
  return {
    close: () => {
      clearInterval(timer);
      if (watcher.ok) watcher.value.close();
    },
  };
};

/** Watches `dir`; `on` is given every parsed event, with when its hook wrote it, and returns the answer for one that
 *  takes an answer, null for the rest. **In a room null is an answer too** (`pass`): every hook there waits, and is
 *  answered with nothing — the tool call goes on to the CLI's own permissions — and a request nobody can read is
 *  passed the same way, never refused for the developer's own agent. */
/** An answer in its CLI's words: a tool call's decision, or words for the model where its prompt hook carries them. */
const answerText = (answer: HookAnswer | HookContext | PermissionAnswer | null, dialect: HookDialect): string => {
  if (answer === null) return '';
  if ('permission' in answer) return dialect.permission?.(answer.permission) ?? '';
  return 'context' in answer ? (dialect.context?.(answer.context) ?? '') : dialect.answer(answer);
};

/** `signal`: the request went before its answer — its hook gave up, or its CLI ended it — so nothing waits on it now. */
export const watchHooks = (dir: string, on: (hook: Hook, at: number, signal?: AbortSignal) => Promise<HookAnswer | HookContext | PermissionAnswer | null>, unanswered: 'deny' | 'pass' = 'deny', dialect: HookDialect = OWN): HookWatch => {
  const answers = answersOf(dir);
  mkdirSync(answers, { recursive: true });
  writeWhole(join(answers, HELD), dialect.answer(HELD_ANSWER));
  const stemOf = (name: string): string => join(answers, name.slice(0, -REQUEST.length));
  /** The requests whose answer is still being decided: a card may be up for one. */
  const deciding = new Map<string, AbortController>();
  /** A request gone is its hook done: what was written for it goes too, and anything still deciding it stops. */
  const takeBack = (name: string): void => {
    deciding.get(name)?.abort();
    deciding.delete(name);
    for (const end of [ANSWER, JUDGED]) rmSync(`${stemOf(name)}${end}`, { force: true });
  };
  return watchNamed(
    dir,
    () => requests(dir),
    async (name) => {
      const path = join(dir, name);
      // Read once, as bytes: what is judged is what is echoed back, to the byte. Taken before it could be read, its hook
      // refuses a tool call by itself (`giveUp`).
      const read = readOwn(path);
      if (!read.ok) return;
      const bytes = read.value.bytes;
      const parsed = hookIn(bytes, name, dialect);
      // A room's hooks all wait; a worker's, only the tool call's.
      const waits = unanswered === 'pass' || [...ANSWERED].some((event) => name.startsWith(`${event}.`));
      // A request the schema cannot read is still a hook waiting on its answer: a tool call is refused with the
      // reason, so the CLI's own prompt never fills the silence; anything else is dropped (R20 review).
      const decided = new AbortController();
      deciding.set(name, decided);
      const answer = parsed !== null ? await on(parsed, read.value.stat.mtimeMs, decided.signal) : waits && unanswered === 'deny' ? { permissionDecision: 'deny' as const, permissionDecisionReason: 'the hook sent something briefy could not read' } : null;
      if (deciding.get(name) === decided) deciding.delete(name);
      if (!waits) {
        rmSync(path, { force: true });
        return;
      }
      // What was judged first, then the answer: the hook waits on the answer and prints it only for the request it wrote.
      writeWhole(`${stemOf(name)}${JUDGED}`, bytes);
      writeWhole(`${stemOf(name)}${ANSWER}`, answerText(answer, dialect));
      // A hook that gave up while a card was out left nobody to read these.
      if (!existsSync(path)) takeBack(name);
    },
    takeBack,
  );
};
