// The raw worker's tools (R3: tools are data): read, write, edit, list, run — each confined to the worktree,
// each passing the same permission gate as a vendor's tool would — and `report`, which ends the leg.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { onAbort } from '../core/abort.js';
import { RAW } from '../core/budgets.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { inside, LIST_ARGS, LIST_BYTES, listedPaths, filesUnder, filePage, readText, readWindow, WALK, type FilePage } from '../core/files.js';
import { killGroup } from '../core/shell.js';
import { toJsonSchema } from '../core/schema.js';
import { hiddenOver, knownSaidHidden } from '../core/secrets.js';
import { secretsKnown } from '../providers/keys.js';
import type { ToolSpec } from '../providers/types.js';
import { denialOf, type Decision, type PermissionRequest, type SpawnOptions } from './adapter.js';
import { commandClock, type CommandClock } from './command-clock.js';
import { daemonGit } from './daemon-git.js';
import { describePermission, heldBy } from './describe.js';
import { spawnEnv, workerEnv } from './env.js';
import { filterOutput, withoutAnsi } from './filter.js';
import { GOAL_SPECS, goalInputOf, NO_GOALS } from './goal-tools.js';
import type { Jail } from './jail.js';
import { refusedWords } from './jail-calls.js';
import { execOff } from './spawn-off.js';
import { onDiskSoFar } from './jail-paths.js';
import { workerOutputJsonSchema } from './report.js';
import { writeOwnFile } from './rules-files.js';
import { guardRefusal } from './tool-calls.js';

const MAX_BUFFER = 8_000_000;
const LIST_LIMIT = 400;
/** How long output may still drain once sh has exited. An owned front line may leave a background job holding its
 *  pipe open; an unowned worker command ends its group instead. */
const DRAIN_MS = 200;

export type RawTool = {
  readonly spec: ToolSpec;
  /** The card this call would raise, or null for a read. */
  readonly permission: (input: Record<string, unknown>, cwd: string, jail?: Jail) => PermissionRequest | null;
  readonly handler: (input: Record<string, unknown>, ctx: ToolContext) => Promise<Result<string, string>>;
  /** A file tool's, as the jail's lines are asked of its path. */
  readonly touch?: Touch;
};
type Touch = 'read' | 'write' | 'search';

/** Where a tool runs and inside what — and the browser its task holds (T5). */
/** What an open worker's command runs with beside its environment (`SpawnOptions.asYou`). `clock`: its time limit, which
 *  stands still while a push of its is asked about. `over`: the environment it is laid over. */
type OwnEnv = (clock: CommandClock, over: Readonly<Record<string, string>>) => Promise<Readonly<Record<string, string>>>;
type ToolContext = Pick<SpawnOptions, 'cwd' | 'jail' | 'port' | 'browser' | 'egress' | 'leg'> & { readonly ownEnv?: OwnEnv | undefined; /** Named even where there is none: left out, a command would run without it unsaid. */ readonly terminal: SpawnOptions['terminal'] };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** **Where a file tool's path is on disk, and only where this worker may touch it.** The jail's own lines are asked of the
 *  real place, as every other route asks them (`jail-calls.ts`), and the bytes then move inside the jail (`inJail`); with
 *  no jail there are none, and the real place must be in the worktree. */
const placeOf = (o: Pick<SpawnOptions, 'cwd' | 'jail'>, path: string, touch: Touch): Result<string, string> => {
  const full = inside(o.cwd, path === '' ? '.' : path);
  if (!full.ok) return full;
  const at = onDiskSoFar(full.value);
  const { reads, writes, searches } = o.jail.rules;
  // Of the path as written, for the links it goes through, and of the very place acted on: a link swapped between the two
  // walks is judged by where it led.
  const rule = { read: reads, write: writes, search: searches }[touch], allowed = rule(full.value) && rule(at);
  return allowed && (o.jail.backend !== 'off' || inside(onDiskSoFar(o.cwd), at).ok) ? ok(at) : err(refusedWords(o.jail.rules, { path: at, how: touch }));
};

type FileTool = {
  readonly name: string;
  readonly description: string;
  readonly shape: z.ZodRawShape;
  /** The card a call raises; null for a read. */
  readonly card: 'Edit' | 'Write' | null;
  readonly touch: Touch;
  readonly then: (full: string, input: Record<string, unknown>, ctx: ToolContext) => Promise<Result<string, string>>;
};

/** A file read or written by a process inside the jail, so a link swapped in after `placeOf` still meets its lines. */
const inJail = async (ctx: ToolContext, script: string, full: string, o: { readonly input?: string; readonly maxBuffer?: number } = {}): Promise<Result<string, string>> => {
  const { file, args } = ctx.jail.wrap('/bin/sh', ['-c', script, 'sh', full]);
  const r = await tryCatch(() => execOff(file, args, { cwd: ctx.cwd, env: spawnEnv(ctx), maxBuffer: o.maxBuffer ?? MAX_BUFFER, ...(o.input === undefined ? {} : { input: o.input }) }));
  if (r.ok) return ok(r.value.stdout);
  const said: unknown = Reflect.get(r.error, 'stderr');
  return err(typeof said === 'string' && said.trim() !== '' ? said.trim() : r.error.message);
};
const readIn = (ctx: ToolContext, full: string): Promise<Result<string, string>> => (ctx.jail.backend === 'off' ? readText(full) : inJail(ctx, 'cat -- "$1"', full));
const writeIn = async (ctx: ToolContext, full: string, text: string): Promise<Result<string, string>> => {
  if (ctx.jail.backend !== 'off') return inJail(ctx, 'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"', full, { input: text });
  const r = await tryCatch(async () => {
    await mkdir(dirname(full), { recursive: true });
    await writeOwnFile(full, text);
  });
  return r.ok ? ok('') : err(r.error.message);
};

/** Every file tool: a `path` inside the worktree, the card its kind raises, then its own work on the resolved path. */
const fileTool = (t: FileTool): RawTool => ({
  spec: { name: t.name, description: t.description, inputSchema: toJsonSchema(z.object({ path: z.string(), ...t.shape })) },
  permission: (input, cwd, jail) => (t.card === null ? null : describePermission(t.card, { file_path: str(input['path']) }, cwd, jail ?? '')),
  touch: t.touch,
  // The place as it is now, asked again of the input a card may have edited, and the one acted on.
  handler: (input, ctx) => {
    const at = placeOf(ctx, str(input['path']), t.touch);
    return at.ok ? t.then(at.value, input, ctx) : Promise.resolve(at);
  },
});

/** A file whole where one window holds it, else the window asked for, headed by where it stands and where the rest starts. */
const windowSaid = (text: string, from: number, char: number): string => {
  const w = readWindow(text, from, char);
  if (w.from === 1 && char === 0 && w.next === undefined) return text.trimEnd();
  const more = w.next === undefined ? '' : `; more from from_line ${String(w.next)}${w.nextChar === undefined ? '' : ` from_char ${String(w.nextChar)}`}`;
  return `[lines ${String(w.from)}-${String(w.to)} of ${String(w.lines)}${more}]\n${w.text}`;
};

/** Any part of a file: whole where it fits one read, else a window of numbered lines saying where the next starts. */
const readTool = fileTool({
  name: 'read_file',
  description: 'Read a file in the worktree (path relative to it). A long file comes in windows of numbered lines from `from_line` (default 1), each saying the line to read from next, and the character in it where one line is longer than a window.',
  shape: { from_line: z.number().int().positive().optional(), from_char: z.number().int().nonnegative().optional() },
  card: null,
  touch: 'read',
  then: async (full, input, ctx) => {
    const r = await readIn(ctx, full);
    return r.ok ? ok(windowSaid(r.value, typeof input['from_line'] === 'number' ? input['from_line'] : 1, typeof input['from_char'] === 'number' ? input['from_char'] : 0)) : r;
  },
});

/** Why a write is refused where it would put the placeholder a read showed over the secret it stands for. */
const HIDDEN_OVER = 'not written: this file holds a secret that reads back as [secret hidden], and this text would write that placeholder over it — change the lines around it with edit_file instead';

const writeTool = fileTool({
  name: 'write_file',
  description: 'Create or overwrite a file in the worktree.',
  shape: { content: z.string() },
  card: 'Write',
  touch: 'write',
  then: async (full, input, ctx) => {
    const before = await readIn(ctx, full);
    if (before.ok && hiddenOver(before.value, str(input['content']), secretsKnown())) return err(HIDDEN_OVER);
    const r = await writeIn(ctx, full, str(input['content']));
    return r.ok ? ok(`wrote ${str(input['path'])}`) : r;
  },
});

const editTool = fileTool({
  name: 'edit_file',
  description: 'Replace one exact occurrence of `old` with `new` in a file.',
  shape: { old: z.string(), new: z.string() },
  card: 'Edit',
  touch: 'write',
  then: async (full, input, ctx) => {
    const r = await readIn(ctx, full);
    if (!r.ok) return r;
    const [oldText, newText] = [str(input['old']), str(input['new'])];
    const count = r.value.split(oldText).length - 1;
    if (oldText === '' || count !== 1) return err(`old text must occur exactly once (found ${String(count)})`);
    if (hiddenOver(r.value, newText, secretsKnown())) return err(HIDDEN_OVER);
    // A replacer, never a pattern: `$$`, `$&` and `$'` in the new text are text.
    const w = await writeIn(ctx, full, r.value.replace(oldText, () => newText));
    return w.ok ? ok(`edited ${str(input['path'])}`) : w;
  },
});

/** The listing as a process inside the jail makes it: git's own where the folder is in a checkout, else a walk that
 *  leaves out what the daemon's walk does (`core/files.ts WALK`), to the same depth. */
const LISTING = `cd -- "$1" || exit 1; if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then git ${LIST_ARGS.join(' ')} .; else find . -mindepth 1 -maxdepth ${String(WALK.maxDepth + 1)} \\( -name '.*' ${[...WALK.skip].map((name) => `-o -name ${name}`).join(' ')} \\) -prune -o ! -type d -print0; fi`;
/** A path as `find` prints it under `.`, without that lead. */
const fromHere = (path: string): string => (path.startsWith('./') ? path.slice('./'.length) : path);

/** **One page of the files under a folder the worker chose, listed where a program its folder names can do no more than
 *  the worker can**: inside the jail, as the other file tools move their bytes; with no jail, through the daemon's one
 *  door into a worker's tree (`daemonGit`). */
const listIn = async (ctx: ToolContext, full: string, from: number): Promise<Result<FilePage, string>> => {
  if (ctx.jail.backend === 'off') return ok(filePage(await filesUnder(full, full, (root, args, maxBuffer) => daemonGit(root, args, { raw: true, maxBuffer })), from, LIST_LIMIT));
  const listed = await inJail(ctx, LISTING, full, { maxBuffer: LIST_BYTES });
  return listed.ok ? ok(filePage(listedPaths(listed.value).map(fromHere).sort(), from, LIST_LIMIT)) : listed;
};

const listTool = fileTool({
  name: 'list_files',
  description: 'List files under a directory of the worktree (path, default "."; files git ignores left out), a page at a time from `from` (default 0).',
  shape: { from: z.number().int().nonnegative().optional() },
  card: null,
  touch: 'search',
  then: async (full, input, ctx) => {
    const page = await listIn(ctx, full, typeof input['from'] === 'number' ? input['from'] : 0);
    return page.ok ? ok([...page.value.files, ...(page.value.next === undefined ? [] : [`[${String(page.value.files.length)} of ${String(page.value.total)} files shown; more from from ${String(page.value.next)}]`])].join('\n')) : page;
  },
});

/** An owner's hold on a command: `stop` ends its whole group (its time limit runs out), `close` once it has ended. */
export type Owned = { readonly stop: () => void; readonly close: () => Promise<void> };

/** A shell command in `cwd`, inside the jail, with the scrubbed environment — a worker's own, port and all, or the
 *  developer's (`harness/shell.ts`); stdout and stderr filtered, failures as `err`. Every command gets a detached group
 *  and finishes its cleanup before the caller can close the transcript. execFile cannot create a process group. An
 *  owned line delegates cleanup to its owner; an unowned command ends its group even on normal exit. */
/** The last line of a command's output that `runCommand` stopped at its limit, `RAW.toolTimeoutMs` where none was given. */
export const TIMED_OUT = 'stopped at its time limit';
/** …and of one whose turn was stopped while it ran (`signal`). */
const TURN_STOPPED = 'stopped with its turn';

export const runCommand = (cwd: string, command: string, jail: Jail, o: { readonly env?: Readonly<Record<string, string>>; readonly own?: (child: ChildProcess) => Owned; readonly ms?: number; /** The clock `ms` runs on, for a caller that holds it. */ readonly clock?: CommandClock; readonly signal?: AbortSignal | undefined; /** The output as its reader is shown it; absent, filtered and cut. */ readonly shown?: (output: string) => Promise<string> } = {}): Promise<Result<string, string>> => new Promise((resolve) => {
  const { file, args } = jail.wrap('/bin/sh', ['-c', command]);
  const child = spawn(file, [...args], { cwd, env: { ...(o.env ?? workerEnv()) }, detached: true });
  const owned = o.own?.(child);
  const output = { stdout: '', stderr: '' };
  const bytes = { stdout: 0, stderr: 0 };
  let why = '';
  let finished = false;
  let stopping = Promise.resolve();
  const stop = (): void => {
    stopping = stopping.then(async () => {
      const stopped = await tryCatch(async () => { if (owned === undefined) await killGroup(child, 'SIGKILL'); else owned.stop(); });
      if (!stopped.ok) {
        why = `could not stop command group: ${stopped.error.message}`;
        child.stdout.destroy(); child.stderr.destroy();
        finish(null, null);
      }
    });
  };
  const uncap = (o.clock ?? commandClock()).start(o.ms ?? RAW.toolTimeoutMs, () => {
    why = TIMED_OUT;
    stop();
  });
  const detach = onAbort(o.signal, () => { why = TURN_STOPPED; stop(); });
  child.once('exit', () => {
    if (owned === undefined) stop();
    setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, DRAIN_MS);
  });
  const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (finished) return;
    finished = true;
    uncap();
    detach();
    void stopping.then(async () => {
      const closed = await tryCatch(async () => owned?.close());
      if (!closed.ok) why = `could not stop command group: ${closed.error.message}`;
      const ending = why || (signal === null ? `exit ${String(code)}` : `ended by ${signal}`);
      const shown = o.shown ?? ((text: string) => Promise.resolve(filterOutput(text)));
      resolve(code === 0 && why === ''
        ? ok(await shown(`${output.stdout}${output.stderr === '' ? '' : `\n${output.stderr}`}`))
        : err(await shown(`${output.stdout}\n${output.stderr}\n${ending}`)));
    });
  };
  for (const stream of ['stdout', 'stderr'] as const) child[stream].setEncoding('utf8').on('data', (text: string) => {
    if (bytes[stream] > MAX_BUFFER) return;
    bytes[stream] += Buffer.byteLength(text);
    output[stream] += text;
    if (bytes[stream] <= MAX_BUFFER) return;
    output[stream] = output[stream].slice(0, MAX_BUFFER);
    why = `${stream} maxBuffer length exceeded`;
    stop();
  });
  child.once('error', (e: NodeJS.ErrnoException) => {
    why = e.code ?? e.message;
    finish(null, null);
  });
  child.once('close', finish);
});

/** **An output too long to show is kept whole beside the worktree**, in the worker's own temporary folder, where no commit
 *  can take it, and the answer says where. Secrets are hidden before it is written, and it is written inside the jail, as
 *  the file tools write. */
const keptWhole = (ctx: ToolContext) => async (output: string): Promise<string> => {
  const text = knownSaidHidden(withoutAnsi(output), secretsKnown()), shown = filterOutput(text), { scratch } = ctx.jail;
  if (scratch === undefined || filterOutput(text, Number.POSITIVE_INFINITY).length <= RAW.toolOutputChars) return shown;
  const file = join(scratch, `output-${randomUUID()}.txt`);
  const kept = await inJail(ctx, 'cat > "$1"', file, { input: text });
  return kept.ok ? `[cut: only the start and the end are shown. The whole output is in ${file}; read the part you need with sed or grep]\n${shown}` : `[cut, and the whole output could not be kept: ${kept.error}]\n${shown}`;
};

/** The limit a call asked for, never past the longest one. */
const limitOf = (asked: unknown): { readonly ms?: number } => (typeof asked === 'number' && asked > 0 ? { ms: Math.min(asked, RAW.toolTimeoutMostMs) } : {});

const bashTool: RawTool = {
  spec: {
    name: 'bash',
    description: `Run a shell command in the worktree. It is stopped after ${String(RAW.toolTimeoutMs)} ms unless \`timeout_ms\` asks for longer, at most ${String(RAW.toolTimeoutMostMs)}. A long output shows its start and end, and says which file holds all of it.`,
    inputSchema: toJsonSchema(z.object({ command: z.string(), timeout_ms: z.number().int().positive().max(RAW.toolTimeoutMostMs).optional() })),
  },
  permission: (input, cwd, jail) => describePermission('Bash', { command: str(input['command']) }, cwd, jail ?? ''),
  handler: async (input, ctx) => {
    const clock = commandClock(), over = spawnEnv(ctx), own = await tryCatch(async () => ctx.ownEnv?.(clock, over));
    if (!own.ok) return err(`not run: ${own.error.message}`);
    return runCommand(ctx.cwd, str(input['command']), ctx.jail, { env: { ...over, ...own.value }, clock, shown: keptWhole(ctx), ...limitOf(input['timeout_ms']) });
  },
};

/** `report` carries the schema-shaped output; the loop ends when the model calls it. */
export const REPORT_TOOL: ToolSpec = { name: 'report', description: 'Finish the leg: hand back a report or a checkpoint in this exact shape.', inputSchema: workerOutputJsonSchema };

/** The three goal tools (T5): the same specs the SDK worker hosts, as raw tools. A worker whose spawn holds no
 *  browser — a test's — is told what a task with none is told. */
const goalTools: readonly RawTool[] = GOAL_SPECS.map((g) => ({
  spec: { name: g.name, description: g.description, inputSchema: toJsonSchema(z.object(g.shape)) },
  permission: (input) => g.permission(goalInputOf(input)),
  handler: async (input, ctx) => {
    if (ctx.browser === undefined) return ok(NO_GOALS);
    if (ctx.browser.gate() !== null && g.permission(goalInputOf(input)) !== null) return err('cannot drive in this raw worker: its tool loop cannot receive screenshots and answer browser continuations; use a worker CLI with those tools. No drive ran.');
    return ok(await g.run(ctx.browser, goalInputOf(input)));
  },
}));

export const RAW_TOOLS: readonly RawTool[] = [readTool, writeTool, editTool, listTool, bashTool, ...goalTools];

/** The input the handler runs with: what the user rewrote on the card (`e`), or the original. */
const editedInput = (decision: Decision, record: Record<string, unknown>): Record<string, unknown> =>
  typeof decision === 'object' && 'edit' in decision && typeof decision.edit === 'object' && decision.edit !== null ? Object.fromEntries(Object.entries(decision.edit)) : record;

/** Why a call is refused before any card goes up, or null: a guard behind `forbid`, or a place the jail keeps — a yes to the path as
 *  it is written is no yes to where it leads. */
const refusedFirst = (o: SpawnOptions, tool: RawTool, record: Record<string, unknown>): string | null => {
  const forbidden = o.forbid(tool.spec.name, record);
  if (forbidden !== null) return guardRefusal(forbidden);
  const path = str(record['path']);
  // A path written outside the worktree keeps its card, and its tool refuses it as before.
  if (tool.touch === undefined || !inside(o.cwd, path === '' ? '.' : path).ok) return null;
  const place = placeOf(o, path, tool.touch);
  return place.ok ? null : place.error;
};

/** What the gate is asked about a call, or null for nothing. With no sandbox to close a path, that is a file's content too. */
const requestOf = (o: SpawnOptions, tool: RawTool, record: Record<string, unknown>): PermissionRequest | null =>
  tool.permission(record, o.cwd, { ...o.jail, ...heldBy(o) }) ?? (o.asYou !== undefined && tool.touch === 'read' ? describePermission('Read', { file_path: str(record['path']) }, o.cwd, o.jail) : null);

/** Never rules and the jail's lines, then the permission gate, then the handler: the same order every worker gets. */
/** What the model reads back never holds a secret Briefy knows by where it came from (`keys.ts secretsKnown`). */
const unread = (r: Result<string, string>, known = secretsKnown()): Result<string, string> => (r.ok ? ok(knownSaidHidden(r.value, known)) : err(knownSaidHidden(r.error, known)));

export const callRawTool = async (o: SpawnOptions, name: string, input: unknown, ownEnv?: OwnEnv): Promise<Result<string, string>> => {
  const tool = RAW_TOOLS.find((t) => t.spec.name === name);
  if (!tool) return err(`unknown tool: ${name}`);
  const record: Record<string, unknown> = typeof input === 'object' && input !== null ? Object.fromEntries(Object.entries(input)) : {};
  const first = refusedFirst(o, tool, record);
  if (first !== null) return err(first);
  const card = requestOf(o, tool, record);
  const decision: Decision = card === null ? 'allow' : await o.onPermission(card);
  const refused = denialOf(decision);
  if (refused !== null) return err(refused);
  return unread(await tool.handler(editedInput(decision, record), { cwd: o.cwd, jail: o.jail, port: o.port, ownEnv, terminal: o.terminal, ...(o.leg === undefined ? {} : { leg: o.leg }), ...(o.egress === undefined ? {} : { egress: o.egress }), ...(o.browser === undefined ? {} : { browser: o.browser }) }));
};
