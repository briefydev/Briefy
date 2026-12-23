// git's one-line files that say where the rest is: a checkout's `.git` file, a git dir's `commondir`, a `HEAD`. A worker can
// write some of them, and callers read them while others wait, so a file longer than any pointer is not read, and a pipe
// or a device in a pointer's place is never waited on. A link is followed, as git follows one.
import { closeSync, constants, fstatSync, openSync, readSync, type Stats } from 'node:fs';
import { open } from 'node:fs/promises';
import { attempt, tryCatch } from './result.js';

/** The most of a pointer file read: twice the longest path Linux takes, so the word before the path fits too. */
export const POINTER_BYTES = 8192;
const READING = constants.O_RDONLY | constants.O_NONBLOCK;

const isPointer = (stat: Stats): boolean => stat.isFile() && stat.size <= POINTER_BYTES;
const textOf = (bytes: Buffer, read: number): string => bytes.subarray(0, read).toString('utf8').trim();

const textIn = (fd: number): string | null => {
  if (!isPointer(fstatSync(fd))) return null;
  const bytes = Buffer.alloc(POINTER_BYTES);
  return textOf(bytes, readSync(fd, bytes, 0, POINTER_BYTES, 0));
};

/** A pointer file's text, trimmed, for a caller that cannot wait; null where there is none or it is no pointer. */
export const pointerText = (path: string): string | null => {
  const opened = attempt(() => openSync(path, READING));
  if (!opened.ok) return null;
  const text = attempt(() => textIn(opened.value));
  closeSync(opened.value);
  return text.ok ? text.value : null;
};

/** The same, without holding the loop. */
export const pointerNow = async (path: string): Promise<string | null> => {
  const read = await tryCatch(async () => {
    const file = await open(path, READING);
    try {
      if (!isPointer(await file.stat())) return null;
      const bytes = Buffer.alloc(POINTER_BYTES);
      return textOf(bytes, (await file.read(bytes, 0, POINTER_BYTES, 0)).bytesRead);
    } finally {
      await file.close();
    }
  });
  return read.ok ? read.value : null;
};
