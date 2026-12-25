// A session with no sandbox starts as the user's own CLI would in their terminal: their settings, the project's once they have
// trusted it, and their permission mode and rules. Its memory is a copy: what it learns stays with the session.
import { access, cp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { INSTRUCTIONS_ONLY } from './claude-home.js';
import { openRules } from './claude-local.js';
import { ownMemoryOf, projectOf } from './claude-memory.js';
import { joinedRules, NO_RULES, rulesIn, type Rules } from './claude-settings.js';
import { real } from './jail-paths.js';
import { FOLDER_SETTINGS, objectIn, ownFolder, SETTINGS, terminalSettings } from './own-config.js';
import type { OwnStart } from './own-start.js';
import { userTrustsRepo } from './repo-trust.js';
import { foldersMade } from './room-home.js';

const HOOKS_OFF = 'disableAllHooks';
/** Whether the user's settings leave hooks on, for themselves or, in the `main` checkout, for the project: a task's copy has no say. */
const hooksRun = async (main: string | null): Promise<boolean> => {
  const files = [join(ownFolder(), SETTINGS), ...(main === null ? [] : FOLDER_SETTINGS.map((name) => join(main, name)))];
  return !(await Promise.all(files.map(objectIn))).some((settings) => settings?.[HOOKS_OFF] === true);
};
const UNTRUSTED = 'your own CLI has no record that you trust this repository, so this session asks you first, unless you have answered it here before';
const NO_HOOKS = 'your settings turn all hooks off, so the project’s settings are not read: its hooks, tool servers, skills, agents and commands are left out, and its permission rules are kept';

export const ownStartOf = async (checkout: string): Promise<OwnStart> => {
  const main = projectOf(checkout), [{ rules, said }, trusted, hooks] = await Promise.all([openRules(checkout), userTrustsRepo(checkout), hooksRun(main)]);
  return { trusts: trusted ? main : null, hooks, rules: rules ?? NO_RULES, memory: ownMemoryOf(checkout), said: [...said, ...(trusted ? [] : [UNTRUSTED]), ...(hooks ? [] : [NO_HOOKS])] };
};

/** The user's settings as this session's own: a rule for a path beside them still means that path. */
export const openSettings = ({ hooks }: Pick<OwnStart, 'hooks'>) => (own: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const settings = terminalSettings(own, ownFolder());
  return hooks ? settings : Object.fromEntries(Object.entries(settings).filter(([key]) => key !== 'hooks'));
};

/** The rules it is started with: the project's, then that no file is changed in the folder its memory was copied from. */
export const openPermissions = ({ rules, memory }: Pick<OwnStart, 'rules' | 'memory'>): Rules => {
  const folders = memory === null ? [] : [...new Set([memory, real(memory)])];
  const kept = folders.flatMap((folder) => rulesIn({ permissions: { deny: ['Edit(/**)'] } }, folder).deny);
  return joinedRules(rules, { ...NO_RULES, deny: kept }) ?? NO_RULES;
};

/** Where the user has the CLI's own sandbox on, git asks about a push from inside it: the folder it writes the question in is
 *  one more that sandbox may write. This adds to what the user's settings name, and turns no sandbox on. */
export const asksSettings = (asksIn: string | undefined): Readonly<Record<string, unknown>> => (asksIn === undefined ? {} : { sandbox: { filesystem: { allowWrite: [`/${real(asksIn)}`] } } });

/** Which settings its CLI reads. With hooks off it reads the user's alone, and the project's instructions by name. */
export const openSources = ({ hooks }: Pick<OwnStart, 'hooks'>, cwd: string): readonly string[] => (hooks ? ['--setting-sources=user,project,local'] : ['--setting-sources=user', '--add-dir', cwd]);
export const openReads = ({ hooks }: Pick<OwnStart, 'hooks'>): Readonly<Record<string, string>> => (hooks ? {} : INSTRUCTIONS_ONLY);

/** Where a session in `home` keeps its memory: not the CLI's own place for it, which a session in the sandbox would read there. */
export const memoryIn = (home: string): string => join(home, 'own-memory');

/** The user's memory of the repository copied to `to`, once: a session keeps what it has. Answers what to say of a failure. */
export const memorySeeded = async (from: string | null, to: string): Promise<readonly string[]> => {
  if (from === null || !(await tryCatch(() => access(from))).ok) return [];
  const copied = await tryCatch(async () => {
    foldersMade(to);
    if ((await readdir(to)).length === 0) await cp(from, to, { recursive: true, dereference: true });
  });
  if (copied.ok) return [];
  // Part of a copy would be taken for the session's own at the next start.
  await rm(to, { recursive: true, force: true }).catch(() => undefined);
  return [`your memory of this repository left out: ${copied.error.message}`];
};
