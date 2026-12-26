// A Copilot session with no sandbox runs on the user's own Copilot home, as Copilot does in their terminal: Briefy copies nothing
// from it and writes nothing to it. What Briefy needs is in a plugin folder of the session's own, named on its command line.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PTY } from '../core/budgets.js';
import { newer } from '../core/update-check.js';
import type { OwnCall } from '../providers/types.js';
import type { RoomCli, RoomDoor } from './adapter.js';
import { NO_RULES } from './claude-settings.js';
import { patchCalls } from './codex-own.js';
import { commentedIn, sectionOf, shellIn, type Settings } from './gemini-own.js';
import { variablesOf } from './gemini-room.js';
import { startsAnew } from './opencode-own.js';
import { isThere } from './own-links.js';
import { NeedsSandbox, UNASKED, type OwnStart } from './own-start.js';
import type { DoorSpec } from './room-door.js';
import type { SessionAt, SessionReads } from './session-calls.js';
import { fieldOf, searchCalls } from './tool-calls.js';

const homeIn = (env: NodeJS.ProcessEnv): string => { const named = env['COPILOT_HOME'] ?? ''; return named === '' ? join(homedir(), '.copilot') : named; };
/** The user's own settings, as Copilot started in `env` reads them. */
const theirSettings = (env: NodeJS.ProcessEnv): Settings => commentedIn(join(homeIn(env), 'settings.json'));
/** The files of a checkout that Copilot takes `disableAllHooks` from. */
const PROJECT = ['.github/copilot/settings.json', '.github/copilot/settings.local.json', '.claude/settings.json', '.claude/settings.local.json'] as const;

const ON: ReadonlySet<string> = new Set(['1', 'true', 'yes', 'on', 'y']);
/** Whether Copilot started in `env` would ask the user about no call, by a variable or their settings. A setting that keeps that
 *  mode out counts first. */
const allowsAll = (env: NodeJS.ProcessEnv): boolean => {
  const settings = theirSettings(env), named = (env['COPILOT_ALLOW_ALL'] ?? '').trim().toLowerCase();
  return sectionOf(settings, 'permissions')['disableBypassPermissionsMode'] === undefined && (ON.has(named) || settings['defaultPermissionMode'] === 'allow-all');
};
const hooksOff = (settings: Settings): boolean => settings['disableAllHooks'] === true;
/** Why a session on the user's settings and those of `checkout` has the sandbox, or null. */
const settingsBox = (checkout: string, env: NodeJS.ProcessEnv): string | null => {
  if (PROJECT.some((file) => hooksOff(commentedIn(join(checkout, file))))) return `the project’s Copilot settings turn all hooks off, ${UNASKED}`;
  if (allowsAll(env)) return 'your Copilot is set to allow everything, and a tab that runs as you needs a mode that asks. Choose another one there, and /mode full-auto here, where Briefy answers its questions with yes';
  return sectionOf(theirSettings(env), 'sandbox')['enabled'] === true ? 'Copilot is set to run commands in its own sandbox, and Briefy’s question before a publish, a read of a secret or a deletion of your files is not known to work in there' : null;
};
/** Where an administrator keeps settings and hooks for every Copilot on the machine. */
const MANAGED = ['/Library/Application Support/GitHubCopilot/managed-settings.json', '/Library/Managed Preferences/com.github.copilot.plist', '/etc/github-copilot/managed-settings.json', '/etc/github-copilot/policy.d'] as const;
/** Why Briefy could not ask about the calls of a session of Copilot's. */
export const boxesUnder = (managed: readonly string[]): NonNullable<RoomDoor['boxes']> => async ({ repo, env }) => {
  for (const file of managed) if (await isThere(file)) return 'this machine has Copilot settings of an administrator’s, which may leave Briefy’s hook out';
  return settingsBox(repo, env);
};

/** The oldest Copilot a session with no sandbox was checked on. */
const OPEN_FROM = '1.0.129';
const unheld = ({ version }: Pick<RoomCli, 'version'>): Promise<string | null> =>
  Promise.resolve(newer(OPEN_FROM, version) ? `Copilot ${version} is older than ${OPEN_FROM}, the oldest on which Briefy was checked to ask before a command publishes, reads a secret or deletes your files` : null);
/** A checkout may have settings that the repository does not. A conversation stays where it was held: in the user's Copilot home, or
 *  in the tab's. */
const prepare: NonNullable<RoomDoor['prepare']> = ({ home, cwd, own, environment, opening }) => {
  const why = own === undefined ? null : settingsBox(cwd, variablesOf(environment));
  if (why !== null) return Promise.reject(new NeedsSandbox(why));
  const anew = opening !== undefined && startsAnew(home, { ...opening, own });
  return Promise.resolve([
    ...(!anew ? [] : [own === undefined ? 'this is a new conversation: the one before stays in your own Copilot' : 'this is a new conversation: the one before stays with the sandbox it ran in and cannot be reached from this tab']),
    ...(own === undefined || opening === undefined ? [] : [opening.token === null ? 'runs on your own Copilot sign-in, as in your terminal' : 'Copilot runs here on the GitHub token you gave Briefy']),
  ]);
};

const BY_RULES = 'Copilot asks by your own rules here, and on full-auto Briefy answers its questions with yes';
/** Whether the user's settings, or the project's, name an address that Copilot is not to open. */
const deniesAddress = ({ cwd, env }: SessionAt): boolean =>
  [theirSettings(env), ...PROJECT.map((file) => commentedIn(join(cwd, file)))].some(({ deniedUrls: denied }) => Array.isArray(denied) && denied.length > 0);
const modeSaid = (at: SessionAt): string => {
  if (deniesAddress(at)) return 'your settings deny addresses, so Copilot asks its own questions here';
  return theirSettings(at.env)['defaultPermissionMode'] === 'assisted' ? 'your settings start a new Copilot conversation in its assisted mode, and on full-auto Briefy answers its questions with yes: for fewer questions, set /mode full-auto' : BY_RULES;
};
const own = (cwd: string, env: NodeJS.ProcessEnv): Promise<OwnStart> =>
  Promise.resolve({ trusts: null, hooks: true, rules: NO_RULES, memory: null, hooksClosed: null, said: [modeSaid({ cwd, env })] });

const patchIn = (input: unknown): string => (typeof input === 'string' ? input : fieldOf(input, 'patch') ?? fieldOf(input, 'input') ?? '');
const edited = (input: unknown): readonly OwnCall[] => {
  const path = fieldOf(input, 'path');
  return path === null ? patchCalls(patchIn(input)) : [{ kind: 'edit', path }];
};
/** Text typed into a running terminal, as shell lines. Copilot's text for these tools names the keys it presses for a word in
 *  braces: Enter ends a line, as a control character does, and the others are no part of a word. Any other braces are text. */
const typed = (input: unknown): readonly OwnCall[] => {
  const text = fieldOf(input, 'input');
  return text === null ? [] : [{ kind: 'shell', command: text.replaceAll(/\{(?:up|down|left|right|backspace)\}/giu, '').replaceAll(/\{enter\}|(?!\t)\p{Cc}/giu, '\n'), asYou: true }];
};
const viewed = (input: unknown): readonly OwnCall[] => { const path = fieldOf(input, 'path'); return path === null ? [] : [{ kind: 'read', path }]; };
const searched = (input: unknown): readonly OwnCall[] => searchCalls(input, { path: fieldOf(input, 'path') === null ? 'paths' : 'path', files: 'glob' });
const TYPED: ReadonlySet<string> = new Set(['write_bash', 'write_powershell']);
/** To a hook under these events' names, Copilot names its tools as the CLI does whose names they are, and the rest by its own. */
const TOOLS: ReadonlyMap<string, (input: unknown) => readonly OwnCall[]> = new Map([
  ['Bash', (input: unknown) => shellIn(input, 'cwd')], ...[...TYPED].map((tool) => [tool, typed] as const), ['Read', viewed], ['Write', edited], ['Edit', edited], ['Grep', searched],
]);
/** Copilot's calls as Briefy weighs them. Its record does not say who allowed a call, so Briefy asks on its own card. */
export const COPILOT_READS: SessionReads = {
  callsIn: (tool, input) => TOOLS.get(tool)?.(input) ?? [], takesYes: true, keepsRules: deniesAddress, refusesLate: true,
  // A search that names no place looks in the session's folder. A text typed into a terminal need not be the line that runs there.
  unread: (tool, input) => TYPED.has(tool) || tool !== 'Grep' && TOOLS.get(tool)?.(input).length === 0,
};

/** What a Copilot door has for its sessions with no sandbox. Copilot runs no hook before the user trusts the folder, and keeps those
 *  they trust in the file of its sign-in, which Briefy does not open: so each start is taken for one that may ask. */
export const COPILOT_OWN = { own, ownLogin: () => true, reads: COPILOT_READS, boxes: boxesUnder(MANAGED), firstHookMs: PTY.copilotFirstHookMs, trust: () => 'asks', hooksAwaitTrust: true, unheld, prepare } as const satisfies Partial<DoorSpec>;
