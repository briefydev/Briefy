// What a repo is called wherever a card, a row or a notice names one, and whether a card is this window's repo's.
import { basename } from 'node:path';

type Named = { readonly repo: string; readonly name: string; readonly parent?: string };

/** Which names more than one row carries: two repos named `f2` with the same branch cannot be told apart by name. */
export const sharedNames = (repos: readonly Pick<Named, 'name'>[]): ReadonlySet<string> => {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const r of repos) (seen.has(r.name) ? twice : seen).add(r.name);
  return twice;
};

/** The repo at `path` as the sidebar calls it, with its parent folder where another shares its name. '' for no repo. */
export const repoCalled = (path: string | undefined, repos: readonly Named[] = []): string => {
  if (path === undefined || path === '') return '';
  const known = repos.find((r) => r.repo === path);
  if (known === undefined) return basename(path) || path;
  const parent = known.parent ?? '';
  return parent !== '' && sharedNames(repos).has(known.name) ? `${known.name} (${parent})` : known.name;
};

/** Whether what names `repo` is for a window on `folder`: its own repo's, or the machine's, which names none. */
export const isHere = (folder: string | undefined, repo: string | undefined): boolean =>
  folder === undefined || repo === undefined || repo === '' || repo === folder;
