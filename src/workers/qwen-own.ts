// A Qwen session with no sandbox runs on the user's own Qwen folder, as Qwen does in their terminal: Briefy copies nothing from
// it and writes nothing to it. What Briefy needs is in Qwen's system settings, in a file of the session's own.
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isObject } from '../core/schema.js';
import type { RoomDoor } from './adapter.js';
import { NO_RULES } from './claude-settings.js';
import { real } from './jail-paths.js';
import { textIn } from './room-home.js';
import { commentedIn, loginIn, saidOf, sandboxes, sectionOf, shellIn, type Settings } from './gemini-own.js';
import { isThere } from './own-links.js';
import { keySaid, UNASKED, type OwnStart } from './own-start.js';
import { handOver } from './qwen-agents.js';
import type { HandOver, SessionAt, SessionCall, SessionReads } from './session-calls.js';
import { fieldOf, searchCalls } from './tool-calls.js';

const FOLDER = '.qwen';
const SETTINGS = 'settings.json';
const folderIn = (env: NodeJS.ProcessEnv): string => { const named = env['QWEN_HOME'] ?? ''; return named === '' ? join(homedir(), FOLDER) : named; };
/** The user's own settings, as Qwen started in `env` reads them. */
export const theirSettings = (env: NodeJS.ProcessEnv): Settings => commentedIn(join(folderIn(env), SETTINGS));
/** Whether a home `.env`, which Qwen reads as it starts, may name another folder of the user's. That it names one is all that is read. */
const NAMES_FOLDER = /^(?:export\s+)?QWEN_HOME\s*[=:]/u;
const folderElsewhere = (env: NodeJS.ProcessEnv): boolean =>
  env['QWEN_HOME'] === undefined && [folderIn(env), dirname(folderIn(env))].some((folder) => (textIn(join(folder, '.env')) ?? '').split('\n').some((line) => NAMES_FOLDER.test(line.trim())));

/** Qwen's modes that run no hooks, by the variables that turn each on. */
export const HOOKLESS = ['QWEN_CODE_SAFE_MODE', 'QWEN_CODE_SIMPLE'] as const;
const ON: ReadonlySet<unknown> = new Set(['1', 'true', 'yes', 'on']);
/** Whether one is on, by a variable, or by the `env` of a settings file where the variable is unset. */
const hookless = (all: readonly Settings[], env: NodeJS.ProcessEnv): boolean => HOOKLESS.some((name) => {
  const given = env[name] ?? '', values = given === '' ? all.map((settings) => sectionOf(settings, 'env')[name]) : [given];
  return values.some((value) => typeof value === 'string' && ON.has(value.toLowerCase().trim()));
});

const hooksOff = (settings: Settings): boolean => settings['disableAllHooks'] === true;

/** The files of an administrator's: their settings, and the defaults Qwen looks for beside them. */
const machineFiles = (env: NodeJS.ProcessEnv): readonly string[] => {
  const named = env['QWEN_CODE_SYSTEM_SETTINGS_PATH'] ?? '', first = env['QWEN_CODE_SYSTEM_DEFAULTS_PATH'] ?? '';
  const settings = named === '' ? join(process.platform === 'darwin' ? '/Library/Application Support/QwenCode' : '/etc/qwen-code', SETTINGS) : named;
  return [settings, first === '' ? join(dirname(settings), 'system-defaults.json') : first];
};
/** Qwen's two sandboxes: the one it starts itself in, and the one it runs commands in, which leaves out all hooks. */
const ownSandbox = (all: readonly Settings[], env: NodeJS.ProcessEnv): boolean => {
  const named = (env['QWEN_SANDBOX'] ?? '').trim().toLowerCase(), tools = all.map((settings) => sectionOf(settings, 'tools'));
  return sandboxes(named === '' ? tools.map((each) => each['sandbox']).filter((value) => value !== undefined).at(-1) : named)
    || tools.some(({ executionSandbox }) => executionSandbox !== undefined);
};
/** Why a session on the user's settings and those of `checkout` has the sandbox, or null. Briefy's settings outrank both, and
 *  would turn on the hooks that one of them turned off. */
export const settingsBox = (checkout: string, env: NodeJS.ProcessEnv): string | null => {
  const theirs = theirSettings(env), project = commentedIn(join(checkout, FOLDER, SETTINGS));
  if (hookless([theirs, project], env)) return `Qwen is set to start in a mode that runs no hooks, ${UNASKED}`;
  if (ownSandbox([theirs, project], env)) return 'Qwen is set to use its own sandbox, and Briefy may not be able to ask in there before a publish, a read of a secret or a deletion';
  return hooksOff(theirs) ? `your Qwen settings turn all hooks off, ${UNASKED}` : hooksOff(project) ? `the project’s Qwen settings turn all hooks off, ${UNASKED}` : null;
};
/** Why Briefy could not ask about the calls of a session of Qwen's, or could only by overriding settings. */
export const qwenBoxes: NonNullable<RoomDoor['boxes']> = async ({ repo, env }) => {
  for (const file of machineFiles(env)) if (await isThere(file)) return 'this machine has Qwen settings of an administrator’s, and Briefy’s own would take their place';
  if (folderElsewhere(env)) return 'a .env file in your home names your Qwen folder, and Briefy takes that folder from your terminal alone';
  return settingsBox(repo, env);
};

/** The login with a Qwen account, in Qwen's settings. */
const ACCOUNT = 'qwen-subscription';
/** Whether a session with no sandbox may run on what the user's own Qwen does: any key or coding plan, and never a Qwen account. */
export const qwenPays = (): boolean => loginIn(theirSettings(process.env)) !== ACCOUNT;
/** Why a session with no key given to Briefy has the sandbox for its login, or null. */
export const accountBox = (checkout: string, env: NodeJS.ProcessEnv): string | null =>
  ([theirSettings(env), commentedIn(join(checkout, FOLDER, SETTINGS))].some((settings) => loginIn(settings) === ACCOUNT) ? 'Qwen is set to use a Qwen account here, and without the sandbox it runs on a key alone' : null);

const LOGIN = 'Qwen runs here on the key given to Briefy, at the Model Studio address in your Qwen settings, or at its mainland China address where they name none';
const MEMORY = 'this tab does not use what your Qwen has saved in its memory, and what it saves here stays with the tab';
/** What the row says of a key given to Briefy, which the session runs on. */
export const QWEN_KEY_SAID: readonly string[] = [LOGIN, keySaid('OPENAI_API_KEY', 'OPENAI_BASE_URL', 'that Model Studio address')];
/** Qwen reads its own list of trusted folders, and asks where that says it should. */
export const qwenOwnStart = (): Promise<OwnStart> => Promise.resolve({ trusts: null, hooks: true, rules: NO_RULES, memory: null, hooksClosed: null, said: [MEMORY] });

/** What Qwen goes by for the folder, from the user's own list. It asks only where a setting says that folders are asked about. */
export const qwenTrust: NonNullable<RoomDoor['trust']> = ({ cwd, env }) => {
  const asks = [theirSettings(env), commentedIn(join(cwd, FOLDER, SETTINGS))].some((settings) => sectionOf(sectionOf(settings, 'security'), 'folderTrust')['enabled'] === true);
  const named = env['QWEN_CODE_TRUSTED_FOLDERS_PATH'] ?? '';
  return asks ? saidOf(commentedIn(named === '' ? join(folderIn(env), 'trustedFolders.json') : named), real(cwd)) : 'trusted';
};

/** The tools of Qwen's that name one file, with the field that does. A tool called through another of Qwen's reaches the hook
 *  as itself. */
const FILES: ReadonlyMap<string, { readonly kind: 'read' | 'edit'; readonly field: string }> = new Map([
  ['read_file', { kind: 'read', field: 'file_path' }], ['write_file', { kind: 'edit', field: 'file_path' }], ['edit', { kind: 'edit', field: 'file_path' }], ['notebook_edit', { kind: 'edit', field: 'notebook_path' }],
]);
/** The steps of Qwen's pull request helper that push to the pull request, and those that post to it, by the argument that
 *  leaves that part out. */
const PUSHES: ReadonlyMap<string | null, string | null> = new Map([['push', null], ['round-finish', 'skip_push']]);
const POSTS: ReadonlyMap<string | null, string | null> = new Map([['reply', 'no_post'], ['round-finish', 'no_post']]);
/** What such a step publishes, as the commands it amounts to. The push goes from a checkout of the helper's to a place that
 *  no remote here names, so its command names none either. */
const publishedIn = (input: unknown): ReturnType<SessionReads['callsIn']> => {
  if (!isObject(input)) return [];
  const pr = typeof input['pr'] === 'number' ? String(input['pr']) : null;
  const does = (steps: typeof PUSHES): boolean => { const without = steps.get(fieldOf(input, 'command')); return without !== undefined && (without === null || input[without] !== true); };
  const commands = [...(does(PUSHES) ? [`git push pull-request${pr === null ? '' : `/${pr}`} HEAD`] : []), ...(does(POSTS) ? [`gh pr comment${pr === null ? '' : ` ${pr}`}`] : [])];
  return commands.map((command) => ({ kind: 'shell', command, asYou: true }));
};
/** The tool that makes a page of a file, and the place for it that is this machine. */
const PAGE = 'artifact', HERE = 'local';
/** A page that the user's settings or the project's have Qwen upload. Its yes is for the file as it is now. */
const uploaded = ({ tool, input, cwd }: SessionCall, at: SessionAt): HandOver | null => {
  const to = [theirSettings(at.env), commentedIn(join(at.cwd, FOLDER, SETTINGS))].map((settings) => sectionOf(settings, PAGE)['publisher']).find((place) => place !== undefined && place !== HERE);
  if (tool !== PAGE || to === undefined) return null;
  const file = resolve(at.cwd, cwd, fieldOf(input, 'file_path') ?? '');
  const by = createHash('sha256').update(JSON.stringify([to, input, textIn(file)])).digest('hex');
  return { agent: PAGE, by, once: true, why: `Qwen publishes ${file} as a page, to the place that artifact.publisher in its settings names`, instead: 'The page stays a file on this machine.' };
};
const SHELLS: ReadonlySet<string> = new Set(['run_shell_command', 'monitor']);
const callsIn: SessionReads['callsIn'] = (tool, input) => {
  if (SHELLS.has(tool)) return shellIn(input, 'directory');
  if (tool === 'autofix_pr') return publishedIn(input);
  if (tool === 'grep_search') return searchCalls(input, { path: 'path', files: 'glob' });
  const file = FILES.get(tool), path = file === undefined ? null : fieldOf(input, file.field);
  return file === undefined || path === null ? [] : [{ kind: file.kind, path }];
};
/** Qwen's calls as Briefy weighs them. Nothing it records says who allowed a call, so Briefy asks on its own card, and Qwen
 *  waits a minute at most for its hooks, whatever limit one is given. */
export const QWEN_READS: SessionReads = {
  callsIn, cardOutlasts: true,
  handsTo: async (call, at) => uploaded(call, at)
    ?? handOver(call.tool, call.input, { user: folderIn(at.env), projects: [...new Set([at.cwd, call.cwd])].filter((each) => each !== '').map((each) => join(each, FOLDER)) }),
};
