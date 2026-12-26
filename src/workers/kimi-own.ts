// A Kimi tab with no sandbox runs on the user's own Kimi home, as Kimi does in their terminal. Kimi loads plugins from one list
// of the user's alone, for every Kimi on the machine: so Briefy's is in it only while such a tab is open, and says nothing in a
// Kimi that Briefy did not start.
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { readFile, rm } from 'node:fs/promises';
import { z } from 'zod';
import { attempt, tryCatch } from '../core/result.js';
import { heldConfig, writeConfig } from '../core/config.js';
import { entryCut, entryPut, type ListPath } from '../core/json-place.js';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { isObject } from '../core/schema.js';
import { shellQuoted } from '../core/shell-word.js';
import type { RoomDoor, RoomPermit, RoomSpawn } from './adapter.js';
import { NO_RULES } from './claude-settings.js';
import { configNow } from './codex-own.js';
import { sectionOf } from './gemini-own.js';
import { variablesOf } from './gemini-room.js';
import { answerJson, type HookDialect } from './hooks.js';
import { real } from './jail-paths.js';
import { lastRan } from './kimi-record.js';
import { lend, lentBack, type Lent, type LentEntry } from './lent-entry.js';
import { placed } from './opencode-own.js';
import { NeedsSandbox, UNASKED } from './own-start.js';
import type { Readied } from './room-door.js';
import { asRoom, type EventMap, hooksFor, roomWord, sameNames, textField, textIn, writeMade } from './room-home.js';
import type { SessionReads } from './session-calls.js';
import { fieldOf, searchCalls } from './tool-calls.js';

/** Its events: the first CLI's names (`docs/en/customization/hooks.md`), each as the room hears it. */
export const EVENTS: EventMap = sameNames(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd']);
/** The most seconds Kimi's schema takes for a hook. */
export const LONGEST_CALL_S = 600;
/** The hook of a call ends its own wait before that. */
const ENDS_S = 595;

/** Kimi's payload is the first CLI's but for the name of a call's id. */
export const KIMI_DIALECT: HookDialect = {
  read: (event, raw) => asRoom(event, raw, event === 'PreToolUse' ? { tool_use_id: textField(raw, 'tool_call_id') } : {}),
  answer: answerJson,
};

const FILES: ReadonlyMap<string, 'read' | 'edit'> = new Map([['Read', 'read'], ['ReadMediaFile', 'read'], ['Write', 'edit'], ['Edit', 'edit']]);
const callsIn: SessionReads['callsIn'] = (tool, input) => {
  if (tool === 'Grep') return searchCalls(input, { path: 'path', files: 'glob' });
  const command = tool === 'Bash' ? fieldOf(input, 'command') : null, from = fieldOf(input, 'cwd'), kind = FILES.get(tool), path = fieldOf(input, 'path');
  if (command !== null) return [{ kind: 'shell', command, asYou: true, ...(from === null ? {} : { from }) }];
  return kind === undefined || path === null ? [] : [{ kind, path }];
};
/** Kimi's hooks may refuse a call and not ask, so Briefy asks on its own card. */
export const KIMI_READS: SessionReads = { callsIn, refusesLate: true, hookEndsS: ENDS_S };

/** Names the folder of the tab's own hooks. */
const HOOKS = 'BRIEFY_KIMI_HOOKS';
const PLUGIN = 'briefy-tab', INSTALLED = '2026-10-10T00:00:00.000Z';
const homeOf = (env: NodeJS.ProcessEnv): string => { const named = env['KIMI_CODE_HOME'] ?? ''; return named === '' ? join(homedir(), '.kimi-code') : named; };
/** One place for the tabs of every Briefy here: a Kimi goes on with the hooks it loaded, whichever tab ended meanwhile. */
const pluginRoot = (): string => join(paths.home, 'kimi-plugin');
/** The hook of an event, for whichever tab its Kimi is of. One of a call that ends in any other way than by itself refuses it. */
const commandOf = (event: string): string =>
  `[ -n "$${HOOKS}" ] || { cat >/dev/null; exit 0; }; /bin/sh "$${HOOKS}/${event}" "$PPID"${event === 'PreToolUse' ? ' || exit 2' : ''}`;
export const writePlugin = (): void => {
  const hooks = Object.keys(EVENTS).map((event) => ({ event, command: commandOf(event), timeout: LONGEST_CALL_S }));
  writeMade(join(pluginRoot(), 'kimi.plugin.json'), JSON.stringify({ name: PLUGIN, version: '1.0.0', description: 'Briefy’s hooks for its Kimi tabs', hooks }));
};

/** Kimi's own mark of a path. */
const MARK_CHARS = 12, markOf = (path: string): string => createHash('sha256').update(path).digest('hex').slice(0, MARK_CHARS);
const IN: ListPath = ['plugins'];
const isOurs = z.object({ id: z.literal(PLUGIN), enabled: z.boolean().optional() });
const ours = (item: unknown): boolean => isOurs.safeParse(item).success;
const entryOf = (): string => { const root = pluginRoot(); return JSON.stringify({ id: PLUGIN, root, source: 'local-path', enabled: true, installedAt: INSTALLED, updatedAt: INSTALLED, originalSource: root }); };
/** A list of Briefy's making. Its spaces tell it from one of the user's that is empty, which stays. */
const made = (): string => entryPut('{  "version":1  }', IN, { entry: entryOf(), ours }) ?? '';
const listIn = (text: string): Readonly<Record<string, unknown>> | null => { const file = attempt((): unknown => JSON.parse(text)); return file.ok && isObject(file.value) ? file.value : null; };
/** The user's list of plugins, with Briefy's in it while a tab needs it. */
export const kimiPlugin = (home: string): LentEntry => ({
  cli: home === join(homedir(), '.kimi-code') ? 'kimi' : `kimi-${markOf(home)}`,
  file: join(home, 'plugins', 'installed.json'),
  put: (text) => (text === null ? made() : listIn(text)?.['version'] === 1 ? entryPut(text, IN, { entry: entryOf(), ours }) ?? undefined : undefined),
  cut: (text) => (text === made() ? null : entryCut(text, IN, ours) ?? undefined),
});
const switchedOff = (text: string): boolean => {
  const plugins = listIn(text)?.['plugins'];
  return Array.isArray(plugins) && plugins.some((each) => isOurs.safeParse(each).data?.enabled === false);
};

const asksOf = (file: string): string => `May Briefy keep one plugin in the list of your own Kimi (${file}) while a Kimi tab is open here?`;
const REACH = 'With it Briefy can ask you before a command publishes, a secret is read or your files are deleted. It is taken out afterwards. Outside Briefy, Kimi loads it too, but it does nothing there. Your sign-in, settings and own plugins stay as they are. After a no, Kimi tabs run in Briefy’s sandbox. Asked once.';
const ANSWERS = { allow: 'add it', deny: 'leave my Kimi as it is' } as const;
const answer = async (): Promise<string | undefined> => (await heldConfig(paths.config)).hookIn['kimi'];
/** One after another, so a tab opened beside another finds the answer given there. */
let last: Promise<unknown> = Promise.resolve();
const inTurn = <T>(step: () => Promise<T>): Promise<T> => { const mine = last.then(step, step); last = mine; return mine; };
/** Why there is no yes of the user's to that, or null: their one answer for this machine, asked for where there is none. */
const refusedBy = async (file: string, ask: RoomPermit | undefined): Promise<string | null> => {
  const kept = await answer() ?? await ask?.({ tool: 'Kimi', input: { file_path: file }, what: asksOf(file), blastRadius: REACH, reversible: true }, new AbortController().signal, { here: true, answers: ANSWERS }) ?? null;
  if (kept === null) return 'Briefy has no answer from you yet on whether it may add its plugin to your Kimi, and asks again with the next Kimi tab';
  const yes = kept === 'yes' || kept === 'allow';
  if (kept === 'allow' || kept === 'deny') {
    const saved = await writeConfig(paths.config, (now) => ({ hookIn: { ...now.hookIn, kimi: yes ? 'yes' : 'no' } }));
    if (!saved.ok) { log(`the answer on Briefy’s plugin in Kimi was not saved: ${saved.error}`); return `your answer on Briefy’s plugin in your Kimi could not be saved (${saved.error})`; }
  }
  return yes ? null : 'you chose to leave your Kimi’s plugins as they are (the hookIn setting in Briefy’s config.json)';
};

const MANAGED = process.platform === 'darwin' ? '/Library/Application Support/Kimi/Code' : '/etc/kimi/code';
/** Why an organization's policy would keep Briefy's hook from running, or null. */
const policyBox = (folder: string): string | null => {
  const policy = configNow(join(folder, 'policy.toml')), off = sectionOf(policy, 'hooks')['disabled'];
  const only = [sectionOf(policy, 'hooks'), sectionOf(policy, 'plugins')].some((section) => section['allow_managed_only'] === true);
  if (only) return `your organization has Kimi run only the organization’s hooks, ${UNASKED}`;
  return Array.isArray(off) && off.includes('PreToolUse') ? `your organization has turned off the hooks of Kimi’s calls, ${UNASKED}` : null;
};
/** Whether the user's own Kimi has something to run on. Its config names a provider from a sign-in on until a sign-out. */
const paysOwn = (env: NodeJS.ProcessEnv): boolean => {
  const config = configNow(join(homeOf(env), 'config.toml'));
  return (env['KIMI_MODEL_NAME'] ?? '') !== '' || ['providers', 'models'].some((name) => Object.keys(sectionOf(config, name)).length > 0);
};
const ON_KEY = 'your own Kimi has no sign-in and no provider, so this tab runs on the key you gave Briefy, which is used in the sandbox alone; sign in to Kimi in your terminal, and a new Kimi tab runs without the sandbox';
/** With nobody to ask, a missing answer keeps no start in the sandbox by itself: the start looks again (`prepare`). */
export const boxesUnder = (managed: string): NonNullable<RoomDoor['boxes']> => async ({ env, ask, keyed }) => {
  const why = policyBox(managed) ?? (keyed === true && !paysOwn(env) ? ON_KEY : null);
  if (why !== null || (ask === undefined && await answer() === undefined)) return why;
  const looks = (): Promise<string | null> => refusedBy(kimiPlugin(homeOf(env)).file, ask);
  return ask === undefined ? looks() : inTurn(looks);
};

/** What each tab has lent to the user's list, by its home, and how Briefy learns which call ran last there. */
type Tab = { readonly lent: Lent; readonly file: string; readonly ran: ReturnType<typeof lastRan> };
const tabs = new Map<string, Tab>();
/** Takes Briefy's plugin out of the list with the last tab. What is left there, as the row says it. */
const takenBack = async ({ home }: Pick<Readied, 'home'>): Promise<readonly string[]> => {
  const tab = tabs.get(home);
  if (tab === undefined) return [];
  tabs.delete(home);
  const out = await tab.lent.close();
  return out.ok ? [] : [`Briefy could not take its plugin out of ${tab.file}, where it does nothing outside Briefy: ${out.error}`];
};

/** Takes out what a Briefy that ended without a word left in the user's list: why where it could not, or null. */
export const leftInKimi = async (): Promise<string | null> => {
  const entry = kimiPlugin(homeOf(process.env)), out = await lentBack(entry);
  return out.ok ? null : `Briefy’s plugin is still in ${entry.file}, where it does nothing outside Briefy: ${out.error}`;
};

const scriptsIn = (home: string): string => join(home, 'kimi-hooks');
/** News of a Kimi that a command of the tab started is not the tab's: the tab's own is the first to tell anything. Its calls
 *  are asked about all the same. */
const ofTheTab = (home: string): string => { const file = shellQuoted(join(scriptsIn(home), 'pid')); return `[ -f ${file} ] || printf '%s' "$1" >${file}; [ "$(cat ${file})" = "$1" ] || { cat >/dev/null; exit 0; }; `; };
const writeHooks = ({ home, facts }: Pick<Readied, 'home' | 'facts'>): void => {
  // Kimi hands it to its model from 2.9 on. A prompt's hook says it to older ones too, and some of those then lose replies.
  const word = join(scriptsIn(home), 'word.json');
  writeMade(word, JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: roomWord(home) } }));
  for (const [event, command] of Object.entries(hooksFor(facts, EVENTS, (each) => each, { reads: KIMI_READS, longestS: LONGEST_CALL_S }))) {
    const news = event === 'PreToolUse' ? command : `${ofTheTab(home)}${command}`;
    writeMade(join(scriptsIn(home), event), event === 'SessionStart' ? `(${news}) >/dev/null 2>&1; cat ${shellQuoted(word)}\n` : `${news}\n`);
  }
};
/** What a tab on the user's own home is started with. */
export const onOwnHome = (o: Pick<Readied, 'home' | 'facts'>): Readonly<Record<string, string>> => {
  writeHooks(o);
  return { [HOOKS]: scriptsIn(o.home), KIMI_CODE_NO_AUTO_UPDATE: '1' };
};

/** What the row says of a conversation that this start leaves where it is. */
const leftThere = ({ session, resume, own }: Pick<RoomSpawn, 'session' | 'resume'> & { readonly own: RoomSpawn['own'] | undefined }, home: string): readonly string[] =>
  placed({ session, resume, ...(own === undefined ? {} : { own }) }, home).resume === resume ? [] : [own === undefined ? `this is a new conversation: the one before stays in your own Kimi, where \`kimi --session ${session}\` in this folder opens it` : 'this is a new conversation: the one before stays in the sandbox and cannot be opened here'];
const prepare: NonNullable<RoomDoor['prepare']> = async ({ home, own, environment, opening }) => {
  const said = [...await takenBack({ home }), ...leftThere({ session: opening?.session ?? '', resume: opening?.resume === true, own }, home)];
  if (own === undefined) return said;
  const theirs = homeOf(variablesOf(environment)), entry = kimiPlugin(theirs), why = await refusedBy(entry.file, undefined);
  if (why !== null) throw new NeedsSandbox(why);
  await rm(join(scriptsIn(home), 'pid'), { force: true });
  writePlugin();
  const lent = await lend(entry);
  if (!lent.ok) throw new NeedsSandbox(`Briefy could not add its plugin to ${entry.file} (${lent.error})`);
  tabs.set(home, { lent: lent.value, file: entry.file, ran: lastRan(join(theirs, 'sessions'), Date.now()) });
  const list = await tryCatch(() => readFile(entry.file, 'utf8'));
  if (list.ok && switchedOff(list.value)) { await takenBack({ home }); throw new NeedsSandbox(`Briefy’s plugin is switched off in your Kimi, whose Plugins list turns it on, ${UNASKED}`); }
  return [...said, 'Kimi runs on your own settings and sign-in, as in your terminal'];
};

const MAY_NOT = 'so here Briefy may not ask before a push, a publish, a read of a secret or a deletion of your files';
const OFF = `Briefy’s plugin is switched off in your Kimi, ${MAY_NOT}; its Plugins list turns it on, and Kimi’s reload then loads it here`;
const LOST = `Kimi ran a call here that Briefy’s hook did not tell of, ${MAY_NOT}; Kimi’s reload in this tab loads it again`;
/** Another Kimi writes the list without a plugin it did not know, so Briefy puts its own back, for this Kimi reads the list again
 *  at a reload. */
const hookOff: NonNullable<RoomDoor['hookOff']> = async ({ home, heard, session }) => {
  const tab = tabs.get(home);
  if (tab === undefined) return null;
  const back = await tab.lent.back(), list = await tryCatch(() => readFile(tab.file, 'utf8'));
  if (list.ok && switchedOff(list.value)) return OFF;
  const last = await tab.ran(session());
  if (last !== null && !heard.has(last)) return LOST;
  return back.ok ? null : `Briefy’s plugin is not in ${tab.file} any more and could not be put back (${back.error}), so after Kimi’s reload here Briefy may not ask first`;
};

/** The most characters of a folder's name in the name of its file. */
const NAME_CHARS = 40;
const trimmed = (text: string): string => { let from = 0, to = text.length; while (text[from] === '-') from += 1; while (to > from && text[to - 1] === '-') to -= 1; return text.slice(from, to); };
/** Kimi keeps a yes in a file by the folder's name and place, and asks where there is none. */
const trust: NonNullable<RoomDoor['trust']> = ({ cwd, env }) => {
  const home = homeOf(env), at = real(cwd), name = trimmed(trimmed(basename(at).toLowerCase().replaceAll(/[^a-z0-9._-]+/gu, '-')).slice(0, NAME_CHARS));
  if (sectionOf(configNow(join(home, 'config.toml')), 'workspace')['require_trust'] === false) return 'trusted';
  return textIn(join(home, 'workspace-trust', `wd_${name}_${markOf(at)}`)) === null ? 'asks' : 'trusted';
};

const own: NonNullable<RoomDoor['own']> = () => Promise.resolve({ trusts: null, hooks: true, rules: NO_RULES, memory: null, hooksClosed: null, said: [] });
/** What the door has for its tabs with no sandbox. */
export const KIMI_OWN = { own, ownLogin: () => true, ownKeys: true, paysOwn, reads: KIMI_READS, boxes: boxesUnder(MANAGED), prepare, ended: takenBack, hookOff, trust, goesOnTrusted: true } as const;
