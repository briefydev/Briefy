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
import { dirname, join, relative, sep } from 'node:path';
import { paths } from '../core/paths.js';
import { attempt } from '../core/result.js';
import { existing, foldersAbove, notLink, real, realBeside, selfMounts, under } from './jail-paths.js';
import { NPM_CONTENT, PNPM_STORE } from './scratch.js';
import { installedCaches } from './installed-caches.js';
import type { JailSpec } from './jail.js';
import { shutMounts } from './jail-shut.js';
import { sbString } from './jail-net.js';

/** A read-only checkout even under scratch or an approved administration command's writable home.
 *  Build folders are opened inside it, but their mount points cannot be replaced. */
export const readOnlyRules = (s: JailSpec): readonly string[] => {
  if (s.readOnly === undefined) return [];
  return closedBut(real(s.readOnly.root), s.readOnly.writable.map(realBeside));
};

/** `root` never written but inside `openings`, whose own paths stay where they are. */
const closedBut = (root: string, openings: readonly string[]): readonly string[] => {
  const whole = `(subpath ${sbString(root)})`;
  const filter = openings.length === 0 ? whole : `(require-all ${whole} ${openings.map((p) => `(require-not (subpath ${sbString(p)}))`).join(' ')})`;
  return [
    `(deny file-write* ${filter})`,
    ...openings.map((p) => `(deny file-write* (literal ${sbString(p)}))`),
  ];
};

const inside = (path: string, dir: string): boolean => path.startsWith(`${dir}${sep}`);

/** **The writable roots that lie inside a guarded folder**, as the disk has it: a checkout's gitdir in the `.git` it
 *  shares (`checkout-common.ts`). The folder is closed but for these, and a path guarded inside one stays closed. */
const openedIn = (s: JailSpec, guard: string): readonly string[] => s.writable.map(realBeside).filter((w) => inside(w, guard));

/** Whether `path`, as the disk has it, is one a guard of `guards` holds: not inside a root opened in it. */
export const guardedAt = (s: JailSpec, guards: readonly string[]): ((path: string) => boolean) => {
  const held = guards.map((at) => ({ at, opened: openedIn(s, at) }));
  return (path) => held.some(({ at, opened }) => (path === at || inside(path, at)) && !opened.some((o) => inside(path, o)));
};

/** The guarded paths on seatbelt: those held whole in one rule, and each that holds a writable root in rules of its own. */
export const guardRules = (s: JailSpec, guards: readonly string[]): readonly string[] => {
  const holding = guards.filter((g) => openedIn(s, g).length > 0), whole = guards.filter((g) => !holding.includes(g));
  return [...(whole.length === 0 ? [] : [`(deny file-write* ${whole.map((g) => `(subpath ${sbString(g)})`).join(' ')})`]), ...holding.flatMap((g) => closedBut(g, openedIn(s, g)))];
};

/** The guarded paths there to bind on bubblewrap, as the disk has them. */
const guardsThere = (s: JailSpec): readonly string[] => existing(s.guarded).filter(notLink).map(realBeside);

/** Each guarded path held whole, bound read-only over itself after every writable bind: a later mount covers an earlier
 *  one. One that holds a writable root is bound with the pins (`guardPinMounts`), before what it opens. */
export const guardedMounts = (s: JailSpec): readonly string[] => guardsThere(s).filter((g) => openedIn(s, g).length === 0).flatMap((p) => ['--ro-bind', p, p]);

/** Every folder there from a guarded path up to the writable root it lies under, that root included. One not there yet is
 *  the jail's to make and remove. */
const foldersOver = (guards: readonly string[], roots: readonly string[]): readonly string[] =>
  existing([...new Set(guards.flatMap(foldersAbove))].filter((d) => roots.some((r) => d === r || inside(d, r))));

/** **A guarded path stays where its rule names it** on seatbelt: no folder over it is moved or removed. That alone is held, so
 *  what lies in such a folder, its mode and its times are written as before. */
export const heldRule = (guards: readonly string[], roots: readonly string[]): readonly string[] => {
  const over = foldersOver(guards, roots);
  return over.length === 0 ? [] : [`(deny file-write-unlink ${over.map((d) => `(literal ${sbString(d)})`).join(' ')})`];
};

/** **The package caches in what this jail writes**: npm's and pnpm's, those your tools keep, and the ones it is handed
 *  (`JailSpec.caches`), each as the disk has it and, where you keep one elsewhere by a link, that link too. */
const cachesIn = (s: JailSpec, roots: readonly string[]): readonly string[] => {
  const caches = existing([...under(s.home, [NPM_CONTENT, PNPM_STORE]), ...installedCaches(s.home).map((c) => c.dir), ...(s.caches ?? [])]);
  return [...new Set(caches.flatMap((d) => [real(d), realBeside(d)]))].filter((d) => roots.some((r) => d === r || inside(d, r)));
};

/** `dirs` never moved, removed or replaced on seatbelt. Only that is refused: a tool that asks whether it may write one is
 *  told yes. */
export const staysRule = (dirs: readonly string[]): readonly string[] =>
  dirs.length === 0 ? [] : [`(deny file-write-unlink file-write-create ${dirs.map((d) => `(literal ${sbString(d)})`).join(' ')})`];

/** **Each stays the folder it is** on seatbelt, as its mount does on bubblewrap, so the next jail opens the caches this one
 *  did, and no folder over it is moved. */
export const cachesHeld = (s: JailSpec, roots: readonly string[]): readonly string[] => {
  const held = cachesIn(s, roots);
  return [...heldRule(held, roots), ...staysRule(held)];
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
  return [...lieIn, ...homes.flatMap((d) => ['--ro-bind', d, d]), ...shutMounts(s.cliOutside.shut), ...existing(s.cliOutside.open).filter(notLink).map(realBeside).flatMap((d) => ['--bind', d, d]), ...tmp];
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

/** **The folders a guarded path lies in, there or not**, as the disk has them: what seatbelt pins (`pinnedIn`), and
 *  bubblewrap. A path not there is held by the folders down to it that are, so the folder it would be made in stays
 *  where its reader looks. */
export const guardFolders = (s: JailSpec): readonly string[] => [...new Set(s.guarded.flatMap((p) => plainWayTo(s, p) ?? []).map(real))];

/** Whether `path` lies in the read-only checkout but none of its openings: nothing there makes it, and bubblewrap could
 *  not make a mount point there either, so the whole spawn would stop on it. */
const keptReadOnly = (s: JailSpec, path: string): boolean => {
  const holds = (d: string): boolean => path === d || inside(path, d);
  return s.readOnly !== undefined && holds(s.readOnly.root) && !s.readOnly.writable.some(holds);
};

/** A blank not there with a plain way down to it, where it could be made: what bubblewrap holds by an empty folder. */
const blanksToHold = (s: JailSpec): readonly string[] => (s.blanks ?? []).filter((b) => !existsSync(b) && !keptReadOnly(s, b) && plainWayTo(s, b) !== null);

/** A folder on the way down, there or made now — never a link, which the daemon would follow out of the checkout. */
const folderThere = (d: string): boolean => notLink(d) && (existsSync(d) || attempt(() => { mkdirSync(d); }).ok);

/** **The blanks readied** (bubblewrap): the empty folder that holds them, and the folders down to each one made, one at a
 *  time from its root, stopping at the first that is a link or cannot be made. */
export const readyBlanks = (s: JailSpec): void => {
  if ((s.blanks ?? []).length === 0) return;
  mkdirSync(emptyFolder(), { recursive: true });
  for (const b of s.blanks ?? []) {
    const root = rootOf(s, b);
    if (root !== null && !existsSync(b) && !keptReadOnly(s, b)) foldersBetween(root, b).every(folderThere);
  }
};

/** The caches inside a root of `own` and the folders over them, up to that root: a bind of such a folder would cover the
 *  mount a cache had. Never the home, one that holds it, or one in it that only such a root reaches: those are the home's
 *  to open (`jail-home.ts homeOnBwrap`), which binds what the jail writes there again. */
const cachesOver = (s: JailSpec, own: readonly string[]): readonly string[] => {
  const caches = cachesIn(s, own).filter(notLink), home = real(s.home);
  const holdsHome = (d: string): boolean => d === home || inside(home, d);
  return [...foldersOver(caches, own), ...caches].filter((d) => !holdsHome(d) && own.some((o) => inside(d, o) && !(holdsHome(o) && inside(d, home))));
};

/** Every folder a guarded path there or a blank to hold lies in, up to the root of `own` it is under, pinned on bubblewrap
 *  — each a mount of itself, parents first, bound right after the writable roots so a hiding inside them still covers
 *  what it hides. In the same order, a guarded folder that holds a writable root, read-only, then that root over it: a
 *  bind of a folder brings the disk's own tree, so one made after the guard would open it again. */
export const guardPinMounts = (s: JailSpec, own: readonly string[]): readonly string[] => {
  // A read-only checkout's are bound with it (`readOnlyMounts`): bound again here, they would open it.
  // A root in no other is a mount already; one inside another was covered by it.
  const over = s.readOnly === undefined ? [...foldersOver(s.guarded.map(realBeside), own).filter((d) => own.some((o) => inside(d, o))), ...cachesOver(s, own)] : [];
  const pins = [...guardFolders(s), ...over, ...blanksToHold(s).flatMap((b) => plainWayTo(s, b) ?? []).map(real)];
  const stores = guardsThere(s).filter((g) => openedIn(s, g).length > 0);
  const opened = existing(s.writable).filter(notLink).map(realBeside).filter((w) => stores.some((g) => inside(w, g)));
  const held = guardedAt(s, stores);
  const writable = new Set([...pins.filter((p) => !held(p) || opened.includes(p)), ...opened]);
  return [...writable, ...stores].sort((a, b) => a.length - b.length).flatMap((d) => [writable.has(d) ? '--bind' : '--ro-bind', d, d]);
};

/** Each blank to hold, an empty folder bound read-only where it would be. */
export const blankMounts = (s: JailSpec): readonly string[] => blanksToHold(s).flatMap((b) => ['--ro-bind', emptyFolder(), realBeside(b)]);
