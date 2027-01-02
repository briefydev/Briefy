// **A checkout given back after files were laid over it**, checked by reading it: whatever is laid there next is
// judged on what the checkout holds, so one not given back is said, never run on. Measured against the checkout's own
// first read, as some never read clean however well they are put back: line endings a `.gitattributes` changes, a
// filter not installed here, a submodule's commit, a mode a disk cannot keep.
import { daemonGit } from './daemon-git.js';

/** What the checkout read before anything was laid over it, and why the rest are not run there: '' while it is as
 *  it was. */
export type Back = { why: string; readonly before: ReadonlySet<string> };
const LEAD = "another attempt's tests ran in it";

const TRACKED = ['status', '--porcelain', '-z', '--untracked-files=no'];
/** git's status entries as `args` asks them, read as git wrote them (a leading space is part of an entry), or why they
 *  could not be read. */
const entries = async (dir: string, args: readonly string[]): Promise<ReadonlySet<string> | string> => {
  const read = await daemonGit(dir, args, { raw: true });
  return read.ok ? new Set(read.value.split('\0').filter((e) => e !== '')) : read.error.message;
};

/** The checkout at `dir` read once before anything is laid over it: what it shows as changed from the start. */
export const asCut = async (dir: string): Promise<Back> => {
  const before = await entries(dir, TRACKED);
  if (typeof before !== 'string') return { why: '', before };
  return { why: `the checkout could not be read before ${LEAD}: ${before}`, before: new Set() };
};

/** The checkout at `dir` back at its commit, with `laid`, one path or more, taken away where it has none of them; each
 *  name read literally. '' where git then reads nothing changed that it did not read `before`, else why not. What a run
 *  left untracked elsewhere is no part of this. */
export const laidBack = async (dir: string, laid: readonly string[], before: ReadonlySet<string>): Promise<string> => {
  await daemonGit(dir, ['checkout', 'HEAD', '--', '.']);
  await daemonGit(dir, ['--literal-pathspecs', 'clean', '-fq', '--', ...laid]);
  const laidArgs = ['--literal-pathspecs', 'status', '--porcelain', '-z', '--untracked-files=all', '--', ...laid];
  const [tracked, left] = await Promise.all([entries(dir, TRACKED), entries(dir, laidArgs)]);
  if (typeof tracked === 'string') return `the checkout could not be read after ${LEAD}: ${tracked}`;
  if (typeof left === 'string') return `the checkout could not be read after ${LEAD}: ${left}`;
  // A laid path the commit tracks is in both reads: one entry.
  const still = [...new Set([...tracked, ...left])].filter((e) => !before.has(e)).length;
  return still === 0 ? '' : `the checkout was not given back after ${LEAD}: ${String(still)} of its paths still differ`;
};
