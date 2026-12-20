// The folder's origin as `/publish` reads it, and one repo made at a time per folder.
import { git } from '../core/git-output.js';
import { ok, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';

/** The folder's origin, '' where it has none; a read that failed is neither. */
export const originOf = async (cwd: string): Promise<Result<string, string>> => {
  const read = await git(cwd, ['config', '--default', '', '--get', 'remote.origin.url']);
  return read.ok ? ok(read.value.trim()) : read;
};

/** One repo made at a time in a folder: `gh` sets the origin before it pushes, so a landing waits for the push too. */
export const whilePublishing = <T>(cwd: string, work: () => Promise<T>): Promise<T> => oneAtATime(`publish:${cwd}`, work);
