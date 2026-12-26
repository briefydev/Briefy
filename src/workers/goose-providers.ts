// Which provider Goose runs a conversation on, read where Goose keeps it. Goose tells its hooks each call of a provider that
// is a model API. The others hand the conversation to another agent CLI, which runs its own tools, so a session with no
// sandbox is for the providers known to be model APIs, and the user is told or asked about any other.
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { attempt, err, mapOk, ok, type Result } from '../core/result.js';
import { headFields } from './front-matter.js';
import { UNASKED } from './own-start.js';
import { objectIn, readIn } from './room-home.js';
import { rowsOff } from './spawn-off.js';

/** Goose's own providers that are model APIs, and those it is delivered with a definition of, by the names it has for them. */
const APIS: ReadonlySet<string> = new Set([
  'anthropic', 'avian', 'aws_bedrock', 'azure_foundry', 'azure_openai', 'chatgpt_codex', 'databricks', 'databricks_v2', 'gcp_vertex_ai', 'gemini_oauth', 'github_copilot', 'gondola', 'google', 'huggingface', 'kimi_code',
  'litellm', 'local', 'muse_code', 'nano-gpt', 'ollama', 'openai', 'openrouter', 'sagemaker_tgi', 'snowflake', 'tetrate', 'xai', 'xai_oauth',
  'aigateway', 'aihubmix', 'aimlapi', 'alibaba', 'amazeeai', 'atomic_chat', 'celeris', 'cerebras', 'cortecs', 'custom_deepseek', 'custom_tensorix', 'empiriolabs', 'eurouter', 'fireworks-ai', 'friendli', 'futurmix', 'groq',
  'iflytek', 'iflytek_astron', 'inception', 'ionet', 'lemonade', 'llama_swap', 'llmman', 'lmstudio', 'lynkr', 'meta', 'minimax', 'mistral', 'moonshot', 'nearai', 'novita', 'nvidia', 'ollama_cloud', 'omlx', 'onysoft',
  'opencode_go', 'opencode_zen', 'opper', 'orcarouter', 'ovhcloud', 'perplexity', 'pleumrouter', 'routerplex', 'routstr', 'sakana', 'saladcloud', 'saygm', 'scaleway', 'tanzu_ai', 'together', 'trustedrouter', 'venice',
  'vercel_ai_gateway', 'zai', 'zai_coding_plan', 'zhipu',
]);
/** The model APIs that a provider the user defined may speak, as its file names them. */
const ENGINES: ReadonlySet<unknown> = new Set(['openai', 'openai_compatible', 'ollama', 'ollama_compatible', 'anthropic', 'anthropic_compatible']);
/** Providers that run another agent CLI, whatever a file of the same name says. */
const RUNS_A_CLI: ReadonlySet<string> = new Set(['amp-acp', 'claude-acp', 'claude-code', 'codex', 'codex-acp', 'copilot-acp', 'cursor-agent', 'gemini-cli', 'pi-acp']);

/** The user's folder of a kind, as Goose started in `env` finds it. */
const folderIn = (env: NodeJS.ProcessEnv, { root, xdg, home }: { readonly root: string; readonly xdg: string; readonly home: string }): string => {
  const moved = env['GOOSE_PATH_ROOT'] ?? '', named = env[xdg] ?? '';
  return moved === '' ? join(isAbsolute(named) ? named : join(homedir(), home), 'goose') : join(moved, root);
};
export const configFolder = (env: NodeJS.ProcessEnv): string => folderIn(env, { root: 'config', xdg: 'XDG_CONFIG_HOME', home: '.config' });
export const configFile = (env: NodeJS.ProcessEnv): string => join(configFolder(env), 'config.yaml');
const sessionsFile = (env: NodeJS.ProcessEnv): string => join(folderIn(env, { root: 'data', xdg: 'XDG_DATA_HOME', home: join('.local', 'share') }), 'sessions', 'sessions.db');

/** Whether Goose tells its hooks every call on this provider. */
export const isApi = (provider: string, env: NodeJS.ProcessEnv): boolean =>
  !RUNS_A_CLI.has(provider) && (APIS.has(provider) || (/^[\w-]+$/u.test(provider) && ENGINES.has(objectIn(join(configFolder(env), 'custom_providers', `${provider}.json`))['engine'])));

export const isMissing = (cause: Error): boolean => 'code' in cause && cause.code === 'ENOENT';
/** The files Goose reads its settings from, the one that outranks the others first. */
const settingFiles = (env: NodeJS.ProcessEnv): readonly string[] => [configFile(env), ...(env['GOOSE_ADDITIONAL_CONFIG_FILES'] ?? '').split(delimiter).filter((file) => file !== '').reverse(), '/etc/goose/config.yaml'];
/** A setting of Goose's as it reads it in `env`: undefined where nothing sets it, and why where a file cannot be read. */
export const settingIn = (env: NodeJS.ProcessEnv, key: string): Result<unknown, string> => {
  const given = env[key.toUpperCase()] ?? '';
  if (given !== '') return ok(given);
  for (const file of settingFiles(env)) {
    const read = readIn(file), fields = read.ok ? headFields(read.value) : isMissing(read.error) ? {} : null;
    if (fields === null) return err(`Briefy could not read ${file}`);
    if (fields[key] !== undefined) return ok(fields[key]);
  }
  return ok(undefined);
};
/** A setting that names a provider, or null. */
export const providerSet = (env: NodeJS.ProcessEnv, key: string): Result<string | null, string> => mapOk(settingIn(env, key), (value) => (typeof value === 'string' && value !== '' ? value : null));

const PROVIDER = 'GOOSE_PROVIDER';
const NONE_SET = 'your Goose has no provider set up yet, which `goose configure` in your terminal does';
/** The provider a new conversation of the user's runs on. */
const chosen = (env: NodeJS.ProcessEnv): Result<string, string> => {
  const given = env[PROVIDER] ?? '', active = given === '' ? providerSet(env, 'active_provider') : ok(given);
  const set = active.ok && active.value === null ? providerSet(env, PROVIDER) : active;
  return !set.ok ? set : set.value === null ? err(NONE_SET) : ok(set.value);
};

const rowsShape = z.array(z.object({ provider_name: z.string().nullable() }));
/** The providers Goose has with the conversations of this id or name. */
export const keptProviders = async (env: NodeJS.ProcessEnv, session: string): Promise<Result<readonly (string | null)[], unknown>> => {
  const read = await rowsOff({ path: sessionsFile(env), sql: 'SELECT provider_name FROM sessions WHERE id = ? OR name = ?', of: [session, session] });
  return read.ok ? attempt(() => rowsShape.parse(read.value).map((row) => row.provider_name)) : read;
};

/** The provider a session starts on, or why it has the sandbox. */
export const startsOn = async (env: NodeJS.ProcessEnv, { session, resume }: { readonly session: string; readonly resume: boolean }): Promise<Result<string, string>> => {
  const kept = resume ? await keptProviders(env, session) : ok([]);
  if (!kept.ok) return err(`Briefy could not read which provider your Goose keeps for this conversation, ${UNASKED}`);
  const names = kept.value.filter((name) => name !== null), first = names[0];
  const on = first === undefined ? chosen(env) : ok(names.find((name) => !isApi(name, env)) ?? first);
  return !on.ok || isApi(on.value, env) ? on : err(`Goose’s provider ${on.value} is not one Briefy knows to be a model API, ${UNASKED}`);
};

const DECIDE = 'It goes on when you type on, and `/model` changes the provider';
/** What the tab's row says as a prompt of a conversation comes, before Goose calls the provider: once for each provider whose
 *  own calls Briefy does not hear, and once where Goose's record does not say which it is. */
export const providerSaid = (env: NodeJS.ProcessEnv): ((session: string) => Promise<string | null>) => {
  const last = new Map<string, string | null>();
  return async (session) => {
    const kept = await keptProviders(env, session), on = (kept.ok ? kept.value[0] : null) ?? null, before = last.get(session);
    last.set(session, on);
    if (on === before || (on !== null && isApi(on, env))) return null;
    return on === null
      ? `Briefy could not read which provider Goose is on now, so it may not hear all its calls. ${DECIDE}`
      : `Goose is now on its provider ${on}. Briefy does not hear that provider’s own calls, so it cannot ask before one publishes, reads a secret or deletes your files. ${DECIDE}`;
  };
};
