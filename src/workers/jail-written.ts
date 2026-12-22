// What the daemon does in a folder a jail writes: a worker's hook requests (`hooks.ts`), its browser asks
// (`browser-asks.ts`). The jail's agent can leave anything there — a link where the folder or one above it stood, a
// link, a pipe or a second name where a file goes, a file of any size. So every look, read and write here first finds
// each folder down to it a folder of its own, opens what it reads never following a link, takes only a plain file with
// one name, and reads no more than a bound. A folder found otherwise is not read or written at all, and the log says
// so once. A worker's jail pins that folder and its home (`vendor-home.ts factsHeld`), so neither changes from inside
// between a check here and its use.
import { randomBytes } from 'node:crypto';
import { constants, mkdirSync, renameSync, rmSync, type Stats } from 'node:fs';
import { lstat, lutimes, open, opendir, rename, rm, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { tryCatch, type Result } from '../core/result.js';
import { foldersDown, realFolders } from './jail-paths.js';

/** The most one file here is read: a hook's request carries a tool call's whole input, and nothing larger is one. */
export const WRITTEN_BYTES = 33_554_432;
/** The most names one look takes; the rest are found by the looks after it, as these are answered and go. */
export const LOOK_NAMES = 4096;
const PENDING = '.tmp';
const PENDING_BYTES = 6;

/** The name a file is written under before it is renamed into place, so nobody reads half of it. */
export const pendingOf = (path: string): string => `${path}.${randomBytes(PENDING_BYTES).toString('hex')}${PENDING}`;

/** The vendor root `path` lies in, including the root itself, or null. */
const vendorOf = (path: string): string | null => {
  const vendor = join(paths.home, 'vendor');
  const [id = ''] = relative(vendor, path).split(sep);
  return id === '..' || isAbsolute(id) ? null : vendor;
};

/** `dir` made — in a worker's home, every folder from the vendor root down to it a folder of its own (`realFolders`): the
 *  agent writes its home, and a link left there would take the daemon's next write wherever it pointed. */
export const foldersMade = (dir: string): void => {
  const vendor = vendorOf(dir);
  if (vendor === null) mkdirSync(dir, { recursive: true });
  else realFolders(vendor, dir);
};

/** The folders that decide where `dir` is: every one from `root` down — in a worker's home, its vendor root — and
 *  elsewhere `dir`. */
const downTo = (dir: string, root: string | null): readonly string[] => (root === null ? [dir] : foldersDown(root, dir));

/** A file here as it was read: its bytes, and what the open file said of itself. */
type ReadWritten = { readonly bytes: Buffer; readonly stat: Stats };

/** The open file's first `size` bytes: a file that grows as it is read is read no further. */
const bytesOf = async (file: FileHandle, size: number): Promise<Buffer> => {
  const bytes = Buffer.alloc(size);
  let read = 0;
  while (read < size) {
    const { bytesRead } = await file.read(bytes, read, size - read, read);
    if (bytesRead === 0) break;
    read += bytesRead;
  }
  return bytes.subarray(0, read);
};

/** The daemon's reach into `dir`, a folder a jail writes. */
export type JailWritten = {
  /** Its plain files `matches` names, oldest first; none while the folder is not one of its own. */
  readonly names: (matches: (name: string) => boolean) => Promise<readonly string[]>;
  readonly read: (name: string) => Promise<Result<ReadWritten, Error>>;
  /** Written whole: to a new pending file, then renamed over the name. `answers`: the file this one answers, which goes
   *  the moment this one lands. */
  readonly write: (name: string, text: string | Uint8Array, answers?: string) => Promise<Result<void, Error>>;
  readonly remove: (name: string) => Promise<void>;
  /** The file's times set to now; one that has gone is left gone. */
  readonly touch: (name: string) => Promise<void>;
  readonly has: (name: string) => Promise<boolean>;
};

/** `root`: the folder the jail writes beneath, such as a task's checkout, where `dir` is no worker's home. */
export const jailWritten = (dir: string, root: string | null = vendorOf(dir)): JailWritten => {
  const at = (name: string): string => join(dir, name);
  /** Said once for as long as it stays so. */
  let said = false;
  const refused = (why: string): Error => {
    log(`${dir} (a folder a jail writes) is left alone: ${why}`);
    return new Error(why);
  };
  /** Whether every folder down to `dir` is a folder of its own now. A missing one is a folder not made or taken away. */
  const own = async (): Promise<boolean> => {
    for (const folder of downTo(dir, root)) {
      const found = await tryCatch(() => lstat(folder));
      if (found.ok && found.value.isDirectory()) continue;
      if (found.ok && !said) log(`${dir} (a folder a jail writes) is left alone: ${folder} is not a folder of its own`);
      said = found.ok;
      return false;
    }
    said = false;
    return true;
  };
  const held = async (): Promise<void> => {
    if (!(await own())) throw new Error(`${dir} is not a folder of its own`);
  };
  const names: JailWritten['names'] = async (matches) => {
    const listed = await tryCatch(async () => {
      await held();
      const found: { readonly name: string; readonly at: number }[] = [];
      for await (const entry of await opendir(dir)) {
        if (!matches(entry.name)) continue;
        if (found.length === LOOK_NAMES) break;
        const stat = await tryCatch(() => lstat(at(entry.name)));
        if (stat.ok && stat.value.isFile()) found.push({ name: entry.name, at: stat.value.mtimeMs });
      }
      return found.sort((a, b) => a.at - b.at).map((e) => e.name);
    });
    return listed.ok ? listed.value : [];
  };
  const read: JailWritten['read'] = (name) => tryCatch(async () => {
    await held();
    const file = await open(at(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1) throw refused(`${name} is not a plain file with one name`);
      if (stat.size > WRITTEN_BYTES) throw refused(`${name} is ${String(stat.size)} bytes, and no more than ${String(WRITTEN_BYTES)} is read`);
      const bytes = await bytesOf(file, stat.size);
      // What was opened must be what the folder itself holds under that name once it is read.
      const there = await lstat(at(name));
      await held();
      if (there.ino !== stat.ino || there.dev !== stat.dev || there.nlink !== 1) throw refused(`${name} was changed as it was read`);
      return { bytes, stat };
    } finally {
      await file.close();
    }
  });
  const write: JailWritten['write'] = (name, text, answers) => tryCatch(async () => {
    await held();
    const pending = pendingOf(at(name));
    const file = await open(pending, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW);
    try {
      await file.writeFile(text);
    } finally {
      await file.close();
    }
    const placed = await tryCatch(async () => {
      if (answers === undefined) return rename(pending, at(name));
      // The two with no turn of the loop between: whoever waits on the answer reads its clock from the request, and
      // must find neither the answer beside a request still standing nor the request gone with no answer.
      renameSync(pending, at(name));
      rmSync(at(answers), { force: true });
    });
    if (placed.ok) return;
    await rm(pending, { force: true });
    throw placed.error;
  });
  return {
    names,
    read,
    write,
    remove: async (name) => {
      if (!(await own())) return;
      const gone = await tryCatch(() => rm(at(name), { force: true }));
      if (!gone.ok) log(`${at(name)} could not be removed: ${gone.error.message}`);
    },
    touch: async (name) => {
      const now = new Date();
      await tryCatch(async () => {
        await held();
        await lutimes(at(name), now, now);
      });
    },
    has: async (name) => {
      const found = await tryCatch(async () => {
        await held();
        return (await lstat(at(name))).isFile();
      });
      return found.ok && found.value;
    },
  };
};
