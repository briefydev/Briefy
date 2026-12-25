// Your own Gemini CLI in a room (rooms P3, task row 19): the CLI you run every day, on its real terminal, in a worktree
// of its own inside the jail. What it is started with, and why (read from the installed 0.61.0 bundle, 2026-09-30):
//
// - **Your settings, never the repo's.** Its home is the room's own (`GEMINI_CLI_HOME`), holding a copy of your
//   settings — never your Google sign-in (`vendor-home.ts`). The worktree is told untrusted (`GEMINI_CLI_TRUST_WORKSPACE=false`, which outranks every
//   file), so the repo's `.gemini/settings.json`, its hooks, its MCP servers and its GEMINI.md never load. The repo's
//   instructions are handed over instead, after your own, as the room's extension's context file — instructions,
//   never settings. Untrusted, a `git` command always asks you first, in Gemini's own dialog: the price, said here.
// - **Hooks that watch**, in an extension of the room's own: Gemini runs a settings hook only in a trusted folder, and
//   an extension's hooks in every folder. From 0.74.1 it loads only an extension it has a record of, so its own
//   `extensions link` registers it in the room's home before each start. A never-rule is put to you as Gemini's own question (`decision: "ask"`).
// - **Your permission mode**: no approval flag is passed; its own sandbox is off (macOS cannot nest one in the jail).
// - **A session the room owns**: its id chosen up front (`--session-id`), taken up again with `--resume`.
// - **Nothing leaves the room**: no update check, and its login read from a file (`GEMINI_FORCE_FILE_STORAGE`) — the
//   jail denies Keychain.
// - **A key you gave its rooms, never in the room** (keyless rooms, task row 26): the daemon keeps it; the room holds a
//   placeholder shaped like one in `GEMINI_API_KEY` and reaches Gemini's API through the daemon's forwarder, named by
//   `GOOGLE_GEMINI_BASE_URL`. Gemini sends its key in `x-goog-api-key`, the header the forwarder swaps it in (0.62.0,
//   proven 2026-10-01: its model calls went to the base URL, the key in that header and nowhere else).
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { cliVersion } from '../providers/cli-bins.js';
import type { RoomDoor } from './adapter.js';
import { LONGEST_S, type HookDialect } from './hooks.js';
import { createLoginMask } from './egress-link.js';
import type { RoomVersions } from './room-cli.js';
import { firstArg, roomDoor, sessionArgs, type Opening, type Readied } from './room-door.js';
import type { Titles } from './room-signals.js';
import type { Refusal } from './room-refusal.js';
import { asRoom, type EventMap, hooksFor, objectIn, reasonOf, roomHome, textField, writeInstructionsTo, writeMade } from './room-home.js';
import { execOff } from './spawn-off.js';

const CLI = 'gemini';

/** Read from the 0.61.0 bundle (R23, dated 2026-09-30): the extension hooks, the trust variable and `--session-id`
 *  are all there. Not yet proven with a turn — that waits on your login. */
const ROOM_VERSIONS: RoomVersions = { oldest: '0.61.0', proven: '0.61.0' };

/** Its title (0.61.0 `computeTerminalTitle`, dynamic titles on): ✦ and a thought, or ⏲ while it works, ✋ Action
 *  Required while a dialog waits on you, ◇ Ready at rest. */
const ROOM_TITLES: Titles = { working: /^[✦⏲] {2}/u, blocked: /^✋ {2}Action Required/u, idle: /^◇ {2}Ready/u };

/** Out of quota, as it says it (task row 52, dated R23): no hook — 0.62.0 holds the turn on its own dialog, its title
 *  still "Working…" — but the dialog's body in its box: "Usage limit reached for <model>.", the reset time when it
 *  knows one, then "/stats model for usage details" (its `TerminalQuotaError` message). Drawn live against a stand-in
 *  API that answered a daily quota's 429, 2026-10-03; a file or an answer with the one line in it is not the dialog. */
export const QUOTA_DIALOG: Refusal = { where: 'screen', words: /^│ (Usage limit reached for [^│\n]*)│\n(?:│ Access resets at [^│\n]*│\n)?│ \/stats model for usage details[^│\n]*│/gmu };

/** Gemini's events, each as the room hears it. */
const EVENTS: EventMap = { SessionStart: 'SessionStart', BeforeAgent: 'UserPromptSubmit', BeforeTool: 'PreToolUse', AfterTool: 'PostToolUse', AfterAgent: 'Stop', Notification: 'Notification', SessionEnd: 'SessionEnd' };

/** Its hook timeout is in milliseconds. */
const MS_PER_S = 1000;
const EXTENSION = 'briefy-room';
const CONTEXT = 'GEMINI.md';
/** The repo's instruction files Gemini would read at the root, its own first. */
const INSTRUCTIONS: readonly string[] = ['GEMINI.md', 'AGENTS.md'];

/** A Gemini key's look — `AIza` and 35 more, as its key card checks — worn by the placeholder that stands for one. */
const KEY_HEAD = 'AIza';
const KEY_TAIL = 35;
const KEY_BYTES = 27;
const keyShaped = (): string => `${KEY_HEAD}${randomBytes(KEY_BYTES).toString('base64url').slice(0, KEY_TAIL)}`;

/** The daemon's one forwarder for this CLI's rooms (`login-mask.ts`): the key rides in `x-goog-api-key`. */
const masks = createLoginMask({ upstream: { host: 'generativelanguage.googleapis.com', port: 443, secure: true }, carriers: ['x-goog-api-key'], placeholder: keyShaped });

/** Gemini's payload as the room's: its turn's answer is the claim, and its permission dialog is "needs you". */
export const GEMINI_DIALECT: HookDialect = {
  read: (event, raw) => {
    if (event === 'Stop') return asRoom(event, raw, { last_assistant_message: textField(raw, 'prompt_response') });
    if (event === 'Notification') return asRoom(event, raw, { notification_type: textField(raw, 'notification_type') === 'ToolPermission' ? 'permission_prompt' : textField(raw, 'notification_type') });
    return asRoom(event, raw);
  },
  answer: (a) => JSON.stringify({ decision: a.permissionDecision, reason: reasonOf(a), ...(a.permissionDecision === 'ask' ? { systemMessage: reasonOf(a) } : {}) }),
};

/** A section of your settings, with the room's own keys over it. */
const over = (own: Readonly<Record<string, unknown>>, key: string, room: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const mine = own[key];
  return { ...(isObject(mine) ? mine : {}), ...room };
};

/** Your settings as the room runs them: hooks on, titles that speak, no update, no sandbox of its own — and, on a key
 *  you gave its rooms, the key as its login. */
export const roomSettings = (own: Readonly<Record<string, unknown>>, login: 'key' | 'yours'): Readonly<Record<string, unknown>> => ({
  ...own,
  ...(login === 'key' ? { security: over(own, 'security', { auth: { selectedType: 'gemini-api-key' } }) } : {}),
  hooksConfig: over(own, 'hooksConfig', { enabled: true }),
  ui: over(own, 'ui', { dynamicWindowTitle: true, hideWindowTitle: false }),
  general: over(own, 'general', { enableAutoUpdate: false, enableAutoUpdateNotification: false }),
  tools: over(own, 'tools', { sandbox: false }),
  // No usage statistics: behind the jail's proxy they would be a card for a logs host, every session.
  privacy: over(own, 'privacy', { usageStatisticsEnabled: false }),
});

/** The room's extension: its hooks, and your instructions, the repo's and Briefy's browser as its context. */
/** Briefy's extension in the room's home: the hooks Gemini reads, and its manifest (task row 119). It lies beside Gemini's
 *  own folder of extensions, which links to it. */
const extensionIn = (home: string): string => join(home, '.gemini', EXTENSION);
const hooksIn = (dir: string): string => join(dir, 'hooks', 'hooks.json');
const manifestIn = (dir: string): string => join(dir, 'gemini-extension.json');

const writeExtension = (dir: string, facts: string, o: Pick<Readied, 'cwd' | 'home'>): void => {
  const hooks = hooksFor(facts, EVENTS, (command, _event, timeoutS) => [{ hooks: [{ type: 'command', command, timeout: timeoutS * MS_PER_S }] }], { longestS: LONGEST_S });
  writeMade(hooksIn(dir), JSON.stringify({ hooks }));
  writeInstructionsTo(join(dir, CONTEXT), join(homedir(), '.gemini', CONTEXT), { cwd: o.cwd, names: INSTRUCTIONS, home: o.home });
  writeMade(manifestIn(dir), JSON.stringify({ name: EXTENSION, version: '1.0.0', contextFileName: CONTEXT }));
};
const writeSettings = (home: string, login: 'key' | 'yours'): void => { writeMade(join(home, '.gemini', 'settings.json'), JSON.stringify(roomSettings(objectIn(join(homedir(), '.gemini', 'settings.json')), login))); };
/** What a Gemini run in the room's home is told: that home is its own, and its keys are kept in files there. */
const inHome = (home: string): Readonly<Record<string, string>> => ({ GEMINI_CLI_HOME: home, GEMINI_CLI_TRUST_WORKSPACE: 'false', GEMINI_FORCE_FILE_STORAGE: 'true', NO_BROWSER: 'true' });

/** How long a link may take; it takes about a second. */
const LINK_S = 20;
const WITHOUT = 'Gemini did not load Briefy’s extension, so in this tab Briefy does not ask before Gemini’s calls, does not show its turns, and does not hand it your instructions or the repository’s';
/** Why a link failed: Gemini's own last line, without the command it was run by. */
const unlinkedBy = (error: Error, limitS: number): string => {
  if ('killed' in error && error.killed === true) return `it did not answer in ${String(limitS)} seconds`;
  const said = 'stderr' in error && typeof error.stderr === 'string' ? error.stderr.trim() : '';
  return said === '' ? 'it gave no reason' : said.split('\n').at(-1) ?? said;
};
/** **Briefy's extension registered by Gemini itself**, in the room's home and its sandbox, afresh at each start: what an agent
 *  left of an earlier record there goes first. Gemini answers with a failure where it did not load it. */
export const linked = async ({ home, cwd, file, jail }: Parameters<NonNullable<RoomDoor['prepare']>>[0], limitS = LINK_S): Promise<readonly string[]> => {
  const own = join(home, '.gemini'), dir = extensionIn(home), { facts } = roomHome({ vendorHome: home, workerId: '' });
  writeSettings(home, 'yours');
  writeExtension(dir, facts, { cwd, home });
  for (const name of ['extensions', 'extension_integrity.json']) await rm(join(own, name), { recursive: true, force: true });
  const run = jail.wrap(file, ['extensions', 'link', dir, '--consent']), { PATH = '/usr/bin:/bin', HOME = home } = process.env;
  // `--consent` also records the folder Gemini runs in as trusted, so it runs in the home and never in the checkout.
  const said = await tryCatch(() => execOff(run.file, run.args, { cwd: home, env: { PATH, HOME, ...inHome(home) }, timeout: limitS * MS_PER_S }));
  if (said.ok) return [];
  const version = await cliVersion(file);
  return [`${WITHOUT} (version ${version.ok ? version.value : 'unknown'}: ${unlinkedBy(said.error, limitS)})`];
};

/** The room's home readied — your settings as it runs them, its extension — and what Gemini is told to find it by: on
 *  a key you gave its rooms, a placeholder for it and the forwarder, never the key. */
export const geminiHome = (o: Readied): Readonly<Record<string, string>> => {
  writeSettings(o.home, o.masked === null ? 'yours' : 'key');
  writeExtension(extensionIn(o.home), o.facts, o);
  const login = o.masked === null ? {} : { GEMINI_API_KEY: o.masked.placeholder, GOOGLE_GEMINI_BASE_URL: o.masked.url };
  return { ...inHome(o.home), ...login };
};

/** The command line: a new session on the room's id, or that session taken up again; a first prompt for `/again`, or
 *  the words `/tell` gave. */
export const roomArgs = (r: Opening): readonly string[] => [...sessionArgs(r), ...firstArg('--prompt-interactive', r)];

export const geminiRoom = roomDoor({
  // Its hooks and manifest held, and their folder Briefy's (task row 119). Gemini's record of it is made afresh at each start
  // (`linked`).
  held: (home) => [hooksIn(extensionIn(home)), manifestIn(extensionIn(home))].map((file) => ({ file, owns: extensionIn(home) })),
  prepare: (room) => linked(room),
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: 'npm i -g @google/gemini-cli',
  home: geminiHome,
  args: (r) => roomArgs(r),
  titles: ROOM_TITLES,
  floor: 'ask',
  refusal: QUOTA_DIALOG,
  dialect: GEMINI_DIALECT,
  login: { env: 'GEMINI_API_KEY', asks: 'a Gemini API key', shape: /^AIza[\w-]{35}$/u, make: 'https://aistudio.google.com/apikey' },
  masked: { masks, real: (key) => () => Promise.resolve(key) },
});
