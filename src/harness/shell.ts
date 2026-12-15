// `!` shell mode (R25, R26): the developer runs a command in the repo checkout and the filtered output enters the
// conversation as a tool line. It stops there: handing that output to a model was a paid turn nobody asked for (§13).
// The model runs one only through the front's `shell` tool: a look in a read-only jail, or on the developer's yes — a
// card with the exact command, unless the line they typed is that command (task rows 84, 107) — free, as `!` runs.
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
import { registryWay, sends, toolCaches, type Way } from './typed-reach.js';
import { asLaunched } from '../workers/owned.js';
import { runCommand, type Owned } from '../workers/raw-tools.js';
import { shellCheckout } from './shell-checkout.js';
import { lookOf } from './shell-look.js';
import { userDirs } from './turn-scratch.js';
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

/** **The read-only look** (task row 107): one question in the chat cost six cards — `ls`, `node -v`, `head` among them —
 *  because a command ran as you, outside every jail, and so asked first. A command is tried first in a jail: your files
 *  to read but your secrets and Briefy's home, nothing of yours to write, localhost and no further — what a worker's
 *  checks get. No backend is a visible refusal, never an unconfined fallback. */

/** What a jailed run may write: `look`, nothing of the folder's but its ignored build folders; `project`, the project
 *  folder as well, which the dial gives a typed turn at auto-edits and above (the owner, 2026-11-30, D1). */
export type ShellReach = 'look' | 'project';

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

/** **The look's jail**: the folder read-only but its ignored build folders, localhost and no further. With `project`
 *  the folder is writable too, and the person's tool caches (`toolCaches`) — and its git store (`guarded`), Briefy's
 *  home and your secrets stay closed, as in a worker's jail. `way`, the registries' proxy (`typed-reach.ts`): its one
 *  way out. The agent CLIs' skills and the like are read in every reach, never written (`agent-homes.ts agentReads`).
 *  A yes runs with none (`tools/shell.ts approved`): a fixed list of desk allowances failed what it did not list (the
 *  owner, 2026-11-30: osascript driving QuickTime was turned away after a yes). `temps`: a typed chat line's own temp
 *  places (`turn-scratch.ts`), the only ones it writes; else the system's temp folders. */
/** The temp places a line's jail writes: the turn's own, and in the desk jail the per-user cache folder too
 *  (`turn-scratch.ts userDirs`). Never the per-user temp folder, not even Foundation's fresh names in it: other apps
 *  save documents through those names, and a line could swap one mid-save (the review of #592). */
const tempsOf = async (o: JailOf): Promise<{ readonly temps?: readonly string[] }> => {
  if (o.temps === undefined) return {};
  return { temps: o.desk === true ? [...o.temps, ...(await userDirs('DARWIN_USER_CACHE_DIR'))] : o.temps };
};
/** `temps`: a typed chat line's own temp places; `desk`: the desk jail (`jail.ts JailSpec.desk`). */
export type JailOf = { readonly temps?: readonly string[]; readonly desk?: true };
const deskOf = (o: JailOf): { readonly desk?: true } => (o.desk === true ? { desk: true } : {});
export const shellJail = async (cwd: string, reach: ShellReach = 'look', way: Way | null = null, o: JailOf = {}): Promise<Result<Jail, string>> => {
  const backend = detectJailBackend();
  if (!backend.ok || backend.value === 'off') return err('Chat shell needs a jail to keep the checkout read-only; delegate code changes instead.');
  const checkout = await shellCheckout(cwd);
  if (!checkout.ok) return checkout;
  const { repo, builds, guarded } = checkout.value;
  const writes = reach === 'project' && !(await holdsAHome(repo));
  const writable = [...builds, ...(reach === 'project' ? toolCaches() : [])];
  return ok(jailFor({ backend: backend.value, worktree: repo, home: homedir(), guarded, vendor: [], writable, ...netOf(way), denied: [], shared: await agentReads(), ...(await tempsOf(o)), ...(writes ? {} : { readOnly: { root: repo, writable: builds } }), ...deskOf(o) }));
};

/** The network a line's jail reaches: localhost, or the registries' proxy (`typed-reach.ts`). */
const netOf = (way: Way | null): { readonly net: 'local' } | { readonly net: 'proxied'; readonly proxy: number; readonly doors: readonly number[] } =>
  (way === null ? { net: 'local' } : { net: 'proxied', proxy: way.port, doors: [way.port] });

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

/** **A desk line that runs free is one plain command** (the review of #564): `open` of files or folders of the project
 *  that run nothing, `say`, `afplay` of a project file, or `pgrep` — and nothing the shell joins, redirects or expands
 *  (`say ok; curl … | sh` was let through on the word `say`). `osascript` never is: no reading of its script holds
 *  (`«event sysoexec»`, a `¬` across two `-e`, Mail's `send`). Nor is `pbpaste`: the clipboard may hold a password.
 *  Both take the card, and a yes runs them free. */
const FREE_DESK: ReadonlySet<string> = new Set(['open', 'say', 'afplay', 'pgrep']);
export const JOINED = /[;&|`<>\n\r$]/u;
/** Files `open` would run rather than show: scripts, apps, installers, terminal and web shortcuts. */
const RUNNABLE = /\.(?:command|sh|bash|zsh|tool|app|workflow|scpt|scptd|applescript|terminal|pkg|mpkg|py|rb|pl|js|jar|webloc|inetloc|url|fileloc)\b/iu;
/** Apps that run what they are handed. */
const RUNNERS = /terminal|iterm|ghostty|warp|kitty|alacritty|wezterm|hyper|script\s+editor|automator|shortcuts|osascript/iu;
/** A word naming another program to run: a URL scheme (`shortcuts://…`, `file:…`) opens whatever handles it. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;
/** Flags of `say` that write a file or send the speech away. */
const SAY_SENDS = /^(?:-o|--output-file|-n|--network-send)/u;

/** Any of the owner's, group's or others' execute bits. */
const RUNS_BITS = 0o111;
/** A file or folder of the project that runs nothing: inside the folder as the disk has it, no script or app by its
 *  name, no execute bit, no URL. */
export const shownFile = async (cwd: string, word: string): Promise<boolean> => {
  if (RUNNABLE.test(word) || SCHEME.test(word)) return false;
  const [root, full] = await Promise.all([realOf(cwd), realOf(resolve(cwd, word))]);
  const info = full === root || full.startsWith(`${root}${sep}`) ? await statAt(full, '.') : null;
  return info !== null && (info.isDirectory() || (info.mode & RUNS_BITS) === 0);
};

/** `open` and `afplay`: at least one file of the project, every one shown or played and none run; for `open`, an app
 *  named only where it runs nothing it is handed, and no arguments passed on to it. */
const APP_FLAGS: ReadonlySet<string> = new Set(['-a', '-b']);
const showsFiles = async (cwd: string, words: readonly string[]): Promise<boolean> => {
  const files = words.filter((w, i) => !w.startsWith('-') && !APP_FLAGS.has(words[i - 1] ?? ''));
  if (files.length === 0 || words.includes('--args') || words.some((w, i) => APP_FLAGS.has(words[i - 1] ?? '') && RUNNERS.test(w))) return false;
  return (await Promise.all(files.map((f) => shownFile(cwd, f)))).every(Boolean);
};

/** **A line that first moves into a folder of the project** (`cd <folder> && …`; the fifth 17-job matrix's vplay: `cd
 *  <project> && ffplay …` left running was no player, so it started in the project's jail, which has no window, and the
 *  player was gone 2 s later): read as what follows, from that folder. A folder named with an expansion, `~`, or past
 *  the project leaves the line as it was. */
const MOVED_IN = /^\s*cd\s+("[^"$`\\]*"|'[^']*'|[^\s;&|<>()'"$`\\~]+)\s*&&\s*/u;
export const fromItsFolder = async (cwd: string, command: string): Promise<{ readonly cwd: string; readonly command: string }> => {
  const moved = MOVED_IN.exec(command);
  if (moved === null) return { cwd, command };
  const [root, full] = await Promise.all([realOf(cwd), realOf(resolve(cwd, unquoted(moved[1] ?? '')))]);
  return full === root || full.startsWith(`${root}${sep}`) ? { cwd: full, command: command.slice(moved[0].length) } : { cwd, command };
};

/** **A plain wait before a look at the process list** (`sleep 2; pgrep -fl ffplay`): the line after the wait, else the
 *  line as it was. */
const SLEPT = /^\s*sleep\s+\d+(?:\.\d+)?s?\s*(?:;|&&)\s*/u;
export const afterSleep = (command: string): string => command.replace(SLEPT, '');

/** The desk program a line is, where the whole line is that one program showing, playing or reading — else nothing. */
export const deskAlone = async (cwd: string, line: string): Promise<string | undefined> => {
  const { cwd: from, command } = await fromItsFolder(cwd, line);
  if (JOINED.test(command) || recorder(command) !== undefined || reachedHost(command) !== undefined) return undefined;
  const [head = '', ...rest] = shellWords(command);
  if (!FREE_DESK.has(head)) return undefined;
  const alone = head === 'open' || head === 'afplay' ? await showsFiles(from, rest) : head !== 'say' || !rest.some((w) => SAY_SENDS.test(w));
  return alone ? head : undefined;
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
export const notTried = (command: string): string | null => {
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

/** A line's way out, what its programs are told, and its end: at `project` the registries' own, else none, offline. */
const wayOut = async (reach: ShellReach): Promise<{ readonly way: Way | null; readonly env: Readonly<Record<string, string>>; readonly done: () => void }> => {
  const way = reach === 'project' ? await registryWay() : null;
  return { way, env: way?.env ?? LOOK_ENV, done: () => { way?.done(); } };
};

/** A command tried in the read-only jail first — or, at `project`, the jail that writes the project folder. One that
 *  names a web address past this machine, a desk program or a recorder is not tried: it runs once, free, on your yes. */
/** What a line of a typed turn is given (`tools/shell.ts lineOf`): what it is told, and the temp places it may write. */
export type LineTurn = JailOf & { readonly env?: Readonly<Record<string, string>>; /** The turn's stop: it ends the line, and nothing is asked after it. */ readonly signal?: AbortSignal | undefined; /** A check, which nobody is asked about: tried wherever it reaches, so the jail's own refusal is the answer — but for a desk program, which answers wrong in it and says nothing. */ readonly check?: true };
/** `turn.desk`: the line the chat's judge let run (`tools/shell-judge.ts`), in the project's jail with the window and app
 *  services (`jail.ts DESK_RULES`): tried whatever program it names, since what is not for the jail was carded before. */
export const lookFirst = async (cwd: string, command: string, reach: ShellReach = 'look', turn: LineTurn = {}): Promise<Look | null> => {
  // A typed line reaches the package registries through their proxy (`typed-reach.ts`), and asks for the rest here.
  const { way, env, done } = await wayOut(reach);
  const jail = await shellJail(cwd, reach, way, turn);
  const why = turn.desk === true || (turn.check === true && deskProgram(command) === undefined) ? null : notTried(command);
  if (!jail.ok || why !== null) {
    done();
    return jail.ok ? { run: null, needs: why } : { run: { command, output: jail.error, ok: false }, needs: null };
  }
  return lookOf(command, await runCommand(cwd, command, jail.value, { env: { ...workerEnv(), ...turn.env, ...env }, signal: turn.signal }).finally(done), turn.signal);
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
