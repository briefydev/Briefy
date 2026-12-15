// Your own Kilo CLI in a room (rooms P3, task row 19): a fork of OpenCode, so its room is OpenCode's room under Kilo's
// names (`opencode-room.ts`). What it is started with, and why (read from the 7.8.3 binary and its own config guide,
// 2026-10-03):
//
// - **Its config and data are the room's**: XDG's folders in the room's home (`kilo debug paths` follows them), and a
//   config folder of the room's own (`KILO_CONFIG_DIR`, appended to its search list) holding the room's config — not a
//   copy of yours, which may hold a provider's key (`provider.kilo.options.apiKey`). The repo's config is not read
//   (`KILO_DISABLE_PROJECT_CONFIG`).
// - **OpenCode's plugin, as it is**: Kilo loads `{plugin,plugins}/*.{ts,js}` from every config folder and triggers the
//   same hooks with the same shapes (`tool.execute.before` with `{tool, sessionID, callID}` and `{args}`, `chat.message`,
//   the `session.idle` event), so a never-rule is refused there by a throw.
// - **Nothing leaves the room**: no update (`KILO_DISABLE_AUTOUPDATE`), no sharing, no session upload to Kilo's cloud
//   (`KILO_DISABLE_SESSION_INGEST`), no PostHog (`KILO_TELEMETRY_LEVEL` other than `all` turns it off), and none of the
//   first CLI's files read (`KILO_DISABLE_CLAUDE_CODE`).
// - **Its session**: `--session` to take one up again, `--prompt` on a new one — never both, as its parent's room; that
//   Kilo drops `--prompt` on a session taken up again, as OpenCode does, is not proven on Kilo's own screen.
// - **A login it never holds** (keyless rooms, task row 26): a Kilo API key you give its rooms stays in the daemon; the
//   room holds a placeholder. Traced on fakes (7.8.3, 2026-10-03, `scripts/cli-trace.mts -- kilo run`): Kilo reads
//   `KILO_API_KEY` and sends it in `authorization` to api.kilo.ai (`/api/user`, `/api/openrouter/models`,
//   `/api/openrouter/chat/completions`) over https through the jail's proxy, trusting the room's authority
//   (`NODE_EXTRA_CA_CERTS`, read by its Bun); models.dev and PostHog carried no login. The door refuses the paths its
//   binary names for signing in (`/api/device-auth/`) and its tRPC procedures (`/api/trpc/`), whose full list no trace
//   shows. Without a key it would run anonymously; a room runs on the key you gave it or is refused (`room-login.ts`).
//   Not yet proven with a turn: no Kilo key on this machine.
import type { RoomVersions } from './room-cli.js';
import { asGiven, doorLogin, roomDoor, type Readied } from './room-door.js';
import { createLoginMask } from './egress-link.js';
import { oneHostDoor } from './login-mask.js';
import { FORK_DOOR, forkConfig, OPENCODE_ENDS } from './opencode-room.js';
import { xdgRoom } from './room-home.js';

const CLI = 'kilo';
const KEY = 'KILO_API_KEY';

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door on api.kilo.ai: the key rides `authorization`. */
const masks = createLoginMask(oneHostDoor('api.kilo.ai', { deny: ['/api/device-auth/', '/api/trpc/'] }));

/** Read from 7.8.3 (R23, dated 2026-10-03). Not yet proven with a turn — that waits on a Kilo key. */
const ROOM_VERSIONS: RoomVersions = { oldest: '7.8.3', proven: '7.8.3' };

/** The room's home readied — its config, its plugin, your instructions then the repo's then Briefy's browser — and what
 *  Kilo is told to find it by: on a key you gave its rooms, a placeholder for it and its authority's certificate. */
export const kiloHome = ({ home, facts, cwd, masked = null }: Pick<Readied, 'home' | 'facts' | 'cwd'> & Partial<Pick<Readied, 'masked'>>): Readonly<Record<string, string>> => ({
  KILO_CONFIG_DIR: forkConfig({ home, facts, cwd }, { name: CLI, file: 'kilo.json', plugin: '@kilocode/plugin', own: {} }),
  KILO_DISABLE_PROJECT_CONFIG: 'true',
  KILO_DISABLE_AUTOUPDATE: 'true',
  KILO_DISABLE_SHARE: 'true',
  KILO_DISABLE_SESSION_INGEST: 'true',
  KILO_DISABLE_CLAUDE_CODE: 'true',
  KILO_TELEMETRY_LEVEL: 'off',
  ...xdgRoom(home),
  ...doorLogin({ home, masked }, KEY),
});

export const kiloRoom = roomDoor({
  ends: OPENCODE_ENDS,
  cli: CLI,
  also: ['kilocode'],
  versions: ROOM_VERSIONS,
  update: `${CLI} upgrade`,
  pkg: '@kilocode/cli',
  home: kiloHome,
  ...FORK_DOOR,
  login: { env: KEY, asks: 'a Kilo API key', make: 'app.kilo.ai → your account', shape: /^[\w.-]{20,}$/u },
  masked: asGiven(masks),
});
