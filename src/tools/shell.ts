// One command on this machine, as the user (task row 84), for a chat whose model has no shell of its own: a key's, a local
// model's. **It runs as the shell of an agent CLI runs** (the owner, 2026-12-15: "end its entire clumsiness"): one
// reading decides every route's commands (`weighed.ts`), and a line it lets through runs once, as the person. Before,
// each line was tried in a read-only jail, read by a second model, asked about, and run again. A phone's turn runs
// nothing here (`program`, read before any card).
import { z } from 'zod';
import { attempt, err, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { deskProgram, runShell, shellSaid, startShell, type ShellRun } from '../harness/shell.js';
import { ownHomeWall, type Jail } from '../workers/jail.js';
import { SEEN } from '../harness/show-file.js';
import { measuring } from '../harness/made-here.js';
import { scratchEnv, turnScratch } from '../harness/turn-scratch.js';
import { settleSnap } from '../harness/snapshot.js';
import { defineTool, toolOk, type ToolContext } from './types.js';
import { namesOwnHome, PUBLISHING, UNREAD_LINE } from './hard-limit.js';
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
  description: 'One command on this machine, run by /bin/sh as the user, in this folder: tests, builds, git, files and media (ffmpeg), the network, apps. Run what the work needs. One that publishes, spends, reads a secret, or deletes past the project asks the user first; what another deletes or replaces in the project is kept for ^Z, unless the project is too big to copy; for a command in the background, only what it changes as it starts. A command that names ~/.briefy runs with it read-only: a change to the settings or records there is the user’s to make. A command that keeps running goes with background: true. $TMPDIR is emptied when the turn ends.',
  schema: z.object({
    command: z.string().min(1).describe('one shell line, as typed at a terminal'),
    background: z.boolean().optional().describe('true for a command that keeps running: started, left running, answered with its pid'),
    stop: z.number().int().positive().optional().describe('the pid a background start answered: Briefy stops that program and what it started itself. Put the kill line in command'),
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
    const jail = typed ? undefined : wallFor(input.command, ctx.cwd);
    const { why, snap } = await weighed({ kind: 'shell', command: input.command, ...(background ? { background } : {}) }, ctx, jail !== undefined);
    const no = typed ? null : await refused(input.command, why, ctx);
    if (no !== null) return err(no);
    const pushes = await pushesOf(input.command, ctx, { typed, why });
    const walled = jail === undefined || pushes === undefined ? jail : wallFor(input.command, ctx.cwd, pushes.pairs);
    // A line left running is settled a beat after its start: later, the copy would take the person's own edits back too.
    if (background) return kept(await startedOn(input.command, ctx, walled, pushes), snap, input.command, ctx);
    return kept(await ran(input.command, ctx, walled, pushes), snap, input.command, ctx);
  },
}));

/** A line that names Briefy's own home runs with that home read-only, where this machine can wall it (`jail.ts`), with
 *  the push hook's git pairs inside the wall, which sets git's runtime config itself. */
const wallFor = (command: string, cwd: string, git?: readonly (readonly [string, string])[]): Jail | undefined => {
  const wall = namesOwnHome(cwd, command) ? ownHomeWall(git) : null;
  return wall?.ok === true ? wall.value : undefined;
};
type Pushes = Awaited<ReturnType<typeof pushAsks>>;
/** A line run here, foreground or left running, behind `jail` where one is given, its pushes asked by `pushes`. */
type Run = (command: string, ctx: ToolContext, jail?: Jail, pushes?: Pushes) => Promise<Result<string, string>>;
/** **A push is decided as git starts it**, wherever in the line it is: a script's, an alias's. What it would publish is
 *  read for secrets first (`push-secrets.ts`); then one nobody has answered for yet asks. None where the person typed
 *  the line: that is their own push. */
const pushesOf = (command: string, ctx: ToolContext, { typed, why }: { readonly typed: boolean; readonly why: string | null }): Promise<Pushes | undefined> =>
  (typed ? Promise.resolve(undefined) : pushAsks(async (push) => {
    const held = await pushedSecret(push);
    if (held !== null) return `not pushed: ${held}`;
    if (why === PUBLISHING || why === UNREAD_LINE) return null;
    return await ctx.ask(askedOf(command, pushSaid(push)), ['y', 'n']) === 'y' ? null : 'not pushed: denied by user';
  }));
/** Why a line that asks first does not run, or null: answered at once on full-auto at a look or a secret, else the card's no. */
const refused = async (command: string, why: string | null, ctx: ToolContext): Promise<string | null> =>
  why === null ? null : skipped(why, ctx) ?? (await ctx.ask(askedOf(command, why), ['y', 'n']) === 'y' ? null : 'denied by user: shell');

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
const startedOn: Run = async (command, ctx, jail, pushes) => {
  // A program that ended by itself is forgotten at once: its number may be another program's later. Its pushes ask
  // while it runs.
  const run = { over: false };
  const started = await startShell(ctx.cwd, command, jail, { ended: (pid) => { run.over = true; leftOn.delete(pid); void pushes?.close(); }, ...(pushes === undefined ? {} : { env: pushes.env }) });
  if (!started.ok) { await pushes?.close(); return started; }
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

/** The line, run once as the person, in this folder — behind `jail` where it names Briefy's own home. The turn's stop
 *  reaches it: Esc, the turn over, or the daemon closing the front stops its whole group. */
const ran: Run = async (command, ctx, jail, pushes) => {
  const temp = await tempOf(ctx);
  const env = { ...(temp === null ? {} : scratchEnv(temp)), ...pushes?.env };
  const run = answered(await runShell(ctx.cwd, command, jail, { ...(ctx.signal === undefined ? {} : { signal: ctx.signal }), env }).finally(() => pushes?.close()));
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
