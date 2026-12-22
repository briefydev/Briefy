// **One command outside the sandbox, for a task worker.** SwiftPM, Bazel and Xcode's builds refuse to run inside a
// sandbox: they start one of their own, and a sandbox cannot be nested. A plain agent CLI asks the person to run such
// a command outside its sandbox (Claude Code's sandbox escape, Codex's escalated shell). A worker here asks the same
// way — its `outside` tool, or `briefy outside "<command>"` from its shell — and the daemon answers. The worker's own
// permission gate decides (`harness/permissions.ts`): the person's card, on every dial, full-auto too, for every run.
// A yes runs that one command as the person, with no jail, in a copy of the task's folder made as the card came up
// (`outside-copy.ts`), so what the worker writes after that does not reach what the copy holds; a line whose words, or a
// copy whose links, lead where the worker writes is not asked about. What the run changes in the copy comes back.
import type { ChildProcess } from 'node:child_process';
import { z } from 'zod';
import { RAW } from '../core/budgets.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { killGroup } from '../core/shell.js';
import { pathWordsOf } from '../core/shell-line.js';
import { denialOf, type PermissionRequest, type SpawnOptions } from './adapter.js';
import type { BrowserReply } from './browser-schema.js';
import { OUTSIDE_TOOL, UNJAILED } from './describe.js';
import { unjailed, type Jail } from './jail.js';
import { changesOf, copyOf, copyPlaceOf, dropCopy, entriesOf, liveIn, writeBack, type Entry, type Live } from './outside-copy.js';
import { runCommand, type Owned } from './raw-tools.js';

const OUTSIDE_DESCRIPTION = 'Run one shell command outside the sandbox, as the person, in a copy of this task’s folder made when the person is asked; what it changes there is written back to this folder, and the paths it prints name the copy. A path it names, and a link in this folder, must not lead where you can write outside this folder (name files here by relative paths), or it is not run. Use it only for a tool that refuses to run inside the sandbox (SwiftPM, Bazel, xcodebuild and the like), never to get past a refusal of what the command does. Docker, Podman and other container runtimes are refused inside the sandbox, because their daemon runs with the whole machine’s rights: run such a command with this tool. The person approves each run on a card, on full-auto too.';
/** What a CLI worker with no tool list is told, in the instructions Briefy writes into its home (`codex-checkout.ts`). */
export const OUTSIDE_NOTE = 'A tool that refuses to run inside the sandbox (SwiftPM, Bazel, xcodebuild and the like) runs with `briefy outside "<command>"`: one command, outside the sandbox, once the person allows it, in a copy of this task’s folder made when the person is asked; what it changes there is written back here, and the paths it prints name the copy. So does Docker, Podman or another container runtime: the sandbox refuses them, because their daemon runs with the whole machine’s rights. A path the command names, and a link in this folder, must not lead where you can write outside this folder (name files here by relative paths), or it is not run. It exits 1 when refused or failed. Never use it to get past a refusal of what the command does.';
const outsideShape = { command: z.string().min(1).describe('the exact shell command, run with /bin/sh -c in a copy of the task’s folder') };
/** The tool as each worker's list holds it (`context-servers.ts`, `claude-code.ts`): its name, words and input. */
export const OUTSIDE_SPEC = { name: OUTSIDE_TOOL, description: OUTSIDE_DESCRIPTION, shape: outsideShape };

/** The card's request: a shell call, so the owner's rules, floors and judge read the command as they read any. Its reach
 *  names the copy the command runs in, for the person to open before answering, and says what is not that copy. */
export const outsideRequest = (command: string, cwd: string, copy: string): PermissionRequest =>
  ({ tool: 'Bash', input: { command, cwd }, what: `run outside the sandbox: ${command}`, blastRadius: `${UNJAILED}, in ${copy}: a copy of ${cwd} made as this card came up, which a later change to ${cwd} does not reach; neither its links nor the paths the line names lead where the worker can write, and what a program there reads from outside the copy by a path of its own, or by one the shell works out, is read as it is when it runs; what it changes there is written back to ${cwd}`, reversible: false });

export type Outside = (command: string, signal?: AbortSignal) => Promise<Result<string, string>>;

const NOT_RUN = 'not run outside the sandbox: ';
const RAN = 'ran outside the sandbox';
export const NO_OUTSIDE = `${NOT_RUN}this worker holds no task folder to run it in`;

/** The worker's stop ends the command's whole group; a command that ends by itself takes its group with it. */
const stoppedBy = (signal: AbortSignal) => (child: ChildProcess): Owned => {
  const stop = (): void => { void killGroup(child, 'SIGKILL').catch(() => undefined); };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  return { stop, close: async () => { signal.removeEventListener('abort', stop); await killGroup(child, 'SIGKILL').catch(() => undefined); } };
};

/** A worker's way outside, in its task folder, decided on its own channels; what the run writes comes back through
 *  `jail`, the worker's own. One run at a time per folder, since its copy has one place. `run` is a seam for tests. */
export const outsideIn = (cwd: string, channels: Pick<SpawnOptions, 'onPermission'>, jail: Jail, run = runCommand): Outside => (command, signal) => oneAtATime(copyPlaceOf(cwd), async () => {
  const copy = await copyOf(cwd);
  if (!copy.ok) return err(`${NOT_RUN}this folder could not be copied to run it in: ${copy.error}`);
  const said = await pinnedAndRun({ channels, jail, run }, { place: copy.value, cwd, command, signal });
  const dropped = await dropCopy(copy.value);
  return dropped.ok ? said : withNote(said, `its copy ${copy.value} could not be removed: ${dropped.error.message}`);
});

type Way = { readonly channels: Pick<SpawnOptions, 'onPermission'>; readonly jail: Jail; readonly run: typeof runCommand };
/** One request: the copy it runs in, the task's folder it came from, the line, and the worker's stop. */
type Asked = { readonly place: string; readonly cwd: string; readonly command: string; readonly signal: AbortSignal | undefined };

/** Asked only where nothing the copy links to, and nothing the line names, lies where the worker can still change it:
 *  what the person is asked about is then all that runs. */
const pinnedAndRun = async (way: Way, a: Asked): Promise<Result<string, string>> => {
  const entries = await tryCatch(() => entriesOf(a.place));
  if (!entries.ok) return err(`${NOT_RUN}its copy ${a.place} could not be read: ${entries.error.message}`);
  const live = await tryCatch(() => liveIn(a.place, entries.value, pathWordsOf(a.command), way.jail.rules.writes));
  if (!live.ok) return err(`${NOT_RUN}what its copy links to could not be read: ${live.error.message}`);
  return live.value.length > 0 ? err(`${NOT_RUN}${liveSaid(live.value)}`) : askedAndRun(way, a, entries.value);
};

const liveSaid = (live: readonly Live[]): string =>
  `it would read where this worker can still write, so what runs could differ from what the person was asked about: ${live.map((l) => `${l.named} (changeable at ${l.at})`).join(', ')}. Name a file in this folder by a relative path, put the file itself in place of a link, and ask again`;

const askedAndRun = async (way: Way, a: Asked, before: ReadonlyMap<string, Entry>): Promise<Result<string, string>> => {
  const refused = denialOf(await way.channels.onPermission(outsideRequest(a.command, a.cwd, a.place), a.signal));
  if (refused !== null) return err(`${NOT_RUN}${refused}`);
  if (a.signal?.aborted === true) return err(`${NOT_RUN}the worker stopped before it started`);
  const ran = await way.run(a.place, a.command, unjailed(), { ms: RAW.outsideMs, ...(a.signal === undefined ? {} : { own: stoppedBy(a.signal) }) });
  return saidOf(a.place, ran, await broughtBack(a.place, a.cwd, way.jail, before));
};

/** The reply: where it ran, what came back, and what the command printed, as an error where either failed. */
const saidOf = (place: string, ran: Result<string, string>, back: Result<string, string>): Result<string, string> => {
  const head = `${RAN} in ${place}, a copy of this folder${back.ok ? back.value : ''}`;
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
