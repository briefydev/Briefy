// Your own Amp in a room (rooms P3, task row 19; the reference's tier C): the CLI you run every day, on its real
// terminal, in a worktree of its own inside the jail, or with no sandbox where the work is the user's own. Amp has no
// hooks a room can install (read from 0.0.1790692375, 2026-09-30), so the room reads it through the signal table alone —
// its bell and its stillness — and a never-rule cannot reach it: the sandbox is its only floor where it runs in one.
//
// - **Its config and data are the room's** (`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`), never your
//   folders, which the jail hides — and never your `secrets.json` (task row 49): your key stays out of the room.
// - **No session a room can name**: Amp keeps its threads on its server and says a thread's id only on its screen,
//   which a room never reads. A room reopened starts a new thread; your old one is in `amp threads list`.
// - **No first prompt**: Amp takes none on its command line for its own screen, so `/again` opens it empty.
// - **Its login masked** (keyless rooms, task row 26, P6): the room holds a placeholder, never the key you gave its
//   rooms. Amp reaches its server only over https through the jail's proxy (traced on fakes, 0.0.1790844275,
//   2026-10-01: `scripts/cli-trace.mts`), so the proxy hands ampcode.com to the daemon's TLS door, which swaps the key
//   in. The trace saw the key ride `authorization` to `/api/internal` alone — a CLI stopped at its first 401 shows
//   only its first call — so the door refuses the paths Amp's own binary names for signing in and for credentials
//   rather than allowing only what was seen. Not yet proven with a turn: no Amp key on this machine.
// - **With no sandbox** it starts as the user starts it: none of the above is in its environment, and its config, data
//   and login are the user's own (`as-started.ts`).
import { join } from 'node:path';
import type { RepoSay, RoomDoor } from './adapter.js';
import { AS_STARTED, startedSaid } from './as-started.js';
import type { RoomVersions } from './room-cli.js';
import { doorLogin, roomDoor, type Readied } from './room-door.js';
import { writeAboveWorktree } from './room-home.js';
import { startsAnew } from './opencode-own.js';
import { createLoginMask } from './egress-link.js';
import { oneHostDoor } from './login-mask.js';

const CLI = 'amp';
const KEY = 'AMP_API_KEY';
/** Where an access token is made: Amp's settings, under Security. */
const MAKE = 'ampcode.com → Settings → Security → Access token';

/** The paths of Amp's server a room's key may never reach, each named in its binary (0.0.1790844275): signing in and
 *  out, and the credentials it keeps for you — a room has no business minting or reading one. */
const KEPT_OUT: readonly string[] = ['/api/auth/', '/api/oauth/', '/api/user-actor-credentials'];

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door on ampcode.com: the key rides `authorization`. */
const masks = createLoginMask(oneHostDoor('ampcode.com', { deny: KEPT_OUT }));

/** Read from 0.0.1790692375 (R23, dated 2026-09-30). Not yet proven with a turn — that waits on a login. */
const ROOM_VERSIONS: RoomVersions = { oldest: '0.0.1790692375', proven: '0.0.1790692375' };

/** Where Amp keeps its config, its data and its cache in the room's home, and a placeholder for the key you gave its
 *  rooms with the certificate of the room's own authority to trust; Briefy's
 *  browser told above the worktree, where Amp's docs say it reads `AGENTS.md` from every folder up to your home —
 *  not proven here: no Amp login on this machine (2026-10-01). */
export const ampHome = (o: Pick<Readied, 'home' | 'masked' | 'cwd' | 'own'>): Readonly<Record<string, string>> => {
  if (o.own !== undefined) return {};
  writeAboveWorktree(o.cwd);
  return { XDG_CONFIG_HOME: join(o.home, 'config'), XDG_DATA_HOME: join(o.home, 'data'), XDG_CACHE_HOME: join(o.home, 'cache'), ...doorLogin(o, KEY) };
};

/** What Amp reads as your say in the checkout (its manual, 2026-10-10): the nearest `.amp/settings.json` or `.jsonc` up
 *  to the repo's root — its permissions, the commands it runs unasked and its MCP servers — loaded with no question asked,
 *  so read-only in the room; on Linux one not there is set back before the next start (`set-aside.ts`, task row 124). */
const REPO_SAY: RepoSay = { files: [join('.amp', 'settings.json'), join('.amp', 'settings.jsonc')] };

const prepare: NonNullable<RoomDoor['prepare']> = ({ home, own, opening }) => {
  const anew = opening !== undefined && startsAnew(home, { ...opening, session: null, own });
  if (own !== undefined) return Promise.resolve([startedSaid('Amp')]);
  return Promise.resolve(anew ? ['this is a new conversation: the one before is in your own Amp threads, which `amp threads list` shows in your terminal'] : []);
};

export const ampRoom = roomDoor({
  ...AS_STARTED,
  prepare,
  guarded: REPO_SAY,
  // No first words on its command line: a switch's hand-over goes into its prompt instead (task row 113).
  takesFirst: false,
  // Its word lies above the worktree, in a folder every room of the repo shares (task row 122).
  ownWord: false,
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: `${CLI} update`,
  pkg: '@sourcegraph/amp',
  home: ampHome,
  args: () => [],
  titles: null,
  floor: 'deny',
  toldOnResume: 'dropped',
  // An access token starts with sgamp_; the session token `amp login` stores is refused by Amp's own CLI (its execute-mode
  // docs, read 2026-11-03: https://ampcode.com/docs/cli/execute-mode), so the card says so rather than keep it.
  login: { env: KEY, asks: 'an Amp access token', make: MAKE, shape: /^sgamp_[\w-]{14,}$/u, refused: `that is not an Amp access token — the session token \`amp login\` stores does not work here; make an access token at ${MAKE} (it starts with sgamp_)` },
  masked: { masks, real: (key) => () => Promise.resolve(key) },
});
