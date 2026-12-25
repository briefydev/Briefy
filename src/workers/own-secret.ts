// The files of Briefy's own home that hold a key or a token and are not named as one.
import { join } from 'node:path';
import { paths, TOKEN_FILES } from '../core/paths.js';
import { liesIn } from './jail.js';
import { OLDER, placeOf, PROTOCOL } from './keeper-place.js';

/** Whether a path is one of them, or lies in a folder of them. */
export const ownSecret = (path: string): boolean => liesIn(path, [
  paths.config,
  paths.toolOwners,
  ...Object.values(TOKEN_FILES).map((name) => join(paths.home, name)),
  ...[PROTOCOL, ...OLDER].map((protocol) => placeOf(protocol).token),
]);
