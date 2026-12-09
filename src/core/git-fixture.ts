// What a test does to git so a module can be watched failing to reach it — kept out of the tests themselves so
// `core/repo.test.ts` and `harness/repos.test.ts` do it one way (R7).
import type { Result } from './result.js';
import type { git as realGit } from './git-output.js';

/** The sentence a refusal carries, and `''` for an answer — so a test asserts on the words, whatever the value type. */
export const refusal = (r: Result<unknown, string>): string => (r.ok ? '' : r.error);

/** git taken off the PATH for one call: what a daemon started without it, or on a machine whose git broke, sees.
 *  `spawn git ENOENT` — no exit code, no sentence — is the shape of every failure that is not git's answer. A PATH
 *  of one folder with no git in it: an empty one is no PATH to node, but bun searches its default folders then, and
 *  `/usr/bin/git` answered (the suite under bun, 2026-09-26). */
const NO_GIT_HERE = '/nonexistent/briefy-no-git';
export const withoutGit = async <T>(run: () => Promise<T>): Promise<T> => {
  const saved = process.env['PATH'];
  process.env['PATH'] = NO_GIT_HERE;
  try {
    return await run();
  } finally {
    process.env['PATH'] = saved;
  }
};

/** git's runner module with every call this process ran counted — what a test mocks it with
 *  (`vi.mock('../core/git-output.js', …)`): a thread loads its own copy, so what is counted ran on the daemon's loop. */
export const gitCounted = async <M extends { readonly git: typeof realGit }>(load: () => Promise<M>, ran: (args: readonly string[]) => void): Promise<M> => {
  const real = await load();
  return { ...real, git: (cwd: string, args: readonly string[]) => { ran(args); return real.git(cwd, args); } };
};
