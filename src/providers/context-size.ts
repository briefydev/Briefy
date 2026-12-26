// **The size a CLI compacts a conversation at by itself** (`core/setting.ts contextSize`), in the words of each CLI that takes
// one for a session. Nothing is given where none is set, so the user's own settings decide, and no CLI's file is written.
import { contextSize } from '../core/setting.js';
import { isObject } from '../core/schema.js';

/** The CLIs the setting reaches. */
export const CONTEXT_CLIS = 'Claude Code and Codex';

const given = (key: string): Readonly<Record<string, number>> => { const size = contextSize(); return size === undefined ? {} : { [key]: size }; };
/** …as Claude Code's settings say it. */
export const WINDOW = 'autoCompactWindow';
export const windowGiven = (): Readonly<Record<string, number>> => given(WINDOW);
/** …as a Codex thread's config says it. */
export const limitGiven = (): Readonly<Record<string, number>> => given('model_auto_compact_token_limit');
/** What a thread is opened on, with that limit in its config. */
export const limited = (settings: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const config = settings['config'];
  return contextSize() === undefined ? settings : { ...settings, config: { ...(isObject(config) ? config : {}), ...limitGiven() } };
};
