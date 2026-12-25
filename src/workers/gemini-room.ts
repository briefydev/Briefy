// Your own Gemini CLI in a room (rooms P3, task row 19): the CLI you run every day, on its real terminal, in a worktree
// of its own inside the jail. What it is started with, and why (read from the installed 0.61.0 bundle, 2026-09-30):
//
// - **Your settings, never the repo's.** Its home is the room's own (`GEMINI_CLI_HOME`), holding a copy of your
//   settings — never your Google sign-in (`vendor-home.ts`). The worktree is told untrusted (`GEMINI_CLI_TRUST_WORKSPACE=false`, which outranks every
//   file), so the repo's `.gemini/settings.json`, its hooks, its MCP servers and its GEMINI.md never load. The repo's
//   instructions are handed over instead, after your own, as the room's extension's context file — instructions,
//   never settings. Untrusted, a `git` command always asks you first, in Gemini's own dialog: the price, said here.
// - **Hooks that watch**, in an extension of the room's own: Gemini runs a settings hook only in a trusted folder, and
//   an extension's hooks in every folder. A never-rule is put to you as Gemini's own question (`decision: "ask"`).
// - **Your permission mode**: no approval flag is passed; its own sandbox is off (macOS cannot nest one in the jail).
// - **A session the room owns**: its id chosen up front (`--session-id`), taken up again with `--resume`.
// - **Nothing leaves the room**: no update check, and its login read from a file (`GEMINI_FORCE_FILE_STORAGE`) — the
//   jail denies Keychain.
// - **A key you gave its rooms, never in the room** (keyless rooms, task row 26): the daemon keeps it; the room holds a
//   placeholder shaped like one in `GEMINI_API_KEY` and reaches Gemini's API through the daemon's forwarder, named by
//   `GOOGLE_GEMINI_BASE_URL`. Gemini sends its key in `x-goog-api-key`, the header the forwarder swaps it in (0.62.0,
//   proven 2026-10-01: its model calls went to the base URL, the key in that header and nowhere else).
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { PTY } from '../core/budgets.js';
import { isObject } from '../core/schema.js';
import type { HookDialect } from './hooks.js';
import { createLoginMask } from './egress-link.js';
import type { RoomVersions } from './room-cli.js';
import { firstArg, roomDoor, sessionArgs, type Opening, type Readied } from './room-door.js';
import type { Titles } from './room-signals.js';
import type { Refusal } from './room-refusal.js';
import { asRoom, type EventMap, hooksFor, objectIn, reasonOf, textField, writeInstructionsTo, writeMade } from './room-home.js';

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
/** Briefy's extension in the room's home: the hooks Gemini reads, and its manifest (task row 119). */
const extensionIn = (home: string): string => join(home, '.gemini', 'extensions', EXTENSION);
const hooksIn = (dir: string): string => join(dir, 'hooks', 'hooks.json');
const manifestIn = (dir: string): string => join(dir, 'gemini-extension.json');

/** The most milliseconds a timer takes. The hook of a call is ended by its own clock alone, which refuses the call. */
const NO_LIMIT_MS = 2_147_483_647;
const writeExtension = (dir: string, facts: string, o: Pick<Readied, 'cwd' | 'home'>): void => {
  const hooks = hooksFor(facts, EVENTS, (command, event) => [{ hooks: [{ type: 'command', command, timeout: event === 'BeforeTool' ? NO_LIMIT_MS : PTY.roomHookS * MS_PER_S }] }]);
  writeMade(hooksIn(dir), JSON.stringify({ hooks }));
  writeInstructionsTo(join(dir, CONTEXT), join(homedir(), '.gemini', CONTEXT), { cwd: o.cwd, names: INSTRUCTIONS, home: o.home });
  writeMade(manifestIn(dir), JSON.stringify({ name: EXTENSION, version: '1.0.0', contextFileName: CONTEXT }));
};

/** The room's home readied — your settings as it runs them, its extension — and what Gemini is told to find it by: on
 *  a key you gave its rooms, a placeholder for it and the forwarder, never the key. */
export const geminiHome = (o: Readied): Readonly<Record<string, string>> => {
  const own = join(o.home, '.gemini');
  writeMade(join(own, 'settings.json'), JSON.stringify(roomSettings(objectIn(join(homedir(), '.gemini', 'settings.json')), o.masked === null ? 'yours' : 'key')));
  writeExtension(extensionIn(o.home), o.facts, o);
  const login = o.masked === null ? {} : { GEMINI_API_KEY: o.masked.placeholder, GOOGLE_GEMINI_BASE_URL: o.masked.url };
  return { GEMINI_CLI_HOME: o.home, GEMINI_CLI_TRUST_WORKSPACE: 'false', GEMINI_FORCE_FILE_STORAGE: 'true', NO_BROWSER: 'true', ...login };
};

/** The command line: a new session on the room's id, or that session taken up again; a first prompt for `/again`, or
 *  the words `/tell` gave. */
export const roomArgs = (r: Opening): readonly string[] => [...sessionArgs(r), ...firstArg('--prompt-interactive', r)];

export const geminiRoom = roomDoor({
  // Its hooks and manifest held, and the extensions folder Briefy's: another extension, or an enablement file switching
  // this one off, is gone at the next start (task row 119).
  held: (home) => [hooksIn(extensionIn(home)), manifestIn(extensionIn(home))].map((file) => ({ file, owns: dirname(extensionIn(home)) })),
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
