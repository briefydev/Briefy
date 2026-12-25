// **Each typed turn's own scratch folder** (the owner, 2026-11-30, the third 17-job matrix: 7 cards where a plain agent
// CLI asked none). The chat picked fixed names in /tmp — `/tmp/dzpptx-build`, `/tmp/vcap_work` — so a later run reused
// an earlier run's build script, a folder one line made was "outside this folder" to the next edit, and about twelve
// folders were left loose in /tmp. Now a turn the person typed has one folder of its own under the system's temp folder,
// named once per turn, handed to each shell line of the turn as TMPDIR (TMP, TEMP, and LibreOffice's profile in it) and
// open to those lines (`workers/jail-turn.ts`). What a line or an edit of the turn makes there, or anywhere in temp, is the
// turn's own (`tools/shell.ts`, `own-door.ts`). The folder goes when the turn ends — kept only where the project holds a
// link into it — and one left behind by a process that is gone is swept.
import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { cp, mkdir, readdir, readlink, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { within } from '../core/files.js';
import { log } from '../core/log.js';
import { tryCatch } from '../core/result.js';
import { pidThere } from '../pid.js';
import { onDiskSoFar } from '../workers/jail-paths.js';
import { newTurnFolder, readyTurns, turnsFolder, turnsStand, usersFolder } from '../workers/jail-turn.js';
import { wholeWritten } from '../workers/jail-written.js';
import { outOfTheWay, setAside } from '../workers/left-behind.js';
import { OUTLIVES } from '../workers/own-temp.js';

const DAY_MS = 86_400_000, WEEK_MS = 604_800_000;
/** Random characters in the name of a copy made beside a link. */
const NAME_CHARS = 8;
const PRIVATE = 0o700;
/** How an earlier Briefy named a turn's folder, beside the others in the temp folder. */
const EARLIER = 'briefy-turn-';
/** How deep the project is read for a link into the folder, and the folders that are never the person's own. */
const LINK_DEPTH = 2;
const SKIPPED: ReadonlySet<string> = new Set(['.git', 'node_modules']);

type Turn = { readonly turnId: string; readonly dir: string; readonly began: number };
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

/** Whether no project links into a turn's folder any more (`KEPT`). */
const unlinked = async (at: string): Promise<boolean> => {
  const from = await tryCatch(async () => String(await wholeWritten(join(at, KEPT))));
  return !from.ok || (await linksInto(from.value, onDiskSoFar(at))).length === 0;
};
/** Whether the process a turn's folder is named after (`newTurnFolder`) is gone. */
const ended = (name: string): boolean => { const pid = Number(name.split('-')[0]); return Number.isInteger(pid) && pid > 0 && !pidThere(pid); };
/** A real folder of the user's that nothing has touched for `ms`. */
const untouched = async (at: string, ms: number): Promise<boolean> => { const there = await usersFolder(at); return there !== null && Date.now() - there.mtimeMs >= ms; };
const entriesOf = async (dir: string): Promise<readonly string[]> => { const listed = await tryCatch(() => readdir(dir)); return listed.ok ? listed.value : []; };
/** Whether nothing in the folder was saved in the last week: an editor may write a file in place. */
const unsaved = async (at: string): Promise<boolean> => {
  const saved = await Promise.all((await entriesOf(at)).map((name) => tryCatch(() => stat(join(at, name)))));
  return saved.every((file) => !file.ok || Date.now() - file.value.mtimeMs >= WEEK_MS);
};
/** Whether a folder in the parent has nobody left to use it. */
const spent = async (parent: string, name: string): Promise<boolean> => {
  const at = join(parent, name);
  return (ended(name) || (name.startsWith(OUTLIVES) && await untouched(at, WEEK_MS) && await unsaved(at))) && unlinked(at);
};
/** The folders the log has said are left, each once. */
const saidLeft = new Set<string>();
/** Folders whose process is gone, removed, and one that may outlive its process (`own-temp.ts`) once nothing has touched it for
 *  a week. An earlier Briefy's go a day old: they lie in the shared temp folder, and are only ever moved out of it. One a
 *  project still links into stays. */
const sweep = async (): Promise<void> => {
  const parent = turnsFolder(), temp = onDiskSoFar(tmpdir());
  if (await readyTurns()) {
    for (const name of await entriesOf(parent)) if (await spent(parent, name)) await outOfTheWay(join(parent, name), `turn-${name}`);
  }
  for (const at of (await entriesOf(temp)).filter((name) => name.startsWith(EARLIER)).map((name) => join(temp, name))) {
    if (!(await untouched(at, DAY_MS)) || !(await unlinked(at))) continue;
    const gone = await setAside(at, basename(at));
    if (!gone.ok && !saidLeft.has(at)) log(`a turn's folder is left in the temp folder: ${gone.error.message}`);
    if (!gone.ok) saidLeft.add(at);
  }
};

/** **The turn's folder, named** (not made): the one the turn's state names and its lines are handed. A new turn in the
 *  folder leaves the last one's. */
export const turnFolder = (cwd: string, turnId: string): string => {
  const was = turns.get(cwd);
  if (was?.turnId === turnId) return was.dir;
  if (was !== undefined) void leave(cwd, was);
  void sweep();
  const dir = newTurnFolder();
  turns.set(cwd, { turnId, dir, began: Date.now() });
  return dir;
};

/** Said once in the log: why the lines of a turn have no folder of their own. */
let said = false;
const noFolder = (): void => {
  if (!said) log(`the chat's turns have no temp folder of their own: none of the names Briefy tries in ${dirname(turnsFolder())}, from ${basename(turnsFolder())} on, could be used`);
  said = true;
};

/** **The turn's folder, made**: private, and the turn's own — or null where it could not be made as one. */
export const turnScratch = async (cwd: string, turnId: string): Promise<string | null> => {
  const dir = turnFolder(cwd, turnId);
  if (!(await turnsStand(dir))) { noFolder(); return null; }
  const made = await tryCatch(() => mkdir(dir, { mode: PRIVATE }));
  return made.ok || (await usersFolder(dir)) !== null ? dir : null;
};

/** **When the turn began**: a file born since is one it made, and may change or delete as its own. */
export const turnBegan = (cwd: string, turnId: string): number => {
  turnFolder(cwd, turnId);
  return turns.get(cwd)?.began ?? Date.now();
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
