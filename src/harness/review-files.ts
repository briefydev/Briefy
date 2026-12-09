// What the one-call review reads besides the diff (2026-09-24 drive, fault 2). The diff alone is the lines that
// changed, and a reviewer shown only those argues about the lines that did not: task #1's review filed three
// must-fix, one of them "the diff shows no `remove` export" about a function the file had always exported. So the
// call also gets each touched file whole, as the branch leaves it, cheapest first, until the budget is spent.
import { REVIEW } from '../core/budgets.js';
import { gitIn } from '../workers/worktree.js';

/** The paths a unified diff leaves on disk: every `+++ b/<path>`; a deletion (`+++ /dev/null`) leaves none. */
export const touchedPaths = (diff: string): readonly string[] => [...new Set([...diff.matchAll(/^\+\+\+ b\/(.+)$/gmu)].flatMap((m) => (m[1] === undefined ? [] : [m[1]])))];

/** Each touched file at the branch's tip, smallest first, under the budget; a file past what is left is named, not
 *  cut — half a file invites the very guess about the other half this exists to stop. */
export const touchedFiles = async (repo: string, branch: string | null, diff: string, budget: number = REVIEW.oneCallFileChars): Promise<string> => {
  if (branch === null) return '';
  const read = await Promise.all(touchedPaths(diff).map(async (path) => ({ path, text: await gitIn(repo, ['show', `${branch}:${path}`]) })));
  const files = read.flatMap((f) => (f.text.ok ? [{ path: f.path, text: f.text.value }] : [])).sort((a, b) => a.text.length - b.text.length);
  let left = budget;
  const shown: string[] = [];
  const named: string[] = [];
  for (const f of files) {
    if (f.text.length > left) named.push(f.path);
    else {
      left -= f.text.length;
      shown.push(`--- ${f.path}\n${f.text}`);
    }
  }
  return [...shown, ...(named.length === 0 ? [] : [`(too long to include: ${named.join(', ')})`])].join('\n\n');
};
