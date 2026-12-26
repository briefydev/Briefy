// A Grok session with no sandbox runs on the user's own Grok home, as Grok does in their terminal: Briefy copies nothing from it
// and writes nothing to it. What Briefy needs is in a plugin folder of the session's own, named on its command line.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { PTY } from '../core/budgets.js';
import { tryCatch } from '../core/result.js';
import { quoted } from '../core/shell.js';
import { newer } from '../core/update-check.js';
import type { OwnCall } from '../providers/types.js';
import type { RoomCli, RoomDoor } from './adapter.js';
import { NO_RULES } from './claude-settings.js';
import { foundIn } from './claude-switches.js';
import { real } from './jail-paths.js';
import { grokRecord } from './grok-answers.js';
import { isThere } from './own-links.js';
import { configAt, configNow } from './codex-own.js';
import { sectionOf, shellIn, type Settings } from './gemini-own.js';
import { readiesOwn, tooOld } from './opencode-own.js';
import { FOLDER_SETTINGS } from './own-config.js';
import { UNASKED, type OwnStart, type TrustSaid } from './own-start.js';
import { textIn } from './room-home.js';
import type { DoorSpec } from './room-door.js';
import type { SessionReads } from './session-calls.js';
import { fieldOf, searchCalls } from './tool-calls.js';

/** The name of Briefy's plugin, which Grok names its hooks by. */
export const PLUGIN = 'briefy-session';
const homeIn = (env: NodeJS.ProcessEnv): string => { const named = env['GROK_HOME'] ?? ''; return named === '' ? join(homedir(), '.grok') : named; };
const CONFIG = 'config.toml';
/** The files that say what every Grok on the machine, or of this user, keeps to. */
const POLICIES = ['managed_config.toml', 'requirements.toml'] as const;
const SYSTEM = '/etc/grok';
/** The pin that has Grok run the hooks of an organization alone. Any value but `false` sets it. */
const pinned = (settings: Settings): boolean => ['allow_managed_hooks_only', 'allowManagedHooksOnly'].some((key) => settings[key] !== undefined && settings[key] !== false);
/** Where Grok keeps which hooks the user turned off. */
const DISABLED = 'disabled-hooks';
const offIn = (text: string): boolean => text.split('\n').some((line) => line.trim().startsWith(`plugin/${PLUGIN}/`));
/** Whether the user turned a hook of Briefy's off, in any session before this one. */
const turnedOff = (home: string): boolean => offIn(textIn(join(home, DISABLED)) ?? '');
const HOOK_OFF = 'Briefy’s hook is switched off in your Grok, so here Briefy may not ask before a push, a publish, a read of a secret or a deletion of your files; its Hooks list turns it on';
const hookOff: NonNullable<RoomDoor['hookOff']> = async ({ env }) => {
  const text = await tryCatch(() => readFile(join(homeIn(env), DISABLED), 'utf8'));
  return text.ok && offIn(text.value) ? HOOK_OFF : null;
};
/** The profile of Grok's own sandbox that a session starts in, or null for none: one an organization pins, the terminal's, the
 *  project's, the user's, and what an organization sets where none of them does. */
const profileOf = (checkout: string, env: NodeJS.ProcessEnv, system: string): string | null => {
  const home = homeIn(env), at = (folder: string, file: string): unknown => sectionOf(configNow(join(folder, file)), 'sandbox')['profile'], [MANAGED, PINNED] = POLICIES;
  const profile = [at(system, PINNED), at(home, PINNED), env['GROK_SANDBOX'], at(join(checkout, '.grok'), CONFIG), at(home, CONFIG), at(home, MANAGED), at(system, MANAGED)].find((each) => typeof each === 'string' && each !== '');
  return typeof profile !== 'string' || profile === 'off' ? null : profile;
};
/** Why a session on the user's settings and those of `checkout` has the sandbox, or null. */
const settingsBox = (checkout: string, env: NodeJS.ProcessEnv, system: string): string | null => {
  const home = homeIn(env), profile = profileOf(checkout, env, system);
  if ([system, home].some((folder) => POLICIES.some((file) => pinned(configNow(join(folder, file)))))) return `your organization has Grok run only the organization’s hooks, ${UNASKED}`;
  if (turnedOff(home)) return `Briefy’s hook is switched off in your Grok, whose Hooks list turns it on, ${UNASKED}`;
  return profile === null ? null : `Grok is set to use its own sandbox (${profile}), and Briefy may not be able to ask in there before a publish, a read of a secret or a deletion`;
};
/** Why Briefy could not ask about the calls of a session of Grok's. */
export const boxesUnder = (system: string): NonNullable<RoomDoor['boxes']> => ({ repo, env }) => Promise.resolve(settingsBox(repo, env, system));

/** The oldest Grok a session with no sandbox was checked on, and the first of a later line that was not. */
const OPEN_FROM = '1.0.113', LATER = '2.0.0';
const unheld = ({ version }: Pick<RoomCli, 'version'>): Promise<string | null> =>
  Promise.resolve(tooOld('Grok', version, OPEN_FROM, `${OPEN_FROM} or a later Grok 1`) ?? (newer(LATER, version) ? null : `Grok ${version} is newer than Briefy was checked on for a tab with no sandbox`));

/** The letters that answer Grok's question about trust: yes, and no, which quits it. A sign-in that has expired shows Grok's
 *  sign-in too, and nothing Grok keeps says so. */
const HEARD_HERE = { answers: 'ynYN', unheard: 'if Grok asked you to sign in, run `grok` in a terminal and sign in there, then open the tab again' } as const;
const OFF: ReadonlySet<string> = new Set(['0', 'false', 'off', 'no']);
/** Whether Grok has neither a sign-in nor a key, so that it shows its sign-in first and starts no session before it. */
const signedOut: NonNullable<RoomDoor['signedOut']> = async ({ env, keyed }) =>
  !keyed && (env['XAI_API_KEY'] ?? '') === '' && !await isThere(join(homeIn(env), 'auth.json')) && (await configAt(join(homeIn(env), CONFIG)))['model'] === undefined;
/** What Grok goes by for the folder. It runs no hook before the user trusts it, unless its question about trust is turned off,
 *  which an organization can keep on. It keeps no answer but a yes. */
const trust = ({ cwd, own, env }: Parameters<NonNullable<RoomDoor['trust']>>[0]): TrustSaid => {
  if (own.trusts !== null) return 'trusted';
  const home = homeIn(env), folders = sectionOf(configNow(join(home, 'trusted_folders.toml')), 'folders');
  if ([cwd, real(cwd)].some((folder) => sectionOf(folders, folder)['trusted'] === true)) return 'trusted';
  const kept = [SYSTEM, home].some((folder) => sectionOf(configNow(join(folder, POLICIES[1])), 'folder_trust')['enabled'] === true);
  const off = OFF.has((env['GROK_FOLDER_TRUST'] ?? '').trim().toLowerCase()) || sectionOf(configNow(join(home, CONFIG)), 'folder_trust')['enabled'] === false;
  return off && !kept ? 'trusted' : 'asks';
};

const prepare = readiesOwn('Grok', 'xAI key', (cwd, env) => settingsBox(cwd, env, SYSTEM));
const own = (): Promise<OwnStart> => Promise.resolve({ trusts: null, hooks: true, rules: NO_RULES, memory: null, hooksClosed: null, said: ['Grok asks by your own rules here, on full-auto too: Shift+Tab in it changes how much it asks'] });

type Reads = (input: unknown) => readonly OwnCall[];
const PATHS = ['file_path', 'path', 'target_file', 'target_notebook'] as const;
const pathIn = (input: unknown): string | null => PATHS.map((name) => fieldOf(input, name)).find((path) => path !== null) ?? null;
const on = (kind: 'read' | 'edit'): Reads => (input) => { const path = pathIn(input); return path === null ? [] : [{ kind, path }]; };
const deleted: Reads = (input) => { const path = pathIn(input); return path === null ? [] : [{ kind: 'shell', command: `rm -- ${quoted(path)}`, asYou: true }]; };
const shell: Reads = (input) => shellIn(input, fieldOf(input, 'cwd') === null ? 'working_directory' : 'cwd');
/** Grok's tools that Briefy weighs, by the names of both of its engines. */
const TOOLS: ReadonlyMap<string, Reads> = new Map([
  ...['run_terminal_command', 'monitor', 'Shell'].map((tool) => [tool, shell] as const),
  ...['read_file', 'Read'].map((tool) => [tool, on('read')] as const),
  ...['search_replace', 'write', 'StrReplace', 'Write', 'EditNotebook'].map((tool) => [tool, on('edit')] as const),
  ['Delete', deleted],
]);
const SEARCHES: ReadonlySet<string> = new Set(['grep', 'Grep']);
/** The mode in which Grok refuses what it would ask about. It takes it from these files alone, and tells its hooks of another. */
const REFUSES = 'dontAsk';
const upFrom = (folder: string): readonly string[] => { const up = dirname(folder); return up === folder ? [folder] : [folder, ...upFrom(up)]; };
const refusesToAsk: NonNullable<SessionReads['refusesToAsk']> = async ({ cwd }) =>
  await foundIn((settings) => ([settings, sectionOf(settings, 'permissions')].some((each) => each['defaultMode'] === REFUSES) ? 'on' : null), { files: [homedir(), ...upFrom(cwd)].flatMap((folder) => FOLDER_SETTINGS.map((name) => join(folder, name))) }) !== null;

/** Grok's calls as Briefy weighs them, and any other tool is Grok's to ask about. A question of Briefy's is put by Grok, as its
 *  one question about the call, in every mode. To Grok a hook's yes only means that the call is not refused, so it is given none. One
 *  of these tools whose input Briefy cannot read is asked about too. */
export const GROK_READS: SessionReads = {
  callsIn: (tool, input) => {
    if (SEARCHES.has(tool)) return searchCalls(input, { path: 'path', files: 'glob' });
    const calls = TOOLS.get(tool)?.(input);
    return calls?.length === 0 ? [{ kind: 'other', name: tool, input, unread: true }] : calls ?? [];
  },
  record: grokRecord(),
  refusesToAsk,
  refusesLate: true,
};

/** What a Grok door has for its sessions with no sandbox. */
export const GROK_OWN = { own, ownLogin: () => true, reads: GROK_READS, boxes: boxesUnder(SYSTEM), firstHookMs: PTY.grokFirstHookMs, trust, signedOut, hookOff, hooksAwaitTrust: true, heardHere: HEARD_HERE, unheld, prepare } as const satisfies Partial<DoorSpec>;
