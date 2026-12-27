// Your own Cursor agent CLI in a room (rooms P3, task row 19): the CLI you run every day, on its real terminal, in a
// worktree of its own inside the jail. What it is started with, and why (read from 2026.09.28-64d2043, 2026-09-30):
//
// - **Its config and its chats are the room's** (`CURSOR_CONFIG_DIR`, `CURSOR_DATA_DIR`), never a copy of yours (task row
//   106: yours carries your sign-in's account). The folder is yours to trust, on Cursor's own screen — the room never
//   answers for you.
// - **Hooks that watch**, in a plugin of the room's own (`--plugin-dir`): Cursor reads `hooks/hooks.json` from it. Its
//   tool hook cannot ask — only `deny` stops a call — so a call the gate would ask about is refused there, as the second CLI's is.
// - **Its own sandbox off** (`--sandbox disabled`): macOS cannot nest one in the jail.
// - **The repo's say is the repo's** (task row 124, read from 2026.09.28-64d2043, 2026-10-10): Cursor reads the repo's
//   `.cursor/cli.json` permissions, its `hooks.json`, `mcp.json` and `sandbox.json` — and the first CLI's hooks in its
//   `.claude/settings.json` and `settings.local.json` too (`claudeProjectHooks`) — so those are read-only in the room, as
//   Cursor's own sandbox keeps every `.cursor` and `.claude` JSON from its agent. On Linux one not there is set back
//   before the next start (`set-aside.ts`): Cursor quits on a config it cannot read.
// - **A session it names itself**: its conversation id arrives in the session's first hook, and the room takes it up
//   again with `--resume`.
// - **A key you made, never your sign-in** (task row 106): Cursor names a personal key for scripts and for this CLI
//   (cursor.com/docs/security/api-keys, "Key owners"). Your own `agent login` stays your CLI's: the jail denies
//   Keychain, and Briefy no longer reads it there for a room. The key you gave its agents (`/drive login cursor`, or the
//   `+` form) stays sealed at rest and reaches the CLI through its documented `CURSOR_API_KEY` environment variable. The
//   CLI owns its exchange and renewal; Briefy never implements those endpoints. A command in the room can read the key,
//   so `KEY_NOTE` says what key to make. The shared terminal masks the key before logs, frames and room news leave the
//   room.
import { join } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import { cursorCli, CURSOR_NAMES } from '../providers/cursor-cli.js';
import type { RepoSay } from './adapter.js';
import type { HookDialect } from './hooks.js';
import { firstPrompt, type RoomVersions } from './room-cli.js';
import { heldFile, asRoom, type EventMap, hooksFor, keptIn, reasonOf, textField, withoutSay, writeAboveWorktree, writeMade } from './room-home.js';
import { roomDoor, type Readied } from './room-door.js';
import { FOLDER_SETTINGS } from './own-config.js';

const [CLI, OLDER] = CURSOR_NAMES;
const find = async (): Promise<Result<string | null, string>> => {
  const { file, instead } = await cursorCli();
  return instead === null ? ok(file) : err(instead('tab'));
};

/** Read from 2026.09.28-64d2043 (R23, dated 2026-09-30): the plugin hooks, `--sandbox` and `--resume` are there. Not
 *  yet proven with a turn — that waits on your key. Its versions are dates: the first three numbers are compared. */
const ROOM_VERSIONS: RoomVersions = { oldest: '2026.09.28', proven: '2026.09.28' };

/** The dashboard page where a user makes the key. */
const MAKE_KEY = 'https://cursor.com/dashboard/api';
/** The one permission is the one the CLI signs in with (cursor.com/docs/security/api-keys, "Permissions"). */
const KEY_NOTE = 'Commands in a Cursor tab can read this key. So make one for Briefy alone, with only the CLI sign-in permission and an expiry date. Delete it when you are done.';

/** Cursor's events, each as the room hears it: its answer's text is the claim, its stop the turn's end. */
const EVENTS: EventMap = { sessionStart: 'SessionStart', beforeSubmitPrompt: 'UserPromptSubmit', preToolUse: 'PreToolUse', postToolUse: 'PostToolUse', postToolUseFailure: 'PostToolUseFailure', afterAgentResponse: 'Stop', stop: 'Stop', sessionEnd: 'SessionEnd' };

const PLUGIN = 'briefy-room';

/** Cursor's payload as the room's: its conversation is the session, its answer's text the claim. */
export const CURSOR_DIALECT: HookDialect = {
  read: (event, raw) => {
    const session = textField(raw, 'session_id') || textField(raw, 'conversation_id');
    return asRoom(event, raw, { session_id: session, ...(event === 'Stop' ? { last_assistant_message: textField(raw, 'text') } : {}), ...(event === 'PostToolUseFailure' ? { error: textField(raw, 'error_message') } : {}) });
  },
  answer: (a) => JSON.stringify({ permission: a.permissionDecision, user_message: reasonOf(a), agent_message: reasonOf(a) }),
};

/** The command line: the room's plugin, its own sandbox off, no codebase indexing, and the session taken up again or
 *  a first prompt. `endpoint` remains available for a stand-in; production uses the CLI's own endpoint. */
export const roomArgs = (r: { readonly plugin: string; readonly endpoint: string | null; readonly session: string; readonly resume: boolean; readonly first?: string | undefined }): readonly string[] => [
  '--plugin-dir',
  r.plugin,
  '--sandbox',
  'disabled',
  '--disable-indexing',
  ...(r.endpoint === null ? [] : ['--agent-endpoint', r.endpoint]),
  ...(r.resume && r.session !== '' ? ['--resume', r.session] : []),
  ...firstPrompt(r),
];

/** What Cursor reads as your say over its agent — what runs without asking, the web it reads unasked, its own sandbox
 *  (2026.09.28's defaults): never carried from the room's last session, where an agent's own `Shell(*)` in its allow
 *  list outlived it and Cursor stopped asking you (task row 119). Each start, Cursor's own defaults, as on a room's first
 *  — never yours copied in: your file holds your login (task row 106). Cursor reads the file once, as it starts. */
const SAY: ReadonlySet<string> = new Set(['permissions', 'approvalMode', 'autoAcceptWebSearch', 'sandbox']);

/** The room's config from its last session as the room runs it: your say over the agent dropped (`SAY`), and HTTP/1.1
 *  retained for the jail's HTTPS proxy. */
const roomConfig = (last: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const network = last['network'];
  return { ...withoutSay(last, SAY), network: { ...(typeof network === 'object' && network !== null ? network : {}), useHttp1ForAgent: true } };
};

/** The room's home readied — the room's plugin with its hooks, your config as it runs it, Briefy's browser told above
 *  the worktree (Cursor keeps no instruction file of yours to carry it). The key is only in the CLI's environment,
 *  never written into its home; authentication stays in the CLI's in-memory credential store. */
export const cursorHome = (o: Readied): Readonly<Record<string, string>> => {
  writeAboveWorktree(o.cwd);
  const hooks = hooksFor(o.facts, EVENTS, (command) => [{ type: 'command', command }]);
  writeMade(hookFileIn(o.home), JSON.stringify({ version: 1, hooks }));
  const config = join(o.home, 'cli-config.json');
  writeMade(config, JSON.stringify(roomConfig(keptIn(config))));
  const login = o.token === null ? {} : { CURSOR_API_KEY: o.token };
  return { CURSOR_CONFIG_DIR: o.home, CURSOR_DATA_DIR: o.home, AGENT_CLI_CREDENTIAL_STORE: 'memory', NO_OPEN_BROWSER: '1', ...login };
};

/** The room's hooks, in the plugin `--plugin-dir` names (task row 119). */
const hookFileIn = (home: string): string => join(home, PLUGIN, 'hooks', 'hooks.json');

/** What Cursor reads as your say in the checkout: its permissions, hooks, MCP servers and sandbox, and the first CLI's
 *  project hooks, which it runs as its own. */
const REPO_SAY: RepoSay = { files: [...['cli.json', 'hooks.json', 'mcp.json', 'sandbox.json'].map((name) => join('.cursor', name)), ...FOLDER_SETTINGS] };

export const cursorRoom = roomDoor({
  held: heldFile(hookFileIn),
  guarded: REPO_SAY,
  cli: CLI,
  also: [OLDER],
  find,
  versions: ROOM_VERSIONS,
  update: `${CLI} update`,
  home: cursorHome,
  args: (r, home) => roomArgs({ ...r, plugin: join(home, PLUGIN), endpoint: null }),
  titles: null,
  floor: 'deny',
  dialect: CURSOR_DIALECT,
  login: { env: 'CURSOR_API_KEY', asks: 'a Cursor API key', shape: /^[\w-]{20,}$/u, make: MAKE_KEY, note: KEY_NOTE },
  // Its hooks have not spoken in a room yet (task row 19), so the room never learns its conversation's id and cannot
  // take it up again: told words start a new one (seen live 2026-10-01).
  toldOnResume: 'new session',
  // Its word lies above the worktree, in a folder every room of the repo shares (task row 122).
  ownWord: false,
});
