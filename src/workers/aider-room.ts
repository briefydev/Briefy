// Your own Aider in a room (rooms P3, task row 19; the reference's tier C): the CLI you run every day, on its real
// terminal, in a worktree of its own inside the jail. Aider has no hooks (read from 0.82.3, 2026-09-30), so the room
// reads it through the signal table alone — its bell and its stillness — and a never-rule cannot reach it: the jail is
// its only floor.
//
// - **Its histories live in the room's home**, not the worktree, so they are never part of the change `/done` checks,
//   and a reopened room takes its chat up again from them (`--restore-chat-history`).
// - **Nothing leaves the room**: no update check, no release notes, no analytics, and your `.gitignore` left alone.
// - **The repo's config is the repo's** (task row 124; 0.86.2's `args.py`, run here 2026-10-10): Aider reads the repo's
//   `.aider.conf.yml` as your say — `yes-always`, the lint and test commands it runs after each edit, the files it
//   loads at start — so it is read-only in the room; on Linux one not there is set back before the next start
//   (`set-aside.ts`). The `.env` it reads too stays writable: it is your app's as much as Aider's, an agent's line there
//   still needs your yes to a new file or a command, and the jail is the floor.
// - **No first prompt**: Aider's `--message` runs one and exits, so `/again` opens it empty.
// - **Briefy's browser, told** in a file it reads but never edits (`--read`, 0.82.3 `args.py`): Aider has no instruction
//   file of yours, and any path it is given is read as it stands.
// - **A login it never holds** (keyless rooms, task row 26, P6): an Anthropic API key you give its rooms stays in the
//   daemon; the room holds a placeholder, and Aider is pointed at the daemon's loopback forwarder by the base-URL
//   switch its model library reads (`ANTHROPIC_BASE_URL`, litellm `main.py`, 0.86.2). Traced on fakes (2026-10-01,
//   `scripts/cli-trace.mts`): the key rides `x-api-key` to api.anthropic.com `/v1/messages`, and nothing else
//   carries it — the model price list it fetches from raw.githubusercontent.com carries no login.
import { join } from 'node:path';
import { ANTHROPIC_KEY_LOGIN, roomDoor, type Readied } from './room-door.js';
import { roomWord, writeMade } from './room-home.js';
import { createLoginMask } from './egress-link.js';
import type { RoomVersions } from './room-cli.js';

const CLI = 'aider';
const KEY = 'ANTHROPIC_API_KEY';

/** The daemon's one forwarder for this CLI's rooms: Anthropic's model calls alone, the key in `x-api-key`. */
const masks = createLoginMask({ upstream: { host: 'api.anthropic.com', port: 443, secure: true }, carriers: ['x-api-key'], paths: { allow: ['/v1/messages'] } });

/** Read from 0.82.3 (R23, dated 2026-09-30). Not yet proven with a turn — that waits on a model key. */
const ROOM_VERSIONS: RoomVersions = { oldest: '0.82.3', proven: '0.82.3' };

/** The room's word on Briefy's browser, in its home. */
const NOTE = 'briefy-browser.md';

/** The command line: its histories in the room's home, taken up again on a reopen, Briefy's browser to read, and
 *  nothing sent anywhere. */
export const roomArgs = (r: { readonly home: string; readonly resume: boolean }): readonly string[] => [
  '--no-check-update',
  '--no-show-release-notes',
  '--no-analytics',
  '--no-gitignore',
  '--chat-history-file', join(r.home, 'chat.history.md'),
  '--input-history-file', join(r.home, 'input.history'),
  '--read', join(r.home, NOTE),
  ...(r.resume ? ['--restore-chat-history'] : []),
];

/** The room's home readied — Briefy's browser to read — and, on a key you gave its rooms, a placeholder for it and the
 *  forwarder as its API. */
export const aiderHome = (o: Pick<Readied, 'home' | 'masked'>): Readonly<Record<string, string>> => {
  writeMade(join(o.home, NOTE), roomWord(o.home));
  return o.masked === null ? {} : { [KEY]: o.masked.placeholder, ANTHROPIC_BASE_URL: o.masked.url };
};

export const aiderRoom = roomDoor({
  // No hooks a room can install: no turn's end is told.
  ends: [],
  guarded: { files: ['.aider.conf.yml'] },
  // No first words on its command line: a switch's hand-over goes into its prompt instead (task row 113).
  takesFirst: false,
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: 'aider --upgrade',
  home: aiderHome,
  args: (r, home) => roomArgs({ home, resume: r.resume }),
  titles: null,
  floor: 'deny',
  login: ANTHROPIC_KEY_LOGIN,
  masked: { masks, real: (key) => () => Promise.resolve(key) },
});
