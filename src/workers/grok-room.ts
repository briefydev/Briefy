// Your own Grok Build in a room (rooms P3, task row 19): xAI's own CLI, `grok` — signed by X.AI Corporation and published
// by xai-security as `@xai-official/grok`; the `grok-cli` of @vibe-kit is someone else's. Grok ships compiled (Rust), so
// what it is started with was read from the 1.0.46 binary's help, its runs on this machine and the user guide in
// xai-org/grok-build (2026-10-03):
//
// - **Its home is the room's** (`GROK_HOME`): its config, sessions, sign-ins and trust grants — never a copy of yours.
//   The room's config turns its update check off (`cli.auto_update`, and `GROK_DISABLE_AUTOUPDATER`) and its product
//   telemetry (`features.telemetry`).
// - **Hooks that watch**, among its global hooks (`$GROK_HOME/hooks/*.json`, always trusted): the first CLI's event
//   names and answer, its payload in camelCase beside (`toolName`, `lastAssistantMessage` — `10-hooks.md`), read here
//   as the room's. A never-rule is put to you as Grok's own question (`permissionDecision: "ask"`), and an interrupt
//   says so (`StopCancelled`). Proven with a turn against a stand-in API (2026-10-03): SessionStart on the room's
//   session, the prompt, `PreToolUse` with the call — answered `ask`, Grok's own permission dialog named the hook and
//   the rule's words — and the permission notification; its telemetry read `false` from the room's config.
// - **The folder is yours to trust**: Grok asks at start whether to trust the worktree, and quits on a no; until then a
//   repo's instructions, hooks and MCP servers do not load. The room never answers for you. Briefy's browser is told as
//   a home rule (`$GROK_HOME/rules/`), which loads in every folder.
// - **The repo's say is the repo's** (task row 124): what trust loads — its config, settings, hooks, plugins and MCP
//   servers (the user guide's `.grok/` files and `.mcp.json`) — is read-only in the room. On Linux a folder not there is
//   held by an empty one, and a file set back before the next start (`set-aside.ts`): Grok is not on this machine to
//   run with a folder in a file's place.
// - **A session the room owns**: `--session-id` up front, `--resume` to take it up again, a first prompt after `--`.
//   Words `/tell` gave are not put on a session taken up again: that Grok sends them there is not proven.
// - **A login it never holds** (keyless rooms, task row 26): an xAI API key you give its rooms stays in the daemon; the
//   room holds a placeholder in `XAI_API_KEY`. Traced on fakes (1.0.46, 2026-10-03, `scripts/cli-trace.mts -- grok -p`):
//   the key rides `authorization` to api.x.ai (`/v1/models`, `/v1/api-key`) over https through the jail's proxy, and
//   Grok trusts the room's authority given in `SSL_CERT_FILE` alone — so it is given a bundle of the public roots with
//   the room's authority after them (`bundleLogin`). Its own sign-in (`grok login`, a SuperGrok plan) is yours to make
//   in the room; none is carried in. Not yet proven with a turn: no xAI key on this machine.
import { join } from 'node:path';
import { isObject } from '../core/schema.js';
import { PTY } from '../core/budgets.js';
import { GROK_OWN, PLUGIN } from './grok-own.js';
import { answerJson, LONGEST_S, type HookDialect } from './hooks.js';
import { createLoginMask } from './egress-link.js';
import { oneHostDoor } from './login-mask.js';
import type { RepoSay } from './adapter.js';
import type { RoomVersions } from './room-cli.js';
import { placed } from './opencode-own.js';
import type { OwnStart } from './own-start.js';
import { asGiven, bundleLogin, roomDoor, type Opening, type Readied } from './room-door.js';
import { heldFile, asRoom, type EventMap, hooksFor, roomWord, writeMade } from './room-home.js';

const CLI = 'grok';
const KEY = 'XAI_API_KEY';

/** Read from 1.0.46 (R23, dated 2026-10-03). Not yet proven with a turn — that waits on an xAI key. */
const ROOM_VERSIONS: RoomVersions = { oldest: '1.0.46', proven: '1.0.46' };

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door on api.x.ai: the key rides `authorization`. */
const masks = createLoginMask(oneHostDoor('api.x.ai', { allow: ['/v1/'] }));

/** Its events, each as the room hears it: an interrupt, a declined permission or a turn cut short is its own. */
const EVENTS: EventMap = { SessionStart: 'SessionStart', UserPromptSubmit: 'UserPromptSubmit', PreToolUse: 'PreToolUse', PostToolUse: 'PostToolUse', PostToolUseFailure: 'PostToolUseFailure', Notification: 'Notification', Stop: 'Stop', StopFailure: 'StopFailure', StopCancelled: 'Interrupt', SessionEnd: 'SessionEnd' };

/** Grok's camelCase fields, each under the room's own name where it sent one. */
const FIELDS: Readonly<Record<string, string>> = { sessionId: 'session_id', toolName: 'tool_name', toolInput: 'tool_input', lastAssistantMessage: 'last_assistant_message', notificationType: 'notification_type', errorDetails: 'error_details' };

/** Grok's payload as the room's; the answer is the first CLI's, which Grok reads before its own `decision`. */
export const GROK_DIALECT: HookDialect = {
  read: (event, raw) => (isObject(raw) ? asRoom(event, raw, Object.fromEntries(Object.entries(FIELDS).filter(([own]) => raw[own] !== undefined).map(([own, room]) => [room, raw[own]]))) : raw),
  answer: answerJson,
};

/** The command line: a new session on the room's id with a first prompt for `/again`, or that session taken up again. */
export const roomArgs = (r: Opening): readonly string[] => (r.resume ? ['--resume', r.session] : ['--session-id', r.session, ...(r.first === undefined ? [] : ['--', r.first])]);

const pluginIn = (home: string): string => join(home, 'grok-plugin');
/** The command line of a session with no sandbox. A window that shares another's process does not load the plugin. */
const ownArgs = (r: Opening, home: string): readonly string[] => ['--no-leader', '--plugin-dir', pluginIn(home), '--rules', roomWord(home), ...roomArgs(r)];
/** An empty Grok home that trusts this folder alone, for the start that Briefy's hook is first heard from, with a model at an address
 *  where nothing answers. */
const homeTrusting = (home: string, folder: string): string => {
  const at = join(home, 'grok-check');
  writeMade(join(at, 'config.toml'), '[cli]\nauto_update = false\n\n[features]\ntelemetry = false\n\n[models]\ndefault = "none"\n\n[model.none]\nmodel = "none"\nbase_url = "http://127.0.0.1:9/v1"\napi_key = "none"\napi_backend = "chat_completions"\n');
  writeMade(join(at, 'trusted_folders.toml'), `[folders.${JSON.stringify(folder)}]\ntrusted = true\n`);
  return at;
};
/** A session may have Briefy's card, so the hook of a call waits as long as one may take. */
const ON_CARD = {};
/** The user's own Grok home as it stands, with Briefy's hooks in a plugin of the tab's. A call that a hook of Briefy's gave no answer
 *  to is refused. */
const inOwnHome = (o: Pick<Readied, 'home' | 'facts' | 'masked'>, { trusts }: OwnStart): Readonly<Record<string, string>> => {
  const plugin = pluginIn(o.home);
  const hooks = hooksFor(o.facts, EVENTS, (command, event, timeout) => [{ hooks: [{ type: 'command', command, timeout, ...(event === 'PreToolUse' ? { failClosed: true } : {}) }] }], { reads: ON_CARD, longestS: LONGEST_S });
  writeMade(join(plugin, 'plugin.json'), JSON.stringify({ name: PLUGIN, version: '1.0.0', description: 'Briefy’s hooks for this tab' }));
  writeMade(join(plugin, 'hooks', 'hooks.json'), JSON.stringify({ hooks }));
  return { ...(trusts === null ? {} : { GROK_HOME: homeTrusting(o.home, trusts) }), GROK_DISABLE_AUTOUPDATER: '1', ...bundleLogin(o, KEY) };
};

/** The room's home readied — its config, its hooks, Briefy's browser as a home rule — and what Grok is told to find it
 *  by: on a key you gave its rooms, a placeholder for it and the bundle that trusts its authority. */
export const grokHome = (o: Pick<Readied, 'home' | 'facts' | 'masked' | 'own'>): Readonly<Record<string, string>> => {
  if (o.own !== undefined) return inOwnHome(o, o.own);
  const own = join(o.home, 'grok');
  writeMade(join(own, 'config.toml'), '[cli]\nauto_update = false\n\n[features]\ntelemetry = false\n');
  const hooks = hooksFor(o.facts, EVENTS, (command) => [{ hooks: [{ type: 'command', command, timeout: PTY.roomHookS }] }]);
  writeMade(hookFileIn(o.home), JSON.stringify({ hooks }));
  writeMade(join(own, 'rules', 'briefy-browser.md'), roomWord(o.home));
  return { GROK_HOME: own, GROK_DISABLE_AUTOUPDATER: '1', ...bundleLogin(o, KEY) };
};

/** The room's hooks file, in the hooks folder Grok reads every file of (task row 119). */
const hookFileIn = (home: string): string => join(home, 'grok', 'hooks', 'briefy-room.json');

/** What Grok reads as your say in a trusted checkout (its user guide): its project config and settings, the folders of
 *  hooks and plugins it loads every file of, and the MCP servers the repo names. */
const REPO_SAY: RepoSay = { files: ['.grok/config.toml', '.grok/settings.json', '.mcp.json'], folders: ['.grok/hooks', '.grok/plugins'] };

export const grokRoom = roomDoor({
  held: heldFile(hookFileIn, { owned: true }),
  guarded: REPO_SAY,
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: `${CLI} update`,
  home: grokHome,
  ...GROK_OWN,
  args: (r, home) => { const at = placed(r, home); return r.own === undefined ? roomArgs(at) : ownArgs(at, home); },
  titles: null,
  floor: 'ask',
  dialect: GROK_DIALECT,
  toldOnResume: 'dropped',
  login: { env: KEY, asks: 'an xAI API key', make: 'console.x.ai → API keys', shape: /^xai-[\w-]{20,}$/u },
  masked: asGiven(masks),
});
