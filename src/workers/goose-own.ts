// A Goose tab with no sandbox runs on the user's own Goose folders, as Goose does in their terminal. Briefy's hook is in a
// plugin of the tab's checkout, which git leaves out and which goes when the tab's program ends. Goose records each plugin it
// finds in the user's config, so Briefy takes its own out of that record again.
import { randomUUID } from 'node:crypto';
import { rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { writeOwnerOnly, writeWholeWhile } from '../core/paths.js';
import { attempt, tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { shellQuoted } from '../core/shell-word.js';
import type { RoomDoor, RoomSpawn } from './adapter.js';
import { FACTS_DIR, FACTS_ENV } from './browser-asks.js';
import { daemonGit } from './daemon-git.js';
import { headFields } from './front-matter.js';
import { variablesOf } from './gemini-room.js';
import { GOOSE_READS } from './goose-calls.js';
import { configFile, isMissing, settingIn, startsOn } from './goose-providers.js';
import { LONGEST_S, REFUSES } from './hooks.js';
import { real } from './jail-paths.js';
import { startsAnew } from './opencode-own.js';
import { excludeOwnFiles, PLUGIN, PLUGIN_FOLDERS, PLUGIN_LINE, PLUGIN_NAME, PLUGINS, pluginsLinked } from './own-files.js';
import { isThere } from './own-links.js';
import { NeedsSandbox } from './own-start.js';
import type { Readied } from './room-door.js';
import { type EventMap, hooksFor, keptIn, readIn, roomWord, sameNames, textIn, writeMade } from './room-home.js';

/** Its events: the first CLI's names (`hooks/mod.rs HookEvent`), each as the room hears it. */
const EVENTS: EventMap = sameNames(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'SessionEnd']);
/** The file in a plugin that holds its hooks. */
export const HOOKS = join('hooks', 'hooks.json');

/** Briefy's hooks, as the `hooks/hooks.json` of a Goose plugin. */
export const pluginHooks = (facts: string): string =>
  JSON.stringify({ hooks: hooksFor(facts, EVENTS, (command, event, timeout) => [{ hooks: [{ type: 'command', command, timeout, ...(event === 'PreToolUse' ? { on_failure: REFUSES } : {}) }] }], { longestS: LONGEST_S }) });
/** The same in a checkout, where the user's own Goose and other tabs find the plugin too: it is for the tab that has this
 *  folder in its variable, and says nothing in any other Goose. */
export const checkoutHooks = (facts: string): string => {
  const others = `[ "$${FACTS_ENV}" = ${shellQuoted(facts)} ] || { cat >/dev/null; exit 0; }; `;
  return JSON.stringify({ hooks: hooksFor(facts, EVENTS, (command, event, timeout) => [{ hooks: [{ type: 'command', command: `${others}${command}`, timeout, ...(event === 'PreToolUse' ? { on_failure: REFUSES } : {}) }] }], { reads: GOOSE_READS, longestS: LONGEST_S }) });
};

const RECORD = 'plugins';
const indentOf = (line: string): number => line.search(/\S/u);
/** The lines of a YAML mapping without the entry whose key holds `key`. A long key has its value after a `:` of its own line. */
const cut = (lines: readonly string[], key: string): readonly string[] => {
  const at = lines.findIndex((line) => line.includes(key)), indent = indentOf(lines[at] ?? '');
  const next = lines.findIndex((line, n) => n > at && indentOf(line) <= indent && !line.trimStart().startsWith(':'));
  return [...lines.slice(0, at), ...(next < 0 ? [] : lines.slice(next))];
};

/** The user's Goose config with Briefy's `plugin` out of Goose's record, and all else as Goose left it: the very text from
 *  `before` the tab where nothing else changed. Null where the entry cannot be taken out alone. */
export const withoutPlugin = (config: string, { before, plugin }: { readonly before: string; readonly plugin: string }): string | null => {
  const read = headFields(config), record = read?.[RECORD];
  if (!isObject(record) || !(plugin in record)) return config;
  const others = Object.entries(record).filter(([path]) => path !== plugin);
  const wanted = Object.fromEntries(Object.entries(read ?? {}).flatMap(([key, value]) => (key !== RECORD ? [[key, value]] : others.length === 0 ? [] : [[key, Object.fromEntries(others)]])));
  const lines = cut(config.split('\n'), plugin);
  return [before, lines.join('\n'), lines.filter((line) => line !== `${RECORD}:`).join('\n')].find((text) => isDeepStrictEqual(headFields(text), wanted)) ?? null;
};

/** What a start put outside the tab's home, in a file of that home: what the next one takes back after a crash. */
const KEPT = 'briefy-goose.json';
const keptShape = z.object({
  /** The plugin's folder. Nothing but such a name is ever removed. */
  name: z.string().regex(PLUGIN_NAME),
  /** The user's config, and its text before the start. */
  config: z.string(), before: z.string(),
  /** The folders made for the plugin, from the checkout. */
  made: z.array(z.enum(PLUGIN_FOLDERS)).readonly(),
  /** The provider the start is on. */
  provider: z.string(),
}).readonly();
type Kept = z.infer<typeof keptShape>;
const keptOf = (home: string): Kept | null => keptShape.safeParse(keptIn(join(home, KEPT))).data ?? null;

/** How often the user's config is read again where Goose wrote it meanwhile. */
const READS = 5;
/** Takes the plugin out of the user's config. Whether nothing of it is left there. */
const unrecorded = async ({ config, before }: Kept, plugin: string): Promise<boolean> => {
  for (let n = 0; n < READS; n += 1) {
    const read = readIn(config);
    if (!read.ok) return isMissing(read.error);
    const text = read.value, next = withoutPlugin(text, { before, plugin });
    if (next === text || next === null) return next === text;
    const written = await tryCatch(() => writeWholeWhile(config, next, () => { const now = readIn(config); return now.ok && now.value === text; }));
    if (!written.ok) return false;
    if (written.value) return true;
  }
  return false;
};
/** Takes back what a start of the tab put outside its home. What is left there, as the row says it. */
export const takenBack = async ({ home, cwd }: { readonly home: string; readonly cwd: string }): Promise<readonly string[]> => {
  const kept = keptOf(home), root = real(cwd);
  if (kept === null) return [];
  const plugin = join(root, PLUGINS, kept.name);
  const removed = await pluginsLinked(root) === undefined && (await tryCatch(() => rm(plugin, { recursive: true, force: true }))).ok;
  // One that holds anything else stays.
  if (removed) for (const folder of [...kept.made].reverse()) await tryCatch(() => rmdir(join(root, folder)));
  const clean = await unrecorded(kept, plugin);
  await rm(join(home, KEPT), { force: true });
  return [...(removed ? [] : [`Briefy could not remove its Goose plugin, which does nothing outside this tab: ${plugin}`]), ...(clean ? [] : [`Briefy could not take its plugin out of \`plugins\` in ${kept.config}, where you can delete the entry ${plugin}`])];
};

/** Writes the plugin into the checkout, where nothing of git's or of Briefy's sees it. Throws where that cannot be. */
const lay = async ({ home, cwd, env, provider }: { readonly home: string; readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly provider: string }): Promise<void> => {
  const root = real(cwd), link = await pluginsLinked(root), config = configFile(env);
  if (link !== undefined) throw new NeedsSandbox(`${link} in this checkout is a link, and Briefy puts its Goose plugin in the checkout alone`);
  if (!(await excludeOwnFiles(root, [PLUGIN_LINE]))) throw new NeedsSandbox('Briefy could not have git leave its Goose plugin out of this checkout');
  const name = `${PLUGIN}${randomUUID()}`, made: (typeof PLUGIN_FOLDERS)[number][] = [];
  for (const folder of PLUGIN_FOLDERS) if (!(await isThere(join(root, folder)))) made.push(folder);
  // Before the plugin, so that whatever is there has its name here. A config may hold a tool server's secrets.
  // What a session in the sandbox left at that name may be a link, which a write would follow.
  await rm(join(home, KEPT), { recursive: true, force: true });
  await writeOwnerOnly(join(home, KEPT), JSON.stringify({ name, config, before: textIn(config) ?? '', made, provider } satisfies Kept));
  const written = attempt(() => { writeMade(join(root, PLUGINS, name, HOOKS), checkoutHooks(join(home, FACTS_DIR))); });
  // The project's own ignore files outrank Briefy's line.
  const why = !written.ok ? `Briefy could not write its Goose plugin into this checkout (${written.error.message})` : (await daemonGit(root, ['check-ignore', '-q', '--', join(PLUGINS, name, HOOKS)])).ok ? null : 'this project has git keep what is in .agents/plugins, and Briefy’s Goose plugin is no part of your work';
  if (why === null) return;
  await takenBack({ home, cwd });
  throw new NeedsSandbox(why);
};

/** Taken up again only where this start keeps its conversations. */
export const placed = <R extends Pick<RoomSpawn, 'session' | 'resume'> & { readonly own?: RoomSpawn['own'] | undefined }>(r: R, home: string): R => (startsAnew(home, r) ? { ...r, resume: false } : r);
const staysThere = (session: string, own: RoomSpawn['own']): string =>
  own === undefined ? `this is a new conversation: the one before stays in your own Goose, where \`goose session --resume --name ${session}\` in this folder opens it` : 'this is a new conversation: the one before stays with the sandbox it ran in and cannot be reached from this tab';
export const goosePrepared: NonNullable<RoomDoor['prepare']> = async ({ home, cwd, own, environment, opening = { session: '', resume: false, token: null } }) => {
  const left = await takenBack({ home, cwd }), start = placed({ ...opening, own }, home), stays = start.resume === opening.resume ? [] : [staysThere(opening.session, own)];
  if (own === undefined) return [...left, ...stays];
  const env = variablesOf(environment), on = await startsOn(env, start);
  if (!on.ok) throw new NeedsSandbox(on.error);
  await lay({ home, cwd, env, provider: on.value });
  return [...left, ...stays, 'Goose runs on your own settings and sign-ins, as in your terminal'];
};
/** The provider that the start was made ready for. */
export const providerOf = (home: string): string | null => keptOf(home)?.provider ?? null;

const WORD = 'GOOSE_MOIM_MESSAGE_FILE';
/** What a session on the user's own folders is started with: the room's word where the user has none in that place, and no
 *  question of Goose's about telemetry, which it would ask before it runs a hook. */
export const onOwnFolders = ({ home, environment }: Pick<Readied, 'home' | 'environment'>): Readonly<Record<string, string>> => {
  const env = variablesOf(environment), file = join(home, 'briefy.md'), unset = (key: string): boolean => { const said = settingIn(env, key); return said.ok && said.value === undefined; };
  writeMade(file, roomWord(home));
  return { ...(unset(WORD) ? { [WORD]: file } : {}), ...(unset('GOOSE_TELEMETRY_ENABLED') ? { GOOSE_TELEMETRY_OFF: '1' } : {}) };
};
