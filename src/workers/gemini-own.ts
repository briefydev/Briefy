// A Gemini session with no sandbox starts as the user's own Gemini would in their terminal: their settings and approval mode,
// and the project's settings once they have trusted it. Its home is private, and links to what the user keeps in theirs.
import { mkdir, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { filesOf } from '../providers/claude-calls.js';
import { absent } from '../providers/native-files.js';
import { attempt, tryCatch } from '../core/result.js';
import { within } from '../core/files.js';
import { isObject } from '../core/schema.js';
import type { OwnCall } from '../providers/types.js';
import type { RoomDoor } from './adapter.js';
import { projectOf } from './claude-memory.js';
import { NO_RULES } from './claude-settings.js';
import { real } from './jail-paths.js';
import { inEither, linked, namesIn, unlinked } from './own-links.js';
import { keySaid, UNASKED, type OwnStart, type TrustSaid } from './own-start.js';
import { readIn } from './room-home.js';
import type { SessionReads } from './session-calls.js';
import { fieldOf, searchCalls } from './tool-calls.js';

export type Settings = Readonly<Record<string, unknown>>;
export const sectionOf = (settings: Settings, name: string): Settings => { const section = settings[name]; return isObject(section) ? section : {}; };

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const FOLDER = '.gemini';
const SETTINGS = 'settings.json';
const FOLDERS = 'trustedFolders.json';
export const CONTEXT = 'GEMINI.md';
const VARIABLES = '.env';
/** The user's own home as their Gemini takes it. */
const ownHome = (env: NodeJS.ProcessEnv): string => { const named = env['GEMINI_CLI_HOME'] ?? ''; return named === '' ? homedir() : named; };
/** The folder of the user's own Gemini. */
export const geminiFolder = (env: NodeJS.ProcessEnv): string => join(ownHome(env), FOLDER);

/** Gemini's JSON files may have comments; in a string, the same characters are text. */
const STRING_OR_COMMENT = /"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//gu;
/** Empty where there is no file, and null for one that is there and cannot be read or understood. */
const standing = (file: string): Settings | null => {
  const text = readIn(file);
  if (!text.ok) return absent(text.error) ? {} : null;
  const read = attempt((): unknown => JSON.parse(text.value.replace(STRING_OR_COMMENT, (part) => (part.startsWith('"') ? part : ' '))));
  return read.ok && isObject(read.value) ? read.value : null;
};
export const commentedIn = (file: string): Settings => standing(file) ?? {};
/** The user's own settings. */
export const theirSettings = (env: NodeJS.ProcessEnv): Settings => commentedIn(join(geminiFolder(env), SETTINGS));
const projectSettings = (checkout: string): Settings => commentedIn(join(checkout, FOLDER, SETTINGS));

/** What Gemini's list of folders says of one: the rule with the longest path decides. */
const ruleFor = (rules: Settings, folder: string): unknown => {
  const over = Object.entries(rules).filter(([path, level]) => within(folder, real(level === 'TRUST_PARENT' ? dirname(path) : path)));
  const [nearest] = over.sort(([one], [other]) => other.length - one.length);
  return nearest?.[1];
};
/** What that list makes of a folder. */
export const saidOf = (rules: Settings, folder: string): TrustSaid => {
  const rule = ruleFor(rules, folder);
  return rule === undefined ? 'asks' : rule === 'TRUST_FOLDER' || rule === 'TRUST_PARENT' ? 'trusted' : 'untrusted';
};

const hooksOff = (settings: Settings): boolean => sectionOf(settings, 'hooksConfig')['enabled'] === false;
/** The names Gemini knows a settings file's hooks by. */
const hookNames = (settings: Settings): readonly string[] =>
  Object.values(sectionOf(settings, 'hooks')).flatMap(listOf).flatMap((set) => (isObject(set) ? listOf(set['hooks']) : []))
    .flatMap((hook) => { const name = fieldOf(hook, 'name') ?? fieldOf(hook, 'command'); return name === null ? [] : [name]; });

/** **The user's settings as their session has them**: theirs, with hooks on, for Briefy's is one. Where they turned hooks off,
 *  theirs are left out and each of the project's is named as disabled. */
export const ownSettings = (theirs: Settings, { hooks }: Pick<OwnStart, 'hooks'>, cwd: string): Settings => {
  const config = sectionOf(theirs, 'hooksConfig');
  return {
    ...theirs,
    hooksConfig: { ...config, enabled: true, ...(hooks ? {} : { disabled: [...listOf(config['disabled']), ...hookNames(projectSettings(cwd))] }) },
    ...(hooks ? {} : { hooks: {} }),
  };
};

/** Where an administrator's Gemini settings are, and the defaults beside them. */
const machineSettings = (env: NodeJS.ProcessEnv): string => {
  const named = env['GEMINI_CLI_SYSTEM_SETTINGS_PATH'] ?? '';
  return named === '' ? join(process.platform === 'darwin' ? '/Library/Application Support/GeminiCli' : '/etc/gemini-cli', SETTINGS) : named;
};
const defaultSettings = (env: NodeJS.ProcessEnv): string => env['GEMINI_CLI_SYSTEM_DEFAULTS_PATH'] ?? join(dirname(machineSettings(env)), 'system-defaults.json');
/** What a Gemini in `env` is told about the machine's own settings. */
export const machineVariables = (env: NodeJS.ProcessEnv): Readonly<Record<string, string>> => ({ GEMINI_CLI_SYSTEM_SETTINGS_PATH: machineSettings(env), GEMINI_CLI_SYSTEM_DEFAULTS_PATH: defaultSettings(env) });
/** What the settings Gemini reads beside the user's do to its extensions' hooks, Briefy's too, or null: those of the project in
 *  `dir`, once it is trusted, and the machine's. */
export const silencedBy = (dir: string, env: NodeJS.ProcessEnv): string | null => {
  const project = projectSettings(dir), machine = commentedIn(machineSettings(env));
  if ([project, machine].map((settings) => sectionOf(settings, 'hooksConfig')['enabled']).filter((value) => value !== undefined).at(-1) === false) return 'turn all hooks off';
  return [commentedIn(defaultSettings(env)), project, machine].some((settings) => listOf(sectionOf(settings, 'security')['allowedExtensions']).length > 0) ? 'name the extensions that may load' : null;
};

const UNTRUSTED = 'your own Gemini has no record that you trust this repository, so this session asks you first';
const PROJECT_LEFT = 'so Gemini is told not to trust it here: the project’s Gemini settings are left out, and Briefy still asks';
const KEY_SAID = keySaid('GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL');
const KEY_UNUSED = 'the Gemini settings of this computer choose the sign-in with Google, so Gemini itself does not use the key given to Briefy here. Before you sign in, check that Google’s terms allow it in a tab of another program; Gemini in a terminal of its own is the sure way';
const KEY_AGAIN = 'a key saved inside your own Gemini is not used in this tab, so Gemini asks for it here once';
const NO_HOOKS = 'your Gemini settings turn hooks off, so your hooks and the project’s do not run here';
const NO_VARIABLES = `the variables in your Gemini folder’s ${VARIABLES} are left out, since a sign-in can be among them`;
const withoutExtensions = (names: readonly string[]): readonly string[] =>
  (names.length === 0 ? [] : [`your Gemini extensions are left out: ${names.join(', ')}. Gemini loads only those its own record in your home vouches for, and this tab has a home of its own`]);

/** Gemini looks for its variables from the checkout upwards, so it finds the user's own where the checkout lies in their home. */
const variablesLeft = (checkout: string, names: readonly string[], env: NodeJS.ProcessEnv): boolean => names.includes(VARIABLES) && !within(real(checkout), real(ownHome(env)));

/** Whether the user has Gemini trust every folder. */
const asksNoTrust = (settings: Settings): boolean => sectionOf(sectionOf(settings, 'security'), 'folderTrust')['enabled'] === false;
/** What lies in a folder and is not a file: folders, and links to them. */
const foldersIn = async (dir: string): Promise<readonly string[]> => {
  const found = await tryCatch(() => readdir(dir, { withFileTypes: true }));
  return found.ok ? found.value.filter((each) => !each.isFile()).map(({ name }) => name).sort() : [];
};
const MEMORY = 'this tab does not use what your Gemini has saved in its private notes for this project, and what it saves there stays with the tab';
/** How the sandbox that Gemini runs each command in, once that is set, may keep git from Briefy's hooks folder, as the row
 *  says it (`worker-git.ts pastSandbox`), or null. */
const commandBox = (checkout: string, env: NodeJS.ProcessEnv): string | null => {
  const files = [defaultSettings(env), join(geminiFolder(env), SETTINGS), join(checkout, FOLDER, SETTINGS), machineSettings(env)].map((file) => ({ file, settings: standing(file) }));
  if (files.some(({ settings }) => settings !== null && Boolean(sectionOf(settings, 'security')['toolSandboxing']))) return 'on by the setting security.toolSandboxing';
  const unread = files.find(({ settings }) => settings === null);
  return unread === undefined ? null : `whose settings in ${unread.file} could not be read`;
};
/** What the row of a tab says of the user's extensions. */
export const extensionsLeft = async (env: NodeJS.ProcessEnv): Promise<readonly string[]> => withoutExtensions(await foldersIn(join(geminiFolder(env), 'extensions')));
export const geminiOwnStart = async (checkout: string, env: NodeJS.ProcessEnv): Promise<OwnStart> => {
  const main = projectOf(checkout), own = geminiFolder(env), theirs = theirSettings(env);
  const [names, extensions] = [await namesIn(own), await extensionsLeft(env)];
  const trusted = asksNoTrust(theirs) || (main !== null && saidOf(commentedIn(join(own, FOLDERS)), main) === 'trusted'), hooks = !hooksOff(theirs), silenced = silencedBy(checkout, env);
  const said = [
    ...(silenced === null ? (trusted ? [] : [UNTRUSTED]) : [`this checkout’s Gemini settings ${silenced}, ${PROJECT_LEFT}`]), ...(hooks ? [] : [NO_HOOKS]),
    ...extensions, ...(variablesLeft(checkout, names, env) ? [NO_VARIABLES] : []), MEMORY,
  ];
  return { trusts: trusted ? main : null, hooks, rules: NO_RULES, memory: null, hooksClosed: commandBox(checkout, env), said };
};

/** The kind of login that Gemini's settings choose, or Qwen's. */
export const loginIn = (settings: Settings): unknown => sectionOf(sectionOf(settings, 'security'), 'auth')['selectedType'];
const GOOGLE = 'oauth-personal', OWN_KEY = 'gemini-api-key';
/** Whether the user's own Gemini signs in with Google, by their settings, the machine's or their terminal. */
const withGoogle = (env: NodeJS.ProcessEnv): boolean =>
  env['GOOGLE_GENAI_USE_GCA'] === 'true' || [commentedIn(defaultSettings(env)), theirSettings(env), commentedIn(machineSettings(env))].some((settings) => loginIn(settings) === GOOGLE);
/** Whether a session with no sandbox may run on what the user's own Gemini does: any key, and never a sign-in with Google. */
export const geminiPays = (): boolean => !withGoogle(process.env);
/** What a session starts in, and whether a key given to Briefy pays for it. */
type Paid = { readonly env: NodeJS.ProcessEnv; readonly keyed: boolean };
const machineLogin = (env: NodeJS.ProcessEnv): unknown => loginIn(commentedIn(machineSettings(env)));
/** Why a session has the sandbox for its login, or null. The project's choice outranks the login of a given key, and the
 *  machine's outranks both. The sandbox leaves out the project's settings and not the machine's, so it helps with the first alone. */
export const googleBox = (checkout: string, { env, keyed }: Paid): string | null => {
  const project = loginIn(projectSettings(checkout)) === GOOGLE, boxed = keyed ? project && machineLogin(env) === undefined : project || withGoogle(env);
  return boxed ? 'Gemini is set to sign in with Google here, and without the sandbox it runs on a key alone' : null;
};
/** What the row says of the key a session runs on. */
export const geminiKeySaid = ({ env, keyed }: Paid): readonly string[] =>
  (keyed ? [...(machineLogin(env) === GOOGLE ? [KEY_UNUSED] : []), KEY_SAID] : loginIn(theirSettings(env)) === OWN_KEY && (env['GEMINI_API_KEY'] ?? '') === '' ? [KEY_AGAIN] : []);

/** What Gemini goes by in a session with no sandbox: the answer given for the session (`gemini-room.ts trustOf`), else the
 *  user's in this tab, which Gemini keeps in the tab's home. */
export const geminiTrust: NonNullable<RoomDoor['trust']> = ({ home, cwd, own, env }) => {
  if (silencedBy(cwd, env) !== null) return 'untrusted';
  if (own.trusts !== null || env['GEMINI_CLI_TRUST_WORKSPACE'] === 'true' || asksNoTrust(theirSettings(env))) return 'trusted';
  return saidOf(commentedIn(env['GEMINI_CLI_TRUSTED_FOLDERS_PATH'] ?? join(home, FOLDER, FOLDERS)), real(cwd));
};

const OFF: ReadonlySet<unknown> = new Set([undefined, null, false, '', '0', 'false']);
export const sandboxes = (value: unknown): boolean => (isObject(value) ? value['enabled'] === true : !OFF.has(value));
/** Why Briefy could not ask about the calls of a session on these settings: they run Gemini in a sandbox of its own, where
 *  Briefy's hook is not known to work, or the project's or an administrator's keep it from running. */
export const geminiBoxes: NonNullable<RoomDoor['boxes']> = ({ repo, env }) => {
  const [first, theirs, project, last] = [commentedIn(defaultSettings(env)), theirSettings(env), projectSettings(repo), commentedIn(machineSettings(env))], silenced = silencedBy(repo, env);
  const named = (env['GEMINI_SANDBOX'] ?? '').trim().toLowerCase();
  const sandbox = named === '' ? [first, theirs, project, last].map((settings) => sectionOf(settings, 'tools')['sandbox']).filter((value) => value !== undefined).at(-1) : named;
  if (sandboxes(sandbox)) return Promise.resolve('Gemini is set to use its own sandbox, and Briefy may not be able to ask in there before a publish, a read of a secret or a deletion');
  return Promise.resolve(silenced === null ? null : `the project’s or this machine’s Gemini settings ${silenced}, ${UNASKED}`);
};

/** What Gemini reads beside its settings, by its name in a Gemini folder; none of it signs in. */
const BESIDE: readonly string[] = ['acknowledgments', 'agents', 'commands', 'keybindings.json', 'mcp-server-enablement.json', 'policies', 'skills'];
/** The files Gemini reads as the user's instructions, where it also saves what it is told to remember. */
const contextNames = (settings: Settings): readonly string[] => {
  const named = sectionOf(settings, 'context')['fileName'], each = Array.isArray(named) ? listOf(named) : [named ?? CONTEXT];
  return each.filter((name) => typeof name === 'string').filter((name) => name === basename(name) && name !== SETTINGS);
};
const AGENTS = '.agents';
const SKILLS = 'skills';

/** **A session's home made ready beside its settings**: with no sandbox it links to what the user keeps in theirs, and in the
 *  sandbox to nothing. Answers what is left out or moved. */
export const geminiBeside = async (home: string, own: OwnStart | undefined, env: NodeJS.ProcessEnv): Promise<readonly string[]> => {
  const to = join(home, FOLDER), from = geminiFolder(env);
  await unlinked(to);
  await unlinked(join(home, AGENTS));
  if (own === undefined) return [];
  for (const dir of [to, join(home, AGENTS)]) await mkdir(dir, { recursive: true });
  const wanted = new Set([...BESIDE, ...contextNames(theirSettings(env))]), said = [...own.said];
  for (const name of await inEither(from, to)) if (wanted.has(name)) said.push(...await linked('Gemini', { from, to }, name));
  const shared = { from: join(ownHome(env), AGENTS), to: join(home, AGENTS) };
  for (const name of await inEither(shared.from, shared.to)) if (name === SKILLS) said.push(...await linked('Gemini', shared, name));
  return said;
};

/** A shell call that names its folder in `field`. */
export const shellIn = (input: unknown, field: string): readonly OwnCall[] => {
  const command = fieldOf(input, 'command'), from = fieldOf(input, field);
  return command === null ? [] : [{ kind: 'shell', command, asYou: true, ...(from === null ? {} : { from }) }];
};
/** The tools of Gemini's that name one file, as Briefy weighs them. */
const FILES: ReadonlyMap<string, 'read' | 'edit'> = new Map([['read_file', 'read'], ['write_file', 'edit'], ['replace', 'edit']]);
/** Gemini's calls as Briefy weighs them. Its record does not say in time who allowed a call, so Briefy asks on its own card. */
export const GEMINI_READS: SessionReads = {
  callsIn: (tool, input) => {
    if (tool === 'run_shell_command') return shellIn(input, 'dir_path');
    if (tool === 'read_many_files') {
      const files = listOf(isObject(input) ? input['include'] : []).filter((path) => typeof path === 'string').flatMap(filesOf);
      return files.length === 0 ? [] : [{ kind: 'read', path: '.', files }];
    }
    if (tool === 'grep_search') return searchCalls(input, { path: 'dir_path', files: 'include_pattern' });
    const kind = FILES.get(tool), path = fieldOf(input, 'file_path');
    return kind === undefined || path === null ? [] : [{ kind, path }];
  },
};
