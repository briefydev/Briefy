// **A worker's checkout, opened in your editor** (plan step 2b, the IDE handoff): `^A o`. Superset opens a workspace
// in the IDE you pick from a list; Briefy opens the task's checkout in the editor you are already in. The terminal
// says which: on macOS an editor's own terminal runs with that app's bundle id (`__CFBundleIdentifier`), so a cockpit
// inside one opens the checkout in that same app. Outside one: the editor `$VISUAL` or `$EDITOR` names when it has a
// window, else the first editor command on the PATH, else (macOS) an editor app that is installed, else the terminal
// editor they name — the screen handed over as `^E` hands it — else the file manager. A terminal editor is last among
// editors on purpose: `EDITOR=vim` is often git's alone, set by someone whose editor has a window.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readBoard } from './board-read.js';
import type { Client, There } from '../ui/client.js';
import type { Handed, Program } from '../ui/handover.js';
import { onPath } from './picker.js';
import { FAILED, type Tell } from '../ui/live.js';
import { isPng } from '../ui/paint/png.js';
import { attempt } from '../core/result.js';

/** Editors with a window, as macOS names their apps: the bundle id, the app's folder name, the name said. */
const APPS: readonly { readonly bundle: string; readonly app: string; readonly name: string }[] = [
  { bundle: 'com.todesktop.230313mzl4w4u92', app: 'Cursor.app', name: 'Cursor' },
  { bundle: 'com.microsoft.VSCode', app: 'Visual Studio Code.app', name: 'VS Code' },
  { bundle: 'com.exafunction.windsurf', app: 'Windsurf.app', name: 'Windsurf' },
  { bundle: 'dev.zed.Zed', app: 'Zed.app', name: 'Zed' },
  { bundle: 'com.sublimetext.4', app: 'Sublime Text.app', name: 'Sublime Text' },
];
/** Editor commands with a window, in the order one is taken off the PATH, and the name each is said by. */
const COMMANDS: Readonly<Record<string, string>> = { cursor: 'Cursor', code: 'VS Code', windsurf: 'Windsurf', zed: 'Zed', subl: 'Sublime Text', idea: 'IntelliJ IDEA', webstorm: 'WebStorm' };
/** What an editor command is told to wait with, dropped: a checkout is opened, not edited and waited on. */
const WAITS: ReadonlySet<string> = new Set(['--wait', '-w']);
/** Where macOS keeps apps: the machine's, then the person's own. */
const APP_DIRS = (home: string): readonly string[] => ['/Applications', join(home, 'Applications')];
/** How long an editor's launcher may take to hand the folder to its app. */
const OPEN_MS = 15_000;

/** How the checkout is opened: in a window of its own, or on this terminal, handed over and taken back. */
export type Opener = { readonly how: 'window' | 'terminal'; readonly program: Program; readonly name: string };

type Where = { readonly env: NodeJS.ProcessEnv; readonly platform: NodeJS.Platform; readonly exists?: (p: string) => boolean };

/** The editor app this terminal runs inside — macOS alone says, by the bundle id it hands its children. */
const insideApp = (dir: string, o: Where): Opener | null => {
  const inside = o.platform === 'darwin' ? APPS.find((a) => a.bundle === o.env['__CFBundleIdentifier']) : undefined;
  return inside === undefined ? null : { how: 'window', program: { command: 'open', args: ['-b', inside.bundle, dir] }, name: inside.name };
};

/** An editor app installed where macOS keeps apps, when none of its commands is on the PATH. */
const installedApp = (dir: string, o: Where): Opener | null => {
  if (o.platform !== 'darwin') return null;
  const exists = o.exists ?? existsSync;
  const installed = APPS.flatMap((a) => APP_DIRS(o.env['HOME'] ?? '').map((d) => ({ ...a, path: join(d, a.app) }))).find((a) => exists(a.path));
  return installed === undefined ? null : { how: 'window', program: { command: 'open', args: ['-a', installed.path, dir] }, name: installed.name };
};

/** The editor `$VISUAL` or `$EDITOR` names, when it has a window: its own words, less the wait. */
const namedEditor = (dir: string, said: readonly string[]): Opener | null => {
  const [command = '', ...args] = said;
  const name = COMMANDS[basename(command)];
  return name === undefined ? null : { how: 'window', program: { command, args: [...args.filter((a) => !WAITS.has(a)), dir] }, name };
};

/** The first editor command with a window on the PATH. */
const pathEditor = (dir: string, o: Where): Opener | null => {
  const found = Object.keys(COMMANDS).find((c) => onPath(c, o.env, o.exists));
  return found === undefined ? null : { how: 'window', program: { command: found, args: [dir] }, name: COMMANDS[found] ?? found };
};

/** With no editor that has a window: the terminal editor they name, on this screen, else the file manager. */
const lastResort = (dir: string, said: readonly string[], platform: NodeJS.Platform): Opener => {
  const [command = '', ...args] = said;
  if (command !== '') return { how: 'terminal', program: { command, args: [...args, dir] }, name: basename(command) };
  const mac = platform === 'darwin';
  return { how: 'window', program: { command: mac ? 'open' : 'xdg-open', args: [dir] }, name: mac ? 'Finder' : 'the file manager' };
};

/** Where `dir` is opened, read from the environment and the disk alone: nothing is run to find out. */
export const openerFor = (dir: string, o: Where): Opener => {
  const said = (o.env['VISUAL'] ?? o.env['EDITOR'] ?? '').trim().split(/\s+/u).filter((p) => p !== '');
  return insideApp(dir, o) ?? namedEditor(dir, said) ?? pathEditor(dir, o) ?? installedApp(dir, o) ?? lastResort(dir, said, o.platform);
};

type OpenDeps = { readonly client: Client; readonly io: Handed; readonly say: Tell; readonly env: NodeJS.ProcessEnv; readonly platform: NodeJS.Platform; readonly there?: There };

/** A checkout on another machine is that machine's path, which this one's disk cannot be asked about (`briefy --host`). */
const onDisk = (dir: string | null, there: There | undefined): dir is string => dir !== null && (there !== undefined || existsSync(dir));

/** A worker's checkout off the board, read fresh — or why there is none to open. */
const checkoutOf = async (client: Client, taskId: string, there: There | undefined): Promise<{ readonly dir: string; readonly running: boolean } | string> => {
  const row = (await readBoard(client))?.find((t) => t.id === taskId);
  const dir = row?.worktree ?? null;
  if (onDisk(dir, there)) return { dir, running: row?.state === 'running' };
  return `#${taskId} has no checkout on disk${row?.state === 'merged' ? ' — it was given back when its work merged' : ''}`;
};

/** `^A o` on a worker: its checkout opened where `openerFor` says. A running worker is still writing there, and the
 *  line says that too. A checkout on the daemon's other machine is said, never opened here: an editor on this
 *  machine handed that path would open nothing, or a different folder that happens to share it. */
export const openCheckout = async (d: OpenDeps, taskId: string): Promise<void> => {
  const found = await checkoutOf(d.client, taskId, d.there);
  if (typeof found === 'string') {
    d.say(found, '', FAILED);
    return;
  }
  if (d.there !== undefined) {
    d.say(`#${taskId}'s checkout is on ${d.there.target} at ${found.dir} — ^A o opens editors on this machine only; open it there (ssh ${d.there.target})`);
    return;
  }
  const opener = openerFor(found.dir, { env: d.env, platform: d.platform });
  if (opener.how === 'terminal') {
    const ran = await d.io.handOver(opener.program);
    d.say(ran.ok ? `back from ${opener.name} on #${taskId}'s checkout` : ran.error, '', ran.ok ? {} : FAILED);
    return;
  }
  const still = found.running ? ' — it is still running and writing there too' : '';
  execFile(opener.program.command, [...opener.program.args], { timeout: OPEN_MS }, (e) => {
    d.say(e === null ? `#${taskId}'s checkout is open in ${opener.name}${still}` : `could not open #${taskId}'s checkout in ${opener.name}: ${e.message}`, '', e === null ? {} : FAILED);
  });
};

/** A pull request's page in your browser (task row 74): handed to the system's own opener — `open` on macOS,
 *  `xdg-open` elsewhere — which gives a URL to the browser you set as the default. A drive of a throwaway home
 *  (`BRIEFY_OPEN_PAGES=never`, as `clients/browser-host.ts` reads it) says the link instead of opening it. */
export const openLink = (url: string, d: { readonly say: Tell; readonly platform: NodeJS.Platform; readonly env: NodeJS.ProcessEnv }): void => {
  if (d.env['BRIEFY_OPEN_PAGES'] === 'never') {
    d.say(`not opened here: ${url}`);
    return;
  }
  execFile(d.platform === 'darwin' ? 'open' : 'xdg-open', [url], { timeout: OPEN_MS }, (e) => {
    d.say(e === null ? `opened ${url} in your browser` : `could not open ${url}: ${e.message}`, '', e === null ? {} : FAILED);
  });
};

/** Briefy's own folder of the pictures pressed open, under its home: every file in it is named by Briefy. */
const PICTURES = 'pictures';
/** Hex of the bytes' hash a picture's file is named by: the same picture pressed twice is one file, never two. */
const NAME_HEX = 16;

/** An inline picture pressed in a worker's pane (T18 row 9), full size in the system's image viewer: Preview on macOS,
 *  `xdg-open` elsewhere. The PNG the worker's image event carried is written, byte for byte, to a file Briefy names
 *  under its own home — never a path the worker named — so a press can only ever open a PNG, and bytes that are not
 *  one are refused. On a `briefy --host` client the bytes are already here, so it opens on this machine. Success is
 *  silent, as a copy's is: the viewer's window says it. A drive of a throwaway home opens nothing, as `openLink`. */
export const openPicture = (png: string, d: { readonly home: string; readonly say: Tell; readonly platform: NodeJS.Platform; readonly env: NodeJS.ProcessEnv }): void => {
  const bytes = Buffer.from(png, 'base64');
  if (!isPng(bytes)) {
    d.say('that picture is not a PNG — nothing was opened', '', FAILED);
    return;
  }
  const dir = join(d.home, PICTURES);
  const file = join(dir, `${createHash('sha256').update(bytes).digest('hex').slice(0, NAME_HEX)}.png`);
  const kept = attempt(() => { mkdirSync(dir, { recursive: true }); writeFileSync(file, bytes); });
  if (!kept.ok) {
    d.say(`could not write the picture to open it: ${kept.error.message}`, '', FAILED);
    return;
  }
  if (d.env['BRIEFY_OPEN_PAGES'] === 'never') {
    d.say(`not opened here: ${file}`);
    return;
  }
  const mac = d.platform === 'darwin';
  execFile(mac ? 'open' : 'xdg-open', mac ? ['-a', 'Preview', file] : [file], { timeout: OPEN_MS }, (e) => {
    if (e !== null) d.say(`could not open the picture in ${mac ? 'Preview' : 'your image viewer'}: ${e.message}`, '', FAILED);
  });
};
