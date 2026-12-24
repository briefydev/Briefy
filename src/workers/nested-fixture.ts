// Test-only: a project with packages of its own below its top, and a task's checkout of it.
import { fixtureRepo, NO_RULES, writeTree } from './fixture.js';
import { createWorktree, type Worktree } from './worktree.js';

/** Two versions of a package installed as a manager leaves them: one at the project's top, one in `client/`. */
export const installBelow = (repo: string): Promise<void> => writeTree(repo, { 'node_modules/.package-lock.json': '{}', 'node_modules/vitest/package.json': '{"version":"4.1.12"}', 'client/node_modules/vitest/package.json': '{"version":"3.2.7"}' });

/** A task's checkout of a project whose `client/` has packages of its own, which the checkout was not given. */
export const nestedCheckout = async (files: Readonly<Record<string, string>> = {}): Promise<Worktree> => {
  const repo = await fixtureRepo({ ...files, 'client/package.json': '{}', '.gitignore': 'node_modules\n' }, 'a nested project');
  await installBelow(repo);
  const made = await createWorktree(repo, 'feat/nested', NO_RULES, { detach: true });
  if (!made.ok) throw made.error;
  return made.value;
};
