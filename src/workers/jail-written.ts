// What the daemon does in a folder a jail writes: a worker's hook requests (`hooks.ts`), its browser asks
// (`browser-asks.ts`), its report, the sessions and settings its CLI keeps in its home, the files of its checkout. The
// jail's agent can leave anything there — a link where the folder or one above it stood, a link, a pipe or a second name
// where a file goes, a file of any size. So every look, read and write here first finds each folder down to it a folder
// of its own, opens what it reads never following a link, and takes only a plain file with one name; a channel's file
// is read up to a bound. A folder found otherwise is not read or written at all, and a channel's says so once in the log. A worker's jail pins that folder and its home (`vendor-home.ts factsHeld`), so neither changes from inside
// between a check here and its use.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, type Dirent, type Stats } from 'node:fs';
import { lstat, lutimes, open, opendir, readdir, realpath, rename, rm, type FileHandle } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { removeTree } from '../core/files.js';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { attempt, tryCatch, type Result } from '../core/result.js';
import { foldersDown, realFolders } from './jail-paths.js';

/** The most one file here is read: a hook's request carries a tool call's whole input, and nothing larger is one. */
export const WRITTEN_BYTES = 33_554_432;
/** The most names one look takes; the rest are found by the looks after it, as these are answered and go. */
export const LOOK_NAMES = 4096;
const PENDING = '.tmp';
const PENDING_BYTES = 6;
/** Who may read, write and run a file: never setuid, setgid or the sticky bit. */
const PERMISSIONS = 0o777;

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

/** Whether `path` lies in the folder every checkout is cut in. */
const inCheckouts = (path: string): boolean => path.startsWith(`${paths.worktrees}${sep}`);

/** The folders that decide where `dir` is: every one from `root` down — in a worker's home, its vendor root — in a
 *  checkout every one below the folder they are cut in, elsewhere `dir`. */
const downTo = (dir: string, root: string | null = vendorOf(dir)): readonly string[] => {
  if (root !== null) return foldersDown(root, dir);
  return inCheckouts(dir) ? foldersDown(paths.worktrees, dir).slice(1) : [dir];
};

/** Opened never following a link, and never waiting on a pipe's other end. */
export const READING = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const NOT_PLAIN = 'is not a plain file with one name';
/** Whether an open file is a plain one with one name, and still what its folder holds under that name. */
const plain = (stat: Stats): boolean => stat.isFile() && stat.nlink === 1;
const stillThere = (stat: Stats, there: Stats): boolean => there.ino === stat.ino && there.dev === stat.dev && there.nlink === stat.nlink;
/** The same of a file by its path: one of yours, in neither a home nor a checkout, may have a second name. */
const ownFile = (path: string, stat: Stats, there: Stats): boolean =>
  stillThere(stat, there) && (plain(stat) || (stat.isFile() && vendorOf(path) === null && !inCheckouts(path)));
const notOwn = (dir: string): Error => new Error(`${dir} is not a folder of its own`);
const eachOwn = async (dir: string): Promise<void> => {
  for (const folder of downTo(dir)) if (!(await lstat(folder)).isDirectory()) throw notOwn(folder);
};
const eachOwnSync = (dir: string): void => {
  for (const folder of downTo(dir)) if (!lstatSync(folder).isDirectory()) throw notOwn(folder);
};

/** One file a worker can write, open for reading: for one too long to read whole, or followed as it grows. */
export const openWritten = async (path: string): Promise<FileHandle> => {
  await eachOwn(dirname(path));
  const file = await open(path, READING);
  const checked = await tryCatch(async () => {
    const stat = await file.stat();
    if (!ownFile(path, stat, await lstat(path))) throw new Error(`${path} ${NOT_PLAIN}`);
    await eachOwn(dirname(path));
  });
  if (checked.ok) return file;
  await file.close();
  throw checked.error;
};

/** One read whole; it fails as a read does where the file is missing, and where it is not a plain file or longer than
 *  `most`: only a CLI's own log is read at any length. One that grows meanwhile is read as long as it was. */
export const wholeWritten = async (path: string, most: number = WRITTEN_BYTES): Promise<Buffer> => {
  const file = await openWritten(path);
  try {
    const { size } = await file.stat();
    if (size > most) throw new Error(`${path} is ${String(size)} bytes, and no more than ${String(most)} is read`);
    return await bytesOf(file, size);
  } finally {
    await file.close();
  }
};

/** The last `most` bytes of one, for a caller that cannot wait; null where it is missing or not a plain file. */
export const lastWritten = (path: string, most: number = WRITTEN_BYTES): Buffer | null => {
  const read = attempt(() => {
    eachOwnSync(dirname(path));
    const fd = openSync(path, READING);
    try {
      const stat = fstatSync(fd);
      if (!ownFile(path, stat, lstatSync(path))) throw new Error(`${path} ${NOT_PLAIN}`);
      eachOwnSync(dirname(path));
      const bytes = Buffer.alloc(Math.min(stat.size, most));
      return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, stat.size - bytes.length));
    } finally {
      closeSync(fd);
    }
  });
  return read.ok ? read.value : null;
};

/** One read whole, for a caller that cannot wait; null too where it is longer than `most`. */
export const shortWritten = (path: string, most: number = WRITTEN_BYTES): Buffer | null => {
  const bytes = lastWritten(path, most + 1);
  return bytes === null || bytes.length > most ? null : bytes;
};

/** The text of a short one, whole; null where it is missing, blank, not a plain file, or too long to be one. */
export const writtenText = (path: string, most?: number): string | null => {
  const text = shortWritten(path, most)?.toString('utf8') ?? '';
  return text.trim() === '' ? null : text;
};

/** The paths of the files under `dir`, a folder of a worker's home; none where it, or a folder above it, is no folder. */
export const writtenUnder = async (dir: string): Promise<readonly string[]> => {
  return filesOf(await tryCatch(async () => { await eachOwn(dir); return readdir(dir, { recursive: true, withFileTypes: true }); }));
};
export const writtenUnderSync = (dir: string): readonly string[] =>
  filesOf(attempt(() => { eachOwnSync(dir); return readdirSync(dir, { recursive: true, withFileTypes: true }); }));
const filesOf = (listed: Result<readonly Dirent[], Error>): readonly string[] =>
  (listed.ok ? listed.value : []).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));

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
  /** Written whole: to a new pending file, then renamed over the name. `keepMode`: with the permissions of the plain file
   *  that was there. */
  readonly write: (name: string, text: string | Uint8Array, o?: { readonly keepMode?: true }) => Promise<Result<void, Error>>;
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
  let last = '';
  const refused = (why: string): Error => {
    if (why !== last) log(`${dir} (a folder a jail writes) is left alone: ${why}`);
    last = why;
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
    if (!(await own())) throw notOwn(dir);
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
    const file = await open(at(name), READING);
    try {
      const stat = await file.stat();
      if (!plain(stat)) throw refused(`${name} ${NOT_PLAIN}`);
      if (stat.size > WRITTEN_BYTES) throw refused(`${name} is ${String(stat.size)} bytes, and no more than ${String(WRITTEN_BYTES)} is read`);
      const bytes = await bytesOf(file, stat.size);
      // What was opened must be what the folder itself holds under that name once it is read.
      const there = await lstat(at(name));
      await held();
      if (!stillThere(stat, there)) throw refused(`${name} was changed as it was read`);
      return { bytes, stat };
    } finally {
      await file.close();
    }
  });
  const write: JailWritten['write'] = (name, text, o = {}) => tryCatch(async () => {
    await held();
    const was = o.keepMode === true ? await tryCatch(() => lstat(at(name))) : null;
    const pending = pendingOf(at(name));
    const file = await open(pending, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW);
    try {
      await file.writeFile(text);
      if (was?.ok === true && was.value.isFile()) await file.chmod(was.value.mode & PERMISSIONS);
    } finally {
      await file.close();
    }
    const placed = await tryCatch(() => rename(pending, at(name)));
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

const OWN_FOLDER = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const OWNER_ALL = 0o700;
/** `dir` and each folder in it made its user's to change, never one a link leads to: the mode is set on the folder opened,
 *  once that is the one the disk has at this very path, before its path is resolved and after. One that cannot be opened is
 *  left as it is. */
const madeWritable = async (dir: string): Promise<void> => {
  const mine = await tryCatch(async () => {
    const folder = await open(dir, OWN_FOLDER);
    try {
      const held = await folder.stat(), standing = async (): Promise<boolean> => { const there = await lstat(dir); return there.ino === held.ino && there.dev === held.dev; };
      if (!(await standing()) || (await realpath(dir)) !== dir || !(await standing())) return false;
      if ((held.mode & OWNER_ALL) !== OWNER_ALL) await folder.chmod(held.mode | OWNER_ALL);
      return true;
    } finally { await folder.close(); }
  });
  if (!mine.ok || !mine.value) return;
  const inside = await tryCatch(() => readdir(dir, { withFileTypes: true }));
  for (const entry of inside.ok ? inside.value : []) if (entry.isDirectory()) await madeWritable(join(dir, entry.name));
};
/** The same of a folder by the path it is known by. */
export const openedInside = async (path: string): Promise<void> => madeWritable(join(await realpath(dirname(path)), basename(path)));
/** **What an earlier life left, removed though a folder in it is read-only**, as Go's module cache is: tried as it is, then
 *  once more with its own folders writable. It rejects where something still stands. */
export const removeLeft = async (path: string): Promise<void> => {
  if ((await tryCatch(() => removeTree(path))).ok) return;
  await openedInside(path);
  await removeTree(path);
};

/** A one-line file of the daemon's in a folder a jail writes, rewritten as its value moves: the newest is the one left. */
export const lineWritten = (path: string): ((text: string) => void) => {
  const into = jailWritten(dirname(path)), name = basename(path);
  let last: Promise<unknown> = Promise.resolve();
  return (text) => { last = last.then(() => into.write(name, text)); };
};
