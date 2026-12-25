// Your own Aider in a room (rooms P3, task row 19; the reference's tier C): the CLI you run every day, on its real
// terminal, in a worktree of its own inside the jail, or with no sandbox where the work is the user's own. Aider has no
// hooks (read from 0.82.3, 2026-09-30), so the room reads it through the signal table alone — its bell and its stillness —
// and a never-rule cannot reach it: the sandbox is its only floor where it runs in one.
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
// - **With no sandbox** it starts as the user starts it: none of the above is put on its command line or in its
//   environment, its histories are where the user's settings keep them, and a push by git asks (`as-started.ts`). By
//   default they lie in the checkout: they stay out of the change there, unless the repo tracks them.
import { join } from 'node:path';
import { ANTHROPIC_KEY_LOGIN, roomDoor, type Readied } from './room-door.js';
import { roomWord, writeMade } from './room-home.js';
import { createLoginMask } from './egress-link.js';
import { anthropicKeyForwarder } from './login-mask.js';
import type { RoomVersions } from './room-cli.js';
import { AS_STARTED, startedSaid } from './as-started.js';
import { startsAnew } from './opencode-own.js';
import { excludeOwnFiles } from './own-files.js';
import { daemonGit } from './daemon-git.js';
import type { RoomDoor, RoomSpawn } from './adapter.js';

const CLI = 'aider';
const KEY = 'ANTHROPIC_API_KEY';

/** The daemon's one forwarder for this CLI's rooms: Anthropic's model calls alone, the key in `x-api-key`. */
const masks = createLoginMask(anthropicKeyForwarder());

/** Read from 0.82.3 (R23, dated 2026-09-30). Not yet proven with a turn — that waits on a model key. */
const ROOM_VERSIONS: RoomVersions = { oldest: '0.82.3', proven: '0.82.3' };

/** The room's word on Briefy's browser, in its home. */
const NOTE = 'briefy-browser.md';

const RESTORES = '--restore-chat-history';
const sandboxArgs = (home: string): readonly string[] => [
  '--no-check-update',
  '--no-show-release-notes',
  '--no-analytics',
  '--no-gitignore',
  '--chat-history-file', join(home, 'chat.history.md'),
  '--input-history-file', join(home, 'input.history'),
  '--read', join(home, NOTE),
];
/** The command line: its histories in the room's home, taken up again on a reopen, Briefy's browser to read, and
 *  nothing sent anywhere. With no sandbox, the history alone is taken up again, from where the user's settings keep it. */
export const roomArgs = (r: Pick<RoomSpawn, 'resume'> & Pick<Readied, 'home' | 'own'>): readonly string[] => [
  ...(r.own === undefined ? sandboxArgs(r.home) : []),
  ...(r.resume ? [RESTORES] : []),
];

/** The room's home readied — Briefy's browser to read — and, on a key you gave its rooms, a placeholder for it and the
 *  forwarder as its API. */
export const aiderHome = (o: Pick<Readied, 'home' | 'masked' | 'own'>): Readonly<Record<string, string>> => {
  if (o.own !== undefined) return {};
  writeMade(join(o.home, NOTE), roomWord(o.home));
  return o.masked === null ? {} : { [KEY]: o.masked.placeholder, ANTHROPIC_BASE_URL: o.masked.url };
};

/** Where Aider keeps a conversation and what was typed in it, on its default settings, at the checkout's root. */
const HISTORIES: readonly string[] = ['.aider.chat.history.md', '.aider.input.history'];
/** …and its index of the code, whose folder names its format. */
const INDEX = '.aider.tags.cache.v*';
/** What the row says of the histories: git is asked, for a repo that tracks one or takes it back in has it in the change. */
const historiesSaid = async (cwd: string): Promise<string> => {
  await excludeOwnFiles(cwd, [...HISTORIES, INDEX]);
  const asked = await daemonGit(cwd, ['check-ignore', '--', ...HISTORIES]), ignored = asked.ok ? asked.value.split('\n') : [];
  const [out, kept] = [HISTORIES.filter((name) => ignored.includes(name)), HISTORIES.filter((name) => !ignored.includes(name))];
  return [
    ...(out.length === 0 ? [] : [`left out of this task’s change: ${out.join(' and ')}`]),
    ...(kept.length === 0 ? [] : [`part of this task’s change, since git does not leave it out here: ${kept.join(' and ')}`]),
    'a chat history that your settings keep in the checkout under another name is part of the change',
  ].join('; ');
};

const prepare: NonNullable<RoomDoor['prepare']> = async ({ home, cwd, own, opening }) => {
  const anew = opening !== undefined && startsAnew(home, { ...opening, session: null, own });
  if (own !== undefined) return [startedSaid('Aider'), await historiesSaid(cwd)];
  return anew ? ['this is a new conversation: the one before is in the chat history that Aider keeps for you'] : [];
};

export const aiderRoom = roomDoor({
  ...AS_STARTED,
  prepare,
  guarded: { files: ['.aider.conf.yml'] },
  // No first words on its command line: a switch's hand-over goes into its prompt instead (task row 113).
  takesFirst: false,
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: 'aider --upgrade',
  home: aiderHome,
  args: (r, home) => roomArgs({ home, resume: r.resume, own: r.own }),
  titles: null,
  floor: 'deny',
  toldOnResume: 'dropped',
  login: ANTHROPIC_KEY_LOGIN,
  masked: { masks, real: (key) => () => Promise.resolve(key) },
});
