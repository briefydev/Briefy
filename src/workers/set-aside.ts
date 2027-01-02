// **A room's CLI opens on the repo's own say** (task row 124). The jail keeps the say files a room's own CLI reads in the
// checkout written by no one in it (`RoomDoor.guarded`) — seatbelt even one not there yet, bubblewrap only one there or
// held by an empty folder. Two ways one still changes under a CLI: on Linux a file not there at a start, made in the
// session; and any room of another CLI on the same checkout, whose jail guards its own CLI's files, not these — a switch
// (task rows 113, 122) then opened this CLI on what an agent wrote. So before each start, every say file is put back as
// the repo had it where the branch began (`Worktree.base`), or as your own checkout keeps it where git ignores it
// (`.worktreeinclude` copied it), and any other version is moved into Briefy's home — the room's word says which and
// where (`pool-room.ts`). The daemon writes there by no link: a link where a folder or a file was is what is moved. Where
// git cannot say what the base holds, nothing is moved: the jail's guard stands alone. An empty folder another CLI's room
// left where this CLI reads a file is taken away first (`holdsGone`).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { paths } from '../core/paths.js';
import { firstFreeSync } from '../core/free-name.js';
import { attempt } from '../core/result.js';
import type { RepoSay } from './adapter.js';
import { CLOSED } from './daemon-git.js';
import type { Worktree } from './worktree.js';
import { shortWritten } from './jail-written.js';

/** One say file as the base has it: its mode and its blob. */
type Kept = { readonly mode: string; readonly blob: string };

/** A version set aside: its path from the checkout's root, and where it is kept now. */
export type SetAside = { readonly rel: string; readonly at: string };

/** A git symlink's mode, and an executable file's. */
const LINK = '120000';
const RUN = '100755';
const RUN_BITS = 0o755;
/** A SHA-256 repository's object names are this long; a SHA-1 one's are 40. */
const SHA256_HEX = 64;

const kindOf = (path: string): 'file' | 'link' | 'folder' | null => {
  const found = attempt(() => lstatSync(path));
  if (!found.ok) return null;
  return found.value.isSymbolicLink() ? 'link' : found.value.isDirectory() ? 'folder' : 'file';
};

/** The first link on the way from the checkout down to `rel`, itself included; null where there is none. */
const linkOnTheWay = (checkout: string, rel: string): string | null => {
  const parts = rel.split(sep);
  return parts.map((_, n) => parts.slice(0, n + 1).join(sep)).find((at) => kindOf(join(checkout, at)) === 'link') ?? null;
};

/** What the checkout holds of a say: each file, each link, and each file under its folders, by paths from its root. An
 *  empty folder holds nothing — bubblewrap's hold of one not there (`RepoSay`). */
const heldNow = (checkout: string, say: RepoSay): readonly string[] => {
  const under = (rel: string): readonly string[] => {
    const kind = kindOf(join(checkout, rel));
    if (kind !== 'folder') return kind === null ? [] : [rel];
    const names = attempt(() => readdirSync(join(checkout, rel)));
    return names.ok ? names.value.flatMap((name) => under(join(rel, name))) : [];
  };
  return [...new Set([...say.files, ...(say.folders ?? [])].flatMap((rel) => {
    const link = linkOnTheWay(checkout, rel);
    return link !== null ? [link] : under(rel);
  }))];
};

/** The say's files as the base has them (`ls-tree` in your repo, whose config is yours), or null where git cannot say. */
const keptAt = (w: Worktree, say: RepoSay): ReadonlyMap<string, Kept> | null => {
  const listed = attempt(() => execFileSync('git', ['--literal-pathspecs', '-C', w.repo, ...CLOSED, 'ls-tree', '-r', '-z', '--full-tree', w.base, '--', ...say.files, ...(say.folders ?? [])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  if (!listed.ok) return null;
  return new Map(listed.value.split('\0').filter((row) => row !== '').map((row) => {
    const [head = '', rel = ''] = row.split('\t');
    const [mode = '', , blob = ''] = head.split(' ');
    return [rel.split('/').join(sep), { mode, blob }];
  }));
};

/** The bytes git names an entry by: a link's target, a file's own; null for anything else. */
const bytesOf = (path: string): Buffer | null => (kindOf(path) === 'link' ? Buffer.from(readlinkSync(path)) : shortWritten(path));
const blobOf = (bytes: Buffer, like: string): string => createHash(like.length === SHA256_HEX ? 'sha256' : 'sha1').update(`blob ${String(bytes.length)}\0`).update(bytes).digest('hex');

/** Whether the checkout's entry is the say's own: the base's blob, or — where the base has none — your checkout's copy. */
const ownSay = (w: Worktree, rel: string, kept: Kept | undefined): boolean => {
  const here = attempt(() => bytesOf(join(w.path, rel)));
  if (!here.ok || here.value === null) return false;
  if (kept !== undefined) return blobOf(here.value, kept.blob) === kept.blob;
  const yours = attempt(() => (kindOf(join(w.repo, rel)) === 'file' ? readFileSync(join(w.repo, rel)) : null));
  return yours.ok && yours.value?.equals(here.value) === true;
};

/** The base's own put back where nothing is: a link as a link, a file with its mode, through folders made — never through
 *  a link, which the daemon would follow. */
const putBack = (w: Worktree, rel: string, kept: Kept): void => {
  const at = join(w.path, rel);
  if (kindOf(at) !== null || linkOnTheWay(w.path, rel) !== null) return;
  mkdirSync(dirname(at), { recursive: true });
  const bytes = execFileSync('git', ['-C', w.repo, ...CLOSED, 'cat-file', 'blob', kept.blob], { stdio: ['ignore', 'pipe', 'ignore'] });
  if (kept.mode === LINK) symlinkSync(bytes.toString(), at);
  else writeFileSync(at, bytes, { flag: 'wx', ...(kept.mode === RUN ? { mode: RUN_BITS } : {}) });
};

/** A folder of its own under `aside` for one set-aside: never one an earlier set-aside holds, whatever the clock says. */
const freshFolder = (aside: string, label: string): string => {
  mkdirSync(aside, { recursive: true });
  const stamp = String(Date.now()), made = firstFreeSync((n) => join(aside, `${label}-${stamp}${n === 0 ? '' : `-${String(n)}`}`), (at) => { mkdirSync(at); });
  if (!made.ok) throw made.error;
  return made.value;
};
/** Moved, not copied: a rename, or across disks a copy and a removal. A link is moved as itself. */
const moveTo = (from: string, to: string): void => {
  mkdirSync(dirname(to), { recursive: true });
  if (attempt(() => { renameSync(from, to); }).ok) return;
  cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  rmSync(from, { recursive: true, force: true });
};

/** An empty folder where a say file belongs — bubblewrap's hold in a room of another CLI, one that reads a folder there as
 *  nothing — removed for a CLI that reads that path as a file: Crush stopped on one. Never through a link. */
const holdsGone = (w: Worktree, say: RepoSay): void => {
  if (say.folderForFile === true) return;
  for (const rel of say.files) if (kindOf(join(w.path, rel)) === 'folder' && linkOnTheWay(w.path, rel) === null) attempt(() => { rmdirSync(join(w.path, rel)); });
};

/** **The say set back before a room's start**: each version of a say file that is not the repo's own moved under `aside`,
 *  and the base's own put back where it has one. What was moved, and where; none where the say was the repo's. */
export const setAsideIn = (w: Worktree, say: RepoSay | undefined, aside: string = paths.setAside): readonly SetAside[] => {
  if (say === undefined || w.base === '' || kindOf(w.path) !== 'folder') return [];
  holdsGone(w, say);
  const kept = keptAt(w, say);
  if (kept === null) return [];
  const moved = heldNow(w.path, say).filter((rel) => !ownSay(w, rel, kept.get(rel)));
  const to = moved.length === 0 ? '' : freshFolder(aside, basename(w.path));
  for (const rel of moved) moveTo(join(w.path, rel), join(to, rel));
  for (const [rel, own] of kept) attempt(() => { putBack(w, rel, own); });
  return moved.map((rel) => ({ rel, at: join(to, rel) }));
};
