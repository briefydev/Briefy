// The plugins and skills that a project has for Crush alone. Crush looks for them in the checkout it runs in, and one that Briefy
// cut has none that git does not track. So the checkout of a session with no sandbox has links to those of the user's: to a whole
// folder where git tracks nothing in it, else to each entry. An ignore file of Briefy's beside them names the links and itself.
import { lstat, mkdir, readlink, symlink, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { nulPaths, placeInside } from '../core/files.js';
import { tryCatch } from '../core/result.js';
import { daemonGit } from './daemon-git.js';
import { addAtCut } from './ignored-aside.js';
import { namesIn } from './own-links.js';
import { textIn } from './room-home.js';
import { writeOwnFile } from './rules-files.js';

/** Crush's own folder in a project. */
export const PROJECT_FOLDER = '.crush';
const PLUGINS = `${PROJECT_FOLDER}/plugins`, FOLDERS = [PLUGINS, `${PROJECT_FOLDER}/skills`];
const IGNORES = '.gitignore', OURS = '# links that Briefy made to the same places in your checkout\n/.gitignore\n';

const kindAt = async (path: string): Promise<'folder' | 'other' | null> => {
  const is = await tryCatch(() => lstat(path));
  if (!is.ok) return null;
  return is.value.isDirectory() ? 'folder' : 'other';
};

type Between = { readonly main: string; readonly checkout: string; /** What git tracks of those folders in `main`. */ readonly tracked: readonly string[] };
const within = async (at: Between, folder: string): Promise<readonly string[]> =>
  (await Promise.all((await namesIn(join(at.main, folder))).filter((name) => name !== IGNORES).map((name) => missing(at, `${folder}/${name}`)))).flat();
/** The places at or under `path` that `main` has beside what git tracks, and the checkout has not: each to be a link. */
const missing = async (at: Between, path: string): Promise<readonly string[]> => {
  const [theirs, here] = await Promise.all([kindAt(join(at.main, path)), kindAt(join(at.checkout, path))]);
  if (theirs === null || here === 'other' || at.tracked.includes(path)) return [];
  // Crush does not look into a link to a plugin's own folder.
  const opens = here === 'folder' || dirname(path) === PLUGINS || at.tracked.some((each) => each.startsWith(`${path}/`));
  if (theirs === 'folder' && opens) return within(at, path);
  return here === null ? [path] : [];
};

const ruleFor = (folder: string, path: string): string => `/${relative(folder, path).replace(/[\\*?[\] ]/gu, String.raw`\$&`)}`;
/** Has git leave these out of the work by the ignore file in `folder`, unless the project has one of its own there. */
const ignoring = async (checkout: string, folder: string, paths: readonly string[]): Promise<readonly string[]> => {
  const name = `${folder}/${IGNORES}`, file = await placeInside(checkout, name);
  if (file === null) return [];
  const had = await kindAt(file) === null ? OURS : textIn(file) ?? '';
  if (!had.startsWith(OURS)) return [];
  await mkdir(dirname(file), { recursive: true });
  await writeOwnFile(file, [had, ...paths.map((path) => `${ruleFor(folder, path)}\n`).filter((rule) => !had.includes(`\n${rule}`))].join(''));
  return [name];
};
/** Whether the link was made. One that git would take for a part of the work does not stay. */
const linked = async ({ main, checkout }: Between, path: string): Promise<boolean> => {
  const at = await placeInside(checkout, path);
  if (at === null) return false;
  await mkdir(dirname(at), { recursive: true });
  await symlink(join(main, path), at);
  if ((await daemonGit(checkout, ['check-ignore', '-q', path])).ok) return true;
  await unlink(at);
  return false;
};
/** Links these, ignored by the file in `folder`, and answers those it could not. */
const placed = async (at: Between, folder: string, paths: readonly string[]): Promise<readonly string[]> => {
  if (paths.length === 0) return [];
  const made = [...await ignoring(at.checkout, folder, paths)], left: string[] = [];
  for (const path of paths) (await linked(at, path) ? made : left).push(path);
  await addAtCut(at.checkout, made);
  return left;
};

/** What git does not track of the project's folders in `main`, linked into the checkout where it has nothing of that name. Returns
 *  what the row says of what could not be. */
export const linkProject = async (main: string, checkout: string): Promise<readonly string[]> => {
  if (resolve(main) === resolve(checkout)) return [];
  const said: string[] = [];
  for (const folder of FOLDERS) {
    if (await kindAt(join(main, folder)) === null) continue;
    const done = await tryCatch(async () => {
      const listed = await daemonGit(main, ['ls-files', '-z', '--', folder], { raw: true });
      if (!listed.ok) throw listed.error;
      const at: Between = { main, checkout, tracked: nulPaths(listed.value) }, found = await missing(at, folder);
      // The project's own ignore file may have git take the whole folder, but not what is in it.
      const whole = found[0] === folder, left = whole ? await placed(at, PROJECT_FOLDER, found) : found;
      return placed(at, folder, whole && left.length > 0 ? await within(at, folder) : left);
    });
    if (!done.ok || done.value.length > 0) said.push(`what git does not track in ${folder} of your checkout is not all read in this tab, as it could not be linked here without becoming a part of the work`);
  }
  return said;
};

/** Whether Briefy made what is at `path` in the checkout: a link to the same place in another. */
const isLink = async (checkout: string, path: string): Promise<boolean> => {
  const to = await tryCatch(() => readlink(join(checkout, path)));
  return to.ok && isAbsolute(to.value) && to.value.endsWith(`/${path}`);
};
const linksUnder = async (checkout: string, path: string): Promise<readonly string[]> => {
  if (await kindAt(join(checkout, path)) !== 'folder') return await isLink(checkout, path) ? [path] : [];
  return (await Promise.all((await namesIn(join(checkout, path))).map((name) => linksUnder(checkout, `${path}/${name}`)))).flat();
};
const linksIn = async (checkout: string): Promise<readonly string[]> =>
  (await kindAt(join(checkout, PROJECT_FOLDER)) === 'folder' ? (await Promise.all(FOLDERS.map((folder) => linksUnder(checkout, folder)))).flat() : []);

/** Those links in a checkout, and the ignore files beside them. */
export const projectLinks = async (checkout: string): Promise<readonly string[]> => {
  const links = await linksIn(checkout);
  const files = links.length === 0 ? [] : [PROJECT_FOLDER, ...FOLDERS].map((folder) => `${folder}/${IGNORES}`);
  return [...links, ...files.filter((file) => textIn(join(checkout, file))?.startsWith(OURS) === true)];
};
/** Those links gone, for a session that goes on in the sandbox. */
export const unlinkProject = async (checkout: string): Promise<void> => {
  for (const path of await linksIn(checkout)) await unlink(join(checkout, path));
};
