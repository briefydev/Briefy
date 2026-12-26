// A session of OpenCode or its fork Kilo with no sandbox runs on the user's own copy: their config, sign-ins, plugins, rules and
// conversations, as in their terminal. Briefy adds a plugin and a line of instructions by the environment, and writes nothing
// to their folders.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PTY } from '../core/budgets.js';
import { newer } from '../core/update-check.js';
import type { RoomCli, RoomDoor, RoomSpawn } from './adapter.js';
import { NO_RULES } from './claude-settings.js';
import { patchCalls } from './codex-own.js';
import { sandboxes, shellIn } from './gemini-own.js';
import { variablesOf } from './gemini-room.js';
import { NeedsSandbox, UNASKED, type OwnStart } from './own-start.js';
import { laySetup, type ForkCli } from './opencode-config.js';
import { doorLogin, type DoorSpec, type Readied } from './room-door.js';
import { keptIn, roomWord, writeMade } from './room-home.js';
import type { SessionReads } from './session-calls.js';
import { fieldOf, searchCalls } from './tool-calls.js';

/** OpenCode or a fork of it, as its sessions with no sandbox start. */
export type OwnFork = {
  readonly setup: ForkCli;
  /** The variable of the key given to Briefy. */
  readonly key: string;
  /** The provider of that key, where a key in the user's own sign-ins outranks the variable, so that the config names it too. */
  readonly provider?: string;
  /** The variable that holds a config of its own, and the one that leaves out all plugins. */
  readonly content: string;
  readonly pure: string;
  /** What else is set. */
  readonly sets: Readonly<Record<string, string>>;
  readonly reads: SessionReads;
  /** `OwnStart.hooksClosed`. */
  readonly hooksClosed: string | null;
  /** What the row says of the sign-ins a session runs on. `token`: the key given to Briefy. */
  readonly paid: (token: RoomSpawn['token']) => string;
  /** What it says of them where this version has the sandbox. */
  readonly sandboxed?: (version: string) => readonly string[];
};

/** What is set for a session on the user's own setup. `plugin`: Briefy's, already written. */
export const ownVariables = ({ key, provider, content, sets }: OwnFork, o: Pick<Readied, 'home' | 'masked'>, plugin: string): Readonly<Record<string, string>> => {
  const word = join(o.home, 'config', 'briefy.md'), login = doorLogin(o, key), given = login[key];
  writeMade(word, roomWord(o.home));
  const named = given === undefined || provider === undefined ? {} : { provider: { [provider]: { options: { apiKey: given } } } };
  return { [content]: JSON.stringify({ plugin: [pathToFileURL(plugin).href], instructions: [word], ...named }), ...sets, ...login };
};

type Kept = 'yours' | 'tab';
const isKept = (value: unknown): value is Kept => value === 'yours' || value === 'tab';
/** Where each conversation of the tab is kept: with the user's own OpenCode, or in the tab. */
const PLACES = 'briefy-conversations.json';
/** Whether the conversation asked for is not where this start keeps its own, so that it starts a new one. A conversation is
 *  where the last start before it was first asked for again kept its own. The same start may ask twice. A CLI that names no
 *  conversation to Briefy (`session` null) has it where its last start kept it. */
export const startsAnew = (home: string, r: Pick<RoomSpawn, 'resume'> & { readonly session: string | null; readonly own?: OwnStart | undefined }): boolean => {
  const path = join(home, PLACES), found = keptIn(path), here: Kept = r.own === undefined ? 'tab' : 'yours';
  const { last, ...places } = found, known = r.session === null ? last : places[r.session], asked = r.resume && r.session !== '';
  const kept = isKept(known) ? known : isKept(last) ? last : 'tab';
  writeMade(path, JSON.stringify({ ...places, ...(asked && r.session !== null ? { [r.session]: kept } : {}), last: here }));
  return asked && kept !== here;
};
/** The conversation a start takes up: a new one where this start does not keep its own in the place of the one asked for. */
export const placed = <R extends Pick<RoomSpawn, 'session' | 'resume' | 'own'>>(r: R, home: string): R => (startsAnew(home, r) ? { ...r, resume: false } : r);
/** How a door readies a session of a CLI that keeps its conversations in the user's own home. A checkout may have settings that the
 *  repository does not: `box` is why they need the sandbox. `key`: what the user may have given Briefy for it. */
export const readiesOwn = (called: string, key: string, box: (cwd: string, env: NodeJS.ProcessEnv) => string | null): NonNullable<RoomDoor['prepare']> => ({ home, cwd, own, environment, opening }) => {
  const why = own === undefined ? null : box(cwd, variablesOf(environment));
  if (why !== null) return Promise.reject(new NeedsSandbox(why));
  const anew = opening !== undefined && startsAnew(home, { ...opening, own });
  return Promise.resolve([
    ...(!anew ? [] : [own === undefined ? `this is a new conversation: the one before stays in your own ${called}` : 'this is a new conversation: the one before stays with the sandbox it ran in and cannot be reached from this tab']),
    ...(own === undefined || opening === undefined ? [] : [opening.token === null ? `runs on your own ${called} sign-in, as in your terminal` : `${called} runs here on the ${key} you gave Briefy`]),
  ]);
};
/** Why a session of a version before the oldest checked one has the sandbox, or null. */
export const tooOld = (called: string, version: string, from: string): string | null =>
  newer(from, version) ? `${called} ${version} is older than ${from}, the oldest on which Briefy was checked to ask before a command publishes, reads a secret or deletes your files` : null;
/** What the row says of a conversation that a start leaves where it is. */
const staysThere = ({ name, called }: ForkCli, { session, own }: { readonly session: string; readonly own: OwnStart | undefined }): string =>
  own === undefined ? `this is a new conversation: the one before stays in your own ${called}, where \`${name} --session ${session}\` in this folder opens it` : 'this is a new conversation: the one before stays with the sandbox it ran in and cannot be reached from this tab';

/** Sessions with no sandbox are for OpenCode 1. */
const SERVICE_FROM = '2.0.0';
export const opencodeUnheld = ({ version }: Pick<RoomCli, 'version'>): Promise<string | null> =>
  Promise.resolve(newer(SERVICE_FROM, version) ? null : `tabs of OpenCode ${version} do in this release. A tab of OpenCode 1 runs with no sandbox`);
/** Why Briefy's plugin would not run in a session that starts in `env`, or would take the place of the user's config there. */
const boxedBy = ({ pure, content }: OwnFork, env: NodeJS.ProcessEnv): string | null =>
  sandboxes(env[pure]) ? `${pure} is set in your terminal, which leaves out all plugins, ${UNASKED}` : (env[content] ?? '') === '' ? null : `${content} is set in your terminal, and Briefy’s own would take its place`;
/** What the door of such a CLI has for its sessions with no sandbox. */
export const ownDoor = (fork: OwnFork): Required<Pick<DoorSpec, 'own' | 'boxes' | 'reads' | 'firstHookMs' | 'prepare'>> => ({
  own: () => Promise.resolve({ trusts: null, hooks: true, rules: NO_RULES, memory: null, hooksClosed: fork.hooksClosed, said: [] }),
  boxes: ({ env }) => Promise.resolve(boxedBy(fork, env)),
  reads: fork.reads,
  firstHookMs: PTY.opencodeFirstHookMs,
  prepare: async (room) => {
    const { home, own, opening, version } = room;
    const stays = opening !== undefined && startsAnew(home, { ...opening, own }) ? [staysThere(fork.setup, { session: opening.session, own })] : [];
    if (own === undefined) return [...stays, ...(version === undefined ? [] : fork.sandboxed?.(version) ?? []), ...(await laySetup(fork.setup, room))];
    return [...stays, ...(opening === undefined ? [] : [fork.paid(opening.token)])];
  },
});

/** The tools of OpenCode's that name one file. */
const FILES: ReadonlyMap<string, 'read' | 'edit'> = new Map([['read', 'read'], ['edit', 'edit'], ['write', 'edit']]);
const callsIn: SessionReads['callsIn'] = (tool, input) => {
  if (tool === 'bash') return shellIn(input, 'workdir');
  if (tool === 'apply_patch') return patchCalls(fieldOf(input, 'patchText') ?? '');
  if (tool === 'grep') return searchCalls(input, { path: 'path', files: 'include' });
  const kind = FILES.get(tool), path = fieldOf(input, 'filePath');
  return kind === undefined || path === null ? [] : [{ kind, path }];
};
/** OpenCode's calls as Briefy weighs them. Its plugins hear no answer to its own prompt before the call goes on, so Briefy asks
 *  on its own card, before that prompt. */
export const OPENCODE_READS: SessionReads = { callsIn };

export const OPENCODE: OwnFork = {
  setup: { name: 'opencode', called: 'OpenCode', files: ['config.json', 'opencode.json', 'opencode.jsonc'], whole: 'opencode.json', login: 'opencode', homes: ['.opencode'], fills: false, oneFolderFrom: SERVICE_FROM },
  key: 'OPENCODE_API_KEY', provider: 'opencode', content: 'OPENCODE_CONFIG_CONTENT', pure: 'OPENCODE_PURE', sets: { OPENCODE_DISABLE_AUTOUPDATE: 'true' }, reads: OPENCODE_READS, hooksClosed: null,
  paid: (token) => (token === null ? 'runs on OpenCode’s own sign-ins, as in your terminal' : 'OpenCode Zen runs here on the key you gave Briefy, and every other provider on your own sign-in'),
};
