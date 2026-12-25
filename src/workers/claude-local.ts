// **The rules the user saved for one project with their own CLI**: `.claude/settings.local.json` in the main checkout, where
// that CLI keeps a "don't ask again" for every checkout of the repository. A worker with no sandbox is held by them, and an
// "always" on its card is kept there. Only the permission rules are read. As that CLI does, a
// file git tracks or a link leads to is taken for the repository's: its rules that narrow hold, and those that allow only
// where the user has told that CLI they trust it. Briefy writes the file itself: the CLI, started in a task's checkout, saves the rule in that checkout,
// where neither the next worker nor the user's CLI in the project reads it.
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'node:crypto';
import { appendFile, chmod, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { signInsHidden } from '../core/git-address.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { holdingSecret } from '../core/secrets.js';
import { plainWords } from '../providers/claude-refusal.js';
import { secretsKnown } from '../providers/keys.js';
import { projectOf } from './claude-memory.js';
import { joinedRules, NO_RULES, rulesIn, type Rules } from './claude-settings.js';
import { standing } from './checkout-common.js';
import { daemonGit } from './daemon-git.js';
import { CONFIG_DIR, LOCAL_SETTINGS, objectFrom, SETTINGS } from './own-config.js';
import { userTrustsRepo } from './repo-trust.js';
import { writeOwnFile } from './rules-files.js';
import { repoRules } from './worker-setup.js';

const LOCAL = `${CONFIG_DIR}/${LOCAL_SETTINGS}`;
/** The line that CLI adds to the user's own git ignore file, so no repository of theirs shows the file. */
const UNSEEN = `**/${LOCAL}`;

type Settings = Readonly<Record<string, unknown>>;
type Local = { readonly main: string; readonly file: string; /** Null where there is no file yet. */ readonly text: string | null; readonly settings: Settings | null; readonly mode: number; /** Why the file is taken for the repository's, or null: none is kept in it, and none of it allows. */ readonly shared: string | null };

const NO_PLACE = 'Briefy finds no project folder that would keep it';
const NEW_FILE = 0o644, MODE_BITS = 0o777, INDENT = 2;
type Stands = Awaited<ReturnType<typeof standing>>;
/** Why nothing is read from its place, or null: `dir` and `at` may be missing yet. */
const notTheirs = (dir: Stands, at: Stands, checkout: readonly Stands[]): string | null => {
  if (checkout.includes(null)) return NO_PLACE;
  return [dir, at, ...checkout].some((s) => s !== null && s.uid !== process.getuid?.()) ? `${LOCAL} or its folder is another user’s` : null;
};
const linked = (dir: Stands, at: Stands): string | null => (dir?.isDirectory() === false || at?.isFile() === false ? `${LOCAL} is reached through a link, or is no file` : null);
/** Whether git tracks it, in any letter case, since a disk may tell none apart; a `.claude` it lists as one entry is a
 *  submodule or a link. */
const trackedIn = async (main: string): Promise<string | null> => {
  const listed = await daemonGit(main, ['ls-files', '-z', '--', `:(icase)${CONFIG_DIR}`], { raw: true });
  if (!listed.ok) return `git could not say whether it tracks ${LOCAL}`;
  return listed.value.split('\0').some((path) => [CONFIG_DIR, LOCAL].includes(path.toLowerCase())) ? `git tracks ${LOCAL}` : null;
};
const standingLocal = async (checkout: string): Promise<Result<Local, string>> => {
  const main = projectOf(checkout);
  if (main === null) return err(NO_PLACE);
  const file = join(main, LOCAL), [dir, at, ...top] = await Promise.all([standing(join(main, CONFIG_DIR)), standing(file), standing(main), standing(join(main, '.git'))]);
  const why = notTheirs(dir, at, top);
  if (why !== null) return err(why);
  const shared = linked(dir, at) ?? await trackedIn(main);
  if (at === null) return ok({ main, file, text: null, settings: null, mode: NEW_FILE, shared });
  const text = (await standing(file, stat))?.isFile() === true ? await readFile(file, 'utf8') : null, settings = text === null ? null : objectFrom(text);
  return settings === null ? err(shared ?? `${LOCAL} is not valid JSON`) : ok({ main, file, text, settings, mode: at.mode & MODE_BITS, shared });
};
/** The file as it stands, or why no rule is read from it or kept in it. */
const localOf = async (checkout: string): Promise<Result<Local, string>> => {
  const read = await tryCatch(() => standingLocal(checkout));
  return read.ok ? read.value : err(`${LOCAL} could not be read: ${read.error.message}`);
};

const UNTRUSTED = 'your own CLI has no record that you trust this repository';
type Held<R = Rules> = { readonly rules: R; readonly said: readonly string[] };
/** One file's rules, less those that allow where `untrusted` says why none of them counts. */
const counted = (rules: Rules, untrusted: string | null): Held =>
  (untrusted === null || rules.allow.length === 0 ? { rules, said: [] } : { rules: { ...rules, allow: [] }, said: [`the rules ${untrusted}`] });
/** What `rules` holds that `base` does not. */
const beyond = (rules: Rules, base: Rules): Rules => {
  const more = (kind: keyof Rules): readonly string[] => rules[kind].filter((rule) => !base[kind].includes(rule));
  return { deny: more('deny'), ask: more('ask'), allow: more('allow') };
};
const COMMITTED = `in ${CONFIG_DIR}/${SETTINGS} that allow left out`;
/** The rules of the settings the repository commits: those that narrow, of the project's own copy and of the task's; those
 *  that allow, of the project's alone. The user's trust is of their repository, not of what a task wrote in its checkout. */
const committed = async (checkout: string, untrusted: string | null): Promise<Held> => {
  const main = projectOf(checkout), [project, task] = await Promise.all([main === null ? NO_RULES : repoRules(main, checkout), repoRules(checkout)]);
  const more = beyond(task, project), rules = joinedRules(project, { ...more, allow: [] }) ?? NO_RULES;
  if (untrusted !== null) return { rules: { ...rules, allow: [] }, said: project.allow.length + task.allow.length === 0 ? [] : [`the rules ${COMMITTED}: ${untrusted}`] };
  return { rules, said: more.allow.length === 0 ? [] : [`the rules ${COMMITTED} where the project’s own copy does not have them: ${String(more.allow.length)} in this task’s`] };
};
/** What a worker with no sandbox is held by beside the user's own settings: the repository's rules, and those the user saved for
 *  the project. Those that allow, in a file that is the repository's, count where the user's own CLI has their trust of it.
 *  `said`: which are not used, and why. */
export const openRules = async (checkout: string): Promise<Held<Rules | undefined>> => {
  const [local, trusted] = await Promise.all([localOf(checkout), userTrustsRepo(checkout)]), theirs = await committed(checkout, trusted ? null : UNTRUSTED);
  if (!local.ok) {
    const none = (await standing(join(projectOf(checkout) ?? checkout, LOCAL)).catch(() => null)) === null;
    return { rules: joinedRules(theirs.rules, NO_RULES), said: [...theirs.said, ...(none ? [] : [`the rules you saved for this project left out: ${local.error}`])] };
  }
  const { settings, shared } = local.value;
  const own = counted(rulesIn(settings ?? {}, checkout), trusted || shared === null ? null : `saved for this project that allow left out: ${shared}, and ${UNTRUSTED}`);
  return { rules: joinedRules(theirs.rules, own.rules), said: [...theirs.said, ...own.said] };
};

/** A rule as the CLI writes it in a settings file: a backslash and a parenthesis in what it covers are escaped. */
export const ruleText = ({ toolName, ruleContent }: { readonly toolName: string; readonly ruleContent?: string | undefined }): string =>
  (ruleContent === undefined ? toolName : `${toolName}(${ruleContent.replace(/[\\()]/gu, String.raw`\$&`)})`);

/** The rules the CLI would save for the project on an "always" there: none where it suggests anything else beside them. */
export const forProject = (updates: readonly PermissionUpdate[]): readonly string[] =>
  (updates.every((u) => u.type === 'addRules' && u.destination === 'localSettings') ? updates.flatMap((u) => ('rules' in u ? u.rules.map(ruleText) : [])) : []);

const allowIn = ({ settings }: Local): readonly unknown[] | null => {
  const permissions = settings?.['permissions'] ?? {}, allow = isObject(permissions) ? permissions['allow'] ?? [] : null;
  return Array.isArray(allow) ? allow : null;
};
const ignored = async ({ main }: Local): Promise<boolean> => (await daemonGit(main, ['check-ignore', '-q', '--', LOCAL])).ok;

/** Where an "always" would keep `rules`, or why it can keep them for the session alone. */
const placeFor = async (checkout: string, rules: readonly string[]): Promise<Result<Local, string>> => {
  const holds = holdingSecret(secretsKnown().map((k) => k.value));
  if (rules.some(holds)) return err('it looks like it holds a secret');
  if (rules.some((rule) => plainWords(signInsHidden(rule)) !== rule)) return err('a card cannot show all of it');
  const local = await localOf(checkout);
  if (!local.ok) return local;
  if (local.value.shared !== null) return err(local.value.shared);
  return allowIn(local.value) === null ? err(`permissions.allow in ${LOCAL} is not a list`) : local;
};
/** What a card says an "always" does: the rules, the file they go to, and the line git is told. */
export const keptAs = async (checkout: string, rules: readonly string[]): Promise<Result<string, string>> => {
  const place = await placeFor(checkout, rules);
  if (!place.ok) return place;
  return ok(`${rules.join(', ')}, saved in ${place.value.file}, which your own CLI reads too${await ignored(place.value) ? '' : '; your global git ignore file gets a line for that name'}`);
};

/** The user's own git ignore file, where git finds it. */
const ignoreFile = async (main: string): Promise<string> => {
  const named = await daemonGit(main, ['config', '--global', '--type=path', '--get', 'core.excludesFile']);
  if (named.ok && isAbsolute(named.value)) return named.value;
  const base = process.env['XDG_CONFIG_HOME'] ?? '';
  return join(isAbsolute(base) ? base : join(homedir(), '.config'), 'git', 'ignore');
};
const keptOutOfGit = async (local: Local): Promise<boolean> => {
  if (await ignored(local)) return true;
  const file = await ignoreFile(local.main), was = await readFile(file, 'utf8').catch(() => '');
  if (was.split('\n').includes(UNSEEN)) return false;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `\n${UNSEEN}\n`);
  return ignored(local);
};

/** What the file does not allow yet of `rules`. */
const missingIn = (local: Local, rules: readonly string[]): readonly string[] => { const allow = allowIn(local) ?? []; return [...new Set(rules)].filter((rule) => !allow.includes(rule)); };
/** The file replaced whole with `rules` added, or false, and left alone, where it is no longer as it was read. */
const added = async (local: Local, rules: readonly string[]): Promise<boolean> => {
  const { settings, file, mode, text } = local, permissions = settings?.['permissions'];
  const next = { ...settings, permissions: { ...(isObject(permissions) ? permissions : {}), allow: [...allowIn(local) ?? [], ...missingIn(local, rules)] } }, coming = `${file}.${randomUUID()}.tmp`;
  await mkdir(dirname(file), { recursive: true });
  try {
    await writeOwnFile(coming, `${JSON.stringify(next, null, INDENT)}\n`);
    await chmod(coming, mode);
    if (await readFile(file, 'utf8').catch(() => null) !== text) return false;
    await rename(coming, file);
    return true;
  } finally { await rm(coming, { force: true }); }
};
const TRIES = 2;
/** Read and replaced once more where the user's own CLI wrote the file meanwhile, so the rule it saved stays. */
const saved = async (checkout: string, rules: readonly string[], tries = TRIES): Promise<string | null> => {
  const place = await placeFor(checkout, rules);
  if (!place.ok) return place.error;
  if (missingIn(place.value, rules).length === 0) return null;
  // Kept out of git first: that takes a few git runs, and the file is read again after them.
  if (!await keptOutOfGit(place.value)) return `git would show ${LOCAL}`;
  const now = await placeFor(checkout, rules);
  if (!now.ok) return now.error;
  if (await added(now.value, rules)) return null;
  return tries > 1 ? saved(checkout, rules, tries - 1) : `${LOCAL} was being changed`;
};
let last: Promise<unknown> = Promise.resolve();
/** `rules` kept in the project's file, one "always" at a time; null once they are, else why they are not. */
export const saveRules = async (checkout: string, rules: readonly string[]): Promise<string | null> => {
  const mine = last.then(() => tryCatch(() => saved(checkout, rules)));
  last = mine;
  const said = await mine;
  return said.ok ? said.value : said.error.message;
};
