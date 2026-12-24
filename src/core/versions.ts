// **Where a link install keeps its copies** (the owner, 2026-10-13: updates as the agent CLIs on this machine do —
// one keeps `~/.local/share/<cli>/versions/<v>` and links `~/.local/bin/<cli>` to one, three kept, read on disk):
// `~/.local/share/briefy/versions/<v>/briefy`, and `~/.local/bin/briefy` a link to the one that runs.
// `scripts/install.sh` lays it out; `harness/self-update.ts` adds a version and moves the link.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { attempt } from './result.js';

/** The copies' folder and the link on the PATH. */
export type Layout = { readonly versions: string; readonly link: string };

/** The file each version folder holds. */
export const BINARY = 'briefy';

/** `BRIEFY_DATA_DIR` and `BRIEFY_BIN_DIR` move it, as they move `scripts/install.sh`'s. */
export const layoutOf = (env: NodeJS.ProcessEnv = process.env, home: string = homedir()): Layout => ({
  versions: join(env['BRIEFY_DATA_DIR'] ?? join(home, '.local', 'share', 'briefy'), 'versions'),
  link: join(env['BRIEFY_BIN_DIR'] ?? join(home, '.local', 'bin'), BINARY),
});

/** A path with every link in it followed (macOS's `/tmp` is `/private/tmp`), or as it is when it is not there. */
const real = (path: string): string => {
  const r = attempt(() => realpathSync(path));
  return r.ok ? r.value : path;
};

/** A copy's path under the versions folder: its version's folder, then the file. */
const DEPTH = 2;

/** The version a file is, when it is one of the layout's copies — `versions/<v>/briefy` → `<v>`; null otherwise. */
export const versionIn = (l: Layout, file: string): string | null => {
  const parts = relative(real(l.versions), real(file)).split(sep);
  const [v, name] = parts;
  return parts.length === DEPTH && v !== undefined && v !== '..' && !v.startsWith('.') && name === BINARY ? v : null;
};

/** What starts this program again — the client's daemon, the daemon's successor after an update, a supervisor's
 *  unit: the link, when this copy is one of the layout's and the link names one too, so the next start is the
 *  version the link names now. A Bun binary started through the link sees its own file as `process.execPath`
 *  (measured 2026-10-13), so without this an update's restart started the version it replaced. */
export const launcherOf = (execPath: string, l: Layout = layoutOf()): string => (versionIn(l, execPath) !== null && versionIn(l, l.link) !== null ? l.link : execPath);
