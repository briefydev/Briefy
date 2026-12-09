// The bytes of one picture file, from a folder a worker can write to (`task-image.ts`). What was checked by name can be
// another file by the time that name is opened, so the file is opened once and everything after is asked of the handle:
// that it is a regular file, how large it is, that it is still the file at the path that was checked, and its bytes.
import { constants } from 'node:fs';
import { open, realpath, stat, type FileHandle } from 'node:fs/promises';
import { err, ok, tryCatch, type Result } from '../core/result.js';

/** Why a file was not read: it is not a regular one, it is another than was checked, or it is over the limit. */
type Refused = 'not a file' | 'moved' | 'too large';

/** Read only, never through a link, and never waiting: a pipe with no writer opens at once, and is then refused. */
const FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;

/** Whether the path still is the real path it was, and still names the file the handle holds. */
const stillThere = async (file: string, held: { readonly dev: number; readonly ino: number }): Promise<boolean> => {
  if ((await realpath(file)) !== file) return false;
  const now = await stat(file);
  return now.dev === held.dev && now.ino === held.ino;
};

/** At most this many bytes, however long the file has grown since it was measured. */
const readBounded = async (handle: FileHandle, most: number): Promise<Buffer> => {
  const buffer = Buffer.alloc(most);
  let filled = 0;
  while (filled < most) {
    const { bytesRead } = await handle.read(buffer, filled, most - filled, filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
};

const readHeld = async (handle: FileHandle, file: string, most: number): Promise<Result<Buffer, Refused>> => {
  const held = await handle.stat();
  if (!held.isFile()) return err('not a file');
  if (!(await stillThere(file, held))) return err('moved');
  return held.size > most ? err('too large') : ok(await readBounded(handle, held.size));
};

/** The bytes of the file at a real path already found to be one that may be read. */
export const pictureBytes = async (file: string, most: number): Promise<Result<Buffer, Refused>> => {
  const read = await tryCatch(async () => {
    const handle = await open(file, FLAGS);
    try {
      return await readHeld(handle, file, most);
    } finally {
      await handle.close();
    }
  });
  return read.ok ? read.value : err('not a file');
};
