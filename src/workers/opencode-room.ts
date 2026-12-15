// Your own OpenCode in a room (rooms P3, task row 19; the reference's tier B): the CLI you run every day, on its real
// terminal, in a worktree of its own inside the jail. What it is started with, and why (read from 1.18.33, 2026-09-30):
//
// - **Your config, never the repo's**: the room's config folder (`OPENCODE_CONFIG_DIR`) holds a copy of yours, and
//   the repo's own config is not read (`OPENCODE_DISABLE_PROJECT_CONFIG`).
// - **A plugin that watches.** OpenCode has no hook commands; it loads plugins. The room's own writes each event into
//   the room's facts folder in the room's own words, and a never-rule refuses the call there (a plugin can stop a tool
//   by throwing; it cannot ask).
// - **Its data is the room's**: sessions and its package cache live in the room's home — the jail hides yours — and a
//   room reopens its session with `--session`. Your `auth.json` is never copied in (task row 49): it is every key you
//   signed OpenCode in with.
// - **Nothing leaves the room**: no update, no sharing, and none of the first CLI's files read.
// - **A login it never holds** (keyless rooms, task row 26, P6): an OpenCode Zen key you give its rooms stays in the
//   daemon; the room holds a placeholder. Traced on fakes (1.18.34, 2026-10-01, `scripts/cli-trace.mts`): OpenCode
//   reads `OPENCODE_API_KEY` for Zen and sends it in `authorization` to opencode.ai, under `/zen/`, over https
//   through the jail's proxy — which hands opencode.ai to the daemon's TLS door, the room trusting its own authority
//   (`NODE_EXTRA_CA_CERTS`, read by its Bun). Its model list (models.opencode.ai) and plugin fetch carry no login.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pluginTell } from './room-plugin.js';
import { asGiven, doorLogin, firstArg, resumedBy, roomDoor, type DoorSpec, type Opening, type Readied } from './room-door.js';
import { createLoginMask } from './egress-link.js';
import { oneHostDoor } from './login-mask.js';
import { heldFile, objectIn, writeInstructionsTo, writeMade, xdgRoom } from './room-home.js';
import type { RoomVersions } from './room-cli.js';
import type { TurnEnd } from './adapter.js';

const CLI = 'opencode';
const KEY = 'OPENCODE_API_KEY';

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door on opencode.ai: Zen's calls alone, the key in
 *  `authorization`. */
const masks = createLoginMask(oneHostDoor('opencode.ai', { allow: ['/zen/'] }));

/** Read from 1.18.33 (R23, dated 2026-09-30): the plugin hooks and every variable below are there. Not yet proven with
 *  a turn — that waits on your login. */
const ROOM_VERSIONS: RoomVersions = { oldest: '1.18.33', proven: '1.18.33' };

/** The room's plugin, as OpenCode loads it: each event told to the room (`room-plugin.ts`). A call the answer refuses
 *  throws. */
export const pluginSource = (facts: string): string => `${pluginTell(facts)}const textOf = (parts) => (parts ?? []).filter((p) => p.type === 'text').map((p) => p.text).join('\\n');
export const BriefyRoom = async () => ({
  event: async ({ event }) => {
    const p = event.properties ?? {};
    if (event.type === 'session.created') await tell('SessionStart', { session_id: p.info?.id ?? '', source: 'startup' });
    else if (event.type === 'session.idle') await tell('Stop', { session_id: p.sessionID ?? '' });
    else if (event.type === 'permission.asked' || event.type === 'permission.updated') await tell('Notification', { session_id: p.sessionID ?? '', notification_type: 'permission_prompt', message: p.title ?? '' });
    else if (event.type === 'session.error') await tell('StopFailure', { session_id: p.sessionID ?? '', error_details: String(p.error?.data?.message ?? p.error?.name ?? '') });
  },
  'chat.message': async (input, output) => {
    await tell('UserPromptSubmit', { session_id: input.sessionID ?? '', prompt: textOf(output.parts) });
  },
  'tool.execute.before': async (input, output) => {
    const refused = refusal(await tell('PreToolUse', { session_id: input.sessionID ?? '', tool_name: input.tool, tool_input: output.args }));
    if (refused !== null) throw new Error(refused);
  },
  'tool.execute.after': async (input) => {
    await tell('PostToolUse', { session_id: input.sessionID ?? '', tool_name: input.tool, tool_input: {} });
  },
});
`;

/** Your config as the room runs it: no update and no sharing, the rest yours. */
const roomConfig = (own: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => ({ ...own, autoupdate: false, share: 'disabled' });

/** A config folder told its plugin package is installed, so the CLI installs nothing into it. With a plugin anywhere
 *  in its config, OpenCode installs its plugin package into every config folder, and its screen waits on that before
 *  it draws (`TuiConfig.waitForDependencies`): Kilo's, 63 MB from npm in every new room, kept a room blank ~40 s
 *  (E161, 2026-10-05). It skips a folder that has `node_modules` and whose `package-lock.json` names every package it
 *  would add — the folder's contents unread (`Npm.install`, OpenCode 1.18.34 and Kilo 7.8.3). The room's plugin
 *  imports node's own modules alone, so the package is never wanted; a CLI that reads the folder more closely installs
 *  it as before. */
const pluginInstalled = (dir: string, plugin: string): void => {
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  writeMade(join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { [plugin]: '*' } } } }));
};

/** The room's config folder for OpenCode or a fork of it (Kilo, `kilo-room.ts`), each by its own name: `own` — your
 *  config — as the room runs it, in its `file`; the room's plugin, with the CLI's plugin package (`plugin`) told
 *  installed; and, where it reads its global instructions — `AGENTS.md` in its XDG folder (1.18.33 `Instruction`,
 *  `debug paths`) — yours, which the jail hides, then the repo's, which the project config it is told not to read takes
 *  with it, then Briefy's browser. Where the folder is. */
/** The room's plugin, in the plugins folder OpenCode and Kilo load every plugin of (task row 119). */
const pluginIn = (home: string): string => join(home, 'config', 'plugins', 'briefy-room.js');

export const forkConfig = (o: Pick<Readied, 'home' | 'facts' | 'cwd'>, cli: { readonly name: string; readonly file: string; readonly plugin: string; readonly own: Readonly<Record<string, unknown>> }): string => {
  const config = join(o.home, 'config');
  const global = join(o.home, 'xdg', cli.name);
  writeInstructionsTo(join(global, 'AGENTS.md'), join(homedir(), '.config', cli.name, 'AGENTS.md'), { cwd: o.cwd, names: ['AGENTS.md'], home: o.home });
  writeMade(join(config, cli.file), JSON.stringify(roomConfig(cli.own)));
  writeMade(pluginIn(o.home), pluginSource(o.facts));
  for (const dir of [config, global]) pluginInstalled(dir, cli.plugin);
  return config;
};

/** The room's home readied — your config as it runs it, its plugin, and a placeholder for the key you gave its rooms
 *  with its authority's certificate — and what OpenCode is told to find it by. */
export const opencodeHome = ({ home, facts, cwd, masked = null }: Pick<Readied, 'home' | 'facts' | 'cwd'> & Partial<Pick<Readied, 'masked'>>): Readonly<Record<string, string>> => {
  const config = forkConfig({ home, facts, cwd }, { name: CLI, file: 'opencode.json', plugin: '@opencode-ai/plugin', own: objectIn(join(homedir(), '.config', CLI, 'opencode.json')) });
  return {
    OPENCODE_CONFIG_DIR: config,
    OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_DISABLE_SHARE: 'true',
    OPENCODE_DISABLE_CLAUDE_CODE: 'true',
    ...xdgRoom(home),
    ...doorLogin({ home, masked }, KEY),
  };
};

/** The command line: the session taken up again, or a first prompt for `/again`. OpenCode reads `--prompt` on its home
 *  screen alone, and opens a session taken up again on that session's own screen (1.18.33 `routes/home.tsx`, `app.tsx`),
 *  so words `/tell` gave are never put there: they would be dropped, or sent to a new session. */
export const roomArgs = (r: Opening): readonly string[] => resumedBy('--session', r) ?? firstArg('--prompt', r);

/** What OpenCode's room and its forks' are alike in: their command line, read by their plugin alone, a never-rule
 *  refused by a throw, and told words never put on a session taken up again. */
export const FORK_DOOR = { args: (r: Opening) => roomArgs(r), titles: null, floor: 'deny', toldOnResume: 'dropped', held: heldFile(pluginIn, { owned: true }) } as const satisfies Pick<DoorSpec, 'args' | 'titles' | 'floor' | 'toldOnResume' | 'held'>;

/** What its plugin tells of a turn's end (task row 87): Kilo, its fork, loads the same plugin. */
export const OPENCODE_ENDS: readonly TurnEnd[] = ['done', 'failed'];

export const opencodeRoom = roomDoor({
  // Its plugin tells a turn's end on `session.idle` and a failure on `session.error` (`pluginSource`).
  ends: OPENCODE_ENDS,
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: `${CLI} upgrade`,
  pkg: 'opencode-ai',
  home: opencodeHome,
  ...FORK_DOOR,
  login: { env: KEY, asks: 'an OpenCode Zen API key', make: 'opencode.ai → Zen → API keys', shape: /^[\w-]{20,}$/u },
  masked: asGiven(masks),
});
