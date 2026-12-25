// Your own Kimi Code in a room (rooms P3, task row 19): Moonshot's CLI, `kimi` — the 2.x rewrite that replaced the Python
// kimi-cli, which its own migration guide phases out. What it is started with, and why (read from the 2.1.1 release,
// its source at that tag and its docs, 2026-10-03):
//
// - **Its home is the room's** (`KIMI_CODE_HOME`, `bootstrap.ts`): its config, sessions, logs and sign-ins — never a
//   copy of yours. The room's `config.toml` is its own.
// - **Hooks that watch**, in a plugin of the room's (`plugins/installed.json` and its manifest, held): the first CLI's
//   event names and payload, its interrupt too. Only `deny` blocks a call (`runHook.ts structuredOutput`), so a
//   never-rule is refused there. Its session's id arrives in the session's first hook, and the room takes it up again
//   with `--session`. In the room's own `config.toml`, which Kimi writes itself, an agent's edit took them out the
//   moment you typed `/reload`, which reads it again (2.1.1 against a stand-in model, 2026-10-10, task row 121); an
//   MCP server it added to `mcp.json` ran unasked at the next start, so that file goes at every start.
// - **The folder is yours to trust**: Kimi asks before it starts in a folder it has not been told to trust, and quits
//   on a no (`kimi-tui.ts maybeRunWorkspaceTrustPrompt`); the room never answers for you. Trusted, it starts the MCP
//   servers the repo names (`.mcp.json` at its root, `.kimi-code/mcp.json` where it runs — its own words) and watches
//   both as they change, so the two are read-only in the room (task row 124). On Linux one not there is held by an empty
//   folder: run with a folder in the place of each, Kimi read it as nothing there and went on (2.1.1, 2026-10-10).
// - **No first prompt**: Kimi takes none for its own screen (`-p` runs one and exits), so `/again` opens it empty.
// - **Nothing leaves the room**: no update check or install (`KIMI_CODE_NO_AUTO_UPDATE`) and no telemetry
//   (`KIMI_DISABLE_TELEMETRY`, and `telemetry = false`).
// - **Your instructions, then Briefy's browser**, as its global `AGENTS.md` in its home; the repo's it reads itself.
// - **A login it never holds** (keyless rooms, task row 26): a Kimi Platform API key you give its rooms stays in the
//   daemon; the room holds a placeholder in `KIMI_API_KEY`, which the room's provider names (`api_key_env`), so no key
//   is ever written in its config. Kimi refreshes such a provider's models at start (`refreshProviderModels.ts`, open
//   platforms) and sets the default model itself. Traced on fakes (2.1.1, 2026-10-03, `scripts/cli-trace.mts`): the
//   key rides `authorization` to api.moonshot.ai `/v1/chat/completions`, over https through the jail's proxy, trusting
//   the room's authority (`NODE_EXTRA_CA_CERTS`). The platform is the global one (platform.kimi.ai), or mainland
//   China's (api.moonshot.cn) where your own config names it. Not yet proven with a turn: no Kimi key on this machine.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { createLoginMask } from './egress-link.js';
import { doorOnly } from './login-mask.js';
import type { RoomVersions } from './room-cli.js';
import { asGiven, doorLogin, resumedBy, roomDoor, type Opening, type Readied } from './room-door.js';
import { type EventMap, hooksFor, sameNames, textIn, writeInstructionsTo, writeMade } from './room-home.js';

const CLI = 'kimi';
const KEY = 'KIMI_API_KEY';
const OWN = '.kimi-code';

/** Read from 2.1.1 (R23, dated 2026-10-03); the Python kimi-cli before it is refused as too old. */
const ROOM_VERSIONS: RoomVersions = { oldest: '2.1.1', proven: '2.1.1' };

/** Its events: the first CLI's names (`docs/en/customization/hooks.md`), each as the room hears it. */
const EVENTS: EventMap = sameNames(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd']);

/** Kimi's two open platforms (`oauth/src/open-platform.ts`): the provider id it refreshes, and its API. */
const PLATFORMS = { global: { id: 'moonshot-ai', api: 'https://api.moonshot.ai/v1' }, mainland: { id: 'moonshot-cn', api: 'https://api.moonshot.cn/v1' } } as const;

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door on either platform's API: the key rides
 *  `authorization`, to the model API alone. */
const masks = createLoginMask(doorOnly('api.moonshot.ai', { hosts: [{ host: /^api\.moonshot\.(?:ai|cn)$/u, paths: { allow: ['/v1/'] } }], permitted: ['api.moonshot.ai', 'api.moonshot.cn'] }));

/** The platform of yours: mainland China's where your own config names its provider, else the global one. */
const yourPlatform = (): (typeof PLATFORMS)[keyof typeof PLATFORMS] => (/\[providers\."?moonshot-cn"?\]/u.test(textIn(join(homedir(), OWN, 'config.toml')) ?? '') ? PLATFORMS.mainland : PLATFORMS.global);

/** The room's `config.toml`: no telemetry, and the platform's provider reading its key from `KIMI_API_KEY`. Each string
 *  is written as JSON writes it, which TOML reads as a basic string. */
export const roomConfig = (platform = yourPlatform()): string =>
  `telemetry = false\n\n[providers.${JSON.stringify(platform.id)}]\ntype = "kimi"\nbase_url = ${JSON.stringify(platform.api)}\napi_key_env = ${JSON.stringify(KEY)}\n`;

/** The room's plugin, which Kimi loads from its record in `installed.json` and runs the hooks of (2.1.1). */
const PLUGIN = 'briefy-room';
const pluginsIn = (home: string): string => join(home, 'kimi', 'plugins');
const manifestIn = (home: string): string => join(pluginsIn(home), PLUGIN, 'kimi.plugin.json');
const installedIn = (home: string): string => join(pluginsIn(home), 'installed.json');
/** When the room's plugin says it was installed: a fixed day, so its record never changes. */
const INSTALLED = '2026-10-10T00:00:00.000Z';

/** The most seconds Kimi's schema takes for a hook. */
const LONGEST_CALL_S = 600;

/** The room's plugin manifest: its hooks, the first CLI's events. */
export const roomPlugin = (facts: string): Readonly<Record<string, unknown>> => ({
  name: PLUGIN,
  version: '1.0.0',
  description: "Briefy's room",
  hooks: Object.values(hooksFor(facts, EVENTS, (command, event, timeout) => ({ event, command, timeout }), { longestS: LONGEST_CALL_S })),
});

/** The room's plugin installed and on, and no other. */
const installed = (home: string): Readonly<Record<string, unknown>> => {
  const root = join(pluginsIn(home), PLUGIN);
  return { version: 1, plugins: [{ id: PLUGIN, root, enabled: true, installedAt: INSTALLED, updatedAt: INSTALLED, source: 'local', originalSource: root }] };
};

/** The command line: the session taken up again, once the room has learnt it; a new one starts bare. */
export const roomArgs = (r: Opening): readonly string[] => resumedBy('--session', r) ?? [];

/** The room's home readied — its config, your instructions then Briefy's browser — and what Kimi is told to find it by:
 *  on a key you gave its rooms, a placeholder for it and its authority's certificate. */
export const kimiHome = (o: Pick<Readied, 'home' | 'facts' | 'cwd' | 'masked'>): Readonly<Record<string, string>> => {
  const own = join(o.home, 'kimi');
  writeMade(join(own, 'config.toml'), roomConfig());
  writeMade(manifestIn(o.home), JSON.stringify(roomPlugin(o.facts)));
  writeMade(installedIn(o.home), JSON.stringify(installed(o.home)));
  rmSync(join(own, 'mcp.json'), { force: true });
  writeInstructionsTo(join(own, 'AGENTS.md'), join(homedir(), OWN, 'AGENTS.md'), { cwd: o.cwd, names: [], home: o.home });
  return { KIMI_CODE_HOME: own, KIMI_CODE_NO_AUTO_UPDATE: '1', KIMI_DISABLE_TELEMETRY: '1', ...doorLogin(o, KEY) };
};

export const kimiRoom = roomDoor({
  guarded: { files: ['.mcp.json', join('.kimi-code', 'mcp.json')], folderForFile: true },
  // Its plugin and its record held, and the plugins folder Briefy's: another plugin is gone at the next start.
  held: (home) => [manifestIn(home), installedIn(home)].map((file) => ({ file, owns: pluginsIn(home) })),
  // No first words on its command line: a switch's hand-over goes into its prompt instead (task row 113).
  takesFirst: false,
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: 'npm i -g @moonshot-ai/kimi-code',
  home: kimiHome,
  args: (r) => roomArgs(r),
  titles: null,
  floor: 'deny',
  toldOnResume: 'dropped',
  login: { env: KEY, asks: 'a Kimi Platform API key', make: 'platform.kimi.ai → API keys', shape: /^sk-[\w-]{20,}$/u },
  masked: asGiven(masks),
});
