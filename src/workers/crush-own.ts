// A Crush session with no sandbox runs on the user's own Crush: their settings, sign-ins, hooks and tool servers, as in their
// terminal, with their conversations in their own list. Crush takes the folder of the user's settings from a variable, and one
// of its files is a script that may source another. So the session has such a folder of its own, which leads to theirs and
// adds Briefy's hook, and nothing of the user's is written to.
import { mkdir, rm, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { z } from 'zod';
import { PTY } from '../core/budgets.js';
import { writeOwnerOnly } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { mainCheckoutOf } from '../core/repo.js';
import { quoted } from '../core/shell.js';
import type { OwnCall } from '../providers/types.js';
import type { RoomDoor, RoomSpawn } from './adapter.js';
import { AS_STARTED } from './as-started.js';
import { NO_RULES } from './claude-settings.js';
import { linkProject, PROJECT_FOLDER, unlinkProject } from './crush-checkout.js';
import { shellIn } from './gemini-own.js';
import { LONGEST_S, roomHookCommand } from './hooks.js';
import { startsAnew, tooOld } from './opencode-own.js';
import { isThere, namesIn } from './own-links.js';
import { ANTHROPIC_KEY_LOGIN, bundleLogin, resumedBy, type DoorSpec, type Opening, type Readied } from './room-door.js';
import { type EventMap, foldersMade, hooksFor, keptIn, objectIn, roomWord, writeMade } from './room-home.js';
import type { SessionReads } from './session-calls.js';
import { fieldOf, searchCalls } from './tool-calls.js';

/** The data folder of a sandboxed session: its conversations, and settings Crush keeps there itself. */
export const dataDirOf = (home: string): string => join(home, 'data', 'project');

/** The tools of Crush's that name one file. */
const FILES: ReadonlyMap<string, 'read' | 'edit'> = new Map([['view', 'read'], ['edit', 'edit'], ['multiedit', 'edit'], ['write', 'edit'], ['lsp_replace_symbol', 'edit'], ['download', 'edit']]);
const SHELLS: ReadonlySet<string> = new Set(['bash', 'terminal']);
/** Whether a call sends text to a running terminal. */
const types = (input: unknown): boolean => ['write', 'paste'].includes(fieldOf(input, 'action') ?? '');
/** That text as shell lines: a terminal's Enter is a carriage return, and it and every other control character but a tab end
 *  a line here. */
const typedIn = (input: unknown): readonly OwnCall[] => {
  const text = fieldOf(input, 'text');
  return text === null ? [] : [{ kind: 'shell', command: text.replaceAll(/(?!\t)\p{Cc}/gu, '\n'), asYou: true }];
};
const callsIn: SessionReads['callsIn'] = (tool, input) => {
  const path = fieldOf(input, 'file_path'), kind = FILES.get(tool);
  if (kind !== undefined && path !== null) return [{ kind, path }];
  if (tool === 'terminal' && types(input)) return typedIn(input);
  if (SHELLS.has(tool)) return shellIn(input, 'working_dir');
  return tool === 'grep' ? searchCalls(input, { path: 'path', files: 'include' }) : [];
};
/** Crush's calls as Briefy weighs them. Its hooks can allow or refuse and not ask, so Briefy asks on its own card. What
 *  reads the text typed into a running terminal is not known, so such a call counts as unread too. */
export const CRUSH_READS: SessionReads = { callsIn, takesYes: true, refusesLate: true, unread: (tool, input) => SHELLS.has(tool) && (types(input) || fieldOf(input, 'command') === null) };

/** Crush's events, as Briefy hears them. Its turn events are of the session's own turns, never a subagent's. */
const EVENTS: EventMap = { SessionStart: 'SessionStart', PreToolUse: 'PreToolUse', TurnEnd: 'Stop', StopFailure: 'StopFailure', Interrupt: 'Interrupt' };
/** Run by the system's shell: Crush's own traps no signal, by which a hook takes its card down when Crush ends it. */
const bySh = (command: string): string => `/bin/sh -c ${quoted(command)}`;

/** The folder of the user's own settings, where a Crush that starts in these variables looks. */
const theirsIn = (env: NodeJS.ProcessEnv): string => {
  const set = env['CRUSH_GLOBAL_CONFIG'] ?? '', xdg = env['XDG_CONFIG_HOME'] ?? '';
  return resolve(set === '' ? join(xdg === '' ? join(env['HOME'] ?? homedir(), '.config') : xdg, 'crush') : set);
};
const SCRIPT = 'crushrc', JSON_FILE = 'crush.json', GLOBAL_WORD = 'AGENTS.md';
/** Linked though they are not there yet, so that one the user makes meanwhile counts here too. */
const ALWAYS = [JSON_FILE, 'CRUSH.md'];
/** The folders Crush makes there for the first plugin or theme the user saves, which it cannot do through a link to none. */
const MADE = ['plugins', 'themes'], FOLDER_MODE = 0o755;

/** The user's settings folder as this session's Crush finds it: each file a link to theirs, but the script, which Briefy
 *  writes. A relative path in one of them, and the `AGENTS.md` beside the folder, lead where they do for the user. */
const linkTheirs = async (theirs: string, dir: string): Promise<void> => {
  for (const name of MADE) await tryCatch(() => mkdir(join(theirs, name), { recursive: true, mode: FOLDER_MODE }));
  const names = new Set([...ALWAYS, ...MADE, ...(await namesIn(theirs))]);
  names.delete(SCRIPT);
  foldersMade(dirname(dir));
  await rm(dir, { recursive: true, force: true });
  foldersMade(dir);
  for (const name of names) await symlink(join(theirs, name), join(dir, name));
  const beside = join(dirname(dir), GLOBAL_WORD);
  await rm(beside, { recursive: true, force: true });
  await symlink(join(dirname(theirs), GLOBAL_WORD), beside);
};

const SCRIPTS = ['.crushrc', SCRIPT], JSON_FILES = [`.${JSON_FILE}`, JSON_FILE];
const optionsIn = (dir: string, file: string): Readonly<Record<string, unknown>> => { const options = objectIn(join(dir, file))['options']; return isObject(options) ? options : {}; };
/** The data folder that a settings file names. */
const dataIn = (dir: string, file: string): string => { const named = optionsIn(dir, file)['data_directory']; return typeof named === 'string' ? named : ''; };
/** Where Crush keeps the project's conversations and settings for the user: beside their checkout, not in the tab's. */
const projectData = (theirs: string, repo: string): string => resolve(repo, dataIn(theirs, JSON_FILE) || PROJECT_FOLDER);
/** The same where a variable of the user's or the project's own settings name a folder by a relative path, which Crush takes
 *  from the checkout it runs in. A script of the project's may name another, and is not read here. */
const projectChoice = async (env: NodeJS.ProcessEnv, cwd: string, repo: string): Promise<string | undefined> => {
  const set = env['CRUSH_DATA_DIR'] ?? '', scripted = (await Promise.all(SCRIPTS.map((name) => isThere(join(cwd, name))))).includes(true), files = set !== '' || scripted ? [] : JSON_FILES;
  const named = [set, ...files.map((file) => dataIn(cwd, file))].find((each) => each !== '') ?? '';
  return named === '' || isAbsolute(named) ? undefined : resolve(repo, named);
};
/** The user's prompts that a path out of their settings folder leads to, which the links in the session's do not reach. */
const promptsBeside = (theirs: string): readonly string[] => {
  const prompts = optionsIn(theirs, JSON_FILE)['prompts'];
  return Object.entries(isObject(prompts) ? prompts : {}).flatMap(([name, path]) => (typeof path === 'string' && normalize(path).startsWith('../') ? [`option prompt ${quoted(name)} ${quoted(resolve(theirs, path))}`] : []));
};

type Scripted = { readonly dir: string; readonly theirs: string; readonly data: string; readonly word: string; readonly facts: string };
/** The script Crush runs in the place of the user's own, which it sources. Briefy's hook is added as the script exits, so
 *  that no `exit` or `hook remove` of theirs leaves it out, and only then is Briefy told that the session started: Crush
 *  itself tells no event before its first prompt. A tool that their script defines sources this file from another folder,
 *  and gets theirs alone. */
const scriptOf = ({ dir, theirs, data, word, facts }: Scripted): string => {
  const hooks = hooksFor(facts, EVENTS, (command, event, timeout) => `hook add ${event} --name briefy-room --command ${quoted(bySh(command))} --timeout ${String(timeout)}${event === 'PreToolUse' ? ' --on-error deny' : ''}`, { reads: CRUSH_READS, longestS: LONGEST_S });
  const script = quoted(join(theirs, SCRIPT));
  return `if [ "$PWD" = ${quoted(dir)} ]; then
  briefy_session() {
    option context-path ${quoted(word)}
    ${Object.values(hooks).join('\n    ')}
    printf '{}' | ${bySh(roomHookCommand(facts, 'Notification'))} >/dev/null
  }
  trap briefy_session EXIT
  ${[`option data-directory ${quoted(data)}`, ...promptsBeside(theirs)].join('\n  ')}
  if [ -d ${quoted(theirs)} ]; then cd ${quoted(theirs)}; fi
fi
if [ -f ${script} ]; then source ${script}; fi
`;
};

/** What a start found before its command line is made, in a file of the tab's home: whether the sandbox's data folder holds
 *  conversations, and the project's data folder where its settings name one by a relative path. */
const FOUND = 'briefy-crush.json';
const foundShape = z.object({ kept: z.boolean(), data: z.string().optional() }).readonly();
const foundIn = (home: string): z.infer<typeof foundShape> => foundShape.safeParse(keptIn(join(home, FOUND))).data ?? { kept: false };
const configOf = (home: string): string => join(home, 'crush', 'config');
type Ready = Pick<Readied, 'home' | 'cwd' | 'own' | 'environment'>;
const readied = async ({ home, cwd, own, environment }: Ready): Promise<void> => {
  const env = environment?.variables() ?? process.env;
  if (own !== undefined) await linkTheirs(theirsIn(env), configOf(home));
  const found = { kept: await isThere(join(dataDirOf(home), 'crush.db')), data: own === undefined ? undefined : await projectChoice(env, cwd, own.trusts ?? cwd) };
  // What a session in the sandbox left at that name may be a link, which a write would follow.
  await rm(join(home, FOUND), { recursive: true, force: true });
  await writeOwnerOnly(join(home, FOUND), JSON.stringify(found));
};

/** The script written into the settings folder that `readied` made, and the variables Crush starts with. */
export const ownCrushHome = ({ home, facts, masked, cwd, own, environment }: Pick<Readied, 'home' | 'facts' | 'masked' | 'cwd' | 'own' | 'environment'>): Readonly<Record<string, string>> => {
  const dir = configOf(home), word = join(home, 'crush', 'briefy.md'), env = environment?.variables() ?? process.env, theirs = theirsIn(env), repo = own?.trusts ?? cwd, { data } = foundIn(home);
  writeMade(word, roomWord(home));
  writeMade(join(dir, SCRIPT), scriptOf({ dir, theirs, data: projectData(theirs, repo), word, facts }));
  // A server that several Crushes share keeps the settings of the first.
  return { CRUSH_CLIENT_SERVER: 'false', CRUSH_GLOBAL_CONFIG: dir, ...(data === undefined ? {} : { CRUSH_DATA_DIR: data }), ...bundleLogin({ home, masked }, ANTHROPIC_KEY_LOGIN.env) };
};

/** The command line on the user's own Crush: the tab's own conversation taken up again by its name, since the last one in
 *  their list may be another. */
export const ownArgs = (r: Pick<Opening, 'session' | 'resume'>): readonly string[] => resumedBy('--session', r) ?? [];
/** Whether a sandboxed start takes up the conversation in the tab's own data folder. */
export const takesUp = (home: string, r: Pick<RoomSpawn, 'session' | 'resume'>): boolean => r.resume && (!startsAnew(home, r) || foundIn(home).kept);

/** The oldest Crush whose hook refuses a call when it fails. */
const OPEN_FROM = '1.1.0';
const OWN_LOGIN = 'runs on Crush’s own sign-ins, as in your terminal';
const GIVEN = 'runs on Crush’s own sign-ins, and on the Anthropic key you gave Briefy where Crush has none for it; commands in this tab find Briefy’s stand-in in ANTHROPIC_API_KEY, in place of your own, and a program here can use the key given to Briefy at Anthropic’s address';

/** What the door has for its sessions with no sandbox. */
export const OWN_DOOR: Required<Pick<DoorSpec, 'own' | 'ownLogin' | 'reads' | 'firstHookMs' | 'unheld'>> & { readonly prepare: NonNullable<RoomDoor['prepare']> } = {
  // Crush asks for no trust in a project.
  own: async (checkout) => { const main = mainCheckoutOf(checkout); return { trusts: main, hooks: true, rules: NO_RULES, memory: null, hooksClosed: null, said: await linkProject(main, checkout) }; },
  ownLogin: AS_STARTED.ownLogin,
  reads: CRUSH_READS,
  firstHookMs: PTY.crushFirstHookMs,
  unheld: ({ version }) => Promise.resolve(tooOld('Crush', version, OPEN_FROM)),
  prepare: async ({ home, cwd, own, environment, opening }) => {
    await readied({ home, cwd, own, environment });
    if (own === undefined) await unlinkProject(cwd);
    if (opening === undefined) return [];
    const anew = startsAnew(home, { ...opening, own });
    if (own === undefined) return anew ? [`this is a new conversation: the one before stays in your own Crush, where \`crush --session ${opening.session}\` in your checkout opens it`] : [];
    return [...(anew ? ['this is a new conversation: the one before stays in the sandbox and cannot be opened here'] : []), opening.token === null ? OWN_LOGIN : GIVEN];
  },
};
