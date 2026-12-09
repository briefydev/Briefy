// **Every command one `git` tool call runs** (2026-12-03): its `args`, then each of its `then` (`tools/git.ts`). Read the
// same way by everything that reads such a call — the rules' judge, the screen's words — so a batch that opens with a read
// is never taken for a read (the review of #591: `status` then `commit` passed a rule against commits as a look).
import { isObject } from './schema.js';

const wordsOf = (raw: unknown): readonly string[] => (Array.isArray(raw) ? raw.map(String) : []);
/** The call's commands in order; none where it names no `args`. */
export const gitCallCommands = (input: unknown): readonly (readonly string[])[] => {
  const i = isObject(input) ? input : {};
  if (!Array.isArray(i['args'])) return [];
  const then = Array.isArray(i['then']) ? i['then'].map(wordsOf) : [];
  return [wordsOf(i['args']), ...then];
};
