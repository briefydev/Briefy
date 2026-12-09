// What a repository's own sparse checkout leaves out of a task's checkout on purpose (`verify.ts hiddenEdits`).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tryCatch } from '../core/result.js';

const run = promisify(execFile);
const MAX_BUFFER = 4_000_000;

/** **The repository's own sparse checkout is on**, read from the main checkout — never from the worker's (R20 review of
 *  loose-ends, M1). A checkout inherits the setting at `worktree add`, but a repo that ever used a sparse checkout keeps
 *  `extensions.worktreeConfig` on, so the worker's own `config.worktree` — which it can write — could turn it on and
 *  hide a deletion under it. The class 1.51 closed for the daemon's git: read no config the worker can write. With no
 *  repo to read, nothing is left out on purpose. */
const sparse = async (repo: string | undefined): Promise<boolean> => {
  if (repo === undefined || repo === '') return false;
  const r = await tryCatch(() => run('git', ['-C', repo, 'config', '--type=bool', '--get', 'core.sparseCheckout']));
  return r.ok && r.value.stdout.trim() === 'true';
};

/** **The paths among these the repo's own sparse checkout leaves out** (loose-ends, row 4's named residual). Asked of the
 *  repo — the main checkout, whose rules the worker's own checkout was cut from — and never of the worker's, whose
 *  patterns it can write: `sparse-checkout check-rules` prints the paths the rules keep, so only one it does not print is
 *  git's leave-out, and a skip-worktree deletion inside the cone is the worker's. `check-rules` is git 2.41's: where git
 *  cannot answer, every one of them is left to the sparse checkout, as before it could be asked. */
export const leftOut = async (repo: string | undefined, paths: readonly string[]): Promise<ReadonlySet<string>> => {
  if (repo === undefined || paths.length === 0 || !(await sparse(repo))) return new Set();
  const r = await tryCatch(() => {
    const asked = run('git', ['-C', repo, 'sparse-checkout', 'check-rules', '-z'], { maxBuffer: MAX_BUFFER });
    // A git that exits before reading — one with no `check-rules` — breaks the pipe, and an unheard stream error ends
    // the daemon; the exit is the answer read below.
    asked.child.stdin?.on('error', () => undefined);
    asked.child.stdin?.end(paths.map((p) => `${p}\0`).join(''));
    return asked;
  });
  if (!r.ok) return new Set(paths);
  const kept = new Set(r.value.stdout.split('\0'));
  return new Set(paths.filter((p) => !kept.has(p)));
};
