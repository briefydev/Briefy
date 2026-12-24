// **One command outside the sandbox, for a task worker.** SwiftPM, Bazel and Xcode's builds refuse to run inside a
// sandbox: they start one of their own, and a sandbox cannot be nested. A plain agent CLI asks the person to run such
// a command outside its sandbox (Claude Code's sandbox escape, Codex's escalated shell). A worker here asks the same
// way — its `outside` tool, or `briefy outside "<command>"` from its shell — and the daemon answers. The worker's own
// permission gate decides (`harness/permissions.ts`): the person's card, on every dial, full-auto too, for every run.
// A yes is never kept for a later run, not even of the same line on an unchanged folder: what a build reads outside the
// copy (`/tmp`, a package cache) a worker can change in between, and no hash of the copy tells.
// A yes runs that one command as the person, with no jail, in a copy of the task's folder and its git dir made as the
// card came up (`outside-copy.ts`), so what the worker writes after that does not reach what the copy holds; a line
// whose words, or a copy whose links, lead where any worker writes is not asked about. On Linux the run is shown the
// copy at the folder's own path, with every worker's places read-only (`jail-view.ts`). What the run changes in the
// copy comes back.
import type { ChildProcess } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { z } from 'zod';
import { RAW } from '../core/budgets.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { killGroup } from '../core/shell.js';
import { pathWordsOf } from '../core/shell-line.js';
import { denialOf, type PermissionRequest, type SpawnOptions } from './adapter.js';
import type { Launched } from './sandbox-for.js';
import type { BrowserReply } from './browser-schema.js';
import type { BrowserAccess } from './browser-tool.js';
import { commandClock } from './command-clock.js';
import { OUTSIDE_TOOL, UNJAILED } from './describe.js';
import { workerEnv } from './env.js';
import { unjailed, type Jail } from './jail.js';
import { pinOf } from './git-pins.js';
import { changesOf, copyOf, copyPlaceOf, dropCopy, entriesOf, gitCopyOf, liveIn, shownOf, writeBack, type Entry, type Live, type Shown, type Tree } from './outside-copy.js';
import { runCommand, type Owned } from './raw-tools.js';
import { tempEnv } from './scratch.js';
import { terminalEnv } from './terminal-env.js';
import { placeHomes, workerWritesFor } from './worker-places.js';

const OUTSIDE_DESCRIPTION = 'Run one shell command outside the sandbox, as the person, in a copy of this task’s folder made when the person is asked; what it changes there is written back to this folder. On Linux the command sees the copy at this folder’s own path; elsewhere it runs at the copy’s path, which the paths it prints name. A path it names, a link in this folder and git’s own links must not lead to a place you or another worker can write, or it is not run; on Linux this folder itself is the one such place it may lead into. Git runs on a copy of this folder’s git dir, and what the command changes there is not kept. Name files here by relative paths. Use it only for a tool that refuses to run inside the sandbox (SwiftPM, Bazel, xcodebuild and the like), never to get past a refusal of what the command does. Docker, Podman and other container runtimes are refused inside the sandbox, because their daemon runs with the whole machine’s rights: run such a command with this tool. The person approves each run on a card, on full-auto too, so give the steps of one build as one command.';
/** What a CLI worker with no tool list is told, in the instructions Briefy writes into its home (`codex-checkout.ts`). */
export const OUTSIDE_NOTE = 'A tool that refuses to run inside the sandbox (SwiftPM, Bazel, xcodebuild and the like) runs with `briefy outside "<command>"`: one command, outside the sandbox, once the person allows it, in a copy of this task’s folder made when the person is asked; what it changes there is written back here. On Linux the command sees the copy at this folder’s own path; elsewhere it runs at the copy’s path, which the paths it prints name. So does Docker, Podman or another container runtime: the sandbox refuses them, because their daemon runs with the whole machine’s rights. A path the command names, a link in this folder and git’s own links must not lead to a place you or another worker can write, or it is not run; on Linux this folder itself is the one such place it may lead into. Git runs on a copy of this folder’s git dir, and what the command changes there is not kept. Name files here by relative paths. It exits 1 when refused or failed. Each run is its own card, so give the steps of one build as one command. Never use it to get past a refusal of what the command does.';
const outsideShape = { command: z.string().min(1).describe('the exact shell command, run with /bin/sh -c in a copy of the task’s folder') };
/** The tool as each worker's list holds it (`context-servers.ts`, `claude-code.ts`): its name, words and input. */
export const OUTSIDE_SPEC = { name: OUTSIDE_TOOL, description: OUTSIDE_DESCRIPTION, shape: outsideShape };

const HOUR_MS = 3_600_000;
/** The card's request: a shell call, so the owner's rules, floors and judge read the command as they read any. Its reach
 *  says how long the command may run and names the copy it runs in, for the person to open before answering, where the command sees it (`seenAt`:
 *  the copy's own path, or the task's folder where a view shows it there), whether git runs on a copy of the task's git
 *  dir, what of the run is pinned and what is read as it is when it runs, with the places workers write named. */
export const outsideRequest = (command: string, cwd: string, copy: string, run: { readonly seenAt?: string; readonly gitCopied?: boolean } = {}): PermissionRequest => {
  const seenAt = run.seenAt ?? copy;
  const shown = seenAt === copy ? '' : ` The command sees it at ${seenAt} itself, and every place a worker writes is read-only to it.`;
  const git = run.gitCopied === true ? ` git's own files for it (a copy of the task's git dir, its store the one Briefy recorded, with that store's refs, config and hooks as this card came up; what the run changes there is not kept),` : '';
  const pinned = `Pinned: that copy,${git} an empty TMPDIR of the run's own, and that none of its links, git's links or the paths the line names lead where a worker can write.`;
  const live = `Read live, as it is when it runs: anything a program there reads outside ${seenAt} by a path of its own or one the shell works out, such as the machine's shared temp folder, the package caches and every worker's places (${placeHomes().join(', ')}).`;
  return { tool: 'Bash', input: { command, cwd }, what: `run outside the sandbox: ${command}`, blastRadius: `${UNJAILED}, for up to ${String(RAW.outsideMs / HOUR_MS)} hours, in ${copy}: a copy of ${cwd} made as this card came up, which a later change to ${cwd} does not reach.${shown} ${pinned} ${live} What it changes there is written back to ${cwd}.`, reversible: false };
};

export type Outside = (command: string, signal?: AbortSignal) => Promise<Result<string, string>>;
/** The same way outside, each call marked open until it ends: the wait for its card and the run (`holds.ts`). */
export const calledIn = (calling: NonNullable<BrowserAccess['calling']>, outside: Outside): Outside => (command, signal) => calling(() => outside(command, signal));

const NOT_RUN = 'not run outside the sandbox: ';
const RAN = 'ran outside the sandbox';
export const NO_OUTSIDE = `${NOT_RUN}this worker is given no such run; one with no sandbox runs the command in its own shell`;

/** The worker's stop ends the command's whole group; a command that ends by itself takes its group with it. */
const stoppedBy = (signal: AbortSignal) => (child: ChildProcess): Owned => {
  const stop = (): void => { void killGroup(child, 'SIGKILL').catch(() => undefined); };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  return { stop, close: async () => { signal.removeEventListener('abort', stop); await killGroup(child, 'SIGKILL').catch(() => undefined); } };
};

/** What a worker's run outside is asked and started on. `launch`, an open worker's alone, is taken anew for each run, at the
 *  folder that run is in: a push its own card named is known there as git starts it, and is not asked about twice. */
type Channels = Pick<SpawnOptions, 'onPermission'> & { readonly launch?: (at: string) => Launched };

/** A worker's way outside, in its task folder, decided on its own channels; what the run writes comes back through
 *  `jail`, the worker's own. One run at a time per folder, since its copy has one place. `run` is a seam for tests. */
export const outsideIn = (cwd: string, channels: Channels, jail: Jail, run = runCommand): Outside => (command, signal) => oneAtATime(copyPlaceOf(cwd), async () => {
  // A gate's throwaway is pinned closed: no git dir of its is a worker's, and none is copied.
  const pinned = pinOf(cwd), pin = pinned?.closed === true ? undefined : pinned;
  const copy = await copyOf(cwd, pin);
  if (!copy.ok) return err(`${NOT_RUN}this folder could not be copied to run it in: ${copy.error}`);
  const said = await pinnedAndRun({ channels, jail, run }, { ...copy.value, cwd, command, signal, gitCopied: pin !== undefined });
  const dropped = await dropCopy(copy.value);
  return dropped.ok ? said : withNote(said, `its copy or temp folder could not be removed, and is tried again at the next such run: ${dropped.error.message}`);
});

type Way = { readonly channels: Channels; readonly jail: Jail; readonly run: typeof runCommand };
/** One request: the copy it runs in, its temp folder, the task's folder it came from, the line, the worker's stop, and whether the
 *  folder's git dir was copied beside it. */
type Asked = { readonly place: string; readonly temp: string; readonly cwd: string; readonly command: string; readonly signal: AbortSignal | undefined; readonly gitCopied: boolean };
/** A request whose run's folder is known: the copy, at the path the run sees it at. */
type Placed = Asked & { readonly shown: Shown };

/** Asked only where nothing the copies link to, and nothing the line names, lies where a worker can still change it:
 *  what the person is asked about is then all that runs. */
const pinnedAndRun = async (way: Way, a: Asked): Promise<Result<string, string>> => {
  const entries = await tryCatch(() => entriesOf(a.place));
  if (!entries.ok) return err(`${NOT_RUN}its copy ${a.place} could not be read: ${entries.error.message}`);
  const git = await gitTreeOf(a);
  if (!git.ok) return err(`${NOT_RUN}its git dir's copy ${gitCopyOf(a.place)} could not be read: ${git.error.message}`);
  const shown = await tryCatch(() => shownOf(a.place, way.jail.viewing === null ? null : a.cwd));
  if (!shown.ok) return err(`${NOT_RUN}its copy ${a.place} could not be found: ${shown.error.message}`);
  const trees: Tree[] = [{ root: shown.value.copy, from: '', entries: entries.value }, ...(git.value === null ? [] : [git.value])];
  const live = await tryCatch(() => liveIn(shown.value, trees, pathWordsOf(a.command), anyWorkerOf(way.jail, a.cwd)));
  if (!live.ok) return err(`${NOT_RUN}what its copy links to could not be read: ${live.error.message}`);
  return live.value.length > 0 ? err(`${NOT_RUN}${liveSaid(live.value)}`) : askedAndRun(way, { ...a, shown: shown.value }, entries.value);
};

/** The copy of the task's git dir, where one was made, as a tree named by its own path. */
const gitTreeOf = (a: Asked): Promise<Result<Tree | null, Error>> => tryCatch(async () => {
  if (!a.gitCopied) return null;
  const root = await realpath(gitCopyOf(a.place));
  return { root, from: root, entries: await entriesOf(root) };
});

/** Whether any worker can write a place: this one's jail, or another's (`worker-places.ts`). */
const anyWorkerOf = (jail: Jail, cwd: string): ((path: string) => boolean) => {
  const another = workerWritesFor(cwd);
  return (path) => jail.rules.writes(path) || another(path);
};

const liveSaid = (live: readonly Live[]): string =>
  `it would read where a worker can still write, so what runs could differ from what the person was asked about: ${live.map((l) => `${l.named} (changeable at ${l.at})`).join(', ')}. Name a file in this folder by a relative path, put the file itself in place of a link or remove a link the command does not need, and ask again`;

const launchedAt = ({ onPermission, launch }: Channels, at: string): Launched & Pick<SpawnOptions, 'onPermission'> => ({ onPermission, ...launch?.(at) });
const askedAndRun = async (way: Way, a: Placed, before: ReadonlyMap<string, Entry>): Promise<Result<string, string>> => {
  const seenAt = a.shown.at === a.shown.copy ? a.place : a.shown.at;
  const { onPermission, terminal, asYou } = launchedAt(way.channels, seenAt), clock = commandClock();
  const refused = denialOf(await onPermission(outsideRequest(a.command, a.cwd, a.place, { seenAt, gitCopied: a.gitCopied }), a.signal));
  if (refused !== null) return err(`${NOT_RUN}${refused}`);
  if (a.signal?.aborted === true) return err(`${NOT_RUN}the worker stopped before it started`);
  // Its temporary folder is moved off the shared one, which every worker writes.
  const over = { ...(terminal === undefined ? workerEnv() : terminalEnv(terminal)), ...tempEnv(a.temp) };
  // An open worker's run asks at a push as its other commands do, the time it waits for that answer not counted.
  const own = await tryCatch(async () => asYou?.start(over, { asking: { waits: (answer) => { clock.hold(answer); } } }));
  if (!own.ok) return err(`${NOT_RUN}${own.error.message}`);
  const ran = await way.run(a.place, a.command, runsIn(way.jail, a.shown), { ms: RAW.outsideMs, clock, env: { ...over, ...own.value?.env }, ...(a.signal === undefined ? {} : { own: stoppedBy(a.signal) }) }).finally(() => { own.value?.done(); });
  return saidOf(seenAt === a.place ? `${a.place}, a copy of this folder` : `a copy of this folder made at ${a.place}, seen at this folder’s own path`, ran, await broughtBack(a.place, a.cwd, way.jail, before));
};

/** No jail for the run; on Linux the view that shows it the copy at the task's folder (`jail-view.ts`). */
const runsIn = (jail: Jail, shown: Shown): Jail => {
  const view = jail.viewing?.(shown.copy, shown.at);
  return view === undefined ? unjailed() : { ...unjailed(), wrap: view };
};

/** The reply: where it ran, what came back, and what the command printed, as an error where either failed. */
const saidOf = (where: string, ran: Result<string, string>, back: Result<string, string>): Result<string, string> => {
  const head = `${RAN} in ${where}${back.ok ? back.value : ''}`;
  if (!back.ok) return err(`${head}, and what it changed there could not all be written back to this folder: ${back.error}\n${ran.ok ? ran.value : ran.error}`);
  return ran.ok ? ok(ran.value === '' ? head : `${head}\n${ran.value}`) : err(`${head}, and it failed\n${ran.error}`);
};

/** The run's changes, written back: what the reply says of them, '' for none. */
const broughtBack = async (place: string, cwd: string, jail: Jail, before: ReadonlyMap<string, Entry>): Promise<Result<string, string>> => {
  const after = await tryCatch(() => entriesOf(place));
  if (!after.ok) return err(after.error.message);
  const changes = changesOf(before, after.value);
  const written = await writeBack(place, cwd, jail, changes);
  if (!written.ok) return written;
  return ok(changes.written.length + changes.removed.length === 0 ? '' : `; written back here: ${String(changes.written.length)} new or changed, ${String(changes.removed.length)} removed`);
};

const withNote = (said: Result<string, string>, note: string): Result<string, string> => (said.ok ? ok(`${said.value}\n${note}`) : err(`${said.error}\n${note}`));

/** The answer as a tool reply: the shape the SDK tool, Codex's native tool and `briefy outside` all read. */
const outsideReply = (said: Result<string, string>): BrowserReply =>
  ({ content: [{ type: 'text', text: said.ok ? said.value : said.error }], ...(said.ok ? {} : { isError: true }) });

export const runOutside = async (outside: Outside | undefined, command: string, signal?: AbortSignal): Promise<BrowserReply> =>
  outsideReply(outside === undefined ? err(NO_OUTSIDE) : await outside(command, signal));
