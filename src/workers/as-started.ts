// A tab with no sandbox of a CLI that has no hook for Briefy: it starts as the user starts it in their terminal, on their
// settings and their keys. Its environment is that of every tab with no sandbox (`env.ts spawnEnv`); no option, setting or
// file of the CLI's is Briefy's.
import { NO_RULES } from './claude-settings.js';
import type { DoorSpec } from './room-door.js';

export const AS_STARTED: Required<Pick<DoorSpec, 'own' | 'ownLogin'>> & { readonly asStarted: true } = {
  own: () => Promise.resolve({ trusts: null, hooks: true, rules: NO_RULES, memory: null, hooksClosed: null, said: [] }),
  ownLogin: () => true,
  asStarted: true,
};
/** What the row of such a tab says. */
export const startedSaid = (called: string): string => `${called} runs on your own settings and keys, as in your terminal, and Briefy does not see its calls before they run`;
