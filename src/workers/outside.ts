// **One command outside the sandbox, for a task worker.** SwiftPM, Bazel and Xcode's builds refuse to run inside a
// sandbox: they start one of their own, and a sandbox cannot be nested. A plain agent CLI asks the person to run such
// a command outside its sandbox (Claude Code's sandbox escape, Codex's escalated shell). A worker here asks the same
// way — its `outside` tool, or `briefy outside "<command>"` from its shell — and the daemon answers. The worker's own
// permission gate decides (`harness/permissions.ts`): the person's card, on every dial, full-auto too, and an "always" there
// covers that exact command while every file it names is unchanged, but never a line a guard holds. A yes runs that
// one command in the task's folder, as the person, with no jail.
import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, open, stat, type FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { RAW } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { killGroup } from '../core/shell.js';
import { pathWordsOf } from '../core/shell-line.js';
import { denialOf, type PermissionRequest, type SpawnOptions } from './adapter.js';
import type { BrowserReply } from './browser-schema.js';
import { OUTSIDE_TOOL, UNJAILED } from './describe.js';
import { unjailed } from './jail.js';
import { runCommand, type Owned } from './raw-tools.js';

const OUTSIDE_DESCRIPTION = 'Run one shell command outside the sandbox, in this task’s folder, as the person. Use it only for a tool that refuses to run inside the sandbox (SwiftPM, Bazel, xcodebuild and the like), never to get past a refusal of what the command does. Docker, Podman and other container runtimes are refused inside the sandbox, because their daemon runs with the whole machine’s rights: run such a command with this tool. The person approves it on a card, on full-auto too, and an “always” covers that exact command again while every file it names is unchanged, except one that publishes, pays or reads a secret.';
/** What a CLI worker with no tool list is told, in the instructions Briefy writes into its home (`codex-checkout.ts`). */
export const OUTSIDE_NOTE = 'A tool that refuses to run inside the sandbox (SwiftPM, Bazel, xcodebuild and the like) runs with `briefy outside "<command>"`: one command, in this task’s folder, outside the sandbox, once the person allows it. So does Docker, Podman or another container runtime: the sandbox refuses them, because their daemon runs with the whole machine’s rights. It exits 1 when refused or failed. Never use it to get past a refusal of what the command does.';
const outsideShape = { command: z.string().min(1).describe('the exact shell command, run with /bin/sh -c in the task’s folder') };
/** The tool as each worker's list holds it (`context-servers.ts`, `claude-code.ts`): its name, words and input. */
export const OUTSIDE_SPEC = { name: OUTSIDE_TOOL, description: OUTSIDE_DESCRIPTION, shape: outsideShape };

/** The card's request: a shell call, so the owner's rules, floors and judge read the command as they read any. */
export const outsideRequest = (command: string, cwd: string): PermissionRequest =>
  ({ tool: 'Bash', input: { command, cwd }, what: `run outside the sandbox: ${command}`, blastRadius: `${UNJAILED}, in ${cwd}`, reversible: false });

const HOME = '~/';
/** A line whose files the task's folder cannot pin: it moves to another folder, or the shell expands a word first. */
const MOVES: ReadonlySet<string> = new Set(['cd', 'pushd', 'popd']);
const unpinned = (command: string): boolean => /[$`*?[]|~(?!\/)/u.test(command) || pathWordsOf(command).some((word) => MOVES.has(word));

/** The digest of every file `command` names from `cwd`, as they read now: '' for none, null where the folder cannot pin
 *  them or one cannot be read as a file. A word names a file only where a regular file answers to it from the task's
 *  folder; what a program goes on to load is not read into the line. */
const filesNamed = async (command: string, cwd: string): Promise<string | null> => {
  if (unpinned(command)) return null;
  const named: (readonly [string, string])[] = [];
  for (const word of new Set(pathWordsOf(command))) {
    const digest = await contentOf(word.startsWith(HOME) ? join(homedir(), word.slice(HOME.length)) : resolve(cwd, word));
    if (digest === UNREADABLE) return null;
    if (digest !== null) named.push([word, digest]);
  }
  return named.length === 0 ? '' : createHash('sha256').update(JSON.stringify(named)).digest('hex');
};

/** **What an "always" outside the sandbox holds to**: the exact command and the content of every file it names, as they
 *  read now. The worker can rewrite a file its command names, so a yes given to one content must not run another: a
 *  changed file is another target, and takes the card again; a line whose files cannot be pinned asks every time. */
export const outsideTarget = async (command: string, input: unknown): Promise<string> => {
  const files = await filesNamed(command, typeof input === 'object' && input !== null && 'cwd' in input ? String(input.cwd) : '');
  if (files === null) return `${UNJAILED}: ${command} · ${randomUUID()}`;
  return files === '' ? `${UNJAILED}: ${command}` : `${UNJAILED}: ${command} · its files as read then: sha256 ${files}`;
};

const UNREADABLE = 'unreadable';
/** A regular file's digest, null where no file answers to the path. Opened without waiting, and looked at through the
 *  handle that reads it, so a pipe or device put in its place is never read. */
const contentOf = async (path: string): Promise<string | null> => {
  if ((await stat(path).catch(() => null))?.isFile() !== true) return null;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null);
  try {
    return file !== null && (await file.stat()).isFile() ? await digestOf(file) : UNREADABLE;
  } catch {
    return UNREADABLE;
  } finally {
    await file?.close();
  }
};

const CHUNK_BYTES = 1_048_576;
const digestOf = async (file: FileHandle): Promise<string> => {
  const hash = createHash('sha256'), chunk = Buffer.alloc(CHUNK_BYTES);
  for (let read = -1; read !== 0; ) {
    ({ bytesRead: read } = await file.read(chunk, 0, chunk.length, null));
    hash.update(chunk.subarray(0, read));
  }
  return hash.digest('hex');
};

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

/** A worker's way outside, in its task folder, decided on its own channels. `run` is a seam for tests. */
export const outsideIn = (cwd: string, channels: Pick<SpawnOptions, 'onPermission'>, run = runCommand): Outside => async (command, signal) => {
  const asked = await filesNamed(command, cwd);
  const refused = denialOf(await channels.onPermission(outsideRequest(command, cwd), signal));
  if (refused !== null) return err(`${NOT_RUN}${refused}`);
  if (signal?.aborted === true) return err(`${NOT_RUN}the worker stopped before it started`);
  // What runs is what was asked about: a file the line names that changed meanwhile is not run.
  if ((await filesNamed(command, cwd)) !== asked) return err(`${NOT_RUN}a file it names changed while it was asked; ask again`);
  const ran = await run(cwd, command, unjailed(), { ms: RAW.outsideMs, ...(signal === undefined ? {} : { own: stoppedBy(signal) }) });
  return ran.ok ? ok(ran.value === '' ? RAN : `${RAN}\n${ran.value}`) : err(`${RAN}, and it failed\n${ran.error}`);
};

/** The answer as a tool reply: the shape the SDK tool, Codex's native tool and `briefy outside` all read. */
const outsideReply = (said: Result<string, string>): BrowserReply =>
  ({ content: [{ type: 'text', text: said.ok ? said.value : said.error }], ...(said.ok ? {} : { isError: true }) });

export const runOutside = async (outside: Outside | undefined, command: string, signal?: AbortSignal): Promise<BrowserReply> =>
  outsideReply(outside === undefined ? err(NO_OUTSIDE) : await outside(command, signal));
