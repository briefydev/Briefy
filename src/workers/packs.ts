// **Packs: the know-how a kind of work needs, handed to the worker.** A worker carries your own skills and none of
// the repo's, so it may start with no skill for work that is not code — a film, a workbook, a deck. On a public test of
// 87 tasks, hand-picked skills raised agents' pass rate from 33.9% to 50.5%, and the skills an agent wrote for itself
// lowered it by 8 to 11.5 points (SkillsBench, arXiv 2602.12670). So a pack is Briefy's own: a folder it ships, never
// fetched and never written by a worker, and handed to every worker started in a repo in the way its CLI takes one.
//
// **A repo that names none gets every pack Briefy ships** (the owner, 2026-11-29: "always think as a new user who would
// use briefy for different purpose"). A person who opens Briefy in a folder of clips to make a Reel never writes a
// `.briefy.json`, and was handed no video know-how at all. A repo narrows the list by naming packs
// (`"packs": ["video"]`), or turns them off with `"packs": []`. Each skill says when to use it and when not to, so a
// worker on code reads past the film ones.
//
// The same test found one to three focused skills help most and long cover-everything text hardly at all, and a test
// of video agents found written editing advice made no real difference: a pack is steps, the limits the work is held
// to and the words it is refused in — what the checks will measure — never general advice.
//
// A pack is shipped as plain files (`packs/<name>/pack.json`, its skills beside it) and laid out under Briefy's home
// as the first CLI reads a plugin: the same files, and the manifest that CLI looks for written from `pack.json`. One
// place for a checkout and an installed Briefy alike, read by every worker's jail and written by none.
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { log } from '../core/log.js';
import { paths, writeWhole } from '../core/paths.js';
import { attempt, tryCatch } from '../core/result.js';

/** Where the packs Briefy ships are, as shipped: beside its source, in a checkout. */
const SHIPPED = fileURLToPath(new URL('../../packs/', import.meta.url));
/** What makes a shipped folder a pack. */
const PACK = 'pack.json';
const packSchema = z.object({ version: z.string().min(1), description: z.string().min(1) });
/** The manifest the first CLI reads a plugin folder by, and the name its skills are listed under: `briefy-video:make-film`. */
const PLUGIN = join('.claude-plugin', 'plugin.json');
const pluginOf = (name: string, pack: z.infer<typeof packSchema>): string => `${JSON.stringify({ name: `briefy-${name}`, version: pack.version, description: pack.description, author: { name: 'Briefy' } })}\n`;
/** A pack's name is a folder's: small letters, digits and dashes, so a declared name can never leave the packs folder. */
const NAME = /^[a-z][a-z0-9-]*$/u;

/** A repo's declared packs: the folders of the ones Briefy ships, laid out, and the names it does not ship. */
type Packs = { readonly dirs: readonly string[]; readonly unknown: readonly string[] };
const NONE: Packs = { dirs: [], unknown: [] };
/** Where packs are shipped from and laid out to: Briefy's own two folders, or a test's. */
type Places = { readonly from?: string; readonly to?: string };

/** A file as `text`, written only where it does not already say so: a CLI reading a pack is never handed a file
 *  half rewritten with the words it had. */
const written = async (file: string, text: string): Promise<void> => {
  const was = await tryCatch(() => readFile(file, 'utf8'));
  if (was.ok && was.value === text) return;
  await mkdir(dirname(file), { recursive: true });
  await writeWhole(file, text);
};

/** One shipped pack laid out under `to`: every file of it, and the plugin manifest. Its folder, or null where `name`
 *  is no pack Briefy ships. */
const laidOut = async (name: string, from: string, to: string): Promise<string | null> => {
  const pack = NAME.test(name) ? await tryCatch(() => readFile(join(from, name, PACK), 'utf8')) : null;
  const read = pack?.ok === true ? attempt((): unknown => JSON.parse(pack.value)) : null;
  const said = read?.ok === true ? packSchema.safeParse(read.value) : null;
  if (said?.success !== true) return null;
  const files = (await readdir(join(from, name), { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(join(from, name).length + 1));
  await Promise.all(files.map(async (file) => written(join(to, name, file), await readFile(join(from, name, file), 'utf8'))));
  await written(join(to, name, PLUGIN), pluginOf(name, said.data));
  return join(to, name);
};

/** The names of every pack Briefy ships: each folder under `from` with a `pack.json`, in name order. */
const shippedNames = async (from: string): Promise<readonly string[]> => {
  const folders = await tryCatch(() => readdir(from, { withFileTypes: true }));
  if (!folders.ok) return [];
  const names = folders.value.filter((entry) => entry.isDirectory() && NAME.test(entry.name)).map((entry) => entry.name).sort();
  const packs = await Promise.all(names.map(async (name) => (await tryCatch(() => readFile(join(from, name, PACK), 'utf8'))).ok));
  return names.filter((_, i) => packs[i]);
};

/** The declared names, each once: laid out as a pack Briefy ships, or said as a name that is not one. */
export const packsOf = async (declared: readonly string[], { from = SHIPPED, to = paths.packs }: Places = {}): Promise<Packs> => {
  const names = [...new Set(declared)];
  const dirs = await Promise.all(names.map((name) => tryCatch(() => laidOut(name, from, to)).then((laid) => (laid.ok ? laid.value : null))));
  return { dirs: dirs.flatMap((dir) => (dir === null ? [] : [dir])), unknown: names.filter((_, i) => dirs[i] === null) };
};

/** **The packs of one repo, for its pool** (`boot.ts`). A spawn is not a wait, and reading the declaration is: so what a
 *  spawn is handed is what the last read found, and each spawn starts the next read — read first before the repo's
 *  first worker starts, so that worker has them. `declared` is the repo's list, or undefined where it names none: then
 *  every pack Briefy ships. A declared name Briefy does not ship is said in the daemon's log, once, and left out. */
export const repoPacks = async (repo: string, declared: (cwd: string) => Promise<readonly string[] | undefined>, places: Places = {}): Promise<() => readonly string[]> => {
  let held = NONE;
  const fresh = async (): Promise<Packs> => { held = await packsOf((await declared(repo)) ?? (await shippedNames(places.from ?? SHIPPED)), places); return held; };
  const first = await tryCatch(fresh);
  if (first.ok && first.value.unknown.length > 0) log(`packs: ${repo} declares ${first.value.unknown.join(', ')}, which this Briefy does not ship — left out`);
  return () => { void fresh().catch(() => undefined); return held.dirs; };
};
