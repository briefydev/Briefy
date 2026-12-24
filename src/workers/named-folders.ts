// **The folders you name for workers and the chat's commands to read** (`workerReads` in your own config): a tool's whole
// folder, where opening its programs alone (`installed-programs.ts`) is not enough. Yours alone to name: no repository, task or chat sets it.
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { heldConfig, noteConfig } from '../core/config.js';
import { within } from '../core/files.js';
import { paths } from '../core/paths.js';
import { isDir, secretsOf, signInsOf } from './jail-home.js';
import { real } from './jail-paths.js';

const spelled = (said: string, home: string): string => (said === '~' ? home : said.startsWith('~/') ? join(home, said.slice('~/'.length)) : said);

/** Whether `path` is or lies in `dir`, the root itself included. */
const lies = (path: string, dir: string): boolean => dir === sep || within(path, dir);

/** Why a folder is not opened, or '' where it is. Asked of the path as named and as the disk has it, so a link hides
 *  nothing. Secret places close after it in every jail all the same (`jail.ts seatbeltProfile`, `bwrapArgs`), so one that
 *  only holds an app's sign-ins opens without them. */
const refusedFor = (said: string, home: string): string => {
  const at = spelled(said, home);
  if (!isAbsolute(at)) return 'name it by its full path, or from ~/';
  const both = (places: readonly string[]): readonly string[] => places.flatMap((k) => [k, real(k)]);
  const dirs = [resolve(at), real(resolve(at))], secrets = both([...secretsOf(home), paths.home]), signIns = new Set(both(signInsOf(home)));
  if ([home, real(home)].some((h) => dirs.some((d) => lies(h, d)))) return 'it holds your whole home';
  if (dirs.some((d) => secrets.some((k) => lies(d, k) || (lies(k, d) && !signIns.has(k))))) return 'it is, holds or lies in a place Briefy keeps logins or keys closed';
  return isDir(at) ? '' : 'no folder is there';
};

/** Each refused one by name, with why, in the order you wrote them. */
export const refusedFolders = (list: readonly string[], home: string = homedir()): readonly string[] =>
  list.flatMap((said) => { const why = refusedFor(said, home); return why === '' ? [] : [`${said} — it stays closed to workers and the chat’s commands: ${why}`]; });
/** Each opened one a link leads elsewhere, with where: the folder that opens is the one there. */
export const ledFolders = (list: readonly string[], home: string = homedir()): readonly string[] =>
  list.filter((said) => refusedFor(said, home) === '').flatMap((said) => {
    const at = resolve(spelled(said, home)), onDisk = real(at);
    return [at, join(real(home), relative(home, at))].includes(onDisk) ? [] : [`${said} — a link leads it to ${onDisk}, and that folder opens`];
  });

let named: readonly string[] = [], refused: readonly string[] = [];
/** The folders every jail opens from now on (`jail.ts jailFor`), resolved now: a link put in one's place later opens
 *  nothing. Returns what is to be said of them: those refused, and those a link leads elsewhere. */
export const nameFolders = (list: readonly string[], home: string = homedir()): readonly string[] => {
  named = list.filter((said) => refusedFor(said, home) === '').map((said) => real(resolve(spelled(said, home))));
  refused = refusedFolders(list, home);
  return [...refused, ...ledFolders(list, home)];
};
let listed = '[]';
/** **Your setting as it stands**, asked as the daemon starts, before each worker and for the chat's sandbox. The folders are
 *  looked at only where the list changed: the disk is asked nothing again, and no link made since is followed. */
export const seeNamed = async (home: string = homedir()): Promise<void> => {
  const list = (await heldConfig(paths.config)).workerReads, now = JSON.stringify(list);
  if (now === listed) return;
  listed = now;
  nameFolders(list, home).forEach(noteConfig);
};
export const namedFolders = (): readonly string[] => named;
/** Each one refused, as a worker's rules and its task's start line say it (`unreached.ts`): by the name you wrote. */
export const refusedSaid = (): readonly string[] => refused.map((said) => `workerReads names ${said}`);

/** `named`: the folders you named, on the spec a jail is built on, so a held or respawned one keeps what it had. They open
 *  in the home's line (`jail-home.ts ownedBy`), which a secret place closes over. */
export type Named = { readonly named?: readonly string[] };
/** A worker's jail and the chat's alike: a command that works in one works in the other. */
export const withNamed = <S extends Named>(s: S): S => ({ ...s, named: s.named ?? named });
/** Whether a jail drawn on this spec opens what you name now, as one drawn today would; one that is no jail does. */
export const opensNamed = (s: Named | null): boolean => s === null || (s.named ?? []).join('\n') === named.join('\n');
