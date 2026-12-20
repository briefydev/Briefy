// **A guarded path stays where its reader looks** (task row 124). The jail guards a path by refusing its writes: seatbelt
// by the path itself, there or not, bubblewrap by a read-only bind of what is there. Two holes the Linux proof showed
// (bubblewrap 0.8.0 in Docker, 2026-10-10): a bind moves with its folder — a jailed `mv .factory .f2` carried the read-only
// settings off, and a new `.factory/settings.json` was the agent's — and a path not there is bound by nothing. So:
//
// - **Every folder a guarded path lies in is pinned**, from the checkout or git corner it lies under down — on
//   bubblewrap a mount of itself, which is never renamed or removed; on seatbelt a write to the folder's own path
//   refused, so the repo's own settings are never moved off from where its CLI reads them. Only a folder there, and
//   never a link.
// - **A guarded path not there is held by an empty read-only folder** on bubblewrap, where its reader takes that for
//   nothing there (`JailSpec.blanks`): the folders down to it made first, so they are there to pin. Bubblewrap leaves the
//   mount point in your checkout as an empty folder, which git never sees, and binds it as it is at the next start.
import { existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { paths } from '../core/paths.js';
import { attempt } from '../core/result.js';
import { existing, notLink, real, realBeside, selfMounts } from './jail-paths.js';
import type { JailSpec } from './jail.js';
import { sbString } from './jail-net.js';

/** A read-only checkout even under scratch or an approved administration command's writable home.
 *  Build folders are opened inside it, but their mount points cannot be replaced. */
export const readOnlyRules = (s: JailSpec): readonly string[] => {
  if (s.readOnly === undefined) return [];
  const openings = s.readOnly.writable.map(realBeside);
  const root = `(subpath ${sbString(real(s.readOnly.root))})`;
  const filter = openings.length === 0 ? root : `(require-all ${root} ${openings.map((p) => `(require-not (subpath ${sbString(p)}))`).join(' ')})`;
  return [
    `(deny file-write* ${filter})`,
    ...openings.map((p) => `(deny file-write* (literal ${sbString(p)}))`),
  ];
};

/** Moving an ancestor must not carry a protected checkout or git store out from under its path rule. */
export const readOnlyParents = (s: JailSpec): readonly string[] => {
  if (s.readOnly === undefined) return [];
  const parents = new Set<string>();
  for (const root of [s.readOnly.root, ...s.guarded]) {
    let at = dirname(real(root));
    while (dirname(at) !== at) {
      parents.add(at);
      at = dirname(at);
    }
  }
  return [...parents];
};

export const readOnlyMounts = (s: JailSpec, own: readonly string[]): readonly string[] => s.readOnly === undefined ? [] : [
  ...selfMounts(readOnlyParents(s).filter((p) => own.some((o) => p === o || p.startsWith(`${o}${sep}`)))),
  '--ro-bind', real(s.readOnly.root), real(s.readOnly.root),
  ...existing(s.readOnly.writable).filter(notLink).map(realBeside).flatMap((p) => ['--bind', p, p]),
];

/** The empty folder a blank is held by: in Briefy's own home, which no jail reaches. */
const emptyFolder = (): string => join(paths.home, 'empty');

/** A worker's private homes and scratch on bubblewrap: each with an immovable parent in Briefy's hidden home.
 *  A CLI outside the jail keeps its home read-only, while its commands still write their own scratch. */
export const homeMounts = (s: JailSpec): readonly string[] => {
  const homes = existing(s.vendor).filter(notLink).map(realBeside);
  const scratch = existing(s.scratch === undefined ? [] : [s.scratch]).filter(notLink).map(realBeside);
  const briefy = real(paths.home);
  const lieIn = [...new Set([...homes, ...scratch].map((d) => dirname(d)).filter((d) => d.startsWith(`${briefy}${sep}`)))].flatMap((d) => ['--tmpfs', d]);
  const tmp = scratch.flatMap((d) => ['--bind', d, d]);
  if (s.cliOutside === undefined) return [...lieIn, ...homes.flatMap((d) => ['--bind', d, d]), ...tmp];
  return [...lieIn, ...homes.flatMap((d) => ['--ro-bind', d, d]), ...existing(s.cliOutside.open).filter(notLink).map(realBeside).flatMap((d) => ['--bind', d, d]), ...tmp];
};

/** The writable root a path lies under — the worktree, or a corner of its git store — as written. Never the process's
 *  TMPDIR: on Linux that is `/tmp`, which bubblewrap gives the jail fresh, and a pin there bound your own into it. */
const rootOf = (s: JailSpec, path: string): string | null => [s.worktree, ...s.writable].find((r) => path.startsWith(`${r}${sep}`)) ?? null;

/** Each folder from `root` down to the one `path` lies in, `root` itself left out. */
const foldersBetween = (root: string, path: string): readonly string[] => {
  const parts = relative(root, dirname(path)).split(sep).filter((part) => part !== '');
  return parts.map((_, n) => join(root, ...parts.slice(0, n + 1)));
};

/** The folders down to `path` from its writable root, where every one is a folder there and none a link; null otherwise. */
const plainWayTo = (s: JailSpec, path: string): readonly string[] | null => {
  const root = rootOf(s, path);
  const way = root === null ? [] : foldersBetween(root, path);
  return root !== null && way.every((d) => existsSync(d) && notLink(d)) ? way : null;
};

/** **The folders a guarded path there lies in**, as the disk has them: what seatbelt pins (`pinnedIn`), and bubblewrap. */
export const guardFolders = (s: JailSpec): readonly string[] => [...new Set(existing(s.guarded).flatMap((p) => plainWayTo(s, p) ?? []).map(real))];

/** A blank not there with a plain way down to it: what bubblewrap holds by an empty folder. */
const blanksToHold = (s: JailSpec): readonly string[] => (s.blanks ?? []).filter((b) => !existsSync(b) && plainWayTo(s, b) !== null);

/** A folder on the way down, there or made now — never a link, which the daemon would follow out of the checkout. */
const folderThere = (d: string): boolean => notLink(d) && (existsSync(d) || attempt(() => { mkdirSync(d); }).ok);

/** **The blanks readied** (bubblewrap): the empty folder that holds them, and the folders down to each one made, one at a
 *  time from its root, stopping at the first that is a link or cannot be made. */
export const readyBlanks = (s: JailSpec): void => {
  if ((s.blanks ?? []).length === 0) return;
  mkdirSync(emptyFolder(), { recursive: true });
  for (const b of s.blanks ?? []) {
    const root = rootOf(s, b);
    if (root !== null && !existsSync(b)) foldersBetween(root, b).every(folderThere);
  }
};

/** Every folder a guarded path there or a blank to hold lies in, pinned on bubblewrap — each a mount of itself, parents
 *  first, bound right after the writable roots so a hiding inside them still covers what it hides. */
export const guardPinMounts = (s: JailSpec): readonly string[] => selfMounts([...new Set([...guardFolders(s), ...blanksToHold(s).flatMap((b) => plainWayTo(s, b) ?? []).map(real)])]);

/** Each blank to hold, an empty folder bound read-only where it would be. */
export const blankMounts = (s: JailSpec): readonly string[] => blanksToHold(s).flatMap((b) => ['--ro-bind', emptyFolder(), realBeside(b)]);

const asPattern = (path: string): string => path.replace(/[.*+?^$()|[\]{}\\]/gu, '\\$&');
/** A shared git store (beside a guarded HEAD) is append-only: only git's temporaries and locks go, and folders take a shared repo's mode. */
export const storeRules = (s: JailSpec): readonly string[] => {
  const stores = s.writable.filter((p) => basename(p) === 'objects' && s.guarded.includes(join(dirname(p), 'HEAD'))).map(real);
  if (stores.length === 0) return [];
  const kept = `(require-any ${stores.map((d) => `(subpath ${sbString(d)})`).join(' ')})`;
  const passing = `(require-not (require-any ${stores.map((d) => `(regex ${sbString(`^${asPattern(d)}/(.*/)?(tmp_|\\.tmp-)`)})`).join(' ')} (regex ${sbString('\\.(lock|keep)$')})))`;
  return [`(deny file-write-unlink (require-all ${kept} ${passing}))`, `(deny file-write-data file-write-mode (require-all ${kept} ${passing} (require-not (vnode-type DIRECTORY))))`];
};
