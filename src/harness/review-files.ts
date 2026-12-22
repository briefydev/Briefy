// What the one-call review reads besides the diff (2026-09-24 drive, fault 2). The diff alone is the lines that
// changed, and a reviewer shown only those argues about the lines that did not: task #1's review filed three
// must-fix, one of them "the diff shows no `remove` export" about a function the file had always exported. So the
// call also gets each touched file whole, as the branch leaves it, cheapest first, until the budget is spent.
import { REVIEW } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { daemonGit } from '../workers/daemon-git.js';

const named = (why: string, paths: readonly string[]): readonly string[] => (paths.length === 0 ? [] : [`(${why}: ${paths.join(', ')})`]);

/** Each changed file as the commit leaves it, smallest first, under the budget. `paths` is git's own list of the change
 *  (`branch-diff.ts DiffRead.files`), never names read out of a diff's text, where git quotes them; which of them the
 *  commit still holds is asked of git too, a deleted one being in no tree. A file past what is left is named, not cut
 *  — half a file invites the very guess about the other half this exists to stop — and so is one git could not read. */
export const touchedFiles = async (repo: string, commit: string, paths: readonly string[], budget: number = REVIEW.oneCallFileChars): Promise<string> => {
  const held = paths.length === 0 ? ok('') : await daemonGit(repo, ['ls-tree', '-r', '-z', '--name-only', commit, '--', ...paths.map((path) => `:(top,literal)${path}`)], { raw: true });
  if (!held.ok) return `(the changed files could not be listed: ${held.error.message})`;
  const read = await Promise.all(held.value.split('\0').filter((path) => path !== '').map(async (path) => ({ path, text: await daemonGit(repo, ['show', `${commit}:${path}`]) })));
  const files = read.flatMap((f) => (f.text.ok ? [{ path: f.path, text: f.text.value }] : [])).sort((a, b) => a.text.length - b.text.length);
  let left = budget;
  const shown: string[] = [], long: string[] = [];
  for (const f of files) {
    if (f.text.length > left) { long.push(f.path); continue; }
    left -= f.text.length;
    shown.push(`--- ${f.path}\n${f.text}`);
  }
  return [...shown, ...named('too long to include', long), ...named('could not be read', read.filter((f) => !f.text.ok).map((f) => f.path))].join('\n\n');
};
