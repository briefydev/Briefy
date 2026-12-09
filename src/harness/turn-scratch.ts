// **Each typed turn's own scratch folder** (the owner, 2026-11-30, the third 17-job matrix: 7 cards where a plain agent
// CLI asked none). The chat picked fixed names in /tmp — `/tmp/dzpptx-build`, `/tmp/vcap_work` — so a later run reused
// an earlier run's build script, a folder one line made was "outside this folder" to the next edit, and about twelve
// folders were left loose in /tmp. Now a turn the person typed has one folder of its own under the system's temp folder,
// named once per turn, told to the chat in the turn's state and handed to each shell line of the turn as TMPDIR (TMP,
// TEMP, and LibreOffice's profile in it). What a line or an edit of the turn makes there, or anywhere in temp, is the
// turn's own (`tools/shell.ts`, `own-door.ts`). The folder goes when the turn ends — kept only where the project holds a
// link into it — and one left behind (a daemon that stopped mid-turn) is swept a day on, as the undo snapshots are.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { cp, lstat, mkdir, readdir, readFile, readlink, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { within } from '../core/files.js';
import { tryCatch } from '../core/result.js';
import { onDiskSoFar } from '../workers/jail-paths.js';
import { scratchDirs } from '../workers/jail.js';

/** The name every turn's folder starts with: what the sweep looks for, and nothing else. */
const TURN_PREFIX = 'briefy-turn-';
const DAY_MS = 86_400_000;
/** Random characters in a turn's folder name. */
const NAME_CHARS = 8;
const PRIVATE = 0o700;
/** How deep the project is read for a link into the folder, and the folders that are never the person's own. */
const LINK_DEPTH = 2;
const SKIPPED: ReadonlySet<string> = new Set(['.git', 'node_modules']);

type Turn = { readonly turnId: string; readonly dir: string; readonly made: Set<string> };
/** The turn now in each folder the chat serves: one at a time (`front-lane.ts`). */
const turns = new Map<string, Turn>();


type Link = { readonly link: string; readonly to: string };
/** The link at `at`, where its target lies in `dir`. */
const linkInto = async (at: string, dir: string): Promise<readonly Link[]> => {
  const to = await tryCatch(() => readlink(at));
  const target = to.ok ? onDiskSoFar(resolve(dirname(at), to.value)) : '';
  return to.ok && within(target, dir) ? [{ link: at, to: target }] : [];
};
/** Links in the project, two folders deep at most, whose target lies in `dir`. */
const linksInto = async (cwd: string, dir: string, depth = 0): Promise<readonly Link[]> => {
  const listed = await tryCatch(() => readdir(cwd, { withFileTypes: true }));
  const entries: readonly Dirent[] = listed.ok ? listed.value : [];
  const found: Link[] = [];
  for (const e of entries) {
    const at = join(cwd, e.name);
    if (e.isSymbolicLink()) found.push(...await linkInto(at, dir));
    else if (e.isDirectory() && depth < LINK_DEPTH && !SKIPPED.has(e.name)) found.push(...await linksInto(at, dir, depth + 1));
  }
  return found;
};

/** **A file the project links to is the project's** (the review of #574): moved in where its link was — copied beside it
 *  first, then put in its place — so no link is left pointing at a folder that goes. False where one could not be. */
const takeIn = async (link: string, to: string): Promise<boolean> => {
  const beside = `${link}.briefy-${randomUUID().slice(0, NAME_CHARS)}`;
  const copied = await tryCatch(() => cp(to, beside, { recursive: true, verbatimSymlinks: true }));
  if (!copied.ok) return false;
  const placed = await tryCatch(async () => { await unlink(link); await rename(beside, link); });
  if (!placed.ok) await rm(beside, { recursive: true, force: true });
  return placed.ok;
};

/** The mark of a folder kept because the project still links into it: the project's path. Never swept while it does. */
const KEPT = '.briefy-linked-from';

/** **What a turn leaves**: what the project links to in its folder taken in, then the folder removed — or, where a file
 *  could not be taken in, the folder kept and marked, so the sweep leaves it while the link stands. */
const leave = async (cwd: string, turn: Turn): Promise<void> => {
  const links = await linksInto(cwd, turn.dir);
  const taken = await Promise.all(links.map((l) => takeIn(l.link, l.to)));
  if (taken.every(Boolean)) { await rm(turn.dir, { recursive: true, force: true }); return; }
  await tryCatch(() => writeFile(join(turn.dir, KEPT), cwd));
};

/** A turn folder a day old that no project links into any more (`KEPT`). */
const stale = async (at: string, now: number): Promise<boolean> => {
  const s = await tryCatch(() => lstat(at));
  if (!s.ok || !s.value.isDirectory() || now - s.value.mtimeMs < DAY_MS) return false;
  const from = await tryCatch(() => readFile(join(at, KEPT), 'utf8'));
  return !from.ok || (await linksInto(from.value, onDiskSoFar(at))).length === 0;
};
/** Turn folders a day old, left by a daemon that stopped mid-turn: removed — but for one a project still links into. */
const sweep = async (now = Date.now()): Promise<void> => {
  const names = await tryCatch(() => readdir(tmpdir()));
  for (const name of names.ok ? names.value : []) {
    const at = join(tmpdir(), name);
    if (name.startsWith(TURN_PREFIX) && await stale(at, now)) await rm(at, { recursive: true, force: true });
  }
};

/** **The turn's folder, named** (not made): the one the turn's state names and its lines are handed. A new turn in the
 *  folder leaves the last one's. */
export const turnFolder = (cwd: string, turnId: string): string => {
  const was = turns.get(cwd);
  if (was?.turnId === turnId) return was.dir;
  if (was !== undefined) void leave(cwd, was);
  void sweep();
  const dir = join(onDiskSoFar(tmpdir()), `${TURN_PREFIX}${randomUUID().slice(0, NAME_CHARS)}`);
  turns.set(cwd, { turnId, dir, made: new Set([dir]) });
  return dir;
};

/** **The turn's folder, made**: private, and the turn's own — or null where it could not be made as one. */
export const turnScratch = async (cwd: string, turnId: string): Promise<string | null> => {
  const dir = turnFolder(cwd, turnId);
  const made = await tryCatch(() => mkdir(dir, { mode: PRIVATE }));
  if (made.ok) return dir;
  const there = await tryCatch(() => stat(dir));
  return there.ok && there.value.isDirectory() && there.value.uid === process.getuid?.() ? dir : null;
};

/** **The places the turn made**: its folder, and what its lines and edits made (`lost-places.ts linePlaces`). A later
 *  line or edit of the same turn may change or delete them, as its own. */
export const turnMade = (cwd: string, turnId: string): Set<string> => {
  turnFolder(cwd, turnId);
  return turns.get(cwd)?.made ?? new Set();
};

/** **The temp places a line of the turn may write** (`workers/jail.ts JailSpec.temps`): its folder, and what the turn made
 *  below the system's temp folders — never one of those folders whole, nor anything past them. */
export const turnTemps = (cwd: string, turnId: string): readonly string[] => {
  const roots = scratchDirs().map(onDiskSoFar);
  return [...turnMade(cwd, turnId)].filter((p) => roots.some((r) => p !== r && within(p, r)));
};

/** **The turn is over** (`front.ts`): its folder goes. */
export const endTurn = async (cwd: string, turnId: string): Promise<void> => {
  const turn = turns.get(cwd);
  if (turn?.turnId !== turnId) return;
  turns.delete(cwd);
  await leave(cwd, turn);
};

/** What a shell line of the turn is told: the folder as its temp folder, and LibreOffice's profile in it, so a
 *  `soffice --convert-to` writes nothing under ~/Library. */
export const scratchEnv = (dir: string): Readonly<Record<string, string>> =>
  ({ TMPDIR: dir, TMP: dir, TEMP: dir, UserInstallation: `file://${dir}/lo` });

/** **macOS's per-user folders, as `getconf` names them**: asked once each; none elsewhere.
 *  - `DARWIN_USER_CACHE_DIR`, which a program with a window writes: without it ffplay crashed in the desk jail and
 *    LibreOffice made no file (measured 2026-12-01).
 *  - `DARWIN_USER_TEMP_DIR`, where Foundation puts a file it writes safely whatever TMPDIR says (`sips --resampleWidth`
 *    in place). The jail does not write it: other apps' saves pass through it (the review of #592); the tests name it. */
const asked = new Map<string, Promise<readonly string[]>>();
export const userDirs = (name: 'DARWIN_USER_CACHE_DIR' | 'DARWIN_USER_TEMP_DIR'): Promise<readonly string[]> => {
  const was = asked.get(name);
  if (was !== undefined) return was;
  const dirs: Promise<readonly string[]> = process.platform === 'darwin'
    ? new Promise((done) => { execFile('/usr/bin/getconf', [name], { encoding: 'utf8' }, (_e, out) => { const said = out.trim(); done(said === '' ? [] : [said.replace(/\/$/u, '')]); }); })
    : Promise.resolve([]);
  asked.set(name, dirs);
  return dirs;
};

/** **Where a jailed line's programs keep their caches** (the 17-job race, run 8, 2026-12-03): `~/.cache` is the jail's to
 *  read, never to write, so fontconfig — behind matplotlib, ffmpeg's text, ImageMagick — said "No writable cache
 *  directories" and the chat spent a call on it. Pointed into the turn's folder, a program writes its cache there by the
 *  XDG convention, and the home stays unwritten. uv's download cache, which the jail writes where it is (`typed-reach.ts
 *  toolCaches`, passed as `caches`), is named so it is still the one used. A yes runs with the person's own caches. */
export const cacheEnv = (dir: string, caches: readonly string[], home: string = homedir()): Readonly<Record<string, string>> => {
  const uv = join(home, '.cache', 'uv');
  const keepUv = process.env['UV_CACHE_DIR'] === undefined && caches.includes(uv);
  return { XDG_CACHE_HOME: join(dir, 'cache'), ...(keepUv ? { UV_CACHE_DIR: uv } : {}) };
};

/** The line the turn's state carries. */
export const scratchSaid = (dir: string): string => `this turn's scratch folder, TMPDIR in your shell lines: ${dir} — removed when the turn ends`;
