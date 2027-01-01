// **What a person's own line reaches past the project**: a line that publishes asks.
import { headOf } from '../core/shell-line.js';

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
