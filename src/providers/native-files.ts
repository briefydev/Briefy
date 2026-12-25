// Private native-profile metadata uses the existing write-then-rename pattern; no existing target is followed.
import { open, rename, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { OWNER_ONLY } from '../core/paths.js';
import { isObject } from '../core/schema.js';

const OTHER_ACCESS = 0o077;
const MAX_TEXT_BYTES = 8_388_608;

/** Whether a file operation failed because nothing is there. */
export const absent = (cause: unknown): boolean => isObject(cause) && cause['code'] === 'ENOENT';

/** Configuration/control metadata only. A descriptor pins the checked file; no symlink is followed. */
export const readNativeFile = async (file: string, o: { readonly ownerOnly: boolean } = { ownerOnly: true }): Promise<string> => {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || stat.size > MAX_TEXT_BYTES || (o.ownerOnly && (stat.mode & OTHER_ACCESS) !== 0)) throw new Error('Briefy’s native metadata must be a regular file owned by you, with its private access intact.');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
};

export const writeNativeFile = async (file: string, contents: string): Promise<void> => {
  const temporary = `${file}.${String(process.pid)}.${randomUUID()}.new`;
  try {
    await writeFile(temporary, contents, { flag: 'wx', mode: OWNER_ONLY });
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
};
