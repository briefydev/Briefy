// `briefy` and `briefy pick`: the client, on this machine's daemon or another's over ssh; and `briefy socket`, what
// `briefy --host` runs over there. Loaded only by those verbs (task row 128): the client's whole screen is here.
import { readClientReload, replaceClient } from './client-reload.js';
import type { ReloadState } from './engine/reload.js';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { homeUnusable, paths, socketAnswers } from './core/paths.js';
import { KNOCK, STOPPED_ON_PURPOSE, stoppedOnPurpose } from './core/stop-mark.js';
import type { Result } from './core/result.js';
import type { StatusResult } from './core/rpc.js';
import { themeOf } from './core/theme.js';
import { attachHere, fetchAll, statusOr } from './engine/attach.js';
import { runClient } from './engine/loop.js';
import { openTerminal, type Term, type TermOptions } from './engine/terminal.js';
import { freshen, type Freshened } from './freshen.js';
import { otherCopy, runningVersion } from './harness/install.js';
import { revive, type Wake } from './revive.js';
import { connectHere, connectOrStart, startDaemon } from './start.js';
import { capsLine, capsOf, themeAsked, type Caps } from './ui/caps.js';
import { clippedPicture } from './ui/clipboard.js';
import type { Client, There } from './ui/client.js';
import { keysFrom } from './ui/keymap-config.js';
import { mouseEnabled } from './ui/mouse.js';
import { surfaceBackground } from './ui/paint/paint.js';
import { failed } from './verbs.js';

/** How long a blank alternate screen is a slow start rather than a broken one (§12 phase 0). */
const FIRST_FRAME_MS = 4000;
const DEFAULT_WINDOW = 200_000;

/** The client is a full screen on a terminal. Without one it drew into a pipe and waited for keys that could never
 *  come — with a daemon started behind it (launch audit, 2026-09-14). A home that is wrong is still said first. */
const NO_TERMINAL = 'briefy needs a terminal to open the client; from a script, `briefy doctor`, `briefy restart` and `briefy --version` answer without one';

/** The alternate screen and the keyboard protocol are for a screen; a reader gets the scrollback and plain keys. */
const termOptions = (caps: Caps): TermOptions => {
  const ground = surfaceBackground('base', caps);
  return { alt: !caps.reader, mouse: caps.mouse && mouseEnabled(process.env), kitty: !caps.reader, ...(ground === null ? {} : { ground }) };
};

const buildOf = (s: Result<StatusResult, string>): string | undefined => (s.ok ? s.value.build : undefined);
/** The environment's theme if it asked for one, else the daemon's, else what the caps detected. */
const themeFor = (s: Result<StatusResult, string>, caps: Caps): Caps['theme'] => themeAsked(process.env) ?? (s.ok ? themeOf(s.value.theme) : caps.theme);
const skipped = (client: Client, note: string): Promise<Freshened> => Promise.resolve({ client, restarted: false, note });
const joined = (...parts: readonly (string | null)[]): string => parts.filter((n): n is string => n !== null && n !== '').join('\n');

/** The daemon the client opens on: this machine's, or another's over ssh (`briefy --host`, `host.ts`) — where the
 *  session stands, how the socket is opened again once it is gone, and what the other machine said on the way in. */
type Daemon = { readonly cwd: string; readonly again: (o?: Wake) => Promise<Result<Client, string>>; readonly there?: There; readonly note?: string; readonly preview?: Term | null; readonly resume?: ReloadState; readonly reloadProblem?: string };
/** The socket opened again by the client itself once the daemon is gone (T36) — one that looks at its daemon's
 *  process, as the first did (`connectHere`) — and the daemon started again where it stays gone (`revive`). */
const here = (): Daemon => ({ cwd: process.cwd(), again: revive(connectHere, startDaemon, () => stoppedOnPurpose()) });
const cwdOf = (repo: string, d: Daemon): string => (repo === '' ? d.cwd : repo);

const rememberHere = (d: Daemon): { readonly rememberFrame?: true } => d.there === undefined ? { rememberFrame: true } : {};

const terminalFor = (caps: Caps, d: Daemon): Term => d.preview ?? openTerminal({ stdin: process.stdin, stdout: process.stdout }, termOptions(caps));
/** The cached screen already says connecting; daemon boot prose cannot share its alternate screen. */
const connectForPreview = (preview: Term | null | undefined): Promise<Result<Client, string>> => connectOrStart(preview === undefined || preview === null ? undefined : { to: { write: () => undefined } });

const reloadHooks = (d: Daemon, reload: (kept: ReloadState) => void, notice: string) => ({ reload, ...(notice === '' ? {} : { notice }), ...(d.resume === undefined ? {} : { resume: d.resume }), ...(d.reloadProblem === undefined ? {} : { reloadProblem: d.reloadProblem }) });
const reopen = async (kept: ReloadState, d: Daemon, freshened: string): Promise<void> => {
  const problem = replaceClient(kept, d.there?.target);
  const back = await d.again();
  if (!back.ok) return failed(`Could not reconnect after reload: ${back.error}`);
  return open(back.value, { ...d, cwd: kept.folder, preview: null, resume: kept, reloadProblem: problem }, freshened);
};

const open = async (client: Client, d: Daemon, freshened = ''): Promise<void> => {
  const { repo, folder, note } = await attachHere(client, d.cwd);
  const { s, list, rows, replay, older, dial, kept, welcome } = await fetchAll(client, { forced: process.argv.includes('pick') });
  // A daemon older than this client is restarted before anything else happens, unless tasks are running on it. One
  // on another machine was made fresh there, by its own `briefy socket`: nothing here can start one there.
  const start = (): Promise<Result<Client, string>> => connectForPreview(d.preview);
  const fresh = await (freshened !== '' || d.there !== undefined ? skipped(client, freshened) : freshen({ client, build: buildOf(s), board: rows, env: process.env, start }));
  if (fresh.restarted) return open(fresh.client, d, fresh.note ?? 'restarted');
  // A folder that is not a repo is asked about on the *card*, not here: the daemon raises it when it attaches,
  // so the phone and the relay are asked too, declining is not final, and the room does not have to open on a
  // question drawn by hand on a raw tty (§27.1 row 1.33).
  //
  // Standing in one checkout of Briefy while running another is a mistake anyone makes once and nobody sees;
  // the conversation says it in a line before anything else does (R27), as does a daemon that had to restart —
  // and so does the daemon's own word on the folder: a row you removed earlier is not in the sidebar, and this
  // is where it says so and names the two ways back (R20 review of repo-identity, row 6).
  // `keys.json` (§12 phase 0): the chord that leaves a terminal, and a line for each thing in it that was not taken.
  const keys = keysFrom(await readFile(paths.keys, 'utf8').catch(() => null));
  const notice = joined(otherCopy(process.cwd()), d.note ?? null, fresh.note, note, kept, ...keys.problems);
  // The theme is the daemon's word (config), unless the environment asked for one; decided before the terminal
  // is entered so the first frame and the terminal's own ground are already in it (M17 17.0).
  const detected = capsOf(process.env, { tty: process.stdout.isTTY });
  const caps: Caps = { ...detected, theme: themeFor(s, detected) };
  // A blank screen can mean a macOS permission prompt. This hint stops at onReady, synchronously after the
  // first full paint clears and redraws every cell; a later diff can never inherit cells scrolled by this prose.
  let painted = false;
  setTimeout(() => {
    if (!painted) process.stderr.write(`briefy: nothing has drawn yet — ${capsLine(caps)}\nif the screen stays blank, your terminal may be waiting on a permission prompt; run \`briefy doctor\`.\n`);
  }, FIRST_FRAME_MS).unref();
  // The terminal is entered before the first byte can bounce: raw mode precedes every query, so a terminal's
  // reply to the kitty-keyboard push is never echoed across the first frame (R27, Terminal.app).
  const term = terminalFor(caps, d);
  let reload: ReloadState | undefined;
  const app = runClient(
    {
      client,
      ...rememberHere(d),
      // What the client learns from `status` — who answers, the adapters, the ones with a terminal (17.2), the cards
      // waiting, where the repo stands with full-auto — read the one way a switch reads it.
      ...statusOr(s, { repo, candidate: '?', adapters: [], terminals: [] }),
      // The client gets the repo's path, not its name: a dropped file is written relative to it, and the
      // footer takes the basename itself (R27 session — mentions came out absolute).
      repo: cwdOf(repo, d),
      // Where this session is standing, which is the folder even where there is no repo (§4b): the sidebar row,
      // the pane's title and `+` are about it, while `repo === ''` still means tasks are off here.
      folder: cwdOf(folder, d),
      fronts: list,
      welcome,
      board: rows,
      profile: dial,
      tail: replay,
      older,
      windowTokens: DEFAULT_WINDOW,
      caps,
      leave: keys.leave,
      again: d.again,
      clipboard: () => clippedPicture(),
      ...reloadHooks(d, (kept) => { reload = kept; }, notice),
      ...(d.there === undefined ? {} : { there: d.there }),
      onReady: () => {
        painted = true;
      },
    },
    term,
  );
  await app.done;
  if (reload !== undefined) return reopen(reload, d, freshened);
  // The rooms that run on, said once the screen is yours again: quitting left them where they were (`parting.ts`).
  const parting = app.parting();
  if (parting !== '') process.stdout.write(`${parting}\n`);
};

/** `briefy --host <machine>`: the client here on the daemon there, over ssh (`host.ts`). Nothing of this machine's
 *  daemon is touched: none is started, none is asked. */
const openThere = async (target: string, resume?: ReloadState): Promise<void> => {
  const { folderThere, openHost } = await import('./host.js');
  const host = await openHost(target);
  if (!host.ok) return failed(`cannot open briefy on ${target}: ${host.error}`);
  const { there, told, again, close } = host.value;
  try {
    const client = await host.value.connect();
    await (client.ok ? open(client.value, { cwd: resume?.folder ?? await folderThere(client.value, told.home), again, there, note: told.note, ...(resume === undefined ? {} : { resume }) }) : failed(`cannot reach the daemon on ${target}: ${client.error}`));
  } finally {
    close();
  }
};

export const openClient = async (o: { readonly host?: string }, preview: Term | null = null): Promise<void> => {
  if (homeUnusable(paths.home) === '' && !(process.stdin.isTTY && process.stdout.isTTY)) return failed(NO_TERMINAL);
  const resume = readClientReload();
  if (o.host !== undefined) return openThere(o.host, resume);
  try {
    // The cached frame already says connecting. A boot line on this same tty would invalidate its cells.
    const client = await connectForPreview(preview);
    if (!client.ok) {
      preview?.close();
      await failed(`cannot reach the daemon: ${client.error}`);
      return;
    }
    await open(client.value, { ...here(), preview, ...(resume === undefined ? {} : { cwd: resume.folder, resume }) });
  } finally {
    preview?.close();
  }
};

/** `briefy socket`: what `briefy --host` runs here over ssh (`host.ts`). The daemon is started where none answers
 *  and made fresh where it runs an older build than this copy (`freshen`, on its own machine — the one place a stamp
 *  of file times can be compared); then one JSON line: its socket, this copy's version, this machine's home, and
 *  what freshen had to say. The boot line goes to stderr: stdout is the answer alone. `--knock` is a window already
 *  open asking again (`host.ts again`): where Briefy was stopped on purpose here, it starts nothing and says so. */
export const showSocket = async (argv: readonly string[] = process.argv): Promise<void> => {
  if (argv.includes(KNOCK) && (await stoppedOnPurpose()) && !(await socketAnswers(paths.socket)).answering) return failed(STOPPED_ON_PURPOSE);
  const start = (): Promise<Result<Client, string>> => connectOrStart({ to: process.stderr });
  const first = await start();
  if (!first.ok) return failed(first.error);
  const { s, rows } = await fetchAll(first.value);
  const fresh = await freshen({ client: first.value, build: buildOf(s), board: rows, env: process.env, start });
  fresh.client.close();
  process.stdout.write(`${JSON.stringify({ socket: paths.socket, version: runningVersion() ?? '', home: homedir(), note: fresh.note ?? '' })}\n`);
};
