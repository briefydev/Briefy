// What an open Claude Code worker takes from the terminal its work was typed in, and what its CLI is started without.
import type { Query } from '@anthropic-ai/claude-agent-sdk';
import type { SpawnOptions } from './adapter.js';
import { cacheLife, CLIENT_APP, HEADLESS_SHELL, INSTRUCTIONS_ONLY, NO_MARKETPLACE, NO_MEMORY, QUIET_CLI } from './claude-home.js';
import { ROOM_TERMINAL } from './pty-worker.js';
import { apartSaid, type CliNames } from './terminal-env.js';

/** Set, each has the CLI start without hooks, which Briefy reads a worker's calls by: every one of them, or those of its settings. */
const HOOKLESS = ['CLAUDE_CODE_SIMPLE', 'CLAUDE_CODE_SAFE_MODE'] as const;
const EFFORT = 'CLAUDE_CODE_EFFORT_LEVEL';
/** What Claude Code 2.1.358 takes a login or an address from: `claude auth status` in an empty home says it is signed in on a
 *  key, a token or the name of a provider (`CLAUDE_CODE_USE_*`, two of which name none). By prefix, so one added later is held
 *  too. Beside them, what turns its hooks off, and the effort that would outrank Briefy's (`typedLevel`). */
export const CLAUDE_NAMES: CliNames = {
  leftOut: { names: ['CLAUDE_CODE_SESSION_ACCESS_TOKEN', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', ...HOOKLESS, EFFORT], prefixes: ['ANTHROPIC_', 'CLAUDE_CODE_USE_', 'CLAUDE_CODE_OAUTH_', 'CLAUDE_CODE_API_', 'CLAUDE_CODE_HOST_', 'CLAUDE_CODE_CUSTOM_'] },
  kept: [],
  sets: [
    'PATH', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CODE_SHELL', 'CLAUDE_CODE_SHELL_PREFIX',
    ...[INSTRUCTIONS_ONLY, QUIET_CLI, NO_MARKETPLACE, HEADLESS_SHELL, NO_MEMORY, CLIENT_APP, ROOM_TERMINAL, cacheLife()].flatMap((set) => Object.keys(set)),
  ],
  scrubs: 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB',
};

/** The level a flag setting names, as the SDK types it, and the levels it takes mid-session (`max` too: 0.3.289). */
type Effort = NonNullable<Parameters<Query['applyFlagSettings']>[0]['effortLevel']>;
const LEVELS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** The levels only another CLI names, each as the nearest this one has. */
const NEAREST: ReadonlyMap<string | null, Effort> = new Map([['minimal', 'low'], ['ultra', 'max']]);
/** A level the flag takes; for a word that is no level, null: the CLI's own. */
export const flagLevel = (effort: string | null): Effort | null => LEVELS.find((l) => l === effort) ?? NEAREST.get(effort) ?? null;
/** The level the terminal of an open worker sets, for its CLI to start at: as its variable it would outrank the one Briefy sets later. */
export const typedLevel = (o: Pick<SpawnOptions, 'terminal'>): Effort | null => flagLevel(o.terminal?.variables()[EFFORT] ?? null);
/** What an open worker's first turn says of the terminal's variables that its CLI, started with `env`, does not have. */
export const claudeApart = (o: Pick<SpawnOptions, 'terminal'>, env: Readonly<Record<string, string | undefined>> = {}): readonly string[] =>
  apartSaid(o.terminal, CLAUDE_NAMES, env, { holds: typedLevel(o) === null ? [] : [EFFORT] });
