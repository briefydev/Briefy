// One command on this machine, for a chat whose model has no shell of its own: a key's, a local model's. One reading
// decides every route's commands (`weighed.ts`), and a line it lets through runs once. A line the person did not type
// runs in Briefy's sandbox (`sandbox.ts`), where what it would publish is refused at the request; one the person allows
// on its card runs outside it, as them, with their logins. Where the machine has no sandbox, a line runs as the person,
// read for a publish as every unsandboxed line is. A push from a line run as the person is read for secrets, and asked
// where its card did not name it, at git's own signal (`push-ask.ts`). A phone's turn runs nothing here (`program`, read
// before any card).
import { z } from 'zod';
import { attempt, err, type Result } from '../core/result.js';
import { REPOS_CLOSED } from '../core/submodules.js';
import { sleep } from '../core/time.js';
import { cardRefused } from '../core/words.js';
import { deskProgram, runShell, shellSaid, startShell, type ShellRun } from '../harness/shell.js';
import { SEEN } from '../harness/show-file.js';
import { measuring } from '../harness/made-here.js';
import { scratchEnv, turnScratch } from '../harness/turn-scratch.js';
import { settleSnap } from '../harness/snapshot.js';
import { atPlan, defineTool, toolOk, type ToolContext } from './types.js';
import { saidAsYou } from './as-you.js';
import { commandClock, type CommandClock } from '../workers/command-clock.js';
import { chatSandbox, type Sandbox } from './sandbox.js';
import { siteCards } from './site-cards.js';
import { coversPushes, UNREAD_LINE } from './hard-limit.js';
import { pushAsks, pushSaid } from './push-ask.js';
import { pushedSecret } from './push-secrets.js';
import { askedOf, keptOnYes, skipped, weighed, type Snap } from './weighed.js';

/** The command in backticks, alone on the line. */
const TICKED = /^`+([^`]+)`+$/u;
const spaced = (s: string): string => s.trim().replace(/\s+/gu, ' ');
/** The typed line as a command: the line itself, its backticks off. */
const typedAs = (line: string): string => spaced(spaced(line).replace(TICKED, '$1'));

export const shell = measuring(defineTool({
  name: 'shell',
  description: 'One /bin/sh line here, in a sandbox: builds, tests, commits, files, the web. It writes only this folder, its git store and temp, never git’s config, hooks or a repo below; logins are hidden; code hosts and registries are read-only: push, fetch, add submodules, and commit where the store is read-only, with the git tool; an unlisted site asks the user first. outside: true runs the one line outside the sandbox: a publish the user asked for, or a tool the sandbox stops (ssh, an app). One that reads a secret or deletes past the project asks the user first; other changes are kept for ^Z. $TMPDIR holds files between lines until the turn ends.',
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
    const copy = snap ?? await keptOnYes(why, undefined, ctx), pushes = await pushesOf(where, input.command, why, ctx);
    const repos = await reposOf(box, input.command, ctx);
    // A line left running is settled a beat after its start: later, the copy would take the person's own edits back too.
    const run = background ? startedOn : ran;
    return kept(noted(await run(input.command, ctx, { box, asked: askedIn(where), pushes, repos }), noteOf(where), box), copy, input.command, ctx);
  },
}));

const OUTSIDE = 'it runs outside Briefy’s sandbox, as you, with your logins';
/** A line's cards for a site: the clock they hold, and what its answer says of them. */
type Asked = { readonly clock: CommandClock; readonly waited: () => string | null };
const LINE = 'line';
/** **Where a line runs**: in the chat's sandbox; outside it as the person once they say yes to `outside`, the card's
 *  reason; or, where this machine has none, as the person, read as before (`open`, why there is none). A program that
 *  reaches the desk goes outside on a card: the sandbox closes the desk to it, the program says nothing of being turned
 *  away (`harness/shell.ts DESK`), and outside it nothing stops what else the line runs. */
type Where = { readonly sandbox: Sandbox; readonly asked: Asked } | { readonly outside: string } | { readonly open: string };
const whereOf = async (input: { readonly command: string; readonly outside?: boolean | undefined }, ctx: ToolContext): Promise<Where> => {
  if (input.outside === true) return { outside: OUTSIDE };
  const clock = commandClock(), cards = siteCards(() => ctx, () => [{ id: LINE, command: input.command }], { hold: clock.hold });
  const turn = await tempOf(ctx), sandbox = await chatSandbox(ctx.cwd, cards.reach, turn === null ? {} : { turn: [turn] });
  saidAsYou(ctx, { jailed: sandbox.ok });
  if (!sandbox.ok) return { open: sandbox.error };
  const desk = deskProgram(input.command);
  if (desk === undefined) return { sandbox: { ...sandbox.value, done: () => { sandbox.value.done(); cards.over(LINE); } }, asked: { clock, waited: () => cards.waited(LINE) } };
  sandbox.value.done();
  return { outside: `${OUTSIDE}: ${desk} reaches your desk, which the sandbox closes` };
};
const askedIn = (where: Where | null): Asked | undefined => (where !== null && 'sandbox' in where ? where.asked : undefined);
const boxOf = (where: Where | null): Sandbox | undefined => (where !== null && 'sandbox' in where ? where.sandbox : undefined);
/** Why a line does not run where it would, or null: a typed line runs; one outside the sandbox asks for that, every
 *  time, its card naming the reading's `why` first — a limit, or no copy kept for ^Z; any other asks only where `why`
 *  says so. */
const refusedAt = async (where: Where | null, command: string, why: string | null, ctx: ToolContext): Promise<string | null> => {
  if (where === null) return null;
  const asks = !('outside' in where) ? why : why === null || why === '' ? where.outside : `${why}; and ${where.outside}`;
  const no = await refused(command, asks, ctx);
  if (no !== null) ctx.notRun?.();
  return no;
};
/** What the answer says of where the line ran, past its output: a folder the sandbox kept read-only, or no sandbox. */
const noteOf = (where: Where | null): string | null => {
  if (where !== null && 'open' in where) return `Ran as the user, outside any sandbox: ${where.open}.`;
  const shut = boxOf(where)?.shut ?? null;
  return shut === null ? null : `Briefy’s sandbox kept this folder read-only: ${shut}. A change here runs with outside: true, on the user’s yes.`;
};
/** …and, on a line that failed, what may have failed it: a git store the sandbox kept read-only (`Sandbox.storeShut`), and
 *  what a folder that did not answer in time left closed (`Sandbox.late`). */
const failedNotes = (box: Pick<Sandbox, 'storeShut' | 'late'> | undefined): readonly string[] => [
  ...(box?.storeShut === undefined ? [] : [`Briefy’s sandbox kept the git store read-only: ${box.storeShut}. Commit, stash, switch, add a submodule and the like with the git tool.`]),
  ...((box?.late ?? '') === '' ? [] : [box?.late ?? '']),
];
const noted = (answer: Result<string, string>, note: string | null, box?: Pick<Sandbox, 'storeShut' | 'late'>): Result<string, string> => {
  const told = answer.ok ? answer : err([answer.error, ...failedNotes(box)].join('\n'));
  if (note === null) return told;
  return told.ok ? toolOk(`${told.value}\n${note}`) : err(`${told.error}\n${note}`);
};
const noOf = (answer: string): string | null => (answer === 'y' ? null : cardRefused(answer, 'shell'));
/** Why a line that asks first does not run, or null: answered at once on full-auto at a look or a secret, else the card's
 *  no. A line outside the sandbox is a card on every dial. */
const refused = async (command: string, why: string | null, ctx: ToolContext): Promise<string | null> =>
  why === null ? null : skipped(why, ctx) ?? noOf(await ctx.ask(atPlan(ctx, askedOf(command, why)), ['y', 'n'], { whole: () => ({ command }) }));

type Pushes = Awaited<ReturnType<typeof pushAsks>>;
/** **A push from a line run as the person is decided as git starts it**, wherever in the line it is: a script's, an
 *  alias's. What it would publish is read for secrets first (`push-secrets.ts`); then one its card did not name asks. In
 *  the sandbox the code-host door refuses it instead, and a typed line is the person's own push. */
const pushesOf = (where: Where | null, command: string, why: string | null, ctx: ToolContext): Promise<Pushes | undefined> =>
  (where === null || 'sandbox' in where ? Promise.resolve(undefined) : pushAsks(async (push) => {
    const held = await pushedSecret(push);
    if (held !== null) return `not pushed: ${held}`;
    if (coversPushes(why) || why === UNREAD_LINE) return null;
    const said = await ctx.ask(atPlan(ctx, askedOf(command, pushSaid(push))), ['y', 'n'], { whole: () => ({ command }) });
    return said === 'y' ? null : `not pushed: ${said === 'n' ? 'the user said no' : `nobody said yes, and its card closed with “${said}”`}`;
  }, { folder: ctx.cwd }));
/** What a run lets go of once it has ended: its sandbox, and its pushes' signal. */
const release = async (box?: Sandbox, pushes?: Pushes): Promise<void> => { box?.done(); await pushes?.close(); };

/** **The repos a line made below the root, settled** (`repos-aside.ts`): what was moved aside, and what is still there
 *  with why, said on the person's own row, whatever the model passes on, and answered for the model. */
type Repos = () => Promise<string | null>;
const reposOf = async (box: Sandbox | undefined, command: string, ctx: ToolContext): Promise<Repos | undefined> => {
  const settle = await box?.repos?.();
  return settle === undefined ? undefined : async () => {
    const a = await settle();
    if (a === null) return null;
    ctx.bus.emit({ type: 'chat.repos', turnId: ctx.turnId, command, folder: a.folder, moved: a.moved, left: a.left, said: a.said });
    // Moved aside, where the sandbox could not refuse it: the way that keeps a submodule is the same.
    return box?.reposClosed !== true || a.moved === 0 ? a.said : `${a.said}\n${REPOS_CLOSED}`;
  };
};
/** An answer with what was said of the line's repos after it. */
const told = (answer: Result<string, string>, said: string | null | undefined): Result<string, string> => {
  if (said === null || said === undefined) return answer;
  return answer.ok ? toolOk(`${answer.value}\n${said}`) : err(`${answer.error}\n${said}`);
};

/** A line run here, foreground or left running, in `box` where one is given, else as the person, its pushes decided by
 *  `pushes`, and its repos settled by `repos` after it: a line left running a beat after its start and again when it
 *  ends, by itself or stopped. */
type Around = { readonly box?: Sandbox | undefined; readonly asked?: Asked | undefined; readonly pushes?: Pushes | undefined; readonly repos?: Repos | undefined };
type Run = (command: string, ctx: ToolContext, o: Around) => Promise<Result<string, string>>;

/** **The programs this tool left running, and the folder each was started for** (the walk, 2026-12-08: every start
 *  answered "kill N stops it", but the jail of that day let no kill line signal them; four servers
 *  stayed up and the user was told to kill each by hand). `stop` signals one of these itself, its whole process group,
 *  and nothing else: any other pid is a kill line's. Kept by this daemon alone: a restart forgets them,
 *  and one that ends by itself is forgotten (`startShell ended`), so a number the system gives out again is never signalled. */
const leftOn = new Map<number, string>();
/** The programs a `stop` is ending, and what was said of their repos as they ended (`Run`), for the stop's answer. */
const stopping = new Set<number>();
const endSaid = new Map<number, Promise<string | null>>();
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
const stopWith = async (pid: number, signal: 'SIGTERM' | 'SIGKILL'): Promise<Result<string, string>> => {
  if (!attempt(() => process.kill(-pid, signal)).ok) { leftOn.delete(pid); return toolOk(`pid ${String(pid)} had already ended`); }
  if (await endedIn(pid, STOP_WAIT_MS)) return told(toolOk(signal === 'SIGTERM' ? `stopped pid ${String(pid)} and what it started` : `killed pid ${String(pid)} and what it started: it did not end when told to stop`), await endSaid.get(pid));
  return signal === 'SIGTERM' ? stopWith(pid, 'SIGKILL') : err(`pid ${String(pid)} was told to stop, then killed, and has not ended yet — ask again, or stop it with a kill line`);
};
const stopLeft = async (pid: number, cwd: string): Promise<Result<string, string>> => {
  if (leftOn.get(pid) !== cwd) return err(`pid ${String(pid)} is not a program this chat left running here, or it has ended — a kill line stops any other`);
  stopping.add(pid);
  try { return await stopWith(pid, 'SIGTERM'); } finally { stopping.delete(pid); endSaid.delete(pid); }
};
/** What a program left running does as it ends: it is forgotten, its sandbox let go, and its repos settled, what was
 *  said of them kept for a stop that waits on it. */
type Over = { over: boolean; end?: Promise<string | null> | undefined };
const endOf = (run: Over, { box, pushes, repos }: Around) => (pid: number): void => {
  run.over = true;
  run.end = repos?.();
  if (run.end !== undefined && stopping.has(pid)) endSaid.set(pid, run.end);
  leftOn.delete(pid);
  void release(box, pushes);
};
/** A program's environment where it is left running: its sandbox's, else its pushes' signal. */
const envOf = ({ box, pushes }: Around): { readonly env?: Readonly<Record<string, string>> } => {
  const env = box?.env ?? pushes?.env;
  return env === undefined ? {} : { env };
};
const startedOn: Run = async (command, ctx, o) => {
  // A program that ended by itself is forgotten at once: its number may be another program's later. Its pushes are
  // decided while it runs; its repos as its start is answered, and again as it ends.
  const { box, pushes, repos } = o;
  const run: Over = { over: false };
  const started = await startShell(ctx.cwd, command, box?.jail, { ended: endOf(run, o), ...envOf(o) });
  if (!started.ok) { await release(box, pushes); return told(started, await run.end); }
  if (!run.over) leftOn.set(started.value, ctx.cwd);
  const pid = String(started.value);
  // One beat first: a line that puts its own program in the background (`server &`) ends its shell at once, and Briefy
  // then holds nothing of it to stop. Said here, where the answer would promise a stop that cannot come.
  if (await endedIn(started.value, BEAT_MS)) return told(toolOk(`pid ${pid}, this line's own shell, ended at once: what it left running is not Briefy's to stop — a kill line stops it`), await run.end);
  return told(toolOk(`running on, pid ${pid}: shell with stop: ${pid} stops it`), await (run.end ?? repos?.()));
};

/** **The turn's own temp folder** (`harness/turn-scratch.ts`), on a turn somebody typed: null on the daemon's news. */
const tempOf = (ctx: ToolContext): Promise<string | null> => (ctx.turnKind === 'event' ? Promise.resolve(null) : turnScratch(ctx.cwd, ctx.turnId));
/** Programs whose run asks for a window: nothing here sees one open, so the answer says so (`show-file.ts SEEN`). */
const WINDOWED: ReadonlySet<string> = new Set(['open', 'osascript']);

const seenOn = (command: string, run: Result<string, string>): Result<string, string> => (run.ok && WINDOWED.has(deskProgram(command) ?? '') ? toolOk(`${run.value}\n${SEEN}`) : run);

/** The line, run once — in its sandbox, or as the person. The turn's stop reaches it: Esc, the turn over, or the daemon
 *  closing the front stops its whole group. */
const ran: Run = async (command, ctx, { box, asked, pushes, repos }) => {
  const temp = await tempOf(ctx);
  const env = { ...(temp === null ? {} : scratchEnv(temp)), ...box?.env, ...pushes?.env };
  const own = { ...(ctx.signal === undefined ? {} : { signal: ctx.signal }), ...(asked === undefined ? {} : { clock: asked.clock }), env };
  const run = answered(await runShell(ctx.cwd, command, box?.jail, own).finally(() => release(box, pushes)));
  return told(told(seenOn(command, run), asked?.waited()), await repos?.());
};

/** The project kept before the line, settled after it: the answer says what `^Z` takes back. */
const kept = async (answer: Result<string, string>, snap: Snap | null, command: string, ctx: ToolContext): Promise<Result<string, string>> => {
  const changed = snap === null ? 0 : await settleSnap(snap, command, ctx);
  if (changed === 0) return answer;
  const back = `\n^Z takes it back: ${changed === 1 ? '1 file kept as it was' : `${String(changed)} files kept as they were`}`;
  return answer.ok ? toolOk(`${answer.value}${back}`) : err(`${answer.error}${back}`);
};

/** A run as the model reads it: its output, as an answer or as the failure it was. */
const answered = (run: ShellRun): Result<string, string> => (run.ok ? toolOk(shellSaid(run)) : err(shellSaid(run)));
