// One owner of "is this the same place": the spelling a folder is stored under, and how two spellings compare.
//
// A key must not be the raw string its caller happens to hold — `git rev-parse --show-toplevel` for a
// repo, `resolve(cwd)` for a bare folder, whatever the developer typed after `/repo remove`. APFS is
// case-insensitive by default, so `~/Desktop/F_0` and `~/Desktop/f_0` are one directory and would be two repos: two
// sidebar rows, two role tables, tasks and memory split between them. A symlink, a trailing slash and macOS's `/tmp` →
// `/private/tmp` do the same more quietly.
//
// `repoKey` is the spelling a place is **stored** under: what the disk says — on-disk casing, symlinks followed,
// which is also what git answers — or the spelling itself when the path is not on disk, because re-spelling a
// gone path would be a guess. `sameKey` is how two spellings **compare**: two places that both exist are the same
// only if the disk says so (a case-sensitive volume keeps `A` and `a` apart); a spelling that is gone can only be
// compared as text, and on a case-blind platform that text is case-folded.
import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { canonicalPath } from './repo.js';
import { tryCatch } from './result.js';

const CASE_BLIND = process.platform === 'darwin' || process.platform === 'win32';

const trimmed = (path: string): string => (path.length > 1 && path.endsWith(sep) ? path.slice(0, -1) : path);

const folded = (key: string): string => (CASE_BLIND ? key.toLowerCase() : key);

/** **Folders that do not answer the filesystem** — a synced folder (iCloud `~/Desktop`, `~/Downloads`) whose
 *  contents will not materialise hangs `realpath` and every `git` under it on the daemon's one thread (proof run
 *  12; a repo under `~/Desktop`, 2026-09-27, froze the boot). A path in here is keyed and compared as text, never
 *  resolved — so one stuck folder can no longer freeze the boot. Keyed by `resolve(path)`, the same normalisation
 *  `repoKey` does before it resolves. */
const stuck = new Set<string>();

/** Whether a path answers `realpath` — the call `repoKey` and `git` make. Overridden in a test, which cannot make
 *  a real folder hang; in the product it is always the real one. */
const answersRealpath = (at: string): Promise<unknown> => realpath(at);

/** A bounded liveness check over the repo paths a boot is about to touch: each is put through the async
 *  `realpath` — the very call `repoKey` makes, and the one a stuck synced folder hangs while a `stat` still
 *  answers — and any that does not answer within `ms` is marked stuck. Its blocked call is left to the thread
 *  pool, one per stuck folder, not one per lookup; a path that errors (gone) answered and is not stuck. Returns
 *  the paths found stuck, for the boot to say which repos it stepped around. `answers` is the seam a test drives:
 *  the product never passes it. */
export const probeStuck = async (paths: readonly string[], ms: number, answers: (at: string) => Promise<unknown> = answersRealpath): Promise<readonly string[]> => {
  const found: string[] = [];
  const targets = new Set(paths.filter((p) => typeof p === 'string' && p !== '').map((p) => resolve(p)));
  await Promise.all(
    [...targets].map(async (at) => {
      if (stuck.has(at)) return;
      const late = Symbol('late');
      const answered = await Promise.race([
        answers(at).then(() => true, () => true),
        new Promise<typeof late>((r) => {
          setTimeout(() => {
            r(late);
          }, ms).unref();
        }),
      ]);
      if (answered === late) {
        stuck.add(at);
        found.push(at);
      }
    }),
  );
  return found;
};

/** The spelling a folder is stored under. `''` stays `''`: it means "no repo", and `resolve('')` would answer
 *  the daemon's own cwd. `realpathSync.native`, not `realpathSync`: only the native call returns the casing the
 *  disk holds, and that casing is the one spelling two clients of one folder can agree on. */
export const repoKey = (path: string): string => {
  if (path === '') return '';
  const at = resolve(path);
  // A stuck synced folder hangs `realpathSync.native`: it is keyed as text, the same as a path that is gone.
  if (stuck.has(at)) return canonicalPath(trimmed(at));
  try {
    return canonicalPath(trimmed(realpathSync.native(at)));
  } catch {
    return canonicalPath(trimmed(at));
  }
};

/** Two spellings compared as text, with no disk read — for a client, which has no disk to ask, and for the rows
 *  of a folder that is gone. The `/private` prefix and a trailing slash never make two places. */
export const pathId = (path: string): string => canonicalPath(trimmed(path));

/** Whether two spellings name one place (see the header for the rule). */
export const sameKey = (a: string, b: string): boolean => {
  const ka = repoKey(a);
  const kb = repoKey(b);
  if (ka === kb) return true;
  if (existsSync(ka) && existsSync(kb)) return false;
  return folded(ka) === folded(kb);
};

/** **A name of the machine's, compared without reading the disk** (proof run 12, 2026-09-26). `sameKey` resolves both
 *  sides, and resolving opens the path under Bun: `/home` is an autofs mount on macOS, so opening it asked for a
 *  "network volume" privacy prompt and the daemon's one thread waited on it — the chat went "the daemon is gone" and
 *  nothing was filed. `~/Desktop`, `~/Downloads` and the synced folders each have a prompt of their own. So a place
 *  Briefy names itself is compared as text with a place already resolved — case-folded where the platform is. */
export const sameSpelling = (a: string, b: string): boolean => folded(pathId(a)) === folded(pathId(b));
export const spelledInside = (child: string, parent: string): boolean => folded(pathId(child)).startsWith(folded(pathId(parent)) + sep);

/** The spellings a name of home's answers to: its own, and where it points when it is a link — read off the link
 *  itself, never by opening what it names (`lstat` and `readlink` ask the disk about the name, not its contents). */
export const linkedSpellings = (path: string): readonly string[] => {
  try {
    return lstatSync(path).isSymbolicLink() ? [path, resolve(dirname(path), readlinkSync(path))] : [path];
  } catch {
    return [path];
  }
};

/** A folder as a program may print it: made absolute, and with every link in its path followed (macOS's temp folders). */
export const printedSpellings = async (path: string): Promise<readonly string[]> => {
  const given = resolve(path), real = await tryCatch(() => realpath(given));
  return real.ok ? [...new Set([given, real.value])] : [given];
};

/** Whether `child` lies inside `parent` — a synced folder's subtree, in the offer's refusal. */
export const insidePath = (child: string, parent: string): boolean => folded(repoKey(child)).startsWith(folded(repoKey(parent)) + sep);

/** The key an attachment answers to: the repo where there is one, the folder itself where there is not (§4b). */
export const folderKey = (cwd: string, repo: string): string => repoKey(repo === '' ? cwd : repo);
