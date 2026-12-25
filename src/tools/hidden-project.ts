// **A project in a hidden folder of the home** (`~/.dotfiles`): a read there asks for where it lies, and a search of the
// project itself would ask each time with no login in reach.
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { within } from '../core/files.js';
import { cacheLogin, cacheLoginsHidden } from '../workers/cache-logins.js';
import { liesIn } from '../workers/jail.js';
import { secretsOf } from '../workers/jail-home.js';
import { onDiskSoFar } from '../workers/jail-paths.js';

/** Whether a folder has nothing to do with the places logins and keys are kept: it is none, is in none and holds none. */
const holdsNoKeys = (dir: string, home: string = homedir()): boolean => {
  const places = [...secretsOf(home), ...cacheLoginsHidden(home)];
  return !cacheLogin(home)(onDiskSoFar(dir)) && !liesIn(dir, places) && !places.some((place) => liesIn(place, [dir]));
};
/** Whether `path` is the project's own, in a search of the whole project, and the project holds no place of logins. */
export const inOwnSearch = (cwd: string, searched: string, path: string): boolean =>
  resolve(cwd, searched) === resolve(cwd) && within(resolve(cwd, path), resolve(cwd)) && holdsNoKeys(cwd);
