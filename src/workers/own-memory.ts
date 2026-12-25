// The memory a session with no sandbox keeps: a copy of what the user's own CLI remembers, which stays with the session.
import { access, cp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { foldersMade } from './room-home.js';

/** Where a session in `home` keeps its memory: not the CLI's own place for it, which a session in the sandbox would read there. */
export const memoryIn = (home: string): string => join(home, 'own-memory');

/** The user's memory copied to `to`, once: a session keeps what it has. Answers what to say of a failure. */
export const memorySeeded = async (from: string | null, to: string): Promise<readonly string[]> => {
  if (from === null || !(await tryCatch(() => access(from))).ok) return [];
  const copied = await tryCatch(async () => {
    foldersMade(to);
    if ((await readdir(to)).length === 0) await cp(from, to, { recursive: true, dereference: true });
  });
  if (copied.ok) return [];
  // Part of a copy would be taken for the session's own at the next start.
  await rm(to, { recursive: true, force: true }).catch(() => undefined);
  return [`your memory is left out: ${copied.error.message}`];
};
