// Your own Kilo CLI in a room (rooms P3, task row 19): a fork of OpenCode, so its room is OpenCode's room under Kilo's
// names (`opencode-room.ts`). What it is started with, and why (read from the 7.8.3 binary and its own config guide,
// 2026-10-03):
//
// - **Its config and data are the room's**: XDG's folders in the room's home (`kilo debug paths` follows them), and a
//   config folder of the room's own (`KILO_CONFIG_DIR`, appended to its search list) holding the room's config —
//   yours, without the providers, tool servers and plugins, which may hold a key (`provider.kilo.options.apiKey`). The repo's config is not read
//   (`KILO_DISABLE_PROJECT_CONFIG`).
// - **OpenCode's plugin, as it is**: Kilo loads `{plugin,plugins}/*.{ts,js}` from every config folder and triggers the
//   same hooks with the same shapes (`tool.execute.before` with `{tool, sessionID, callID}` and `{args}`, `chat.message`,
//   the `session.idle` event), so a call the gate refuses is refused there by a throw.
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
//   shows. Without a key it would run anonymously; a room runs on the key you gave it or is refused (`room-login.ts`),
//   and from `KEYLESS_FROM` on opens with none.
//   Not yet proven with a turn: no Kilo key on this machine.
import { newer } from '../core/update-check.js';
import type { RoomVersions } from './room-cli.js';
import { asGiven, doorLogin, roomDoor, type Readied } from './room-door.js';
import { createLoginMask } from './egress-link.js';
import { oneHostDoor } from './login-mask.js';
import { shellIn } from './gemini-own.js';
import { OPENCODE_READS, ownDoor, type OwnFork } from './opencode-own.js';
import { FORK_DOOR, forkConfig, ownHome } from './opencode-room.js';
import { xdgRoom } from './room-home.js';
import type { SessionReads } from './session-calls.js';
import { fieldOf } from './tool-calls.js';

const CLI = 'kilo';
const KEY = 'KILO_API_KEY';

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door on api.kilo.ai: the key rides `authorization`. */
const masks = createLoginMask(oneHostDoor('api.kilo.ai', { deny: ['/api/device-auth/', '/api/trpc/'] }));

/** Read from 7.8.3 (R23, dated 2026-10-03). Not yet proven with a turn — that waits on a Kilo key. */
const ROOM_VERSIONS: RoomVersions = { oldest: '7.8.3', proven: '7.8.3' };

/** The tools of Kilo's own that name one file. */
const FILES: ReadonlyMap<string, 'read' | 'edit'> = new Map([['send_file', 'read'], ['generate_image', 'edit']]);
const KILO_READS: SessionReads = {
  asksUnder: CLI,
  callsIn: (tool, input, log) => {
    if (tool === 'background_process') return shellIn(input, 'workdir');
    const kind = FILES.get(tool), path = fieldOf(input, 'path'), image = tool === 'generate_image' ? fieldOf(input, 'image') : null;
    if (kind === undefined) return OPENCODE_READS.callsIn(tool, input, log);
    return [...(image === null ? [] : [{ kind: 'read' as const, path: image }]), ...(path === null ? [] : [{ kind, path }])];
  },
};
/** Kilo signs in with an account of its own from here on, and reads no key. */
const KEYLESS_FROM = '7.8.43';
/** Whether this Kilo runs its own models on a key. */
const readsKey = (version: string): boolean => newer(KEYLESS_FROM, version);
/** What a tab's row says of the account such a Kilo signs in with. In the sandbox on macOS it cannot reach its account
 *  folder, and then it lists none of its own service's models. */
const ACCOUNT = [
  'this Kilo signs in with a Kilo account and does not use a key given to Briefy; a tab without the sandbox uses that account',
  ...(process.platform === 'darwin' ? ['in the sandbox on a Mac, this Kilo cannot reach its account folder, so the models of Kilo’s own service are not there; a tab without the sandbox has them'] : []),
];
const KILO: OwnFork = {
  setup: { name: CLI, called: 'Kilo', files: ['config.json', 'kilo.json', 'kilo.jsonc', 'opencode.json', 'opencode.jsonc'], whole: null, login: CLI, homes: ['.kilocode', '.kilo'], fills: true, oneFolderFrom: null },
  // Kilo joins a daemon of the user's where one runs, which has no plugin of Briefy's.
  key: KEY, content: 'KILO_CONFIG_CONTENT', pure: 'KILO_PURE', sets: { KILO_DISABLE_AUTOUPDATE: 'true', KILO_NO_DAEMON: '1' }, reads: KILO_READS,
  hooksClosed: 'of which Briefy does not know what it reads',
  sandboxed: (version) => (readsKey(version) ? [] : ACCOUNT),
  paid: () => `Kilo runs here on your own sign-ins; one older than ${KEYLESS_FROM} runs its own models on the key you gave Briefy`,
};
/** The room's home readied — its config, its plugin, your instructions then the repo's then Briefy's browser — and what
 *  Kilo is told to find it by: on a key you gave its rooms, a placeholder for it and its authority's certificate. */
export const kiloHome = ({ home, facts, cwd, masked = null, own }: Pick<Readied, 'home' | 'facts' | 'cwd' | 'own'> & Partial<Pick<Readied, 'masked'>>): Readonly<Record<string, string>> => (own !== undefined ? ownHome(KILO, { home, facts, masked }) : {
  KILO_CONFIG_DIR: forkConfig({ home, facts, cwd }, { ...KILO.setup, file: 'kilo.json', plugin: '@kilocode/plugin' }),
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
  cli: CLI,
  also: ['kilocode'],
  versions: ROOM_VERSIONS,
  update: `${CLI} upgrade`,
  pkg: '@kilocode/cli',
  home: kiloHome,
  ...FORK_DOOR,
  ...ownDoor(KILO),
  login: { env: KEY, asks: 'a Kilo API key', make: 'app.kilo.ai → your account', shape: /^[\w.-]{20,}$/u },
  masked: { ...asGiven(masks), readsKey },
});
