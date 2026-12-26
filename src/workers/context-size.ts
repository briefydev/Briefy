// What the settings dialog reads of the context size (`providers/context-size.ts`): the size set, and what of the user's own
// may win over it in Claude Code. In Codex none does: a thread's config is read over the user's.
import { join } from 'node:path';
import { contextSize, type ContextView } from '../core/setting.js';
import { isObject } from '../core/schema.js';
import { windowsIn } from './claude-settings.js';
import { objectIn, ownFolder, SETTINGS } from './own-config.js';

const NAME = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';

const winsOver = async (env: NodeJS.ProcessEnv, from: string | undefined): Promise<string> => {
  const own = await objectIn(join(ownFolder(from), SETTINGS)) ?? {}, theirs = isObject(own['env']) ? own['env'] : {};
  if (own['autoCompactEnabled'] === false) return 'your Claude Code settings turn automatic compaction off';
  if ((env[NAME] ?? theirs[NAME] ?? '') !== '') return `${NAME} in your environment wins over it`;
  return Object.keys(windowsIn(own['modelSettings'])).length === 0 ? '' : 'your Claude Code settings set a size per model, which can win';
};

/** `from`: the folder that holds the user's setup, the CLI's own where it is not given. */
export const contextNow = async (env: NodeJS.ProcessEnv = process.env, from?: string): Promise<ContextView> => {
  const tokens = contextSize() ?? null;
  return { tokens, wins: tokens === null ? '' : await winsOver(env, from) };
};
