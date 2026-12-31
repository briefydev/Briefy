// Whether a Claude worker's calls surely reach Anthropic's own API on a Claude model, which every model there shows
// pictures to (its vision guide). Read from structured facts only: the names in the `env` of the settings the worker's
// CLI reads (the person's own, copied into its home, and the machine's managed file), never their values, and the
// model its session says it runs, against the plan's own list. A setting the server or MDM manages is not seen here.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { discovered } from '../providers/catalog.js';
import { bareModel } from '../providers/models.js';
import { isObject } from '../core/schema.js';
import { objectAt, ownFolder, SETTINGS } from './own-config.js';
import { NO_PICTURES, type Pictures } from './pictures.js';

/** The `env` names that send a call or a model alias somewhere else. */
const MOVES: ReadonlySet<string> = new Set(['ANTHROPIC_BASE_URL', 'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL']);
const MOVES_BY_PREFIX: readonly string[] = ['CLAUDE_CODE_USE_', 'ANTHROPIC_DEFAULT_'];
/** The managed settings file the CLI reads on this platform, whatever the sources it is told. */
const MANAGED: Readonly<Partial<Record<NodeJS.Platform, string>>> = { darwin: '/Library/Application Support/ClaudeCode/managed-settings.json', linux: '/etc/claude-code/managed-settings.json' };

const moves = (name: string): boolean => MOVES.has(name) || MOVES_BY_PREFIX.some((prefix) => name.startsWith(prefix));

/** Why a settings file leaves the endpoint in doubt, or null where it names no move: a file there that does not read is doubt. */
const doubtIn = (path: string | undefined, label: string): string | null => {
  if (path === undefined || !existsSync(path)) return null;
  const settings = objectAt(path);
  if (settings === null) return `${label} do not read`;
  const env = settings['env'];
  const named = isObject(env) ? Object.keys(env).filter(moves) : [];
  const [first, ...more] = named;
  return first === undefined ? null : `${label} set ${first}${more.length === 0 ? '' : ` and ${String(more.length)} more`}`;
};

/** Why pictures do not go to this worker's model, or null where its settings name no other endpoint or model. */
const endpointDoubt = (): string | null => doubtIn(join(ownFolder(), SETTINGS), 'your settings') ?? doubtIn(MANAGED[process.platform], 'managed settings');

/** Whether the model a session says it runs is one of the plan's own Claude models or the API's. */
const knownClaude = (model: string): boolean => [...discovered('claude-session'), ...discovered('anthropic-api')].includes(bareModel(model));

/** The pictures a send reads, sent as files only where the endpoint or the model is in doubt: each said with why. */
export const onClaude = (read: (() => Promise<Pictures>) | undefined, model: string | undefined): (() => Promise<Pictures>) => async () => {
  if (read === undefined) return NO_PICTURES;
  const got = await read();
  const doubt = endpointDoubt() ?? (model === undefined || knownClaude(model) ? null : `${model} is not a plan model`);
  return doubt === null || got.pictures.length === 0 ? got : { pictures: [], asFiles: [...got.pictures.map((p) => ({ shown: p.shown, why: doubt })), ...got.asFiles] };
};
