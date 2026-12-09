// E159's recorder (rooms P2, task row 6; the rooms reference's "Capture oracle"): a vendor CLI's own screen as its room
// sees it. It is opened through the CLI's real room door — its flags, its environment and its terminal's answers are a
// room's — in the jail with no network and a throwaway home, so no model is called and no login of yours is read.
// Every byte it writes is taped and cut where its screen settles, over a walk of keys that spends nothing: its prompt,
// the `/` menu shut with Esc, a line typed, Shift+Enter and a second line, then Ctrl+C until it leaves. No key goes in
// blind (a typed Enter once took a CLI's "update now", 2026-09-27): Enter goes only to a screen named here, and the
// walk goes on only once the CLI's own prompt is on the screen.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { PTY } from '../core/budgets.js';
import { renderGrid } from '../core/cell.js';
import { err, ok, type Result } from '../core/result.js';
import { localDate } from '../core/time.js';
import { createTerminal, type Terminal } from '../core/vt.js';
import type { RoomDoor, SpawnOptions, Worker } from './adapter.js';
import type { Capture, Step } from './captures.js';
import { claudeCodeAdapter } from './claude-code.js';
import { codexAdapterFor } from './codex.js';
import { tempDir, tempRepo, until } from './fixture.js';
import { detectedJail, type Jail } from './jail.js';
import { answersFor } from './vendor-home.js';

/** A screen that wrote nothing for this long has settled. */
const QUIET_MS = 1000;
/** The longest one step is waited on: a CLI's start with no network to reach. */
const STEP_MS = 30_000;
const ESC = '\u001b';
const CTRL_C = '\u0003';
/** Rows of the last screen a refusal quotes. */
const QUOTED_ROWS = 6;

type Key = { readonly after: string; readonly keys: string };

/** The walk every CLI takes from its prompt. Shift+Enter goes as CSI 13;2u, a newline in both CLIs (the reference's A5). */
const WALK: readonly Key[] = [
  { after: '/', keys: '/' },
  { after: 'esc', keys: ESC },
  { after: 'backspace', keys: '\u007f' },
  { after: 'a line typed', keys: 'hello from the capture' },
  { after: 'shift+enter and a second line', keys: `${ESC}[13;2uand a second line` },
  { after: 'ctrl+c', keys: CTRL_C },
  { after: 'ctrl+c again', keys: CTRL_C },
  { after: 'ctrl+c a third time', keys: CTRL_C },
];

/** What a CLI's walk needs: its door; the session a room presets for it ('' where the CLI names its own); its prompt on
 *  the screen; a screen it may open on first, with the room's own answer to it; and a login of no one's, where it
 *  would draw its sign-in instead of its prompt — a key no model is ever called with. */
type Walked = {
  readonly cli: string;
  readonly door: RoomDoor | undefined;
  readonly session: () => string;
  readonly prompt: RegExp;
  readonly first?: Key & { readonly screen: RegExp };
  readonly seed?: (home: string) => void;
};

/** The CLIs a capture is recorded of, by the name the capture keeps. */
const WALKED = [
  { cli: 'claude', door: claudeCodeAdapter.room, session: randomUUID, prompt: /^❯/mu },
  {
    cli: 'codex',
    door: codexAdapterFor(null).room,
    session: () => '',
    prompt: /^› (?!\d\.)/mu,
    // From 0.157 a room's untrusted worktree opens on this screen every time: Enter opens it restricted (`codex-room.ts`).
    first: { screen: /Folder access/u, after: 'enter: open restricted', keys: '\r' },
    seed: (home) => {
      writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-no-model-is-called' }));
    },
  },
] as const satisfies readonly Walked[];

export type CapturedCli = (typeof WALKED)[number]['cli'];
export const CAPTURED_CLIS: readonly CapturedCli[] = WALKED.map((w) => w.cli);

/** What an eval hands every spawn: the bus, the gates, the port. */
export type SpawnBase = (o: { readonly jail: Jail; readonly vendorHome: string }) => Pick<SpawnOptions, 'bus' | 'onPermission' | 'onAsk' | 'forbid' | 'jail' | 'vendorHome' | 'port' | 'profile'>;

/** The machine's home spelled with the same length and no name, so a capture carries no one's user name and every
 *  line it lays out keeps its width. */
const HOME = homedir();
const NO_NAME = join(dirname(HOME), 'x'.repeat(basename(HOME).length));
const scrubbed = (bytes: string): string => bytes.replaceAll(HOME, NO_NAME);

const text = (t: Terminal): string => renderGrid(t.grid()).map((row) => row.trimEnd()).join('\n');
const lastRows = (t: Terminal): string =>
  renderGrid(t.grid())
    .map((row) => row.trim())
    .filter((row) => row !== '')
    .slice(-QUOTED_ROWS)
    .join(' / ');

/** What the room has written so far, when it last wrote, and whether its program has left: set from the terminal's
 *  tape and the room's news, which the walk's own flow cannot see. */
type Tape = { taped: string; wrote: number; left: boolean };
type Opened = { readonly worker: Worker; readonly version: string; readonly tape: Tape; readonly screen: Terminal };

const SIZE = { cols: PTY.cols, rows: PTY.rows };

/** The CLI's room opened through its door, on a throwaway worktree and home, every byte it writes taped. */
const opened = async (walked: Walked, base: SpawnBase): Promise<Result<Opened, string>> => {
  const door = walked.door;
  if (door === undefined) return err(`${walked.cli} has no room door`);
  const ready = await door.ready();
  if (!ready.ok) return err(ready.error);
  const [cwd, home] = [await tempRepo(), await tempDir()];
  walked.seed?.(home);
  const jail = detectedJail({ worktree: cwd, writable: [], guarded: [], vendor: [home], net: 'none', home: HOME, denied: [], ...answersFor(home) });
  if (!jail.ok) return err(jail.error);
  const screen = createTerminal(SIZE);
  const tape: Tape = { taped: '', wrote: Date.now(), left: false };
  const worker = door.open(
    {
      ...base({ jail: jail.value, vendorHome: home }),
      workerId: `capture-${walked.cli}`,
      cwd,
      mode: 'implement',
      tape: (bytes) => {
        tape.taped += bytes;
        tape.wrote = Date.now();
        screen.write(bytes);
      },
    },
    {
      session: walked.session(),
      resume: false,
      cli: ready.value,
      token: null,
      told: (news) => {
        if (news.kind === 'exit') tape.left = true;
        return undefined;
      },
    },
  );
  return ok({ worker, version: ready.value.version, tape, screen });
};

/** One CLI recorded through its room: the capture, or why there is none. */
export const recordRoom = async (cli: CapturedCli, base: SpawnBase): Promise<Result<Capture, string>> => {
  const walked: Walked | undefined = WALKED.find((w) => w.cli === cli);
  if (walked === undefined) return err(`no walk for ${cli}`);
  const room = await opened(walked, base);
  if (!room.ok) return err(room.error);
  const { worker, version, tape, screen } = room.value;
  const steps: Step[] = [];
  let cut = 0;
  const settled = async (after: string): Promise<void> => {
    await until(() => tape.left || Date.now() - tape.wrote >= QUIET_MS, STEP_MS);
    steps.push({ after, bytes: scrubbed(tape.taped.slice(cut)) });
    cut = tape.taped.length;
  };
  const typed = async (key: Key): Promise<void> => {
    worker.screen?.type(key.keys);
    tape.wrote = Date.now();
    await settled(key.after);
  };
  try {
    await until(() => tape.left || tape.taped !== '', STEP_MS);
    await settled('start');
    if (walked.first?.screen.test(text(screen)) === true) await typed(walked.first);
    if (!walked.prompt.test(text(screen))) return err(`${cli} ${version} never showed its prompt: ${lastRows(screen)}`);
    for (const key of WALK) if (!tape.left) await typed(key);
  } finally {
    await worker.close();
  }
  return ok({ cli, version, recorded: localDate(Date.now()), size: SIZE, steps });
};
