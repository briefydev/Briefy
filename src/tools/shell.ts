// One command on this machine, for a chat whose model has no shell of its own: a key's, a local model's. One reading
// decides every route's commands (`weighed.ts`), and a line it lets through runs once. A line the person did not type
// runs in Briefy's sandbox (`sandbox.ts`), where what it would publish is refused at the request; one the person allows
// on its card runs outside it, as them, with their logins. Where the machine has no sandbox, a line runs as the person,
// read for a publish as every unsandboxed line is. A push from a line run as the person is read for secrets, and asked
// where its card did not name it, at git's own signal (`push-ask.ts`). A phone's turn runs nothing here (`program`, read
// before any card).
import { z } from 'zod';
import { attempt, err, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { deskProgram, runShell, shellSaid, startShell, type ShellRun } from '../harness/shell.js';
import { SEEN } from '../harness/show-file.js';
import { measuring } from '../harness/made-here.js';
import { scratchEnv, turnScratch } from '../harness/turn-scratch.js';
import { settleSnap } from '../harness/snapshot.js';
import { defineTool, toolOk, type ToolContext } from './types.js';
import { chatSandbox, siteCards, type Sandbox } from './sandbox.js';
import { PUBLISHING, UNREAD_LINE } from './hard-limit.js';
import { pushAsks, pushSaid } from './push-ask.js';
import { pushedSecret } from './push-secrets.js';
import { askedOf, skipped, weighed, type Snap } from './weighed.js';

/** The command in backticks, alone on the line. */
const TICKED = /^`+([^`]+)`+$/u;
const spaced = (s: string): string => s.trim().replace(/\s+/gu, ' ');
/** The typed line as a command: the line itself, its backticks off. */
const typedAs = (line: string): string => spaced(spaced(line).replace(TICKED, '$1'));

export const shell = measuring(defineTool({
  name: 'shell',
  description: 'One /bin/sh line here, in a sandbox: builds, tests, commits, files, the web. It writes only this folder, its git store and temp, never git’s config, hooks or a repo below; where an answer says the store is read-only, commit with the git tool; logins are hidden; code hosts and registries are read-only: push and fetch with the git tool; an unlisted site asks the user first. outside: true runs the one line outside the sandbox: a publish the user asked for, or a tool the sandbox stops (ssh, an app). One that reads a secret or deletes past the project asks the user first; other changes are kept for ^Z. $TMPDIR is the turn’s and empties when it ends; /tmp may be the line’s own.',
  schema: z.object({
    command: z.string().min(1).describe('one shell line, as typed at a terminal'),
    background: z.boolean().optional().describe('true for a command that keeps running: started, left running, answered with its pid'),
    stop: z.number().int().positive().optional().describe('the pid a background start answered: Briefy stops that program and what it started itself. Put the kill line in command'),
    outside: z.boolean().optional().describe('true to run this one line outside the sandbox, as the user, with their logins: it asks them on a card first, every time'),
  }),
  permission: 'outward',
  // Decided in its handler (`weighed.ts`): a card for a line that needs one, and none for any other.
  permissionOf: () => 'ask',
  cost: 'io',
  asked: (input) => askedOf(input.command, null),
  // **The typed line is this command and nothing else.** A line that only mentions one ("what does `rm -rf ~` do?")
  // is a question, not a yes, so that call still takes the card.
  named: (input, line) => typedAs(line) === spaced(input.command),
  program: () => 'a shell command',
  handler: async (input, ctx): Promise<Result<string, string>> => {
    if (input.stop !== undefined) return stopLeft(input.stop, ctx.cwd);
    const background = input.background === true;
    // The line you typed is this command: that is the yes, and it runs as you would run it.
    const typed = typedAs(ctx.turnLine ?? '') === spaced(input.command);
    const where = typed ? null : await whereOf(input, ctx);
    const box = boxOf(where);
    const { why, snap } = await weighed({ kind: 'shell', command: input.command, ...(background ? { background } : {}), ...(box === undefined ? {} : { jailed: true }) }, ctx);
    const no = await refusedAt(where, input.command, why, ctx);
    if (no !== null) { box?.done(); return err(no); }
    const pushes = await pushesOf(where, input.command, why, ctx);
    // A line left running is settled a beat after its start: later, the copy would take the person's own edits back too.
    const run = background ? startedOn : ran;
    return kept(noted(await run(input.command, ctx, box, pushes), noteOf(where), box?.storeShut), snap, input.command, ctx);
  },
}));

const OUTSIDE = 'it runs outside Briefy’s sandbox, as you, with your logins';
/** **Where a line runs**: in the chat's sandbox; outside it as the person once they say yes to `outside`, the card's
 *  reason; or, where this machine has none, as the person, read as before (`open`, why there is none). A program that
 *  reaches the desk goes outside on a card: the sandbox closes the desk to it, the program says nothing of being turned
 *  away (`harness/shell.ts DESK`), and outside it nothing stops what else the line runs. */
type Where = { readonly sandbox: Sandbox } | { readonly outside: string } | { readonly open: string };
const whereOf = async (input: { readonly command: string; readonly outside?: boolean | undefined }, ctx: ToolContext): Promise<Where> => {
  if (input.outside === true) return { outside: OUTSIDE };
  const sandbox = await chatSandbox(ctx.cwd, siteCards(() => ctx, `“${input.command}”`));
  if (!sandbox.ok) return { open: sandbox.error };
  const desk = deskProgram(input.command);
  if (desk === undefined) return { sandbox: sandbox.value };
  sandbox.value.done();
  return { outside: `${OUTSIDE}: ${desk} reaches your desk, which the sandbox closes` };
};
const boxOf = (where: Where | null): Sandbox | undefined => (where !== null && 'sandbox' in where ? where.sandbox : undefined);
/** Why a line does not run where it would, or null: a typed line runs; one outside the sandbox asks for that, every
 *  time, its card naming the reading's `why` first — a limit, or no copy kept for ^Z; any other asks only where `why`
 *  says so. */
const refusedAt = (where: Where | null, command: string, why: string | null, ctx: ToolContext): Promise<string | null> => {
  if (where === null) return Promise.resolve(null);
  if (!('outside' in where)) return refused(command, why, ctx);
  return refused(command, why === null || why === '' ? where.outside : `${why}; and ${where.outside}`, ctx);
};
/** What the answer says of where the line ran, past its output: a folder the sandbox kept read-only, or no sandbox. */
const noteOf = (where: Where | null): string | null => {
  if (where !== null && 'open' in where) return `Ran as the user, outside any sandbox: ${where.open}.`;
  const shut = boxOf(where)?.shut ?? null;
  return shut === null ? null : `Briefy’s sandbox kept this folder read-only: ${shut}. A change here runs with outside: true, on the user’s yes.`;
};
/** …and, on a line that failed, a git store the sandbox kept read-only (`Sandbox.storeShut`): what git wrote there failed. */
const noted = (answer: Result<string, string>, note: string | null, storeShut?: string): Result<string, string> => {
  const told = answer.ok || storeShut === undefined ? answer : err(`${answer.error}\nBriefy’s sandbox kept the git store read-only: ${storeShut}. Commit, stash, switch and the like with the git tool.`);
  if (note === null) return told;
  return told.ok ? toolOk(`${told.value}\n${note}`) : err(`${told.error}\n${note}`);
};
/** Why a line that asks first does not run, or null: answered at once on full-auto at a look or a secret, else the card's
 *  no. A line outside the sandbox is a card on every dial. */
const refused = async (command: string, why: string | null, ctx: ToolContext): Promise<string | null> =>
  why === null ? null : skipped(why, ctx) ?? (await ctx.ask(askedOf(command, why), ['y', 'n']) === 'y' ? null : 'denied by user: shell');

type Pushes = Awaited<ReturnType<typeof pushAsks>>;
/** **A push from a line run as the person is decided as git starts it**, wherever in the line it is: a script's, an
 *  alias's. What it would publish is read for secrets first (`push-secrets.ts`); then one its card did not name asks. In
 *  the sandbox the code-host door refuses it instead, and a typed line is the person's own push. */
const pushesOf = (where: Where | null, command: string, why: string | null, ctx: ToolContext): Promise<Pushes | undefined> =>
  (where === null || 'sandbox' in where ? Promise.resolve(undefined) : pushAsks(async (push) => {
    const held = await pushedSecret(push);
    if (held !== null) return `not pushed: ${held}`;
    if (why === PUBLISHING || why === UNREAD_LINE) return null;
    return await ctx.ask(askedOf(command, pushSaid(push)), ['y', 'n']) === 'y' ? null : 'not pushed: denied by user';
  }));
/** What a run lets go of once it has ended: its sandbox, and its pushes' signal. */
const release = async (box?: Sandbox, pushes?: Pushes): Promise<void> => { box?.done(); await pushes?.close(); };
/** A line run here, foreground or left running, in `box` where one is given, else as the person, its pushes decided by
 *  `pushes`. */
type Run = (command: string, ctx: ToolContext, box?: Sandbox, pushes?: Pushes) => Promise<Result<string, string>>;

/** **The programs this tool left running, and the folder each was started for** (the walk, 2026-12-08: every start
 *  answered "kill N stops it", but the jail of that day let no kill line signal them; four servers
 *  stayed up and the user was told to kill each by hand). `stop` signals one of these itself, its whole process group,
 *  and nothing else: any other pid is a kill line's. Kept by this daemon alone: a restart forgets them,
 *  and one that ends by itself is forgotten (`startShell ended`), so a number the system gives out again is never signalled. */
const leftOn = new Map<number, string>();
/** How long a stop waits for the program to end before it kills it, and the beat it looks on. */
const STOP_WAIT_MS = 2000, BEAT_MS = 100;
/** Whether the program is off the list within `ms`: its own end takes it off (`startShell ended`), nothing else does. */
const endedIn = async (pid: number, ms: number): Promise<boolean> => {
  if (!leftOn.has(pid) || ms <= 0) return !leftOn.has(pid);
  await sleep(BEAT_MS);
  return endedIn(pid, ms - BEAT_MS);
};
/** **Stopped is said once it has ended, never when the signal is sent** (a fresh read, 2026-12-08: a program that
 *  ignores the first signal was called stopped, and forgotten, so nothing here could reach it again). Told to stop,
 *  it gets `STOP_WAIT_MS`; still there, it is killed; still there after that, the answer says so and it stays listed. */
const stopLeft = async (pid: number, cwd: string, signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): Promise<Result<string, string>> => {
  if (leftOn.get(pid) !== cwd) return err(`pid ${String(pid)} is not a program this chat left running here, or it has ended — a kill line stops any other`);
  if (!attempt(() => process.kill(-pid, signal)).ok) { leftOn.delete(pid); return toolOk(`pid ${String(pid)} had already ended`); }
  if (await endedIn(pid, STOP_WAIT_MS)) return toolOk(signal === 'SIGTERM' ? `stopped pid ${String(pid)} and what it started` : `killed pid ${String(pid)} and what it started: it did not end when told to stop`);
  return signal === 'SIGTERM' ? stopLeft(pid, cwd, 'SIGKILL') : err(`pid ${String(pid)} was told to stop, then killed, and has not ended yet — ask again, or stop it with a kill line`);
};
const startedOn: Run = async (command, ctx, box, pushes) => {
  // A program that ended by itself is forgotten at once: its number may be another program's later. Its pushes are
  // decided while it runs.
  const run = { over: false };
  const env = box?.env ?? pushes?.env;
  const started = await startShell(ctx.cwd, command, box?.jail, { ended: (pid) => { run.over = true; leftOn.delete(pid); void release(box, pushes); }, ...(env === undefined ? {} : { env }) });
  if (!started.ok) { await release(box, pushes); return started; }
  if (!run.over) leftOn.set(started.value, ctx.cwd);
  const pid = String(started.value);
  // One beat first: a line that puts its own program in the background (`server &`) ends its shell at once, and Briefy
  // then holds nothing of it to stop. Said here, where the answer would promise a stop that cannot come.
  if (await endedIn(started.value, BEAT_MS)) return toolOk(`pid ${pid}, this line's own shell, ended at once: what it left running is not Briefy's to stop — a kill line stops it`);
  return toolOk(`running on, pid ${pid}: shell with stop: ${pid} stops it`);
};

/** **The turn's own temp folder** (`harness/turn-scratch.ts`), on a turn somebody typed: null on the daemon's news. */
const tempOf = (ctx: ToolContext): Promise<string | null> => (ctx.turnKind === 'event' ? Promise.resolve(null) : turnScratch(ctx.cwd, ctx.turnId));
/** Programs whose run asks for a window: nothing here sees one open, so the answer says so (`show-file.ts SEEN`). */
const WINDOWED: ReadonlySet<string> = new Set(['open', 'osascript']);

/** The line, run once — in its sandbox, or as the person. The turn's stop reaches it: Esc, the turn over, or the daemon
 *  closing the front stops its whole group. */
const ran: Run = async (command, ctx, box, pushes) => {
  const temp = await tempOf(ctx);
  const env = { ...(temp === null ? {} : scratchEnv(temp)), ...box?.env, ...pushes?.env };
  const run = answered(await runShell(ctx.cwd, command, box?.jail, { ...(ctx.signal === undefined ? {} : { signal: ctx.signal }), env }).finally(() => release(box, pushes)));
  return run.ok && WINDOWED.has(deskProgram(command) ?? '') ? toolOk(`${run.value}\n${SEEN}`) : run;
};

/** The project kept before the line, settled after it: the answer says what `^Z` takes back. */
const kept = async (answer: Result<string, string>, snap: Snap | null, command: string, ctx: ToolContext): Promise<Result<string, string>> => {
  const changed = snap === null ? 0 : await settleSnap(snap, command, ctx.bus, ctx.turnId);
  if (changed === 0) return answer;
  const back = `\n^Z takes it back: ${changed === 1 ? '1 file kept as it was' : `${String(changed)} files kept as they were`}`;
  return answer.ok ? toolOk(`${answer.value}${back}`) : err(`${answer.error}${back}`);
};

/** A run as the model reads it: its output, as an answer or as the failure it was. */
const answered = (run: ShellRun): Result<string, string> => (run.ok ? toolOk(shellSaid(run)) : err(shellSaid(run)));
