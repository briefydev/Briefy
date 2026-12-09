// **Where Briefy may set up a safety net with no card** (the owner, 2026-11-30): a disk inside this machine. A network
// share hands `.git` to other machines, and two writers corrupt it; a FAT or exFAT stick has no file modes or links git
// relies on. The kind is read from `mount` — `statfs` gives only a number on macOS — and a mount it cannot read or
// understand counts as not local, so the card stays (it fails toward asking).
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';
import { tryCatch } from '../core/result.js';
import { codeOf } from './preview.js';

const run = promisify(execFile);
const MOUNT_MS = 3000;

/** `local`: set up with no card · `network`: refused in words · `ask`: today's card (FAT, exFAT, unknown, shared). */
export type DiskKind = 'local' | 'network' | 'ask';

const NETWORK = new Set(['smbfs', 'afpfs', 'nfs', 'nfs4', 'webdav', 'cifs', 'sshfs', 'fuse.sshfs']);
const LOCAL = new Set(['apfs', 'hfs', 'ext4', 'ext3', 'btrfs', 'xfs', 'zfs']);

/** One line of `mount`, macOS's `… on <point> (<type>, local, …)` or Linux's `… on <point> type <type> (…)`. */
const MOUNT_LINE = /^\S+ on (.+?) (?:\(([^,)]+)((?:, [^,)]+)*)\)|type (\S+) \()/u;
type Mount = { readonly point: string; readonly type: string; readonly local: boolean };

export const mountsOf = (text: string): readonly Mount[] =>
  text.split('\n').flatMap((line) => {
    const m = MOUNT_LINE.exec(line);
    if (m === null) return [];
    const mac = m[2] !== undefined;
    return [{ point: m[1] ?? '', type: (mac ? m[2] : m[4]) ?? '', local: mac ? (m[3] ?? '').includes(' local') : true }];
  });

/** The mount a folder lives on: the longest mount point it is under. */
const mountOf = (mounts: readonly Mount[], folder: string): Mount | undefined =>
  mounts.filter((m) => m.point === '/' || folder === m.point || folder.startsWith(`${m.point}${sep}`)).sort((a, b) => b.point.length - a.point.length)[0];

/** What a mount is to Briefy: a local disk of a kind git is at home on, a network share, or a card. */
export const kindOf = (mount: Mount | undefined): DiskKind => {
  if (mount === undefined) return 'ask';
  if (NETWORK.has(mount.type)) return 'network';
  return LOCAL.has(mount.type) && mount.local ? 'local' : 'ask';
};

/** **iCloud's Desktop & Documents** (cards2-5): with it on, `~/Desktop` and `~/Documents` sync, so a folder under them
 *  keeps today's card. Seen as those folders inside iCloud Drive; where Briefy cannot tell, the card stays. */
const iCloudHolds = async (folder: string, home: string): Promise<boolean> => {
  for (const name of ['Desktop', 'Documents']) {
    const at = join(home, name);
    if (folder !== at && !folder.startsWith(`${at}${sep}`)) continue;
    const synced = await tryCatch(() => stat(join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', name)));
    return synced.ok || codeOf(synced.error) !== 'ENOENT';
  }
  return false;
};

/** The folder's disk, as the offer reads it before a birth with no card. `/Users/Shared` asks: other accounts share it. */
export const diskKind = async (folder: string, home: string): Promise<DiskKind> => {
  if (folder === '/Users/Shared' || folder.startsWith(`/Users/Shared${sep}`)) return 'ask';
  if (await iCloudHolds(folder, home)) return 'ask';
  const listed = await tryCatch(() => run('mount', [], { timeout: MOUNT_MS }));
  return listed.ok ? kindOf(mountOf(mountsOf(listed.value.stdout), folder)) : 'ask';
};
