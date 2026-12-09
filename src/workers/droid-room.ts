// Your own Droid (Factory) in a room (rooms P3, task row 19): the CLI you run every day, on its real terminal, in a
// worktree of its own inside the jail. Droid ships compiled and closed, so what it is started with was read from the
// 0.232.0 binary's own strings, its runs on this machine and Factory's docs (2026-10-03):
//
// - **Its home is the room's** (`FACTORY_HOME_OVERRIDE`, which it takes before `HOME`): its `.factory` folder — sessions,
//   settings, logs — was written under the override alone (run in a home of its own, 2026-10-03). Its login is kept in
//   a file there, never Keychain (`FACTORY_DISABLE_KEYRING`), which the jail denies.
// - **Hooks that watch**, in settings of the room's that Droid only reads (`FACTORY_RUNTIME_SETTINGS_PATH`, held): the
//   first CLI's events, payload and answer, so the room reads them as its own, and a never-rule is put to you as
//   Droid's own question (`permissionDecision: "ask"`). Its conversation's id arrives in the session's first hook, and
//   the room takes it up again with `--resume`. None of your settings is copied: they can hold a model key of yours
//   (`byok-config`). Droid reads its own `.factory/settings.json` again as it changes: an agent's edit there took the
//   room's hooks out within a second, so none is kept there (task row 121, 0.238.0 against a stand-in model, 2026-10-10).
// - **Your say is yours, in both its `.factory` folders** (task row 124; 0.238.0 against a stand-in model, 2026-10-10).
//   Droid reads its settings and their local layer, its hooks and its MCP servers from the room's home and from the
//   repo's own `.factory`, again as each changes, the repo's whether its folder is trusted or not. An agent's allow list
//   written there let a command your autonomy refused run at once; a hook, or an MCP server, it added there ran
//   unasked. So the home's files are Briefy's and held (`SAID`, Droid told never to write its settings back:
//   `FACTORY_DISABLE_SETTINGS_PERSISTENCE`), and the checkout's are guarded: read as the repo has them, written by no
//   one in the room — its specs and its droids' folders written as before. On Linux one not there is held by an empty
//   folder: Droid run with a folder in the place of each read it as nothing there and went on (0.238.0, 2026-10-10).
// - **Nothing leaves the room**: no update (`FACTORY_DROID_AUTO_UPDATE_ENABLED=false`, read before any setting), no
//   session mirrored to Factory's web (`cloudSessionSync`); its telemetry, which carries the key, is refused at the door.
// - **A first prompt**, after `--` and one space: Droid runs a first word it knows as one of its commands (`droid --
//   help` printed its help, 2026-10-03), so a prompt like `update` would update it. Words `/tell` gave are not put on a
//   session taken up again: that Droid sends them there is not proven.
// - **A login it never holds** (keyless rooms, task row 26): a Factory API key you give its rooms stays in the daemon;
//   the room holds an `fk-` placeholder, the prefix Droid tells a key by. Traced on fakes (0.232.0, 2026-10-03,
//   `scripts/cli-trace.mts -- droid exec`): the key rides `authorization` to api.factory.ai — its account, flags,
//   sessions and model calls (`/api/llm/o/v1/responses`) — and to telemetry.factory.ai, over https through the jail's
//   proxy, trusting the room's authority (`NODE_EXTRA_CA_CERTS`, read by its Bun). The door refuses the paths its binary
//   names for signing in, for service accounts and for running the organisation, and every telemetry call. Opened in
//   its jail on a fake key (2026-10-03), its account calls went through the door to api.factory.ai and came back 401,
//   its telemetry was refused at the door, and Droid quit on the bad key. Not yet proven with a turn: no Factory key
//   on this machine.
import { asGiven, doorLogin, roomDoor, type Opening, type Readied } from './room-door.js';
import type { RoomVersions } from './room-cli.js';
import type { RepoSay } from './adapter.js';
import { createLoginMask } from './egress-link.js';
import { doorOnly } from './login-mask.js';
import { endsOf, type EventMap, hooksFor, sameNames, writeInstructionsTo, writeMade } from './room-home.js';
import { PTY } from '../core/budgets.js';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';

const CLI = 'droid';
const KEY = 'FACTORY_API_KEY';
const FACTORY = '.factory';

/** Read from 0.232.0 (R23, dated 2026-10-03). Not yet proven with a turn — that waits on a Factory key. */
const ROOM_VERSIONS: RoomVersions = { oldest: '0.232.0', proven: '0.232.0' };

/** A Factory key's look — `fk-` and more, as Droid's own secret scanner names one — worn by its placeholder. */
const KEY_BYTES = 24;
const keyShaped = (): string => `fk-${randomBytes(KEY_BYTES).toString('hex')}`;

/** The paths of Factory's API a room's key may never reach, each named in Droid's binary: signing in, service accounts
 *  (each with a key of its own), and running the organisation — its members, teams, subscription and connectors. */
const KEPT_OUT: readonly string[] = ['/api/auth/', '/api/app/auth/', '/api/service-accounts', '/api/organization/members', '/api/organization/subscription/', '/api/v1/organization/', '/api/connectors/admin/', '/api/v0/act-as-grants/'];

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door: the key rides `authorization` to Factory's API
 *  (its EU one too), and its telemetry is refused whole. */
const masks = createLoginMask({
  ...doorOnly('api.factory.ai', {
    hosts: [
      { host: /^api(?:\.eu)?\.factory\.ai$/u, paths: { deny: KEPT_OUT } },
      { host: /^telemetry\.factory\.ai$/u, paths: { allow: [] } },
    ],
    permitted: ['factory.ai'],
  }),
  placeholder: keyShaped,
});

/** Its events: the first CLI's names, each as the room hears it. */
const EVENTS: EventMap = sameNames(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd']);

/** The command line: its session taken up again, or a new one with a first prompt for `/again` after `--` and a space. */
export const roomArgs = (r: Opening): readonly string[] => (r.resume ? ['--resume', r.session] : r.first === undefined ? [] : ['--', ` ${r.first}`]);

/** What Droid reads as your say in a `.factory` folder (0.238.0): its settings and their local layer — allow lists and
 *  session defaults among them — its hooks, the older folder it reads them from where `hooks.json` is not there, and
 *  its MCP servers. */
const SAID: RepoSay = { files: ['settings.json', 'settings.local.json', 'hooks.json', 'mcp.json'].map((name) => join(FACTORY, name)), folders: [join(FACTORY, 'hooks')], folderForFile: true };

/** The room's own `.factory` files, as Briefy writes and holds them: no session mirrored to Factory's web, and nothing
 *  else — no hook, no MCP server, no allow list. */
const KEPT: Readonly<Record<string, unknown>> = { 'settings.json': { cloudSessionSync: false }, 'settings.local.json': {}, 'hooks.json': {}, 'mcp.json': { mcpServers: {} } };

/** The room's home readied — its own `.factory` files (`KEPT`), the room's hooks, your own instructions then Briefy's
 *  browser where Droid reads your personal ones — and what Droid is told to find it by: on a key you gave its rooms, a
 *  placeholder for it and its authority's certificate. */
export const droidHome = (o: Pick<Readied, 'home' | 'facts' | 'cwd' | 'masked'>): Readonly<Record<string, string>> => {
  const own = join(o.home, FACTORY);
  const hooks = hooksFor(o.facts, EVENTS, (command) => [{ hooks: [{ type: 'command', command, timeout: PTY.roomHookS }] }]);
  for (const [name, kept] of Object.entries(KEPT)) writeMade(join(own, name), JSON.stringify(kept));
  writeMade(runtimeIn(o.home), JSON.stringify({ hooks }));
  writeInstructionsTo(join(own, 'AGENTS.md'), join(homedir(), FACTORY, 'AGENTS.md'), { cwd: o.cwd, names: [], home: o.home });
  return {
    FACTORY_HOME_OVERRIDE: o.home,
    FACTORY_RUNTIME_SETTINGS_PATH: runtimeIn(o.home),
    FACTORY_DISABLE_SETTINGS_PERSISTENCE: '1',
    FACTORY_DISABLE_KEYRING: '1',
    FACTORY_DROID_AUTO_UPDATE_ENABLED: 'false',
    ...doorLogin(o, KEY),
  };
};

/** The room's hooks, in runtime settings Droid merges over its own and never writes (task row 121). */
const runtimeIn = (home: string): string => join(home, 'droid-held', 'settings.json');

export const droidRoom = roomDoor({
  ends: endsOf(EVENTS),
  // The room's hooks, and its own `.factory` files, held; the checkout's guarded (task rows 121 and 124).
  held: (home) => [{ file: runtimeIn(home), owns: dirname(runtimeIn(home)) }, ...Object.keys(KEPT).map((name) => ({ file: join(home, FACTORY, name) }))],
  guarded: SAID,
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: `${CLI} update`,
  home: droidHome,
  args: (r) => roomArgs(r),
  titles: null,
  floor: 'ask',
  toldOnResume: 'dropped',
  login: { env: KEY, asks: 'a Factory API key', make: 'app.factory.ai/settings/api-keys', shape: /^fk-[\w-]{20,}$/u },
  masked: asGiven(masks),
});
