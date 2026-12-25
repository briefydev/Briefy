// A Codex session with no sandbox starts as the user's own Codex would in their terminal: their config, their approval policy
// and Codex's own sandbox as they set it, and the project's config once they have trusted it. Its home is private
// (`codex-beside.ts`).
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { shownAddress } from '../core/git-address.js';
import { attempt, tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { quoted } from '../core/shell.js';
import { codexHome } from '../providers/login-homes.js';
import type { OwnCall } from '../providers/types.js';
import type { SpawnOptions } from './adapter.js';
import { projectOf } from './claude-memory.js';
import { NO_RULES } from './claude-settings.js';
import type { HookTrust, TheirHooks } from './codex-hooks.js';
import { hooksOff } from './codex-hooks-list.js';
import { codexSandbox } from './codex-switches.js';
import { real } from './jail-paths.js';
import { wholeWritten, writtenText } from './jail-written.js';
import type { OwnStart } from './own-start.js';
import { objectIn, roomWord, textIn, writeMade } from './room-home.js';
import type { SessionReads } from './session-calls.js';
import { fieldOf, PATCH_TOOL, patchChanges } from './tool-calls.js';

export type Table = Readonly<Record<string, unknown>>;
export const tableOf = (value: unknown): Table => (isObject(value) ? value : {});
const parsed = (text: string): Table => {
  const read = attempt((): unknown => parseToml(text));
  return read.ok ? tableOf(read.value) : {};
};
export const CONFIG = 'config.toml';
/** Where Codex reads a project's config, in the task's own checkout. */
const projectConfig = (checkout: string): string => join(checkout, '.codex', CONFIG);
export const configNow = (file: string): Table => parsed(textIn(file) ?? '');
export const configAt = async (file: string): Promise<Table> => {
  const text = await tryCatch(() => readFile(file, 'utf8'));
  return text.ok ? parsed(text.value) : {};
};
/** The project's, which a worker can write. */
const projectAt = async (checkout: string): Promise<Table> => {
  const text = await tryCatch(() => wholeWritten(projectConfig(checkout)));
  return text.ok ? parsed(text.value.toString('utf8')) : {};
};

const trusts = (config: Table, project: string): boolean =>
  Object.entries(tableOf(config['projects'])).some(([path, set]) => tableOf(set)['trust_level'] === 'trusted' && real(path) === project);
const hooksOn = (config: Table): boolean => tableOf(config['features'])['hooks'] !== false;

export const VARIABLES = '.env';
const UNTRUSTED = 'your own Codex has no record that you trust this repository, so this session asks you first';
const NO_HOOKS = 'your Codex settings turn hooks off, so your hooks and the project’s do not run here';
const NO_VARIABLES = `the variables in your Codex folder’s ${VARIABLES} are left out, since a sign-in can be among them`;

export const codexOwnStart = async (checkout: string): Promise<OwnStart> => {
  const main = projectOf(checkout), home = codexHome();
  const [theirs, project, beside, closed] = await Promise.all([
    configAt(join(home, CONFIG)), projectAt(checkout), tryCatch(() => readdir(home)),
    // The project's counts before the user trusts it, which they may do in the session.
    codexSandbox([dirname(projectConfig(checkout))]),
  ]);
  const trusted = main !== null && trusts(theirs, main), hooks = hooksOn(theirs) && (!trusted || hooksOn(project));
  const said = [...(trusted ? [] : [UNTRUSTED]), ...(hooks ? [] : [NO_HOOKS]), ...(beside.ok && beside.value.includes(VARIABLES) ? [NO_VARIABLES] : [])];
  return { trusts: trusted ? main : null, hooks, rules: NO_RULES, memory: null, hooksClosed: closed ?? null, said };
};

/** The user's own instructions, by the first of these names that has any, then Briefy's word. Codex reads the repository's itself. */
export const writeOwnInstructions = (home: string): void => {
  const own = ['AGENTS.override.md', 'AGENTS.md'].map((name) => textIn(join(codexHome(), name))).find((text) => text !== null);
  writeMade(join(home, 'AGENTS.md'), [...(own === undefined ? [] : [own]), roomWord(home)].join('\n\n'));
};

/** The user's hooks as this session's home has them, with what they said of each. Codex keeps that by the file a hook is in,
 *  so theirs is named by this home's file. With hooks off, none of theirs and the project's runs. */
export const theirHooks = (home: string, { hooks }: Pick<OwnStart, 'hooks'>): TheirHooks => {
  if (!hooks) return { file: {}, trust: hooksOff(home) };
  const own = codexHome(), at = real(home), state = Object.entries(tableOf(tableOf(configNow(join(home, CONFIG))['hooks'])['state']));
  const inHome = (key: string): string => {
    const from = [own, real(own)].find((dir) => key.startsWith(`${dir}${sep}`));
    return from === undefined ? key : `${at}${key.slice(from.length)}`;
  };
  const trust: HookTrust = Object.fromEntries(state.map(([key, set]) => {
    const hash = fieldOf(set, 'trusted_hash'), enabled = tableOf(set)['enabled'];
    return [inHome(key), { ...(hash === null ? {} : { trusted_hash: hash }), ...(typeof enabled === 'boolean' ? { enabled } : {}) }];
  }));
  return { file: objectIn(join(own, 'hooks.json')), trust };
};

/** Where a session starts, and whether the user trusts its project: Codex reads the config of no other. */
type At = { readonly home: string; readonly cwd: string; readonly own: Pick<OwnStart, 'trusts'> };
const configsOf = ({ home, cwd, own }: At): readonly Table[] => [configNow(join(home, CONFIG)), own.trusts === null ? {} : parsed(writtenText(projectConfig(cwd)) ?? '')];
/** One table of the config as Codex reads it, the project's keys over the user's. */
const tableIn = (at: At, key: string): Table => {
  const [theirs = {}, project = {}] = configsOf(at);
  return { ...tableOf(theirs[key]), ...tableOf(project[key]) };
};

const POLICY = 'shell_environment_policy';
const PAIR = /^GIT_CONFIG_(KEY|VALUE)_(\d+)$/u;
const COUNT = 'GIT_CONFIG_COUNT';
/** Whether the address in a setting's name, as in `url.<address>.insteadOf`, may hold a sign-in. */
const mayHoldKey = (key: string): boolean => { const address = key.slice(key.indexOf('.') + 1, Math.max(key.lastIndexOf('.'), 0)); return shownAddress(address) !== address; };
const listOf = (value: unknown): readonly string[] => (Array.isArray(value) ? value.filter((each) => typeof each === 'string') : []);

/** **The question git asks at a push, kept in the environment of the session's commands**, which a config may give fewer
 *  variables than Codex itself has. `pushes`: git's settings for it, numbered after those of the user's terminal. They are
 *  numbered alone where a config chooses which variables pass, since the terminal's settings may not be among them, and
 *  where the name of one of those holds a sign-in, since other programs can read a command line. */
export const pushFlags = ({ pushes = {} }: Pick<SpawnOptions, 'pushes'>, env: Readonly<Record<string, string>>, at: At): readonly string[] => {
  const pairs = Object.entries(pushes).flatMap(([name, value]) => { const at = PAIR.exec(name); return at === null ? [] : [{ kind: at[1] ?? '', n: Number(at[2]), value }]; });
  if (pairs.length === 0) return [];
  const policy = tableIn(at, POLICY);
  const only = listOf(policy['include_only']), first = Math.min(...pairs.map(({ n }) => n));
  const chooses = only.length > 0 || listOf(policy['exclude']).length > 0 || !['all', undefined].some((all) => policy['inherit'] === all);
  const keys = Object.entries(env).filter(([name]) => { const at = PAIR.exec(name); return at?.[1] === 'KEY' && Number(at[2]) < first; });
  const alone = chooses || keys.some(([, key]) => mayHoldKey(key)), from = alone ? first : 0, theirs = alone ? [] : keys;
  const set = { ...Object.fromEntries(theirs), ...Object.fromEntries(pairs.map(({ kind, n, value }) => [`GIT_CONFIG_${kind}_${String(n - from)}`, value])), [COUNT]: String(Number(pushes[COUNT]) - from) };
  return [
    ...Object.entries(set).flatMap(([name, value]) => ['-c', `${POLICY}.set.${name}=${JSON.stringify(value)}`]),
    ...(only.length === 0 ? [] : ['-c', `${POLICY}.include_only=${JSON.stringify([...only, 'GIT_CONFIG_*'])}`]),
  ];
};

/** Where the user has Codex's own sandbox let commands reach the network, a push is asked about from inside it, and the
 *  question is written in a folder it must be able to write. Elsewhere a push is run past that sandbox, by Codex's prompt. */
export const asksFlags = ({ asksIn }: Pick<SpawnOptions, 'asksIn'>, at: At): readonly string[] => (asksIn === undefined || !networked(at) ? [] : ['--add-dir', real(asksIn)]);
const networked = (at: At): boolean => {
  const [theirs = {}, project = {}] = configsOf(at);
  return reachesNetwork({ ...theirs, ...project, permissions: tableIn(at, 'permissions'), sandbox_workspace_write: tableIn(at, 'sandbox_workspace_write') });
};
/** Whether Codex's own sandbox lets commands reach the network, by a config as Codex joins it. */
export const reachesNetwork = (set: Table): boolean => {
  const named = set['default_permissions'];
  if (typeof named === 'string') return givesNetwork(tableOf(set['permissions']), named);
  return set['sandbox_mode'] === 'workspace-write' && tableOf(set['sandbox_workspace_write'])['network_access'] === true;
};
/** Whether a named permission profile lets commands reach the network, by its own word or that of the one it extends. */
const givesNetwork = (profiles: Table, name: string, seen: readonly string[] = []): boolean => {
  const { network, extends: from } = tableOf(profiles[name]), enabled = tableOf(network)['enabled'];
  if (typeof enabled === 'boolean') return enabled;
  return typeof from === 'string' && !seen.includes(from) && givesNetwork(profiles, from, [...seen, name]);
};

const SHELL = 'Bash';
/** A patch as the edits it makes, and a removal of the files it takes away. */
export const patchCalls = (patch: string): readonly OwnCall[] => {
  const { written, removed } = patchChanges(patch);
  return [...written.map((path) => ({ kind: 'edit', path }) as const), ...(removed.length === 0 ? [] : [{ kind: 'shell', command: `rm -- ${removed.map(quoted).join(' ')}`, asYou: true } as const])];
};
/** Codex's calls as Briefy weighs them: a command, and a patch. Its log does not say in time that a call was allowed, so Briefy asks on its own card. */
export const CODEX_READS: SessionReads = {
  callsIn: (tool, input) => {
    const text = fieldOf(input, 'command');
    if (text === null) return [];
    if (tool === SHELL) return [{ kind: 'shell', command: text, asYou: true }];
    return tool === PATCH_TOOL ? patchCalls(text) : [];
  },
};
