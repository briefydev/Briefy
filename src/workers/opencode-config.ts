// What a tab in the sandbox takes of the user's own setup for OpenCode or its fork Kilo: their settings, agents, commands,
// themes and screen settings, as text. What it leaves out is named, for the row.
import { constants } from 'node:fs';
import { access, cp, readdir, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { within } from '../core/files.js';
import { attempt, tryCatch } from '../core/result.js';
import { newer } from '../core/update-check.js';
import { isObject } from '../core/schema.js';
import { headFields } from './front-matter.js';
import type { Jail } from './jail.js';
import { real } from './jail-paths.js';
import { openedInside, removeLeft } from './jail-written.js';
import { jsoncOf } from './jsonc.js';
import { AGENT, COMMAND, FROM_FILE, picked, SCREEN, SETTINGS, type Take } from './opencode-keys.js';
import { foldersMade, keptIn, textIn, writeMade } from './room-home.js';

type Settings = Readonly<Record<string, unknown>>;
export type ForkCli = {
  /** The CLI, and its folder in the user's config folder. */
  readonly name: string;
  readonly called: string;
  /** The settings files it reads there, the later over the earlier. */
  readonly files: readonly string[];
  /** The one of them that is taken with its sign-ins, where it is plain JSON. */
  readonly whole: string | null;
  /** The provider a tab has a key for. */
  readonly login: string;
  /** Its folders in the user's home, which a tab does not read. */
  readonly homes: readonly string[];
  /** Whether it puts a file's text in its agents and commands too. */
  readonly fills: boolean;
  /** The first version that reads the config folder it is given in place of its own, or null. */
  readonly oneFolderFrom: string | null;
};

const MARK = '---';
const folderOf = ({ name }: Pick<ForkCli, 'name'>): string => join(homedir(), '.config', name);
/** Something of the user's setup that a tab has not: parts of a file by their path in it, or the file itself, and why. */
type Left = { readonly file: string; readonly parts: readonly string[] } | { readonly file: string; readonly why: string };
const NO_PARSE = 'does not parse';

const plainJson = (text: string): boolean => attempt((): unknown => JSON.parse(text)).ok;
const settingsIn = (text: string): Settings | null => {
  if (text.trim() === '') return {};
  const read = attempt(() => jsoncOf(text));
  return read.ok && isObject(read.value) ? read.value : null;
};
const instructionsIn = (settings: Settings): readonly string[] => {
  const listed = settings['instructions'];
  return Array.isArray(listed) ? listed.filter((each) => typeof each === 'string') : [];
};

const HOME = '~/';
const inHome = (at: string): string => (at.startsWith(HOME) ? join(homedir(), at.slice(HOME.length)) : at);
/** What a tab's sandbox lets it read. */
type TabReads = { readonly reads: (path: string) => boolean; readonly backend: Jail['backend'] };
/** The tab a setup is laid for. `version`: the CLI's. */
type Room = { readonly home: string; readonly cwd: string; readonly version?: string | undefined; readonly reads: TabReads['reads']; readonly jail: Pick<Jail, 'backend'> };
/** The folders bubblewrap puts its own in place of. */
const replaced = (): readonly string[] => ['/tmp', tmpdir(), `/run/user/${String(process.getuid?.() ?? 0)}`, process.env['XDG_RUNTIME_DIR'] ?? '', '/proc', '/dev'].filter((dir) => dir !== '').flatMap((dir) => [dir, real(dir)]);
const REFERENCE = /\{file:([^}]+)\}/gu;
/** Whether the CLI in the tab reads the file of a reference as it does in the user's terminal. */
const readable = async (at: string, { reads, backend }: TabReads): Promise<boolean> => {
  const path = inHome(at);
  if (at.includes('{') || !isAbsolute(path) || !reads(path)) return false;
  if (backend === 'bwrap' && [path, real(path)].some((each) => replaced().some((dir) => within(each, dir)))) return false;
  const file = await tryCatch(async () => { await access(path, constants.R_OK); return (await stat(path)).isFile(); });
  return file.ok && file.value;
};
const namedIn = (json: string): readonly string[] => [...json.matchAll(REFERENCE)].map(([, at = '']) => at);
/** For the values of one settings file: whether the tab can read every file that a value takes text from. */
const filledIn = async (settings: Settings, by: TabReads): Promise<(json: string) => boolean> => {
  const read = new Map(await Promise.all(namedIn(JSON.stringify(settings)).map(async (at) => [at, await readable(at, by)] as const)));
  return (json) => {
    const named = namedIn(json);
    return named.length === json.split(FROM_FILE).length - 1 && named.every((at) => read.get(at) === true);
  };
};

type Taken = { readonly settings: Settings; readonly left: readonly Left[] };
/** What a tab takes of one file, by the names it may (`take`). */
const takenOf = async (text: string, take: Take, { file, login, by }: { readonly file: string; readonly login: string; readonly by?: TabReads }): Promise<Taken> => {
  const settings = settingsIn(text);
  if (settings === null) return { settings: {}, left: [{ file, why: NO_PARSE }] };
  const { value, left } = picked(take, settings, { at: '', login, filled: by && await filledIn(settings, by) });
  return { settings: isObject(value) ? value : {}, left: left.length === 0 ? [] : [{ file, parts: left }] };
};
type FileTaken = Taken & { readonly file: string };
/** Each of the user's settings files as a tab in the sandbox has it, and what of it that tab has not. */
const settingsOf = async (cli: ForkCli, by: TabReads): Promise<readonly FileTaken[]> => {
  const taken: FileTaken[] = [];
  for (const file of cli.files) {
    const text = textIn(join(folderOf(cli), file));
    if (text !== null) taken.push({ file, ...await takenOf(text, file === cli.whole && plainJson(text) ? 'any' : SETTINGS, { file, login: cli.login, by }) });
  }
  return taken;
};

const WEB = /^https?:\/\//u, PATTERN = /[*?[{]/u;
/** Whether the CLI cannot be told of these instructions by a full path: it reads a pattern in the last part of one alone. */
const patterned = (at: string): boolean => !at.includes(FROM_FILE) && !isAbsolute(at) && !at.startsWith(HOME) && PATTERN.test(dirname(at));
/** Instructions of the project by their full path: a tab's CLI is told not to look in the project for its settings, and then
 *  looks for a relative path in its config folder alone. */
const placed = (settings: Settings, cwd: string): Settings => {
  if (!Array.isArray(settings['instructions'])) return settings;
  return { ...settings, instructions: instructionsIn(settings).filter((at) => !patterned(at)).map((at) => (WEB.test(at) || isAbsolute(at) || at.startsWith(HOME) || at.includes(FROM_FILE) ? at : join(cwd, at))) };
};
/** The folder a tab's CLI is given beside its own, and its own. */
const foldersIn = (home: string, { name }: Pick<ForkCli, 'name'>): { readonly given: string; readonly global: string } => ({ given: join(home, 'config'), global: join(home, 'xdg', name) });
/** Whether this version reads the folder it is given in place of its own. */
const oneFolder = ({ oneFolderFrom }: ForkCli, version: string | undefined): boolean => oneFolderFrom !== null && version !== undefined && !newer(oneFolderFrom, version);
/** **Lays each of the user's settings files under its own name**, so that the CLI puts them together as it does in their
 *  terminal: which list of instructions counts, and which rule comes after which. */
const laySettings = async (cli: ForkCli, taken: readonly FileTaken[], { home, cwd, version }: Pick<Room, 'home' | 'cwd' | 'version'>): Promise<void> => {
  const { given, global } = foldersIn(home, cli), to = oneFolder(cli, version) ? given : global;
  await Promise.all([given, global].flatMap((dir) => cli.files.map((file) => rm(join(dir, file), { force: true }))));
  for (const { file, settings } of taken) writeMade(join(to, file), JSON.stringify(placed(settings, cwd)));
};
/** Lays Briefy's own settings, which outrank the user's: in a file the CLI reads after all of theirs. */
export const layOurs = (cli: ForkCli & { readonly file: string }, { home, version, ours }: { readonly home: string; readonly version?: string | undefined; readonly ours: Settings }): void => {
  const { given } = foldersIn(home, cli), last = oneFolder(cli, version) ? join(given, cli.files.at(-1) ?? cli.file) : null;
  writeMade(last ?? join(given, cli.file), JSON.stringify({ ...(last === null ? {} : keptIn(last)), ...ours }));
};
export const isThere = async (path: string): Promise<boolean> => (await tryCatch(() => stat(path))).ok;
/** Those of `list` that `is` holds for, in their order. */
const only = async <T>(list: readonly T[], is: (one: T) => Promise<boolean>): Promise<readonly T[]> => {
  const held = await Promise.all(list.map(is));
  return list.filter((_, i) => held[i] === true);
};
const anyOf = async <T>(list: readonly T[], is: (one: T) => Promise<boolean>): Promise<boolean> => (await only(list, is)).length > 0;
/** The user's instructions that a tab cannot read. */
const unread = async (settings: Settings, reads: (path: string) => boolean): Promise<readonly string[]> => {
  const shut = async (at: string): Promise<boolean> => {
    if (WEB.test(at)) return false;
    if (patterned(at)) return true;
    const path = inHome(at);
    if (!isAbsolute(path)) return false;
    return PATTERN.test(basename(path)) ? !reads(dirname(path)) : !reads(path) && await isThere(path);
  };
  return only(instructionsIn(settings), shut);
};

/** The folders of text it reads from a config folder, the ending of their files, and what is taken of the head of each. */
const TEXTS: ReadonlyMap<string, { readonly ending: string; readonly head?: Take }> = new Map<string, { readonly ending: string; readonly head?: Take }>([
  ...['agent', 'agents', 'mode', 'modes'].map((name) => [name, { ending: '.md', head: AGENT }] as const),
  ...['command', 'commands'].map((name) => [name, { ending: '.md', head: COMMAND }] as const),
  ['themes', { ending: '.json' }],
]);
/** The screen's settings, by version. */
const SCREENS: readonly string[] = ['tui.json', 'tui.jsonc', 'cli.json'];
/** The folders of code, which a tab in the sandbox does not take. */
const LEFT: ReadonlyMap<string, readonly string[]> = new Map([['plugins', ['plugin', 'plugins']], ['skills', ['skill', 'skills']], ['tools', ['tool', 'tools']]]);

/** The head of a text between its `---` lines and what follows, as the CLI cuts it; null where it has one that is not closed
 *  or not YAML by its first line. */
const cut = (text: string): { readonly head: string; readonly rest: string } | null => {
  const body = text.startsWith('\uFEFF') ? text.slice(1) : text, line = body.indexOf('\n'), end = body.indexOf(`\n${MARK}`);
  if (!body.startsWith(MARK)) return { head: '', rest: body };
  if (line < 0 || end < 0 || body.slice(0, line).trim() !== MARK) return null;
  return { head: body.slice(line + 1, Math.max(line + 1, end)), rest: body.slice(end + 1 + MARK.length) };
};
/** An agent or a command as a tab has it: its text, null where nothing of it is taken, and what of it is left. */
const textOf = (text: string, take: Take, { file, cli }: { readonly file: string; readonly cli: ForkCli }): { readonly text: string | null; readonly left: readonly Left[] } => {
  if (cli.fills && text.includes(FROM_FILE)) return { text: null, left: [{ file, why: 'takes text from a file' }] };
  const parts = cut(text), read = parts === null ? null : headFields(parts.head);
  if (parts === null || read === null) return { text: null, left: [{ file, why: NO_PARSE }] };
  const { value, left } = picked(take, read, { at: '', login: cli.login });
  return left.length === 0 ? { text, left: [] } : { text: `${MARK}\n${JSON.stringify(value)}\n${MARK}${parts.rest}`, left: [{ file, parts: left }] };
};

/** The copied texts of a folder with only what a tab takes of each, and what is left. */
const headsLaid = async (cli: ForkCli, { name, at, head }: { readonly name: string; readonly at: string; readonly head: Take }): Promise<readonly Left[]> => {
  const left: Left[] = [];
  for (const file of (await readdir(at, { recursive: true, encoding: 'utf8' })).sort()) {
    if (!(await stat(join(at, file))).isFile()) continue;
    const own = textIn(join(at, file)) ?? '', taken = textOf(own, head, { file: `${name}/${file}`, cli });
    // The copy keeps the mode of its source, which may be read-only.
    if (taken.text !== own) await rm(join(at, file));
    if (taken.text !== null && taken.text !== own) writeMade(join(at, file), taken.text);
    left.push(...taken.left);
  }
  return left;
};
/** One folder of the user's texts laid in the tab, in place of the one there. */
const folderLaid = async (cli: ForkCli, name: string, to: string): Promise<readonly Left[]> => {
  const from = join(folderOf(cli), name), at = join(to, name), { ending, head } = TEXTS.get(name) ?? { ending: '.md' };
  await removeLeft(at);
  const text = async (path: string): Promise<boolean> => { const is = await tryCatch(() => stat(path)); return is.ok && (is.value.isDirectory() || extname(path) === ending); };
  if (!(await text(from))) return [];
  const copied = await tryCatch(() => cp(from, at, { recursive: true, dereference: true, filter: text }));
  if (!copied.ok) {
    await removeLeft(at);
    return [{ file: name, why: 'cannot be read' }];
  }
  // A copy of a folder the user keeps read-only is read-only too.
  await openedInside(at);
  return head === undefined ? [] : headsLaid(cli, { name, at, head });
};
const screenLaid = async (cli: ForkCli, name: string, to: string): Promise<readonly Left[]> => {
  await removeLeft(join(to, name));
  const text = textIn(join(folderOf(cli), name));
  if (text === null) return [];
  const { settings, left } = await takenOf(text, SCREEN, { file: name, login: cli.login });
  writeMade(join(to, name), JSON.stringify(settings));
  return left;
};
/** What each gives, once all of them have ended, so that none still writes as the first failure is answered. */
const allLaid = async <T>(work: readonly Promise<T>[]): Promise<readonly T[]> => {
  await Promise.allSettled(work);
  return Promise.all(work);
};
const laid = async (cli: ForkCli, to: string): Promise<readonly Left[]> => {
  foldersMade(to);
  const left = await allLaid([...[...TEXTS.keys()].map((name) => folderLaid(cli, name, to)), ...SCREENS.map((name) => screenLaid(cli, name, to))]);
  return left.flat();
};

const FILES_NAMED = 3;
/** What is left as the row says it: files that miss the same are said together, by their number where they are many. */
const said = (left: readonly Left[]): readonly string[] => {
  const files = new Map<string, readonly string[]>();
  for (const each of left) {
    const what = 'parts' in each ? `${each.parts.map((part) => `\`${part}\``).join(', ')} in ` : `, which ${each.why}`;
    files.set(what, [...(files.get(what) ?? []), `\`${each.file}\``]);
  }
  return [...files].map(([what, names]) => {
    const named = names.length > FILES_NAMED ? `${String(names.length)} files` : names.join(' and ');
    return what.startsWith(',') ? `${named}${what}` : `${what}${named}`;
  });
};

const holds = async (dir: string): Promise<boolean> => { const found = await tryCatch(() => readdir(dir)); return found.ok && found.value.length > 0; };
/** Whether a folder holds something of the user's setup, and not only what the CLI keeps there of its own. */
const setUp = async (cli: ForkCli, dir: string): Promise<boolean> => await anyOf(cli.files, (file) => isThere(join(dir, file))) || anyOf([...TEXTS.keys(), ...[...LEFT.values()].flat()], (name) => holds(join(dir, name)));
/** Lays the user's settings, agents, commands, themes and screen settings in the home of a tab in the sandbox. What its row says
 *  is left out of their setup. */
export const laySetup = async (cli: ForkCli, room: Room): Promise<readonly string[]> => {
  const { home, reads, jail: { backend } } = room;
  const from = folderOf(cli), folders = (await only([...LEFT], ([, names]) => anyOf(names, (name) => holds(join(from, name))))).map(([what]) => what);
  const theirs = (await only(cli.homes, (name) => setUp(cli, join(homedir(), name)))).map((name) => `\`~/${name}\``);
  // The screen reads its themes from the XDG folder alone.
  const { given, global } = foldersIn(home, cli), [texts] = await allLaid([given, global].map((to) => laid(cli, to)));
  const settings = await settingsOf(cli, { reads, backend });
  await laySettings(cli, settings, room);
  const shut = await Promise.all(settings.map((each) => unread(each.settings, reads))), instructions = [...new Set(shut.flat())].map((at) => `\`${at}\``);
  const left = [...folders, ...theirs, ...said([...(texts ?? []), ...settings.flatMap((each) => each.left)]), ...(instructions.length === 0 ? [] : [`the instructions ${instructions.join(', ')}`])];
  return left.length === 0 ? [] : [`left out of your ${cli.called} setup in this tab: ${left.join(', ')}`];
};
