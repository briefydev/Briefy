// One command on this machine, as the user (task row 84). Asked to keep the Mac awake for an hour, the front could
// only say what to type (the owner, 2026-10-07: "why is it unable to run the shell commands?"): none of its tools
// ran a program, and each vendor's own shell is off on purpose (the plan sessions in `src/providers`), because that
// one runs unasked. This is the `!` line's runner (`harness/shell.ts`) behind the card an outward act takes on
// every dial, showing the exact command, so a yes is a yes to what runs; the line the person typed being that very
// command is the yes already. Since task row 107 a look comes first: the command in a read-only jail, the card only
// where that jail turned something away. On the yes it runs as the person, with no jail, as a plain agent CLI runs a
// command it was allowed (the owner, 2026-11-30: "after you say yes, run the command freely"): a fixed list of desk
// allowances failed QuickTime driven by osascript. A phone's turn runs nothing here (`program`, read before any card).
import { z } from 'zod';
import { RAW } from '../core/budgets.js';
import { attempt, err, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { homedir } from 'node:os';
import { afterSleep, deskAlone, deskProgram, inlineProgram, lookFirst, losesOrReplaces, notTried, runShell, shellJail, shellSaid, startShell, type LineTurn, type Look, type ShellReach, type ShellRun } from '../harness/shell.js';
import { SEEN } from '../harness/show-file.js';
import { measuring } from '../harness/made-here.js';
import { toolCaches } from '../harness/typed-reach.js';
import { linePlaces, losesOnlyItsOwn } from '../harness/lost-places.js';
import { cacheEnv, scratchEnv, turnMade, turnScratch, turnTemps } from '../harness/turn-scratch.js';
import { nobodyTyped, unaskedWords } from '../harness/dispatch.js';
import { undoable } from '../harness/modes.js';
import { inForce } from '../harness/shadow.js';
import { playerOf } from '../harness/player.js';
import { settleSnap, takeSnap } from '../harness/snapshot.js';
import { describePermission } from '../workers/describe.js';
import type { Jail } from '../workers/jail.js';
import { defineTool, toolOk, type ToolContext } from './types.js';
import { judgedRun, REASONS } from './shell-judge.js';

const MINUTE_MS = 60_000;
/** "run …", "please run: …": the words a person puts before the command they mean. */
const RUN_LEAD = /^(?:please\s+)?run\s*:?\s+/iu;
/** The command in backticks, alone on the line. */
const TICKED = /^`+([^`]+)`+$/u;
/** **The way to Finder, said where `open` did not run** (a check, a no, or a turn nobody typed): the act that shows a
 *  file with no card. Said in the answer, at the moment the chat reached for `open`, not in this tool's description. */
export const SHOW_INSTEAD = 'act show puts a file in Finder with no card';
const showInstead = (command: string): string => (deskProgram(command) === 'open' ? ` — ${SHOW_INSTEAD}` : '');
const spaced = (s: string): string => s.trim().replace(/\s+/gu, ' ');
/** The typed line as a command: what is left once its lead word and backticks are off. */
const typedAs = (line: string): string => spaced(spaced(line).replace(RUN_LEAD, '').replace(TICKED, '$1'));
/** The card's question: the exact command, and that the yes runs it free. */
const runAsYou = (command: string): string => `run “${command}” as you, outside Briefy's jail, with your full reach?`;
/** The card of a line left running: the exact command, and that it outlives the turn. */
const startAsYou = (command: string): string => `start “${command}” as you, outside Briefy's jail, and leave it running?`;

export const shell = measuring(defineTool({
  name: 'shell',
  // A look is jailed; a yes (the card, the typed line, a line left running) runs the command with no jail at all.
  description: `One command on this machine, run by /bin/sh: tests, builds, files and media (ffmpeg), checking a claim before you make it (check: true — read-only, no internet, never a card), and machine administration (caffeinate, a port, a setting, a tool’s version). On a line the user typed, at auto-edits or above, it writes the project folder directly, and the temp folders and your tool caches as scratch, and reaches the public package registries; .git stays closed, a delete, a replace or a program written on the line runs after an undo snapshot of the project (^Z takes it back; a project too large to keep asks first), plain open, say, afplay and pgrep lines run with no card, a plain project command left running (background: true) starts with no card, and osascript, pbpaste, sudo, another host and recording always ask. At manual every write asks. Otherwise it runs read-only, localhost only, no app; what that turns away (a remote host, a write) goes on a card with the exact command, unless the line typed is that command, and on the yes runs as the user, outside the jail, with their full reach. Answers its output, or what it said where it failed. It is stopped after ${String(RAW.toolTimeoutMs / MINUTE_MS)} minutes (background: true says what keeps running). NOT for: git (git) · reading or finding repo files (read_file, search, list_files) · a web page (browser).`,
  schema: z.object({
    command: z.string().min(1).describe('one shell line, as typed at a terminal'),
    background: z.boolean().optional().describe('true for a command that keeps running: started, left running, answered with its pid'),
    check: z.boolean().optional().describe('true when the run only checks a claim for your answer: read-only, never a card, and with no internet, so leave it out of a line that fetches. What the jail turns away comes back to you, and nobody is asked'),
    stop: z.number().int().positive().optional().describe('the pid a background start answered: Briefy stops that program and what it started itself, with no card (a kill line runs in a jail that cannot signal it). Put the kill line in command'),
  }),
  permission: 'outward',
  // **A look first, a card only for more** (task row 107): a command is tried in a read-only jail, unasked, and asks to
  // run as you only where that jail turned something away (`harness/shell.ts lookFirst`). One that keeps running asks
  // in its handler too: none for a plain project command on the person's own line at auto-edits and above, as in the
  // foreground (the owner, 2026-11-30: `ffplay -ss 14` left running asked where a plain agent CLI did not).
  permissionOf: () => 'ask',
  cost: 'io',
  asked: (input) => (input.background === true ? startAsYou(input.command) : runAsYou(input.command)),
  // **The typed line is this command and nothing else.** A line that only mentions one ("what does `rm -rf ~` do?")
  // is a question, not a yes, so that call still takes the card.
  named: (input, line) => typedAs(line) === spaced(input.command),
  program: () => 'a shell command',
  handler: async (input, ctx): Promise<Result<string, string>> => {
    if (input.stop !== undefined) return stopLeft(input.stop, ctx.cwd);
    if (input.background === true) return leftRunning(input.command, ctx);
    // The line you typed is this command: that is the yes, and it runs as you.
    if (typedAs(ctx.turnLine ?? '') === spaced(input.command)) return approved(input.command, ctx);
    // `pgrep` alone reads the process list, which the jail hides, and reaches no network: a check runs it as it is, after
    // a plain `sleep` too (`sleep 2; pgrep -fl ffplay`, the fifth 17-job matrix's vplay).
    if (input.check === true) return await deskAlone(ctx.cwd, afterSleep(input.command)) === 'pgrep' ? approved(input.command, ctx) : withShow(checked(await lookFirst(ctx.cwd, input.command, 'look', { ...(await lineOf(ctx)), check: true })), input.command);
    return onTheDial(input.command, ctx);
  },
}));

/** **A line left running**: asked on every dial — but on the person's own line at auto-edits and above, a plain project
 *  command, which gets no card in the foreground either, starts with none in the jail that writes the project (network
 *  local, as in the foreground); a player of project files alone starts free, for its window and sound
 *  (`harness/shell.ts playerAlone`). The typed line that is the command, or the card's yes, starts it free. Each runs
 *  in its own process group, its pid answered, `stop` its stop. */
/** **The programs this tool left running, and the folder each was started for** (the walk, 2026-12-08: every start
 *  answered "kill N stops it", but a kill line runs in a jail that may not signal a program outside it; four servers
 *  stayed up and the user was told to kill each by hand). `stop` signals one of these itself, its whole process group,
 *  and nothing else: any other pid is a kill line's, which asks. Kept by this daemon alone: a restart forgets them,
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
  if (leftOn.get(pid) !== cwd) return err(`pid ${String(pid)} is not a program this chat left running here, or it has ended — a kill line stops any other, and asks`);
  if (!attempt(() => process.kill(-pid, signal)).ok) { leftOn.delete(pid); return toolOk(`pid ${String(pid)} had already ended`); }
  if (await endedIn(pid, STOP_WAIT_MS)) return toolOk(signal === 'SIGTERM' ? `stopped pid ${String(pid)} and what it started` : `killed pid ${String(pid)} and what it started: it did not end when told to stop`);
  return signal === 'SIGTERM' ? stopLeft(pid, cwd, 'SIGKILL') : err(`pid ${String(pid)} was told to stop, then killed, and has not ended yet — ask again, or stop it with a kill line, which asks`);
};
/** How a line left running starts: free, in the project's jail with no card, or on the card. */
const startedHow = async (command: string, ctx: ToolContext): Promise<Jail | 'free' | 'card'> => {
  if (typedAs(ctx.turnLine ?? '') === spaced(command)) return 'free';
  if (!(await plainHere(command, ctx))) return 'card';
  const player = await playerOf(ctx.cwd, command);
  if (player !== null) return player;
  const jail = await shellJail(ctx.cwd, 'project');
  return jail.ok ? jail.value : 'card';
};
const leftRunning = async (command: string, ctx: ToolContext): Promise<Result<string, string>> => {
  const how = await startedHow(command, ctx);
  if (how === 'card') {
    if (nobodyTyped(ctx)) return err(unaskedWords('shell', ctx));
    const judged = await judgedRun({ command, reason: REASONS.left, persons: personsDial(ctx) !== null, full: personsDial(ctx) === 'full-auto', kept: false, left: true }, ctx, async ({ free }) => { const how = free ? 'free' : await deskJail(ctx); return how === 'card' ? null : startedOn(command, ctx, how); });
    if (judged !== null) return judged;
    if (await ctx.ask(startAsYou(command), ['y', 'n']) !== 'y') return err('denied by user: shell');
  }
  return startedOn(command, ctx, how);
};
const startedOn = async (command: string, ctx: ToolContext, how: Jail | 'free' | 'card'): Promise<Result<string, string>> => {
  // A program that ended by itself is forgotten at once: its number may be another program's later.
  const run = { over: false };
  const started = await startShell(ctx.cwd, command, typeof how === 'string' ? undefined : how, (pid) => { run.over = true; leftOn.delete(pid); });
  if (!started.ok) return started;
  if (!run.over) leftOn.set(started.value, ctx.cwd);
  const pid = String(started.value);
  // One beat first: a line that puts its own program in the background (`server &`) ends its shell at once, and Briefy
  // then holds nothing of it to stop. Said here, where the answer would promise a stop that cannot come.
  if (await endedIn(started.value, BEAT_MS)) return toolOk(`pid ${pid}, this line's own shell, ended at once: what it left running is not Briefy's to stop — a kill line stops it, and asks`);
  return toolOk(`running on, pid ${pid}: shell with stop: ${pid} stops it`);
};

/** A line run as the dial says: free, asked at once, kept first, or tried in the jail first and asked where that was
 *  not enough. */
const onTheDial = async (command: string, ctx: ToolContext): Promise<Result<string, string>> => {
  // A player of project files needs its window and sound in the foreground too (`harness/player.ts`): the jail aborted ffplay.
  if (personsDial(ctx) !== null && await playerOf(ctx.cwd, command) === 'free') return approved(command, ctx);
  const reach = await reachOf(command, ctx);
  if (reach === 'snap') return snapped(command, ctx);
  if (reach === 'desk') return approved(command, ctx);
  if (reach === 'card') return withShow(await asYou(command, { run: null, needs: notTried(command) ?? LOSES_WHY }, ctx), command);
  const look = await lookFirst(ctx.cwd, command, reach, await lineOf(ctx));
  return look?.needs === null && look.run !== null ? answered(look.run) : withShow(await asYou(command, look, ctx), command);
};

/** **The dial gives the person's own line the project** (the owner, 2026-11-30, D1 and D3): at auto-edits and above,
 *  as the dial is in force (`shadow.ts inForce`), on a turn the person typed at their own composer — never a `briefy
 *  say` script's, an agent's or a phone's (`turnFrom`), never the daemon's news — a line writes the project folder,
 *  and one plain desk command (`harness/shell.ts deskAlone`) runs as them with no card. What git cannot take back gets
 *  today's read-only look, whose refusal is the card, where `modes.ts undoable` says a line loses something; a line
 *  `losesOrReplaces` reads, and below full-auto a program written on the line (`inlineProgram`), is a card at once:
 *  a look let `perl -i` fail with words it does not read as a refusal.
 *  A desk line that names a place past the project, or one it cannot place (`~`), is no plain desk command. */
const WRITES_ON: ReadonlySet<string> = new Set(['auto-edits', 'full-auto']);
const UNPLACED = /(?:^|[\s'"=:(])~/u;
/** The person's own line, at their own composer, with the dial in force at auto-edits or above: the dial's position. */
const personsDial = (ctx: ToolContext): string | null => {
  const dial = inForce(ctx.tasks.profile(), ctx.tasks.shadow().state);
  return ctx.turnKind === 'event' || ctx.turnFrom !== undefined || ctx.turnDoor === 'remote' || !WRITES_ON.has(dial) ? null : dial;
};
/** Said on the card of a line that deletes or replaces a file: what the look did not try. */
const LOSES_WHY = 'it may delete or replace a file, or runs a program written on the line, which git may not give back';
/** …where the project is past what an undo snapshot keeps (`harness/snapshot.ts`). */
const TOO_LARGE = `the project is too large to keep for ^Z, and ${LOSES_WHY}`;
/** `~` and `$HOME` spelled out, so the places a line names past the project are read as the shell will reach them. */
const HOME_SAID = /(^|[\s'"=:(])(?:~|\$HOME|\$\{HOME\})(?=\/|$|[\s'"):;|&])/gu;
/** **How far a line reaches, the person's scratch counted in** (the owner, 2026-11-30): the system temp folders and
 *  their tool caches (`harness/typed-reach.ts toolCaches`) are no place past the project for the dial's line. */
const reachOfLine = (command: string, ctx: ToolContext): ReturnType<typeof describePermission> =>
  describePermission('Bash', { command: command.replace(HOME_SAID, `$1${homedir()}`) }, ctx.cwd, { caches: toolCaches() });
/** A line that stays in the project or the person's scratch: it names no place past them, none it cannot place, no
 *  host, desk program, recorder or administrator. */
const placedHere = (command: string, ctx: ToolContext): boolean =>
  !UNPLACED.test(command.replace(HOME_SAID, '$1')) && !reachOfLine(command, ctx).blastRadius.includes('OUTSIDE') && notTried(command) === null;
/** **The turn's own temp folder** (`harness/turn-scratch.ts`), on a turn somebody typed: null on the daemon's news. */
const tempOf = (ctx: ToolContext): Promise<string | null> => (ctx.turnKind === 'event' ? Promise.resolve(null) : turnScratch(ctx.cwd, ctx.turnId));
/** **What each jailed line of the turn is given**: its temp folder as TMPDIR, and that folder and what the turn made in
 *  temp as the only temp places the jail writes (the review of #574: a program on the line emptied /tmp unasked), with
 *  its programs' caches in that folder too (`cacheEnv`). A line left running outlives the turn, and keeps the system's. */
const lineOf = async (ctx: ToolContext): Promise<LineTurn> => {
  const temp = await tempOf(ctx);
  return { signal: ctx.signal, ...(temp === null ? {} : { env: { ...scratchEnv(temp), ...cacheEnv(temp, toolCaches()) }, temps: turnTemps(ctx.cwd, ctx.turnId) }) };
};
/** What a line run free is told: the turn's folder as its temp folder, and the person's own caches. */
const freeEnv = async (ctx: ToolContext): Promise<Readonly<Record<string, string>>> => {
  const temp = await tempOf(ctx);
  return temp === null ? {} : scratchEnv(temp);
};
/** **A line kept first and run** (the owner, 2026-11-30: "an undo snapshot instead of a card"): the jail writes the
 *  project, the temp folders and the tool caches alone, and turns away the rest of the home (that refusal is the card),
 *  so where a line only reads matters to nothing ^Z keeps. What matters is what it deletes or writes over: only the
 *  project, the turn's own folder, what this turn's lines and edits made, or what lies below a tool cache
 *  (`lost-places.ts`). A host, a desk program, a recorder, an administrator or a place it cannot read is the card. */
const keptFirst = async (command: string, ctx: ToolContext): Promise<boolean> => {
  if (UNPLACED.test(command.replace(HOME_SAID, '$1')) || notTried(command) !== null) return false;
  const temp = await tempOf(ctx);
  return losesOnlyItsOwn(ctx.cwd, command, { own: turnMade(ctx.cwd, ctx.turnId), inside: toolCaches(), ...(temp === null ? {} : { temp }) });
};
/** What every line of the person's makes is the turn's own, for a later line to delete. */
const remember = async (command: string, ctx: ToolContext): Promise<void> => {
  const temp = await tempOf(ctx);
  const made = turnMade(ctx.cwd, ctx.turnId);
  for (const place of (await linePlaces(ctx.cwd, command, temp ?? undefined)).made) made.add(place);
};
/** **The dial's reach for a line** (the owner, 2026-11-30: "an undo snapshot instead of a card"): a line that may delete,
 *  replace, or run a program written on it inside the project is kept first and run (`snap`), as a plain agent CLI runs
 *  it unasked, but can still be taken back; one that deletes or writes over a place past the turn's own, a host, a
 *  desk program or a recorder is still a card. */
const reachOf = async (command: string, ctx: ToolContext): Promise<ShellReach | 'desk' | 'card' | 'snap'> => {
  const dial = personsDial(ctx);
  if (dial === null) return 'look';
  await remember(command, ctx);
  const loses = await losesOrReplaces(ctx.cwd, command);
  if (loses || (dial !== 'full-auto' && inlineProgram(command))) return await keptFirst(command, ctx) ? 'snap' : 'card';
  const req = reachOfLine(command, ctx);
  if (!undoable(req)) return 'look';
  const plain = !UNPLACED.test(command) && !req.blastRadius.includes('OUTSIDE') && await deskAlone(ctx.cwd, command) !== undefined;
  return plain ? 'desk' : 'project';
};

/** A plain project command, on the person's own line at auto-edits and above: one that writes the project or is a
 *  plain desk command in the foreground, with no card — never one that loses, replaces or runs a program on the line. */
const plainHere = async (command: string, ctx: ToolContext): Promise<boolean> =>
  personsDial(ctx) !== null && !inlineProgram(command) && placedHere(command, ctx) && !(await losesOrReplaces(ctx.cwd, command)) && undoable(reachOfLine(command, ctx));

/** **Kept, then run** in the jail that writes the project: what the jail turned away (the network, a place past the
 *  project) is the card as before, and a project too large to keep asks first. The snapshot is settled after the last
 *  run — the card's yes runs the line again, free — so `^Z` takes back what either run changed (the review of #568).
 *  The answer says `^Z` takes it back. */
const snapped = async (command: string, ctx: ToolContext): Promise<Result<string, string>> => {
  const snap = await takeSnap(ctx.cwd);
  if (snap === null) return withShow(await asYou(command, { run: null, needs: TOO_LARGE }, ctx), command);
  const look = await lookFirst(ctx.cwd, command, 'project', await lineOf(ctx));
  const ran = look?.needs !== null || look.run === null ? withShow(await asYou(command, look, ctx, true), command) : answered(look.run);
  const changed = await settleSnap(snap, command, ctx.bus, ctx.turnId);
  const back = changed === 0 ? '' : `\n^Z takes it back: ${changed === 1 ? '1 file kept as it was' : `${String(changed)} files kept as they were`}`;
  return ran.ok ? toolOk(`${ran.value}${back}`) : err(`${ran.error}${back}`);
};

/** **A check: what the read-only look said, and nobody asked.** The chat runs one to make an answer true ("I ran
 *  it"), and the user who asked a question is owed its answer, not a card. On the first exam run with the chat checking
 *  its claims (2026-11-29) a look the jail turned away raised "run … as you?" for a run that only confirmed an invoice
 *  number. So what the jail turns away goes back to the model, which checks another way or says it could not. */
const checked = (look: Look | null): Result<string, string> => {
  if (look === null) return err('a check needs the read-only jail, and this machine has none');
  if (look.run === null) return err(`${look.needs ?? ''}\n${CHECK_READS}`);
  // **A check that wrote** (matrix run 7, dclean, 2026-12-03): the read-only jail turned the write away (`/bin/sh` puts a
  // here document where the look keeps read-only), and the chat spent three calls on an error it could not read.
  // One that failed without a word (`curl -s`) is told the same: an exit code alone says nothing of why.
  const { run } = look, silent = !run.ok && /^(?:exit \S+)?$/u.test(run.output.trim());
  return look.needs === null && !silent ? answered(run) : err(`${shellSaid(run)}\n${CHECK_READS}`);
};

/** What a check the jail turned away is told. */
export const CHECK_READS = 'a check runs read-only, with no internet and no reach to your apps, and writes nothing, not even a here document: run the line without check for those.';

/** A refusal of `open` names the act that shows a file instead; anything that ran is answered as it ran. */
const withShow = (r: Result<string, string>, command: string): Result<string, string> => (r.ok ? r : err(`${r.error}${showInstead(command)}`));

/** It needs more than a look — or this machine has no jail to look in: asked, and never on a turn nobody typed. On the
 *  person's own line the judge reads it first (`shell-judge.ts`); `kept`: the project is kept for `^Z` already. */
const asYou = async (command: string, look: Look | null, ctx: ToolContext, kept = false): Promise<Result<string, string>> => {
  if (nobodyTyped(ctx)) return err(unaskedWords('shell', ctx));
  const reason = look === null ? REASONS.none : look.run === null ? REASONS.desk : REASONS.refused;
  const judged = await judgedRun({ command, reason, persons: personsDial(ctx) !== null, full: personsDial(ctx) === 'full-auto', kept }, ctx, ({ free }) => (free ? approved(command, ctx) : inTheDesk(command, ctx)));
  if (judged !== null) return judged;
  const why = look === null ? '' : ` It needs more than a read-only look — ${look.needs ?? ''}`;
  const yes = await ctx.ask(`${runAsYou(command)}${why}`, ['y', 'n']);
  if (yes !== 'y') return err(`denied by user: shell${lookSaid(look)}`);
  return approved(command, ctx);
};

/** Programs whose run asks for a window: nothing here sees one open, so the answer says so (`show-file.ts SEEN`). */
const WINDOWED: ReadonlySet<string> = new Set(['open', 'osascript']);

/** **The yes runs the command free**: as the person, in this folder, with no jail — as `!` runs a line they type.
 *  The turn's stop reaches the line: Esc, the turn over, or the daemon closing the front stops its whole group. */
const approved = async (command: string, ctx: ToolContext): Promise<Result<string, string>> => {
  const ran = answered(await runShell(ctx.cwd, command, undefined, { ...(ctx.signal === undefined ? {} : { signal: ctx.signal }), env: await freeEnv(ctx) }));
  return ran.ok && WINDOWED.has(deskProgram(command) ?? '') ? toolOk(`${ran.value}\n${SEEN}`) : ran;
};

/** **A judged line, in the desk jail** (`shell-judge.ts`): the project's jail with the window and app services, on the
 *  turn's own temp places — null where the jail still refused it (or there is none), and the card asks as before. */
const inTheDesk = async (command: string, ctx: ToolContext): Promise<Result<string, string> | null> => {
  const look = await lookFirst(ctx.cwd, command, 'project', { ...(await lineOf(ctx)), desk: true });
  return look?.needs !== null || look.run === null ? null : answered(look.run);
};
/** The desk jail for a judged line left running, or 'card' where this machine has none. */
const deskJail = async (ctx: ToolContext): Promise<Jail | 'card'> => {
  const jail = await shellJail(ctx.cwd, 'project', null, { desk: true });
  return jail.ok ? jail.value : 'card';
};

/** What the look found, for a no: what the jail turned away, or the address it never tried. */
const lookSaid = (look: Look | null): string => {
  if (look === null) return '';
  return look.run === null ? ` — ${look.needs ?? ''}` : ` — the read-only look said: ${shellSaid(look.run)}`;
};

/** A run as the model reads it: its output, as an answer or as the failure it was. */
const answered = (ran: ShellRun): Result<string, string> => (ran.ok ? toolOk(shellSaid(ran)) : err(shellSaid(ran)));
