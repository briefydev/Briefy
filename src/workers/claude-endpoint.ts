// Whether a Claude worker's calls surely reach Anthropic's own API, where every model shows pictures (its vision guide).
// Read off the settings the worker's CLI reads (the person's own, copied into its home, and the machine's managed file):
// the names in their `env` that send a call or a model alias elsewhere, never their values. A model's name adds nothing
// to that: on Anthropic's API any model a call can name takes pictures, and Briefy's own lists of them are empty until
// discovery has run. A setting the server or MDM manages is not seen here. Every read is off the daemon's loop.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isObject } from '../core/schema.js';
import { tryCatch } from '../core/result.js';
import { objectIn, ownFolder, SETTINGS } from './own-config.js';
import { NO_PICTURES, type Pictures } from './pictures.js';

/** The `env` names that send a call or a model alias somewhere else. */
const MOVES: ReadonlySet<string> = new Set(['ANTHROPIC_BASE_URL', 'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL']);
const MOVES_BY_PREFIX: readonly string[] = ['CLAUDE_CODE_USE_', 'ANTHROPIC_DEFAULT_'];
/** The managed settings file the CLI reads on this platform, whatever the sources it is told. */
const MANAGED: Readonly<Partial<Record<NodeJS.Platform, string>>> = { darwin: '/Library/Application Support/ClaudeCode/managed-settings.json', linux: '/etc/claude-code/managed-settings.json' };

const moves = (name: string): boolean => MOVES.has(name) || MOVES_BY_PREFIX.some((prefix) => name.startsWith(prefix));

/** Why a settings file leaves the endpoint in doubt, or null where it is absent or names no move: one there that does not read is doubt. */
const doubtIn = async (path: string | undefined, label: string): Promise<string | null> => {
  if (path === undefined || !(await tryCatch(() => stat(path))).ok) return null;
  const settings = await objectIn(path);
  if (settings === null) return `${label} do not read`;
  const env = settings['env'];
  const [first, ...more] = isObject(env) ? Object.keys(env).filter(moves) : [];
  return first === undefined ? null : `${label} set ${first}${more.length === 0 ? '' : ` and ${String(more.length)} more`}`;
};

/** The pictures a send reads, sent as files only where the settings send calls elsewhere: each said with why. */
export const onClaude = (read: (() => Promise<Pictures>) | undefined): (() => Promise<Pictures>) => async () => {
  if (read === undefined) return NO_PICTURES;
  const got = await read();
  if (got.pictures.length === 0) return got;
  const doubt = (await doubtIn(join(ownFolder(), SETTINGS), 'your settings')) ?? (await doubtIn(MANAGED[process.platform], 'managed settings'));
  return doubt === null ? got : { pictures: [], asFiles: [...got.pictures.map((p) => ({ shown: p.shown, why: doubt })), ...got.asFiles] };
};
