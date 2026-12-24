// **The folders you name for workers and the chat's commands to read** (`workerReads` in your own config): a tool's whole
// folder, where opening its programs alone (`installed-programs.ts`) is not enough. Yours alone to name: no repository, task or chat sets it.
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { within } from '../core/files.js';
import { paths } from '../core/paths.js';
import { isDir, secretsOf } from './jail-home.js';
import { real } from './jail-paths.js';

const spelled = (said: string, home: string): string => (said === '~' ? home : said.startsWith('~/') ? join(home, said.slice('~/'.length)) : said);

/** Whether `path` is or lies in `dir`, the root itself included. */
const lies = (path: string, dir: string): boolean => dir === sep || within(path, dir);

/** Why a folder is not opened, or '' where it is. Asked of the path as named and as the disk has it, so a link hides
 *  nothing. Secret places close after it in every jail all the same (`jail.ts seatbeltProfile`, `bwrapArgs`). */
const refusedFor = (said: string, home: string): string => {
  const at = spelled(said, home);
  if (!isAbsolute(at)) return 'name it by its full path, or from ~/';
  const named = [resolve(at), real(resolve(at))], secrets = [...secretsOf(home), paths.home].flatMap((k) => [k, real(k)]);
  if ([home, real(home)].some((h) => named.some((d) => lies(h, d)))) return 'it holds your whole home';
  if (named.some((d) => secrets.some((k) => lies(k, d) || lies(d, k)))) return 'it is, holds or lies in a place Briefy keeps logins or keys closed';
  if (!isDir(at)) return 'no folder is there';
  // What opens is the folder you wrote: one that leads elsewhere is yours to name.
  const spelledOnDisk = join(real(home), relative(home, resolve(at))), [, onDisk = ''] = named;
  return [resolve(at), spelledOnDisk].includes(onDisk) ? '' : `on the disk it is ${onDisk}: name that folder`;
};

/** Each refused one by name, with why, in the order you wrote them. */
export const refusedFolders = (list: readonly string[], home: string = homedir()): readonly string[] =>
  list.flatMap((said) => { const why = refusedFor(said, home); return why === '' ? [] : [`${said} — it stays closed to workers and the chat’s commands: ${why}`]; });

let named: readonly string[] = [];
/** The folders every jail opens from now on (`jail.ts jailFor`), set once as the daemon starts and resolved then:
 *  a link put in one's place later opens nothing. Returns what it refused. */
export const nameFolders = (list: readonly string[], home: string = homedir()): readonly string[] => {
  named = list.filter((said) => refusedFor(said, home) === '').map((said) => real(resolve(spelled(said, home))));
  return refusedFolders(list, home);
};
export const namedFolders = (): readonly string[] => named;

/** `named`: the folders you named, on the spec a jail is built on, so a held or respawned one keeps what it had. They open
 *  in the home's line (`jail-home.ts ownedBy`), which a secret place closes over. */
export type Named = { readonly named?: readonly string[] };
/** A worker's jail and the chat's alike: a command that works in one works in the other. */
export const withNamed = <S extends Named>(s: S): S => ({ ...s, named: s.named ?? named });
