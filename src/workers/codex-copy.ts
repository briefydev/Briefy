// The user's Codex settings as a sandboxed Codex is given them. It runs on the login Briefy gives it, so what signs the
// user in to a model provider of their own stays out of the copy, but for a provider an administrator imposes. All the rest
// is as the user set it, an MCP server's credentials with it: the server runs in the same sandbox and needs them there.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, stringify, TomlError } from 'smol-toml';
import { attempt, tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { SYSTEM } from '../providers/codex-imposed.js';

/** What stays of a provider: enough for Codex to read the config, and nothing a value of which can be a secret. */
const KEPT: ReadonlySet<string> = new Set(['name', 'env_key', 'wire_api', 'requires_openai_auth']);
/** An administrator's files, whose choice of provider Codex puts above the one Briefy starts it on. */
const ADMINISTERED = ['requirements.toml', 'managed_config.toml'];

type Table = Readonly<Record<string, unknown>>;
const tableIn = (text: string): Table => {
  const read = attempt((): unknown => parse(text));
  return read.ok && isObject(read.value) ? read.value : {};
};
const administeredIn = (system: string): Promise<readonly Table[]> => Promise.all(ADMINISTERED.map(async (name) => {
  const text = await tryCatch(() => readFile(join(system, name), 'utf8'));
  return text.ok ? tableIn(text.value) : {};
}));
let administered: readonly Table[] = [];
/** Looks at an administrator's files before a home is made: a worker's is made with no step in between, so it goes by the last look. */
export const seeAdministered = async (system = SYSTEM): Promise<void> => { administered = await administeredIn(system); };
const keptOf = (provider: unknown): unknown => (isObject(provider) ? Object.fromEntries(Object.entries(provider).filter(([field]) => KEPT.has(field))) : provider);

/** Whether the copy, or an administrator's file, holds a provider whole that takes no variable of the user's: nothing it signs
 *  in with was left out. */
export const ownSignIn = async (copy: string, id: string, system = SYSTEM): Promise<boolean> => [tableIn(copy), ...await administeredIn(system)].some(({ model_providers: providers }) => {
  const provider = isObject(providers) ? providers[id] : undefined;
  return isObject(provider) && !('env_key' in provider) && Object.keys(provider).some((field) => !KEPT.has(field));
});

/** Where a config breaks off, by its place alone: the parser's own words quote the lines around it. */
const placeOf = (e: Error): string => (e instanceof TomlError ? ` (line ${String(e.line)}, column ${String(e.column)})` : '');

/** The text of that copy: the user's own where it names no provider. A provider an administrator has this computer's Codex
 *  run on stays whole (`seeAdministered`). Throws where the settings cannot be read, for what they hold is then not known. */
export const sandboxCopy = (text: string): string => {
  const read = attempt(() => parse(text, { integersAsBigInt: true }));
  if (!read.ok) throw new Error(`your Codex config.toml could not be read${placeOf(read.error)}, so no sandboxed Codex starts on it`);
  const providers = read.value['model_providers'];
  if (!isObject(providers)) return text;
  const imposed = new Set(administered.map((file) => file['model_provider']));
  const kept = Object.fromEntries(Object.entries(providers).map(([id, provider]) => [id, imposed.has(id) ? provider : keptOf(provider)]));
  return stringify({ ...read.value, model_providers: kept }, { numbersAsFloat: true });
};
