// Test-only: a branch git itself holds, for the cases where the task’s branch cannot be moved.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { gitSync } from './fixture.js';

/** Git's own lock on a branch where `checkout` writes its refs, as another git command holds it: nothing moves the branch
 *  until the lock goes, while a commit on a detached HEAD still goes through. Answers the lock file, for the case to remove. */
export const lockedBranch = (checkout: string, branch: string): string => {
  const lock = resolve(checkout, gitSync(checkout, ['rev-parse', '--git-path', `refs/heads/${branch}.lock`]));
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, '');
  return lock;
};
