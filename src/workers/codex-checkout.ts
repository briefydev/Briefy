// **A Codex worker's checkout is data, never its settings**. Codex loads a trusted project's `.codex/config.toml`, and
// a worker's checkout would be trusted wherever your own config trusts it: your home folder, or the main checkout a
// linked worktree inherits from. A file in the checkout, the repo's or one a worker wrote there, must set none of the
// worker's settings: not its model, its instructions or the MCP servers it starts (checked on CLI 0.166.0). The
// worker's own flags hold its approval policy, sandbox, hooks feature and hook trust.
//
// So the checkout is named untrusted on the command line, as the room names its own (`codex-room.ts`). Untrusted, Codex
// also skips the repo's `AGENTS.md`, which the plan keeps as context: measured, it left the request, and came back once
// it was in the private home, where Codex reads instructions whatever a project's trust. It is carried there before
// every turn, Briefy's rules in it once (`rules-files.ts carriedRules`): a claimed spare's checkout has the task's rules
// written into it after the worker was spawned, so a copy made at spawn would be stale.
import { join } from 'node:path';
import { attempt } from '../core/result.js';
import { untrusted } from '../providers/codex-sealed.js';
import { OUTSIDE_NOTE } from './outside.js';
import { carriedRules } from './rules-files.js';
import { writeMade } from './room-home.js';

/** The repo's instruction files Codex would read at the checkout's root, the override first. */
export const INSTRUCTIONS: readonly string[] = ['AGENTS.override.md', 'AGENTS.md'];
/** Where Codex reads instructions in its home. */
const HOME_INSTRUCTIONS = 'AGENTS.md';

/** The checkout, as given and as the kernel resolves it, named untrusted in one `--config` line. */
export const untrustedLine = (cwd: string): string =>
  `projects={${Object.entries(untrusted(cwd)).map(([dir, t]) => `${JSON.stringify(dir)} = {trust_level = ${JSON.stringify(t.trust_level)}}`).join(', ')}}`;

/** The checkout's instructions carried into the worker's home, with Briefy's `notes` after them: null once written, else why
 *  its turn cannot start. */
export const carryInstructions = (home: string | null, cwd: string, notes: readonly string[] = [OUTSIDE_NOTE]): string | null => {
  if (home === null) return 'Briefy cannot hand this Codex worker its instructions: it has no private home.';
  const wrote = attempt(() => {
    writeMade(join(home, HOME_INSTRUCTIONS), [...carriedRules(cwd, INSTRUCTIONS), ...notes].join('\n\n'));
  });
  return wrote.ok ? null : `Briefy cannot hand this Codex worker its instructions: ${wrote.error.message}`;
};
