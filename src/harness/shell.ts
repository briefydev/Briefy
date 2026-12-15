// `!` shell mode (R25, R26): the developer runs a command in the repo checkout and the filtered output enters the
// conversation as a tool line. It stops there: handing that output to a model was a paid turn nobody asked for (§13).
// A model with no shell of its own runs one through the front's `shell` tool (`tools/shell.ts`), as `!` runs.
import { spawn, type ChildProcess } from 'node:child_process';
import type { Stats } from 'node:fs';
import { lstat, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { paths } from '../core/paths.js';
import { z } from 'zod';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { EventBus, Stamped } from '../core/events.js';
import { notFromAPhone, type Door } from '../core/relay.js';
import type { Store } from '../memory/store.js';
import { workerEnv } from '../workers/env.js';
import { headOf, segmentsOf, wordsOf } from './shell-line.js';
import { detectJailBackend, jailFor, unjailed, type Jail } from '../workers/jail.js';
import { agentReads } from '../workers/agent-homes.js';
import { sends } from './typed-reach.js';
import { asLaunched } from '../workers/owned.js';
import { runCommand, type Owned } from '../workers/raw-tools.js';
import { shellCheckout } from './shell-checkout.js';
import { lookOf } from './shell-look.js';
import { groupGone, killGroup } from './kill-group.js';
import { local } from './front-local.js';
import type { TurnResult } from './turn.js';

export type ShellRun = { readonly command: string; readonly output: string; readonly ok: boolean };

/** A foreground line belongs to its front: its group is stopped with the front. A line that ends by itself leaves
 *  what it started in the background alone (`!nohup server >/dev/null 2>&1 &`), as it did before lines were owned. */
const ownShell = (signal: AbortSignal) => (child: ChildProcess): Owned => {
  let stopping: Promise<Result<void, Error>> = Promise.resolve(ok(undefined));
  const kill = (): void => {
    const pending = tryCatch(() => killGroup(child, 'SIGKILL'));
    stopping = Promise.all([stopping, pending]).then(([before, now]) => before.ok ? now : before);
  };
  signal.addEventListener('abort', kill, { once: true });
  if (signal.aborted) kill();
  return {
    stop: kill,
    close: async () => {
      signal.removeEventListener('abort', kill);
      const stopped = await stopping;
      if (!stopped.ok) throw stopped.error;
      if (signal.aborted && child.pid !== undefined) await groupGone(child.pid);
    },
  };
};

/** `signal` stops the line; `env` is what it is told past the worker's own environment — the turn's temp folder
 *  (`turn-scratch.ts`). */
export const runShell = async (cwd: string, command: string, jail = unjailed(), o: { readonly signal?: AbortSignal; readonly env?: Readonly<Record<string, string>> } = {}): Promise<ShellRun> => {
  const { signal, env = {} } = o;
  // Only the owner's explicit `!` command uses the unconfined default; model calls supply their jail.
  if (signal?.aborted === true) return { command, output: 'command stopped before it started', ok: false };
  const r = await runCommand(cwd, command, jail, { env: { ...workerEnv(), ...env }, ...(signal === undefined ? {} : { own: ownShell(signal) }) });
  return r.ok ? { command, output: r.value, ok: true } : { command, output: r.error, ok: false };
};

type ShellTurn = { readonly turnId: string; readonly input: string; readonly door: Door; readonly from?: string };
type ShellTurns = { readonly run: (turn: ShellTurn) => Promise<Result<TurnResult, string>>; readonly close: () => Promise<void> };

/** `!` turns end with their front. Finish the stopped line's transcript before the daemon closes its store. */
export const createShellTurns = (o: { readonly cwd: string; readonly bus: EventBus }): ShellTurns => {
  const stop = new AbortController();
  let running: Promise<Result<TurnResult, string>> | null = null;
  return {
    run: ({ turnId, input, door, ...from }) => {
      // Called after lane admission: a line queued before shutdown never starts after it, and the transcript says so.
      if (stop.signal.aborted) return local(o, turnId, { kind: 'command', input, ...from, answer: () => err(`Stopped at daemon shutdown: ${input}`) }).then(() => err('Chat stopped'));
      running = local(o, turnId, { kind: 'command', input, ...from, answer: async () => {
        if (door === 'remote') return notFromAPhone('the `!` shell');
        const command = input.slice(1).trim();
        if (command === '') return err('`!` needs a command after it — `!ls` runs ls here, as you');
        // Called before it runs: a daemon that dies under the line leaves this call without a result for the next boot.
        o.bus.emit({ type: 'tool.called', turnId, callId: 'shell', name: 'shell', input: { command } });
        const ran = await runShell(o.cwd, command, undefined, { signal: stop.signal });
        o.bus.emit({ type: 'tool.result', turnId, callId: 'shell', name: 'shell', output: ran.output, ms: 0 });
        return stop.signal.aborted ? err(`Stopped at daemon shutdown: ${input}`) : shellSaid(ran);
      } });
      return running.finally(() => { running = null; });
    },
    close: async () => { stop.abort(); await running; },
  };
};

/** How far back the newest calls are read for a line the last daemon left running: a crash leaves its last ones open. */
const LEFT_READ = 50;
const commandOf = z.object({ command: z.string() });

/** **Lines a restart stopped** (review of task #2651): a daemon that crashed or was killed never closed its shell lines,
 *  so a chat shell call is left with neither its result nor its turn's end. The boot's sweep (`workers/owned.ts`) stops
 *  what those lines left running; this says which lines they were, and ends their turns. */
export const endLeftShellLines = (store: Pick<Store, 'recent'>, bus: Pick<EventBus, 'emit'>): readonly string[] => {
  const read = store.recent(['tool.called', 'tool.result', 'turn.done', 'turn.error'], LEFT_READ);
  // Turn ids count from t0 again in every boot, so an end closes only a call before it: the newest end's seq per id.
  const ended = new Map<string, number>();
  const called: Extract<Stamped, { readonly type: 'tool.called' }>[] = [];
  for (const e of read.ok ? read.value : []) {
    if (e.type === 'tool.result') ended.set(`${e.turnId} ${e.callId}`, e.seq);
    else if (e.type === 'turn.done' || e.type === 'turn.error') ended.set(e.turnId, e.seq);
    else if (e.type === 'tool.called' && e.name === 'shell') called.push(e);
  }
  const endedAfter = (key: string, seq: number): boolean => (ended.get(key) ?? -1) > seq;
  return called.filter((e) => !endedAfter(e.turnId, e.seq) && !endedAfter(`${e.turnId} ${e.callId}`, e.seq)).map((e) => {
    const command = commandOf.safeParse(e.input).data?.command ?? '';
    bus.emit({ type: 'tool.result', turnId: e.turnId, callId: e.callId, name: e.name, output: { error: 'stopped at daemon restart' }, ms: 0 });
    bus.emit({ type: 'turn.error', turnId: e.turnId, message: `Stopped at daemon restart: ${command}` });
    return command;
  });
};

/** **A folder that holds a home is no project** (the review of #564): the person's home itself, `/Users`, `/`, or a
 *  folder Briefy's own home lies in. Read as the disk has them, links followed, so a link to the home is the home. */
const realOf = async (path: string): Promise<string> => {
  const r = await tryCatch(() => realpath(path));
  const full = r.ok ? r.value : resolve(path);
  return full.length > 1 && full.endsWith(sep) ? full.slice(0, -1) : full;
};
export const holdsAHome = async (dir: string): Promise<boolean> => {
  const [folder, ...homes] = await Promise.all([dir, homedir(), paths.home].map(realOf));
  return homes.some((home) => home === folder || home.startsWith(folder === sep ? sep : `${folder ?? ''}${sep}`));
};

/** **The look's jail**: the folder to read but your secrets and Briefy's home, nothing to write but its ignored build
 *  folders, localhost and no further. It holds what Briefy runs unasked: the project's own check after the
 *  chat's change. No backend is a visible refusal, never an unconfined fallback. */
export const shellJail = async (cwd: string): Promise<Result<Jail, string>> => {
  const backend = detectJailBackend();
  if (!backend.ok || backend.value === 'off') return err('This machine has no jail to run the check in.');
  const checkout = await shellCheckout(cwd);
  if (!checkout.ok) return checkout;
  const { repo, builds, guarded } = checkout.value;
  return ok(jailFor({ backend: backend.value, worktree: repo, home: homedir(), guarded, vendor: [], writable: builds, net: 'local', denied: [], shared: await agentReads(), readOnly: { root: repo, writable: builds } }));
};

/** A web address past this machine: the look cannot reach it, and `curl -s` fails there saying nothing. */
const REMOTE = /\b(?:https?|wss?|ftp):\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?:[:/]|$))([^\s/:'"`]+)/iu;

/** The words of a command line as the shell splits them, quotes taken off: enough to tell what a word is to its
 *  command. A separator (`;`, `|`, `&`, a bracket, a redirect) ends a word and is none. */
const WORD = /(?:[^\s;|&()<>'"\\]|'[^']*'|"(?:\\.|[^"\\])*"|\\.)+/gu;
const QUOTED = /'([^']*)'|"((?:\\.|[^"\\])*)"|\\(.)/gu;
const unquoted = (word: string): string => word.replace(QUOTED, (_all, single?: string, double?: string, escaped?: string) => single ?? double?.replace(/\\(.)/gu, '$1') ?? escaped ?? '');
export const shellWords = (command: string): readonly string[] => [...command.matchAll(WORD)].map((m) => unquoted(m[0]));

/** The flags whose value is what a request sends, never where it goes: curl's body, form and header options. */
const DATA_FLAGS: ReadonlySet<string> = new Set(['-d', '--data', '--data-raw', '--data-binary', '--data-ascii', '--data-urlencode', '--json', '-F', '--form', '--form-string', '-H', '--header']);
const SHORT_DATA = /^-[dFH]./u;
/** A word that is data, not a place: a data flag's value, given apart, joined (`-d{…}`) or after `=` — or a JSON
 *  document whole, which names addresses as values. */
const isData = (word: string, before: string): boolean => {
  if (DATA_FLAGS.has(before) || SHORT_DATA.test(word) || DATA_FLAGS.has(word.split('=')[0] ?? '') && word.includes('=')) return true;
  if (!/^\s*[[{]/u.test(word)) return false;
  try { JSON.parse(word); return true; } catch { return false; }
};

/** **The host a command reaches past this machine** (walk 3, 2026-11-28: "it reaches example.com" for a curl to
 *  127.0.0.1 whose only example.com was in the JSON it posted): the first address in a word that is not data. A URL
 *  in a script's own words (`python -c "…urlopen('https://…')"`) is still a reach: only data is let through. */
export const reachedHost = (command: string): string | undefined => {
  const words = shellWords(command);
  return words.flatMap((w, i) => (isData(w, words[i - 1] ?? '') ? [] : [REMOTE.exec(w)?.[1] ?? ''])).find((host) => host !== '');
};

/** **What a look tells the programs it runs: there is no internet here.** A package runner waits out its own retries
 *  on a registry it cannot reach before it says so. Measured 2026-11-29, in this jail: `npx tsx -e …` answered after
 *  71 s, and after 0.8 s told it is offline; a package never fetched then says at once that it is not cached. The first
 *  exam run with the chat checking its claims waited 195 s on one such answer. Only what was measured is here. */
const LOOK_ENV: Readonly<Record<string, string>> = { npm_config_offline: 'true' };

/** **Programs that reach the person's desk, which a look cannot try** (measured 2026-11-30 in this jail): `open` failed
 *  to open Finder, `pgrep` got no process list, `say` and `afplay` had no sound, `pbpaste` read an empty clipboard, and
 *  `osascript` could not reach System Events. None says so in words the look reads as turned away (`shell-look.ts REFUSED`), so its
 *  answer would come back as the truth. Each goes to the card first, and runs free on the yes (`tools/shell.ts`). */
const DESK: ReadonlySet<string> = new Set(['open', 'osascript', 'pgrep', 'say', 'afplay', 'pbpaste']);
export const deskProgram = (command: string): string | undefined => segmentsOf(command).map((one) => headOf(wordsOf(one))).find((head) => DESK.has(head));

/** **What records the person — their screen, camera or microphone — asks on every dial** (the owner, 2026-11-30, D3):
 *  desk programs run free at auto-edits and above, and these never do. A capture device given to ffmpeg, a
 *  QuickTime recording started by osascript, and the programs that do nothing else. */
const RECORDERS: ReadonlySet<string> = new Set(['screencapture', 'imagesnap']);
const CAPTURE_INPUT = /^(?:avfoundation|x11grab|kmsgrab|v4l2|video4linux2|alsa|pulse|dshow|gdigrab)$/iu;
const QUICKTIME_RECORDING = /\bnew\s+(?:screen|audio|movie)\s+recording\b/iu;
const capturing = (words: readonly string[]): boolean => ['ffmpeg', 'ffprobe', 'ffplay'].includes(headOf(words)) && words.some((w, i) => words[i - 1] === '-f' && CAPTURE_INPUT.test(unquoted(w)));
export const recorder = (command: string): string | undefined => {
  if (QUICKTIME_RECORDING.test(command)) return 'osascript';
  const recording = segmentsOf(command).map((one) => wordsOf(one)).find((words) => RECORDERS.has(headOf(words)) || capturing(words));
  return recording === undefined ? undefined : headOf(recording);
};

/** **What deletes or replaces a file, past what the dial's reading finds** (the review of #564): a deleting program by
 *  any spelling (`/bin/rm`, `\rm`, `"rm"`, `xargs rm`), `find -delete`/`-exec`, `truncate`, `mogrify`, `rsync`, an
 *  in-place `perl -i` or `sed -i`, `sips` without a new output, `tee` or `ffmpeg` onto a file that is there, `ffmpeg -y`, and a `cp`
 *  or `mv` onto one. Such a line asks first where the dial would let a line write the project (`tools/shell.ts`). */
const DELETES: ReadonlySet<string> = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'truncate', 'mogrify', 'rsync', 'trash']);
const programOf = (word: string): string => basename(word.replace(/^\\/u, ''));
const statAt = async (cwd: string, word: string): Promise<Stats | null> => { const info = await tryCatch(() => stat(resolve(cwd, word))); return info.ok ? info.value : null; };
const there = async (cwd: string, word: string): Promise<boolean> => (await statAt(cwd, word))?.isFile() === true;
const intoDir = async (cwd: string, word: string): Promise<boolean> => (await statAt(cwd, word))?.isDirectory() === true;
const anyThere = async (cwd: string, words: readonly string[]): Promise<boolean> => (await Promise.all(words.map((w) => there(cwd, w)))).some(Boolean);
const operands = (words: readonly string[]): readonly string[] => words.filter((w) => !w.startsWith('-'));

type Loses = (cwd: string, rest: readonly string[]) => boolean | Promise<boolean>;
const inPlace: Loses = (_cwd, rest) => rest.some((w) => /^-\w*i/u.test(w) || w === '--in-place' || w.startsWith('--in-place='));
const SIPS_READS: ReadonlySet<string> = new Set(['-g', '--getProperty', '-1', '--oneLine']);
const sipsLoses: Loses = (cwd, rest) => {
  const out = rest.findIndex((w) => w === '-o' || w === '--out');
  return out >= 0 ? there(cwd, rest[out + 1] ?? '') : rest.some((w) => w.startsWith('-') && !SIPS_READS.has(w));
};
const copyLoses: Loses = async (cwd, rest) => {
  const [files, to] = [operands(rest), operands(rest).at(-1) ?? ''];
  if (files.length <= 1) return false;
  // A folder copied into a folder that is there merges into it, over whatever it holds by the same names.
  if (await intoDir(cwd, to)) return rest.some((w) => /^-\w*[rRa]/u.test(w)) || anyThere(cwd, files.slice(0, -1).map((f) => join(to, basename(f))));
  return there(cwd, to);
};
/** Anything at a path, a link included: what `ln -f` takes the place of. */
const anyAt = async (cwd: string, word: string): Promise<boolean> => (await tryCatch(() => lstat(resolve(cwd, word)))).ok;
const linkLoses: Loses = async (_cwd, rest) => rest.some((w) => /^-\w*f/u.test(w) || w === '--force') && anyAt(_cwd, operands(rest).at(-1) ?? '');
/** How each program that can replace a file does so, read off its own words. */
const LOSES_BY: Readonly<Record<string, Loses>> = {
  find: (_cwd, rest) => rest.some((w) => /^-(?:delete|exec|execdir|ok|okdir)$/u.test(w)),
  perl: inPlace,
  sed: inPlace,
  tee: async (cwd, rest) => !rest.some((w) => w === '-a' || w === '--append') && await anyThere(cwd, operands(rest)),
  ffmpeg: (cwd, rest) => rest.includes('-y') || anyThere(cwd, rest.filter((w, k) => !w.startsWith('-') && rest[k - 1] !== '-i')),
  sips: sipsLoses,
  cp: copyLoses,
  mv: copyLoses,
  ln: linkLoses,
  dd: (_cwd, rest) => rest.some((w) => w.startsWith('of=')),
  unzip: (_cwd, rest) => rest.some((w) => /^-\w*o/u.test(w)),
};
/** Words that open a segment before its program: a loop's, a condition's, a wrapper that hands on a command — so
 *  `for f in *; do ffmpeg -y …` is read as the ffmpeg it runs. */
export const OPENING: ReadonlySet<string> = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', 'time', '{', '(', 'xargs', 'nohup', 'env']);
export const segmentLoses = async (cwd: string, all: readonly string[]): Promise<boolean> => {
  if (all.some((w) => DELETES.has(programOf(w)))) return true;
  const words = all.slice(Math.max(0, all.findIndex((w) => !/^\w+=/u.test(w) && !OPENING.has(w))));
  const loses = LOSES_BY[programOf(words[0] ?? '')];
  return loses === undefined ? false : loses(cwd, words.slice(1));
};
export const losesOrReplaces = async (cwd: string, command: string): Promise<boolean> => {
  for (const one of segmentsOf(command)) if (await segmentLoses(cwd, shellWords(one))) return true;
  return false;
};

/** **A program written on the line** — `python3 -c`, `node -e`, `sh -c`, or one fed on its input (`cat x | python3`,
 *  a heredoc) — and an `awk` that runs commands or writes files: each does what its text says, which no reading here
 *  follows, so below full-auto it is asked first. */
const INLINE: Readonly<Record<string, RegExp>> = { python: /^-c/u, python3: /^-c/u, python2: /^-c/u, node: /^(?:-e|-p|--eval|--print)/u, bun: /^(?:-e|--eval|-p|--print)/u, deno: /^eval$/u, ruby: /^-e/u, perl: /^-\w*[eE]/u, php: /^-r/u, sh: /^-\w*c/u, bash: /^-\w*c/u, zsh: /^-\w*c/u };
const AWK: ReadonlySet<string> = new Set(['awk', 'gawk', 'nawk', 'mawk']);
/** An awk program that runs a command, pipes its output to one, writes a file, or edits in place. */
const AWK_ACTS = /system\s*\(|print[^;}]*[>|]|-i\s*inplace/u;
const inlineIn = (one: string, o: { readonly piped: boolean }): boolean => {
  const words = shellWords(one).filter((w) => !/^\w+=/u.test(w));
  const head = programOf(words[0] ?? '');
  const flag = INLINE[head];
  if (flag === undefined) return false;
  const rest = words.slice(1);
  // Fed on its input: no script file named, `-` for one, or a heredoc or file read in.
  return rest.some((w) => flag.test(w)) || one.includes('<') || rest.includes('-') || (o.piped && operands(rest).length === 0);
};
export const inlineProgram = (command: string): boolean => {
  const segments = segmentsOf(command);
  if (segments.some((one) => AWK.has(programOf(shellWords(one)[0] ?? ''))) && AWK_ACTS.test(command)) return true;
  return segments.some((one) => inlineIn(one, { piped: command.includes('|') }));
};

/** What runs a line as the machine's administrator: a global install (`sudo pip install x`) asks on every dial. */
const ADMIN: ReadonlySet<string> = new Set(['sudo', 'doas', 'su']);

/** Why a line is not tried in a look, or null: it reaches past this machine, the person's desk, or records them.
 *  Every reason is said where more than one holds (the review of #542). */
const notTried = (command: string): string | null => {
  const remote = reachedHost(command);
  const desk = deskProgram(command);
  const records = recorder(command);
  const admin = segmentsOf(command).map((one) => headOf(wordsOf(one))).find((head) => ADMIN.has(head));
  const sent = sends(command);
  const why = [...(remote === undefined ? [] : [`it reaches ${remote}, past this machine`]), ...(desk === undefined ? [] : [`${desk} reaches your apps, windows or processes`]), ...(records === undefined ? [] : [`${records} records your screen, camera or microphone`]), ...(admin === undefined ? [] : [`${admin} runs it as the machine's administrator`]), ...(sent === undefined ? [] : [`${sent} sends to a registry or fetches past it`])];
  return why.length > 0 ? why.join('; ') : null;
};

/** A look: the run, and what it needs past a look — null where nothing was turned away. */
export type Look = { readonly run: ShellRun | null; readonly needs: string | null };

/** A command run in the read-only jail. One that names a web address past this machine, a desk program or a recorder is
 *  not tried there: its answer would not be the truth. */
export const lookFirst = async (cwd: string, command: string): Promise<Look> => {
  const jail = await shellJail(cwd);
  if (!jail.ok) return { run: { command, output: jail.error, ok: false }, needs: null };
  const why = notTried(command);
  return why === null ? lookOf(command, await runCommand(cwd, command, jail.value, { env: { ...workerEnv(), ...LOOK_ENV } })) : { run: null, needs: why };
};

/** What a run says: its output, or how it ended where it printed nothing. */
export const shellSaid = (ran: ShellRun): string => (ran.output === '' ? `exit ${ran.ok ? '0' : 'non-zero'}, no output` : ran.output);

/** **A command that keeps running** — `caffeinate -t 3600`, a server — started and left to run: a process group of
 *  its own and no pipe back to the daemon, so it outlives this turn and the daemon alike, and the call answers at
 *  once with its pid. `runShell` would hold the turn until `RAW.toolTimeoutMs` and then kill it. It carries the mark
 *  the daemon was launched with, not the daemon's own, so the daemon's sweep leaves it be (`workers/owned.ts`). */
export const startShell = (cwd: string, command: string, jail = unjailed(), ended?: (pid: number) => void): Promise<Result<number, string>> => new Promise((ready) => {
  // Answer only once the shell is running (inside a jail where one is given): a backend failing to start must reach the caller.
  const wrapped = jail.wrap('/bin/sh', ['-c', 'printf "started\\n"; exec /bin/sh -c "$1" >/dev/null 2>&1', 'briefy-shell', command]);
  const child = spawn(wrapped.file, [...wrapped.args], { cwd, env: asLaunched(workerEnv()), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let error = '';
  child.stderr.on('data', (chunk: Buffer) => { error += chunk.toString(); });
  child.once('error', (e) => { ready(err(e.message)); });
  child.once('close', () => { if (child.pid !== undefined) ended?.(child.pid); ready(err(error.trim() || `nothing started in ${cwd}`)); });
  child.stdout.once('data', () => {
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
    ready(child.pid === undefined ? err(`nothing started in ${cwd}`) : ok(child.pid));
  });
});
