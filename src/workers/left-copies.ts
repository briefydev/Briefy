// The throwaway checkouts checks run in (`harness/throwaway.ts`) that a daemon which has gone left behind: each is named by
// the process that made it, and the next start removes one once nothing can still use it. In any doubt it stays, for the
// sweep of what is a day old (`harness/earlier-life.ts`).
import { readdir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { tryCatch } from '../core/result.js';
import { sleep } from '../core/time.js';
import { daemonGit, removalTurn } from './daemon-git.js';
import { notLink } from './jail-paths.js';
import { ownerOf, THIS_FENCE, type Fence } from './owned.js';
import { dropNoted, notedRepo } from './shared-checks.js';

const COPY = 'briefy-checkout-';
/** What this process names a copy it makes, before the part that is its own. */
export const copyName = (): string => `${COPY}${String(process.pid)}.`;
const NAMED = /^briefy-checkout-(\d+)\.\w+$/u;

type Copy = { readonly name: string; readonly at: string; readonly maker: number };
/** The copies under `root` another process made, each a folder of its own and never a link. */
const copiesIn = async (root: string, self: number): Promise<readonly Copy[]> => {
  const [at, entries] = notLink(root) ? await Promise.all([tryCatch(() => realpath(root)), tryCatch(() => readdir(root, { withFileTypes: true }))]) : [];
  if (at?.ok !== true || entries?.ok !== true) return [];
  return entries.value.filter((e) => e.isDirectory()).flatMap(({ name }) => {
    const maker = Number(NAMED.exec(name)?.[1] ?? 0);
    return maker > 0 && maker !== self ? [{ name, at: join(at.value, name), maker }] : [];
  });
};

/** Nothing can still use `copy`: no process has its maker's pid, none was started by that maker, and none runs in it,
 *  whoever started it: a person's shell too. */
const unused = async (copy: Copy, m: Fence): Promise<boolean> => {
  const table = await m.table();
  if (!table.ok) return false;
  const cwds = await m.cwdsOf(table.value.map((p) => p.pid));
  // A reading that does not place this very process says nothing of the others.
  if (!cwds.has(m.self.pid)) return false;
  return !table.value.some((p) => p.pid === copy.maker || (p.mark !== null && ownerOf(p.mark)?.pid === copy.maker) || `${cwds.get(p.pid) ?? ''}${sep}`.startsWith(`${copy.at}${sep}`));
};

/** The same, asked again while the boot's sweep stops what that maker left running (`owned.ts sweepEvery`). */
const unusedSoon = async (copy: Copy, m: Fence): Promise<boolean> => {
  for (let read = 1; !(await unused(copy, m)); read += 1) {
    if (read >= m.reads) return false;
    await sleep(m.everyMs);
  }
  return true;
};

/** Removed by the git of the repo it was cut from, and never by force: git refuses one that is not that repo's, and one
 *  that holds a change or a file no commit has. */
const dropped = async (copy: Copy): Promise<boolean> => {
  const repo = await notedRepo(copy.at);
  if (!repo.ok || !(await removalTurn(repo.value, () => daemonGit(repo.value, ['worktree', 'remove', join(copy.at, 'app')]))).ok) return false;
  return (await tryCatch(() => dropNoted(copy.at))).ok;
};

/** Every copy under `root` whose maker has gone and that nothing uses, removed; the names removed. */
export const dropEndedCopies = async (root: string, m: Fence = THIS_FENCE): Promise<readonly string[]> => {
  const gone: string[] = [];
  for (const copy of await copiesIn(root, m.self.pid)) if ((await unusedSoon(copy, m)) && (await dropped(copy))) gone.push(copy.name);
  return gone;
};
