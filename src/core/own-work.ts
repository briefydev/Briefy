// The switch for the user's own work: whether what they type at this machine runs as them, with no sandbox, or in it as
// all other work does. It is set only from Briefy's own terminal on this machine, for one project or for every one.
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { keepSetting, writeConfig } from './config.js';
import { log } from './log.js';
import { paths, writeWhole } from './paths.js';
import { repoIdOf, underHome } from './repo.js';
import { err, ok, tryCatch, type Result } from './result.js';
import { wordOf } from './schema.js';
import { EVERY, holdChange, ownWorkKept, ownWorkLoosens, ownWorkOpens, patched, settingIn, type OwnWorkHeld, type OwnWorkSet } from './setting.js';

type Kept = OwnWorkSet['own'];
/** What each value is called wherever the user types it: `default` keeps none. */
const WORDS = new Map<string, Kept>([['sandbox', 'sandbox'], ['no-sandbox', 'open'], ['default', null]]);
const TYPED = [...WORDS.keys()].join('|');
const SAID: Readonly<Record<NonNullable<Kept>, string>> = { sandbox: 'in the sandbox', open: 'no sandbox' };
const saidOf = (own: Kept): string => (own === null ? 'the default' : SAID[own]);

export const OWN_WORK_HERE = `your own work’s sandbox is set in Briefy’s own terminal on this machine: /settings own-work ${TYPED}`;
const USAGE = `usage: /settings own-work ${TYPED} [here]`;

/** Why a line of the user's own, or a turn on their work, is answered in the sandbox. */
export const SET_TO_SANDBOX = 'your own work is set to run there (/settings own-work)';

/** What the setting does not reach. `chat`: the CLI this chat runs its commands in as the user, or '' where the setting covers it. */
export const notCovered = (chat = ''): string =>
  `not covered: the commands of a chat on the installed Codex CLI, Cursor or Copilot, and ! lines, which run as you${chat === '' ? '' : ` · this chat runs its commands as you in ${chat}; the switch does not change that`}`;

const BY_DEFAULT = 'lines to the chat on your plan’s own CLI, the tasks your lines start there or in a chat on the installed Codex CLI, Cursor or Copilot, tasks you file yourself and agents’ tabs run as you, with no sandbox, where the agent can';
/** Where it stands, in a sentence, and the line that changes it. A word a newer daemon sent is said as it came. */
export const ownWorkSaid = (held: OwnWorkHeld, chat?: string): string => {
  if (held === null) return `the default: ${BY_DEFAULT} · keep it in the sandbox: /settings own-work sandbox · ${notCovered(chat)}`;
  const [where, back] = held.here ? ['for this project', 'as every project is: /settings own-work default here'] : ['for every project', 'back to the default: /settings own-work default'];
  const how = held.value === 'sandbox' ? 'run in the sandbox' : held.value === 'open' ? 'run as you, with no sandbox, on the agents that can' : `are set to ${wordOf(held.value)}, which this Briefy does not know`;
  return `your chat lines, tasks and tabs ${how}, ${where} · ${back} · ${notCovered(chat)}`;
};

/** The words after `/settings own-work`: null to read it, or what to set. */
export const ownWorkAsked = (rest: readonly string[]): Result<OwnWorkSet | null, string> => {
  const [word, where, ...more] = rest;
  if (word === undefined) return ok(null);
  const own = WORDS.get(word);
  return own === undefined || more.length > 0 || (where !== undefined && where !== 'here') ? err(USAGE) : ok({ own, here: where === 'here' });
};

/** The projects one set for every project does not change, each by name. */
const exceptions = (): string => {
  const kept = ownWorkKept().map(({ repo, value }) => `${underHome(repo, homedir())} (${SAID[value]})`);
  return kept.length === 0 ? '' : ` but those that keep their own setting: ${kept.join(', ')}`;
};

const applies = (own: Kept): string => {
  if (own === 'sandbox') return 'work running with no sandbox goes on in it';
  return `${own === null ? `${BY_DEFAULT}; that ` : ''}applies to your next chat line, and to each task of yours when it next starts; work begun while this was off stays in the sandbox`;
};

/** Where the file could not be rid of a setting that was another project's: the next open there drops the one it keeps. */
const unsettled = new Set<string>();
/** Said where a project's own lack of a sandbox is dropped when its folder is next opened: nothing tells it from another there. */
const unmarked = (repo: string): string => {
  if (unsettled.has(repo)) return ' · Briefy could not write its settings file when this project was opened, so this lasts only until the folder is next opened';
  const id = repoIdOf(repo);
  return id.ok && id.value !== null ? '' : ' · Briefy has no mark in this project’s git config, so this lasts only until the folder is next opened after a restart';
};

/** What was set, and what holds now: a project that keeps none follows every project's. */
const answerOf = (repo: string, { own, here }: OwnWorkSet): string => {
  if (!here) return `${saidOf(own)}, for every project${exceptions()} · ${applies(own)}`;
  if (own !== null) return `${saidOf(own)}, for this project · ${applies(own)}${own === 'open' ? unmarked(repo) : ''}`;
  const every = settingIn('ownWork', EVERY)?.value ?? null;
  return `this project keeps no setting of its own now, and follows every project: ${saidOf(every)} · ${applies(every)}`;
};

/** The newest change of each scope: one saved after a newer was made is not held over it. */
const newest = new Map<string, symbol>();
const madeOf = (scope: string): symbol => { const mine = Symbol(scope); newest.set(scope, mine); return mine; };
/** Kept in the file, then held where no newer change was made meanwhile; answers whether it was. */
const saved = async (scope: string, ownWork: Kept, path?: string): Promise<Result<boolean, string>> => {
  const mine = madeOf(scope), kept = await keepSetting(scope, { ownWork }, path);
  if (!kept.ok) return err(`not saved — ${kept.error}`);
  const holds = newest.get(scope) === mine;
  if (holds) holdChange(scope, { ownWork });
  return ok(holds);
};
/** Held at once, then kept in the file: what puts work in the sandbox holds though it cannot be saved. */
const keepNow = (scope: string, ownWork: Kept, path?: string): Promise<Result<boolean, string>> => {
  holdChange(scope, { ownWork });
  return saved(scope, ownWork, path);
};
/** Held only once it is kept in the file: what takes the sandbox off. */
const keepFirst = async (scope: string, ownWork: Kept, path?: string): Promise<Result<boolean, string>> => {
  const kept = await saved(scope, ownWork, path);
  return kept.ok && !kept.value ? err('not applied — it was changed again meanwhile, and that holds now; this one is in the file, and applies when Briefy next starts unless the later one is saved too') : kept;
};

type Setter = { readonly repo: string; readonly moves?: ((on: string, why: (taskId: string) => string) => unknown) | undefined; /** As `notCovered` takes it. */ readonly chat?: string };
/** Whether `scope` is at the sandbox from here on. What loosens is held only once it is saved, so it is not read yet. */
const sandboxes = (scope: string, { loosens }: { readonly loosens: boolean }): boolean => !loosens && !ownWorkOpens(scope);
/** Set, and followed at once by what runs (`moves`) where it puts work in the sandbox. */
export const setOwnWork = async (o: Setter, { own, here }: OwnWorkSet, path: string = paths.config): Promise<Result<string, string>> => {
  if (here && o.repo === EVERY) return err('this folder is not a project yet, so it keeps no setting of its own: leave out `here` to set it for every project');
  const scope = here ? o.repo : EVERY, loosens = ownWorkLoosens(scope, own);
  const saving = (loosens ? keepFirst : keepNow)(scope, own, path);
  if (sandboxes(scope, { loosens })) o.moves?.('', () => '');
  const kept = await saving;
  if (!kept.ok) return err(`your own work: ${kept.error}${loosens ? '' : ' · it applies all the same, until Briefy restarts'}`);
  return ok(`your own work: ${answerOf(o.repo, { own, here })} · ${notCovered(o.chat)}`);
};

/** Held at its new path at once. The log says where the file did not take it, as it then ends with this run of Briefy. */
const carried = async (to: string, own: NonNullable<Kept>, path?: string): Promise<void> => {
  const kept = await keepNow(to, own, path);
  if (!kept.ok) log(`${to}: its setting for the user's own work, taken along from another path, holds only until Briefy restarts: ${kept.error}`);
};

/** A project made for a line keeps the sandbox the folder it was typed in is set to, and never the lack of one: a line from
 *  anywhere can make one. */
export const carrySandbox = async (from: string, to: string, path?: string): Promise<void> => {
  const held = settingIn('ownWork', from);
  if (held?.here === true && held.value === 'sandbox') await carried(to, 'sandbox', path);
};

const opensItself = (repo: string): boolean => { const held = settingIn('ownWork', repo); return held?.here === true && held.value === 'open'; };
/** The setting a project keeps for itself, kept at its new path as well. One kept there already stands, unless this one is the sandbox. */
export const carryOwnWork = async (from: string, to: string, path?: string): Promise<void> => {
  await carrySandbox(from, to, path);
  if (opensItself(from) && settingIn('ownWork', to)?.here !== true) await carried(to, 'open', path);
};

/** Holds no setting of `repo`'s own that takes the sandbox off, for as long as Briefy runs: whose folder it is could not be read. */
export const holdNoOpen = (repo: string): void => {
  madeOf(repo);
  if (opensItself(repo)) holdChange(repo, { ownWork: null });
};

/** A path whose project is gone, or was not seen before, keeps no setting that takes the sandbox off: it was another's.
 *  The file is asked, not what is held: the two differ where a folder could not be read or a change not saved.
 *  Answers whether the file keeps none now. */
export const leaveOwnWork = async (repo: string, path: string = paths.config): Promise<boolean> => {
  holdNoOpen(repo);
  const left = await writeConfig(path, ({ prefer }) => (prefer[repo]?.ownWork === 'open' ? { prefer: patched(prefer, repo, { ownWork: null }) } : null));
  if (!left.ok) log(`${repo}: its setting for the user's own work could not be taken out of ${path} — ${left.error}`);
  unsettled[left.ok ? 'delete' : 'add'](repo);
  return left.ok;
};

const TOLD = 'own-tasks-told';
/** Once per home, at the daemon's start: what runs as the user, and the line that turns it off. Null where they were told, or set it off. */
export const sayOwnWorkOnce = async (o: { readonly home: string }): Promise<string | null> => {
  const mark = join(o.home, TOLD);
  if (settingIn('ownWork', EVERY)?.value === 'sandbox' || (await tryCatch(() => access(mark))).ok) return null;
  const line = `Your own work at this machine now runs as you, with your logins and no sandbox, where the agent can. Your tasks run without asking. A mistake can then change or delete any file you can; in a project you do not trust, use /mode manual or the sandbox. /mode manual, typed in a project in Briefy’s own terminal here, makes them ask there, and a mode set there before stays as it is. This is so for lines to the chat on your plan’s own CLI, the tasks your lines start there or in a chat on the installed Codex CLI, Cursor or Copilot, tasks you file yourself and agents’ tabs you open; a tab asks as its own CLI does. Work from anywhere else stays in the sandbox, and a task filed before this start stays where it was. To keep all of it in the sandbox: /settings own-work sandbox · ${notCovered()}.`;
  const marked = await tryCatch(() => writeWhole(mark, `${new Date().toISOString()}\n`));
  return marked.ok ? line : `${line} This is said again at the next start: ${marked.error.message}`;
};
