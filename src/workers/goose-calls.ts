// The calls of a Goose session with no sandbox, as Briefy weighs them, and the work it hands to something that makes its own:
// a subagent on another agent CLI, a script that calls tools itself, a scheduled run.
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { isObject } from '../core/schema.js';
import { headFields, headOf } from './front-matter.js';
import { configFolder, isApi, keptProviders, providerSet } from './goose-providers.js';
import { namesIn } from './own-links.js';
import { textIn } from './room-home.js';
import type { HandOver, SessionAt, SessionCall, SessionReads } from './session-calls.js';
import { fieldOf } from './tool-calls.js';

/** Goose's own extensions, whose tools it may name with the extension before them. */
const OWN: ReadonlySet<string> = new Set(['developer', 'analyze', 'summon', 'code_execution', 'scheduler']);
const nameOf = (tool: string): string => { const [owner = '', name] = tool.split('__'); return name !== undefined && OWN.has(owner) ? name : tool; };
/** The tools that take one file or folder: what each does with it, and the field that names it. */
const FILES: ReadonlyMap<string, readonly ['read' | 'edit', string]> = new Map([['write', ['edit', 'path']], ['edit', ['edit', 'path']], ['read_image', ['read', 'source']], ['analyze', ['read', 'path']]]);
const callsIn: SessionReads['callsIn'] = (tool, input) => {
  const name = nameOf(tool), command = fieldOf(input, 'command');
  if (name === 'shell') return command === null ? [] : [{ kind: 'shell', command, asYou: true }];
  const [kind, field] = FILES.get(name) ?? [], path = field === undefined ? null : fieldOf(input, field);
  return kind === undefined || path === null || /^https?:\/\//u.test(path) ? [] : [{ kind, path }];
};

const digest = (of: unknown): string => createHash('sha256').update(JSON.stringify(of)).digest('hex');
const CANNOT = 'so it could not ask you before a publish, a read of a secret or a deletion of your files';

const RECIPES = ['yaml', 'json'] as const;
/** The folders Goose looks for a recipe in, and for an agent, for a session in one of `folders`. */
const recipeFolders = (folders: readonly string[], env: NodeJS.ProcessEnv): readonly string[] => [
  ...folders.flatMap((at) => [at, join(at, '.goose', 'recipes'), join(at, '.agents', 'recipes')]), ...(env['GOOSE_RECIPE_PATH'] ?? '').split(delimiter).filter((folder) => folder !== ''),
  join(homedir(), '.goose', 'recipes'), join(configFolder(env), 'recipes'), join(homedir(), '.agents', 'recipes'),
];
const agentFolders = (folders: readonly string[], env: NodeJS.ProcessEnv): readonly string[] =>
  [...[...folders, homedir()].flatMap((at) => ['.goose', '.claude', '.agents'].map((own) => join(at, own, 'agents'))), join(configFolder(env), 'agents')];

/** What a recipe says of its provider. `told`: whether that is all it can say: a recipe is filled in before Goose reads it. */
const recipeSays = (text: string): { readonly provider: string | null; readonly told: boolean } => {
  const fields = headFields(text), settings = fields?.['settings'], provider = isObject(settings) ? settings['goose_provider'] : undefined;
  const told = fields !== null && !text.includes('{%') && (provider === undefined || provider === null || typeof provider === 'string');
  return typeof provider === 'string' && !provider.includes('{{') ? { provider, told } : { provider: null, told: told && typeof provider !== 'string' };
};
const isAgent = (text: string, name: string): boolean => headFields(headOf(text))?.['name'] === name;
type Source = { /** What defines it. */ readonly texts: readonly string[]; readonly providers: readonly string[]; readonly told: boolean };
/** The recipe or agent that a call names, by every file that may define it. */
const sourceOf = async (name: string, { cwd, env }: SessionAt, from: string): Promise<Source> => {
  const folders = [...new Set([cwd, from])].filter((at) => at !== '');
  const recipes = recipeFolders(folders, env).flatMap((folder) => RECIPES.flatMap((end) => textIn(join(folder, `${name}.${end}`)) ?? [])), says = recipes.map(recipeSays);
  const agents = (await Promise.all(agentFolders(folders, env).map(async (folder) => (await namesIn(folder)).filter((file) => file.endsWith('.md')).flatMap((file) => textIn(join(folder, file)) ?? [])))).flat().filter((text) => isAgent(text, name));
  return { texts: [...recipes, ...agents], providers: says.flatMap(({ provider }) => provider ?? []), told: recipes.length + agents.length > 0 && says.every(({ told }) => told) };
};

type Runs = { /** Each provider that may run it: none for the session's own. */ readonly on: readonly string[]; readonly told: boolean; readonly texts: readonly string[] };
/** What a call without a recipe's word on it runs on: the variable, then the call, then the user's config. */
const elsewhere = (input: unknown, env: NodeJS.ProcessEnv): Pick<Runs, 'on' | 'told'> => {
  const variable = env['GOOSE_SUBAGENT_PROVIDER'] ?? '', first = variable === '' ? fieldOf(input, 'provider') : variable;
  const set = providerSet(env, 'GOOSE_SUBAGENT_PROVIDER');
  return first !== null ? { on: [first], told: true } : { on: set.ok && set.value !== null ? [set.value] : [], told: set.ok };
};
const runsOn = async (input: unknown, at: SessionAt, from: string): Promise<Runs> => {
  const resumed = fieldOf(input, 'resume');
  if (resumed !== null) {
    const kept = await keptProviders(at.env, resumed), on = kept.ok ? kept.value.filter((name) => name !== null) : [];
    return { on, told: on.length > 0, texts: [] };
  }
  const name = fieldOf(input, 'source'), source: Source = name === null ? { texts: [], providers: [], told: true } : await sourceOf(name, at, from);
  // Of files with one name Goose takes one, and any may be it.
  const named = source.providers.length > 0 && source.providers.length === source.texts.length, rest = named ? { on: [], told: true } : elsewhere(input, at.env);
  return { on: [...source.providers, ...rest.on], told: source.told && rest.told, texts: source.texts };
};
const delegated = async ({ input, cwd }: SessionCall, at: SessionAt): Promise<HandOver | null> => {
  const { on, told, texts } = await runsOn(input, at, cwd), other = on.find((provider) => !isApi(provider, at.env));
  if (other === undefined && told) return null;
  return other === undefined
    ? { agent: fieldOf(input, 'source') ?? 'subagent', by: digest([input, texts]), once: true, why: `Briefy cannot tell which provider Goose would run this subagent on, and may not hear its calls, ${CANNOT}`, instead: 'Name a recipe or an agent that has a file, with a provider that is a model API or none.' }
    : { agent: `subagent on ${other}`, by: digest([other, texts]), why: `Goose would run this subagent on its provider ${other}, whose own calls Briefy does not hear, ${CANNOT}`, instead: 'Give the subagent a provider that is a model API, or open that CLI in a tab of its own.' };
};

/** The tools of Goose's Code Mode that run a script, which is asked about as a whole before it runs. */
const SCRIPTS: ReadonlySet<string> = new Set(['execute_javascript', 'execute_typescript', 'execute_bash']);
/** The steps of its scheduler that start a run. */
const STARTS: ReadonlySet<string | null> = new Set(['create', 'run_now']);
const handsTo: NonNullable<SessionReads['handsTo']> = (call, at) => {
  const name = nameOf(call.tool), by = digest([name, call.input]);
  if (name === 'delegate') return delegated(call, at);
  if (SCRIPTS.has(name)) return Promise.resolve({ agent: name, by, once: true, why: 'Goose would run a script that calls its tools itself, so Briefy asks about the script as a whole', instead: 'Call each tool on its own.' });
  if (name === 'manage_schedule' && STARTS.has(fieldOf(call.input, 'action'))) return Promise.resolve({ agent: name, by, once: true, why: 'Goose would start a scheduled run outside this conversation, so Briefy asks about the run as a whole', instead: 'Run the recipe in this conversation.' });
  return Promise.resolve(null);
};
/** Goose's hooks may refuse a call and not ask, so Briefy asks on its own card. Goose
 *  itself may ask about none, so one that is judged late is refused. */
export const GOOSE_READS: SessionReads = { callsIn, handsTo, refusesLate: true };
