// Your own OpenCode in a room (rooms P3, task row 19; the reference's tier B): the CLI you run every day, on its real
// terminal, in a worktree of its own inside the jail. What it is started with, and why (read from 1.18.33, 2026-09-30):
//
// - **Your config, never the repo's**: the room's config folder (`OPENCODE_CONFIG_DIR`) holds a copy of yours, and
//   the repo's own config is not read (`OPENCODE_DISABLE_PROJECT_CONFIG`).
// - **A plugin that watches.** OpenCode has no hook commands; it loads plugins. The room's own writes each event into
//   the room's facts folder in the room's own words, and a call the gate refuses is refused there (a plugin can stop a tool
//   by throwing; it cannot ask).
// - **Its data is the room's**: sessions and its package cache live in the room's home — the jail hides yours — and a
//   room reopens its session with `--session`. Your `auth.json` is never copied in (task row 49): it is every key you
//   signed OpenCode in with.
// - **With no sandbox, as in your terminal** (`opencode-own.ts`): your own config, data and sign-ins, with Briefy's plugin named in
//   `OPENCODE_CONFIG_CONTENT`. OpenCode 1 alone.
// - **Nothing leaves the room**: no update, no sharing, and none of the first CLI's files read.
// - **A login it never holds** (keyless rooms, task row 26, P6): an OpenCode Zen key you give its rooms stays in the
//   daemon; the room holds a placeholder. Traced on fakes (1.18.34, 2026-10-01, `scripts/cli-trace.mts`): OpenCode
//   reads `OPENCODE_API_KEY` for Zen and sends it in `authorization` to opencode.ai, under `/zen/`, over https
//   through the jail's proxy — which hands opencode.ai to the daemon's TLS door, the room trusting its own authority
//   (`NODE_EXTRA_CA_CERTS`, read by its Bun). Its model list (models.opencode.ai) and plugin fetch carry no login.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { newer } from '../core/update-check.js';
import type { RoomSpawn } from './adapter.js';
import { layOurs, type ForkCli } from './opencode-config.js';
import { installWait } from './opencode-install.js';
import { OPENCODE, opencodeUnheld, ownDoor, ownVariables, startsAnew, type OwnFork } from './opencode-own.js';
import { pluginTell } from './room-plugin.js';
import { asGiven, doorLogin, firstArg, resumedBy, roomDoor, type DoorSpec, type Opening, type Readied } from './room-door.js';
import { createLoginMask } from './egress-link.js';
import { oneHostDoor } from './login-mask.js';
import { heldFile, writeInstructionsTo, writeMade, xdgRoom } from './room-home.js';
import type { RoomVersions } from './room-cli.js';

const CLI = 'opencode';
const KEY = 'OPENCODE_API_KEY';

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door on opencode.ai: Zen's calls alone, the key in
 *  `authorization`. */
const masks = createLoginMask(oneHostDoor('opencode.ai', { allow: ['/zen/'] }));

/** Read from 1.18.33 (R23, dated 2026-09-30): the plugin hooks and every variable below are there. Not yet proven with
 *  a turn — that waits on your login. */
const ROOM_VERSIONS: RoomVersions = { oldest: '1.18.33', proven: '1.18.33' };
const OWN_SERVER_FROM = '2.0.0';

/** The room's plugin, as OpenCode loads it: each event told to the room (`room-plugin.ts`). A call the answer refuses
 *  throws. OpenCode 1 and Kilo call the module's `server`, OpenCode 2 its `setup`. OpenCode 1 and Kilo can also call
 *  `setup`, with a context that has no tools, and it registers nothing there. For a session
 *  with no sandbox each tells a start once its hooks are in place, before the user can give a prompt. */
export const pluginSource = (facts: string, asks: Parameters<typeof pluginTell>[1] = {}): string => `${pluginTell(facts, asks)}const textOf = (parts) => (parts ?? []).filter((p) => p.type === 'text').map((p) => p.text).join('\\n');
const inPlace = () => {
  if (CARDS !== null) void tell('SessionStart', { session_id: '', source: 'startup' }).catch(() => {});
};
// The sessions of its subagents, whose prompts and ends are not the user's.
const children = new Set();
const server = async ({ directory } = {}) => ({
  // OpenCode calls this once every plugin's hooks are registered.
  config: async () => { inPlace(); },
  event: async ({ event }) => {
    const p = event.properties ?? {};
    if (event.type === 'session.idle') stopped(p.sessionID ?? '');
    if (event.type === 'session.created' && p.info?.parentID) children.add(p.info.id);
    else if (children.has(p.sessionID) && event.type !== 'permission.asked' && event.type !== 'permission.updated') return;
    else if (event.type === 'session.created') await tell('SessionStart', { session_id: p.info?.id ?? '', source: 'startup' });
    else if (event.type === 'session.idle') await tell('Stop', { session_id: p.sessionID ?? '' });
    else if (event.type === 'permission.asked' || event.type === 'permission.updated') await tell('Notification', { session_id: p.sessionID ?? '', notification_type: 'permission_prompt', message: p.title ?? '' });
    else if (event.type === 'session.error') await tell('StopFailure', { session_id: p.sessionID ?? '', error_details: String(p.error?.data?.message ?? p.error?.name ?? '') });
  },
  'chat.message': async (input, output) => {
    if (children.has(input.sessionID)) return;
    await tell('UserPromptSubmit', { session_id: input.sessionID ?? '', prompt: textOf(output.parts) });
  },
  'tool.execute.before': async (input, output) => {
    const refused = refusal(await tell('PreToolUse', { session_id: input.sessionID ?? '', tool_name: input.tool, tool_input: output.args, tool_use_id: input.callID, cwd: directory }));
    if (refused !== null) throw new Error(refused);
  },
  'tool.execute.after': async (input) => {
    await tell('PostToolUse', { session_id: input.sessionID ?? '', tool_name: input.tool, tool_input: {} });
  },
});
// OpenCode 2 loads the same file by its \`setup\`, and names its shell tool another way.
const nameOf = (tool) => (tool === 'shell' ? 'bash' : tool);
const subagents = new Set();
const told = async ({ type, data = {} }) => {
  const session_id = data.sessionID ?? '';
  if (type === 'session.created' && data.parentID !== undefined) subagents.add(session_id);
  else if (type === 'permission.asked') await tell('Notification', { session_id, notification_type: 'permission_prompt', message: data.action ?? '' });
  else if (subagents.has(session_id)) return;
  else if (type === 'session.created') await tell('SessionStart', { session_id, source: 'startup' });
  else if (type === 'session.execution.succeeded' || type === 'session.execution.interrupted') await tell('Stop', { session_id });
  else if (type === 'session.execution.failed') await tell('StopFailure', { session_id, error_details: String(data.error?.message ?? data.error?.type ?? '') });
};
const setup = async (ctx) => {
  if (ctx.tool === undefined) return;
  await ctx.tool.hook('execute.before', async (event) => {
    const refused = refusal(await tell('PreToolUse', { session_id: event.sessionID, tool_name: nameOf(event.tool), tool_input: event.input, tool_use_id: event.id, cwd: ctx.location?.directory }));
    if (refused !== null) throw new Error(refused);
  });
  await ctx.tool.hook('execute.after', async (event) => {
    await tell('PostToolUse', { session_id: event.sessionID, tool_name: nameOf(event.tool), tool_input: {} });
  });
  await ctx.session.hook('prompt', async (event) => {
    if (!subagents.has(event.sessionID)) await tell('UserPromptSubmit', { session_id: event.sessionID, prompt: event.prompt.text });
  });
  const ended = new AbortController();
  inPlace();
  void (async () => { for await (const event of ctx.event.subscribe({ signal: ended.signal })) await told(event); })().catch(() => {});
  return () => { ended.abort(); };
};
export default { id: 'briefy-room', server, setup };
`;

/** What a room sets over your config: no update and no sharing. */
const OURS = { autoupdate: false, share: 'disabled' };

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

/** The room's config folder for OpenCode or a fork of it (Kilo, `kilo-room.ts`), each by its own name: your
 *  settings (`opencode-config.ts`), with the room's own over them; the room's plugin, with the CLI's plugin package (`plugin`) told
 *  installed; and its global instructions — each reads `AGENTS.md` from the config folder it is given — yours, which the
 *  jail hides, then the repo's, which the project config it is told not to read takes with it, then Briefy's browser.
 *  Where the folder is. */
/** The room's plugin, in the plugins folder OpenCode and Kilo load every plugin of (task row 119). */
const pluginIn = (home: string): string => join(home, 'config', 'plugins', 'briefy-room.js');

export const forkConfig = (o: Pick<Readied, 'home' | 'facts' | 'cwd' | 'version'>, cli: ForkCli & { readonly file: string; readonly plugin: string }): string => {
  const config = join(o.home, 'config');
  const global = join(o.home, 'xdg', cli.name);
  writeInstructionsTo(join(config, 'AGENTS.md'), join(homedir(), '.config', cli.name, 'AGENTS.md'), { cwd: o.cwd, names: ['AGENTS.md'], home: o.home });
  layOurs(cli, { home: o.home, version: o.version, ours: OURS });
  writeMade(pluginIn(o.home), pluginSource(o.facts));
  for (const dir of [config, global]) pluginInstalled(dir, cli.plugin);
  return config;
};

/** The home of a session with no sandbox: Briefy's plugin, and what the CLI is told to find it by. */
export const ownHome = (fork: OwnFork, { home, facts, masked = null }: Pick<Readied, 'home' | 'facts'> & Partial<Pick<Readied, 'masked'>>): Readonly<Record<string, string>> => {
  writeMade(pluginIn(home), pluginSource(facts, { reads: fork.reads }));
  return ownVariables(fork, { home, masked }, pluginIn(home));
};
/** The room's home readied — your config as it runs it, its plugin, and a placeholder for the key you gave its rooms
 *  with its authority's certificate — and what OpenCode is told to find it by. */
export const opencodeHome = ({ home, facts, cwd, masked = null, version = ROOM_VERSIONS.oldest, own }: Pick<Readied, 'home' | 'facts' | 'cwd' | 'own'> & Partial<Pick<Readied, 'masked' | 'version'>>): Readonly<Record<string, string>> => {
  if (own !== undefined) return ownHome(OPENCODE, { home, facts, masked });
  const config = forkConfig({ home, facts, cwd, version }, { ...OPENCODE.setup, file: 'opencode.json', plugin: '@opencode-ai/plugin' });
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

/** The conversation a start takes up: a new one where this start does not keep its own in the place of the one asked for. */
const placed = <R extends Pick<RoomSpawn, 'session' | 'resume' | 'own'>>(r: R, home: string): R => (startsAnew(home, r) ? { ...r, resume: false } : r);

/** What OpenCode's room and its forks' are alike in: their command line, read by their plugin alone, a never-rule
 *  refused by a throw, and told words never put on a session taken up again. */
export const FORK_DOOR = { args: (r: RoomSpawn, home: string) => roomArgs(placed(r, home)), titles: null, floor: 'deny', toldOnResume: 'dropped', held: heldFile(pluginIn, { owned: true }) } as const satisfies Pick<DoorSpec, 'args' | 'titles' | 'floor' | 'toldOnResume' | 'held'>;

/** OpenCode 2 runs its tools in a server. A room's is its own and ends with it. */
export const opencodeArgs = (r: Opening & Pick<RoomSpawn, 'cli'>): readonly string[] => [...(newer(OWN_SERVER_FROM, r.cli.version) ? [] : ['--standalone']), ...roomArgs(r)];

/** What its plugin tells of a turn's end (task row 87): Kilo, its fork, loads the same plugin. */

export const opencodeRoom = roomDoor({
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: `${CLI} upgrade`,
  pkg: 'opencode-ai',
  home: opencodeHome,
  ...FORK_DOOR,
  args: (r, home) => opencodeArgs(placed(r, home)),
  unheld: opencodeUnheld,
  ...ownDoor(OPENCODE),
  slowStart: installWait,
  ownLogin: () => true,
  login: { env: KEY, asks: 'an OpenCode Zen API key', make: 'opencode.ai → Zen → API keys', shape: /^[\w-]{20,}$/u },
  masked: asGiven(masks),
});
