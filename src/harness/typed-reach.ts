// **What a person's own line reaches past the project**: a line that publishes, which asks, and their tool caches, which
// are scratch (the owner, 2026-11-30: in the 17-job matrix a pip download and a venv's install were each a card).
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { paths } from '../core/paths.js';
import { existing, real } from '../workers/jail-paths.js';
import { headOf } from './shell-line.js';

/** **A line that publishes asks, on every dial** (the review of #572): a package pushed to a registry, a crate yanked, a
 *  release made: what is sent there cannot be taken back. */
const PUBLISH: ReadonlyMap<string, RegExp> = new Map(Object.entries({
  npm: /^publish$/u, pnpm: /^publish$/u, yarn: /^(?:publish|npm)$/u, bun: /^publish$/u,
  cargo: /^(?:publish|yank)$/u, gem: /^(?:push|yank)$/u, twine: /^upload$/u, poetry: /^publish$/u, uv: /^publish$/u,
}));
const PYTHON = /^python(?:\d+(?:\.\d+)?)?$/u;
/** `words`: one program as a line runs it, with what it is handed (`shell-pieces.ts runsIn`). The verb may stand
 *  after any flag and its value: `npm --tag beta publish`, `cargo +nightly publish`. */
export const sends = (words: readonly string[]): string | undefined => {
  const head = headOf(words), rest = words.slice(1);
  if (PYTHON.test(head) && rest[0] === '-m' && rest[1] === 'twine') return 'twine';
  return rest.some((w) => PUBLISH.get(head)?.test(w) === true) ? head : undefined;
};

/** **The person's scratch past the project** (the owner, 2026-11-30: 14 of 19 cards in the 17-job matrix were a temp
 *  build folder, a pip download or a venv): the package managers' own download caches, beside the system temp folders
 *  every jail writes (`jail.ts scratchDirs`). Written by a line the dial lets write the project, with no snapshot: what is
 *  there is a cache, rebuilt by the tool that keeps it. Only these (the review of #572): never a cache folder whole, a
 *  tool's installs (pipx, uv's tools and Pythons), a virtualenv home — a venv belongs in the project or in temp — a build
 *  cache, a browser's or the system's. Never a cache that holds Briefy's own home. Only those that are there: bubblewrap
 *  opens the folder above a missing one. */
const CACHES: readonly string[] = ['Library/Caches/pip', 'Library/Caches/pypoetry/Cache', 'Library/Caches/Yarn', 'Library/Caches/pnpm', '.cache/pip', '.cache/uv', '.npm/_cacache', '.bun/install/cache', '.cargo/registry/cache', '.cargo/registry/index', 'go/pkg/mod/cache/download'];
export const toolCaches = (home: string = homedir()): readonly string[] => {
  const briefy = real(paths.home);
  return existing(CACHES.map((c) => join(home, c))).filter((c) => !`${briefy}${sep}`.startsWith(`${real(c)}${sep}`));
};
