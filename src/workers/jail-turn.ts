// The folders of the chat's turns (`harness/turn-scratch.ts`): one parent in the user's temp folder, closed to every
// sandbox, and in it a folder for each turn, open to the lines of that turn. Briefy's own temporary files lie there too
// (`own-temp.ts`).
import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { chmod, lstat, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { tryCatch } from '../core/result.js';
import { sbString } from './jail-net.js';
import { existing, foldersAbove, namesIn, notLink, onDiskSoFar, selfMounts } from './jail-paths.js';

const PRIVATE = 0o700, NAME_CHARS = 8;
/** How many names are tried for the parent before the turns go without one. */
const NAMES = 8;
const temp = (): string => onDiskSoFar(tmpdir());
const parentName = (): string => `briefy-turns-${String(process.getuid?.() ?? 0)}`;
/** The parent's names, in the order they are tried. Every sandbox is closed to all of them, so one drawn by another process
 *  of Briefy's, or for another temp folder, needs no word of which was taken. */
const names = (): readonly string[] => Array.from({ length: NAMES }, (_, n) => (n === 0 ? parentName() : `${parentName()}-${String(n + 1)}`));

type Folder = { readonly at: string; readonly dev: number; readonly ino: number };
/** The parent found in each temp folder: that very folder, and no other by its name. */
const found = new Map<string, Folder>();
/** The parent of every turn's folder, by its path on disk. */
export const turnsFolder = (): string => { const base = temp(); return found.get(base)?.at ?? join(base, parentName()); };

/** A real folder of the user's at `at`, never through a link. Where the system gives no user id, a real folder is the user's. */
export const usersFolder = async (at: string): Promise<Stats | null> => {
  const there = await tryCatch(() => lstat(at)), user = process.getuid?.();
  return there.ok && there.value.isDirectory() && (user === undefined || there.value.uid === user) ? there.value : null;
};
/** `at` made for the user alone where nothing is there, and what is there then: a folder of the user's, or another's. `was`:
 *  the one found there before, beside which only one made here counts. */
const standsAt = async (at: string, was?: Folder): Promise<Folder | 'taken' | 'none'> => {
  const made = await tryCatch(() => mkdir(at, { mode: PRIVATE })), there = await usersFolder(at);
  if (there === null) return made.ok || (await tryCatch(() => lstat(at))).ok ? 'taken' : 'none';
  const { dev, ino } = there;
  if (was !== undefined && !made.ok && (was.dev !== dev || was.ino !== ino)) return 'taken';
  return (await tryCatch(() => chmod(at, PRIVATE))).ok ? { at, dev, ino } : 'taken';
};
/** The parent there, for the user alone: false where the temp folder takes none, or each name is another's. What
 *  stands by a name is left as it is, and the next is tried. */
export const readyTurns = async (): Promise<boolean> => {
  const base = temp(), had = found.get(base);
  for (const at of had === undefined ? names().map((name) => join(base, name)) : [had.at]) {
    const stands = await standsAt(at, had);
    if (typeof stands === 'object') { found.set(base, stands); return true; }
    if (stands === 'none') return false;
  }
  return false;
};
/** Named after the process that makes it, whose end lets the folder go (`turn-scratch.ts`). */
export const newTurnFolder = (): string => join(turnsFolder(), `${String(process.pid)}-${randomUUID().slice(0, NAME_CHARS)}`);

const inside = (at: string, dir: string): boolean => at === dir || at.startsWith(`${dir}${sep}`);
/** Whether `at` is a parent of turns' folders or lies in one, whichever folder holds that parent. */
const inParent = (at: string): boolean => { const closed = new Set(names()); return at.split(sep).some((name) => closed.has(name)); };
/** What of a jail's own places lies in a parent: the folder of the turn it is drawn for. */
const ownTurns = (own: readonly string[]): readonly string[] => own.filter((d) => inParent(dirname(d)));
/** The temp folders of this process: the system's and the one the user set. */
const temps = (): readonly string[] => [...new Set([onDiskSoFar('/tmp'), temp()])];
/** The parents there now in the temp folders of this process. */
const parents = (): readonly string[] =>
  temps().flatMap((base) => names().map((name) => join(base, name))).filter((at) => notLink(at) && existing([`${at}${sep}.`]).length > 0);

/** Seatbelt's rule, a second name for a file there included. Metadata stays readable, as a walk of the temp folder asks for
 *  each entry's. */
export const turnRule = (own: readonly string[]): string =>
  `(deny file-read-data file-read-xattr file-write* file-link (require-all (regex ${sbString(`^.*/${parentName()}(-[2-${String(NAMES)}])?(/|$)`)})${ownTurns(own).map((d) => ` (require-not (subpath ${sbString(d)}))`).join('')}))`;
/** Bubblewrap's, first: each folder a jail writes over a parent is a mount, so none is moved from over it. */
export const turnHolds = (own: readonly string[]): readonly string[] =>
  selfMounts([...new Set(parents().flatMap(foldersAbove))].filter((d) => own.some((o) => d !== o && inside(d, o))));
/** Those of these mounts that lie in `dirs`: each begins at its option and ends with the place it covers. */
const mountsIn = (mounts: readonly string[], dirs: readonly string[]): readonly string[] => {
  const each: string[][] = [];
  for (const word of mounts) if (word.startsWith('--')) each.push([word]); else each.at(-1)?.push(word);
  return each.filter((mount) => dirs.some((d) => inside(mount.at(-1) ?? '', d))).flat();
};
/** Bubblewrap's, last: an empty folder over each parent, for a folder made in it later too, the jail's own bound back in it,
 *  and on that what the jail already holds there, `held`. */
export const turnMounts = (own: readonly string[], held: readonly string[]): readonly string[] => {
  const mine = ownTurns(own);
  return [...parents().flatMap((d) => ['--tmpfs', d]), ...mine.flatMap((d) => ['--bind', d, d]), ...mountsIn(held, mine)];
};
/** The same for the file tools of a CLI outside the sandbox: whether `at` is closed to a jail with these places. */
export const othersTurn = (at: string, own: readonly string[]): boolean => inParent(at) && !ownTurns(own).some((d) => inside(at, d));
/** How a turn's folder is named, and none of Briefy's own (`own-temp.ts`). */
const TURN = /^\d+-[0-9a-f]{8}$/u;
/** Whether another turn's folder lies below `at` now: a search made from there outside the sandbox would read it. */
export const othersBelow = (at: string, own: readonly string[]): boolean =>
  parents().filter((d) => inside(d, at)).some((d) => namesIn(d).some((name) => TURN.test(name) && !own.some((o) => inside(o, join(d, name)))));
/** Whether a turn's folder lies in the parent this process found, and that parent still stands. */
export const turnsStand = async (dir: string): Promise<boolean> => (await readyTurns()) && dirname(dir) === turnsFolder();

/** The certificates in them that a sandboxed command is told to trust (`scratch.ts trustBundles`), for any process of Briefy's,
 *  there or not: no jail writes one. */
export const trustPattern = (): string =>
  `^(${temps().map((dir) => dir.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&')).join('|')})/briefy-code-hosts-[0-9]+\\.(pem|jks)$`;
/** Those there now. */
export const trustThere = (): readonly string[] => { const named = new RegExp(trustPattern(), 'u'); return temps().flatMap((dir) => namesIn(dir).map((name) => join(dir, name))).filter((at) => named.test(at)); };
