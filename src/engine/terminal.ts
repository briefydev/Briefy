// The terminal's lifecycle (UITodo WP-B3): one place enters the alternate screen and every mode the client
// asks for, and one place hands all of it back — on close, on exit, on a signal, on an exception, and for the
// length of a hand-over to another program. The developer's terminal is always returned usable: a client that
// dies leaves a shell, not a screen of mouse reports and a hidden cursor.
//
// Nothing here decodes input or decides what to draw. Bytes in are handed to a listener; bytes out are written
// as given. Capabilities are asked of the terminal once (synchronized output, DECRQM 2026) and answered on
// the input stream, where the decoder recognises the reply.
import { runInherited, type Program } from '../ui/handover.js';
import { attempt, type Result } from '../core/result.js';
import type { Size } from './grid.js';
import { createListeners } from './listeners.js';
import { ASK_IMAGES } from '../ui/images.js';

const CSI = '\u001b[';
const ALT_ON = `${CSI}?1049h`;
const ALT_OFF = `${CSI}?1049l`;
/** The screen wiped and the cursor home: the page a handed program starts on. */
const WIPED = `${CSI}H${CSI}2J`;
const CURSOR_SHOW = `${CSI}?25h`;
/** **No wrap at the right edge while the screen is ours** (the owner, 2026-10-14). The painter places every run at its
 *  own row and column, so it never needs the terminal to wrap; with wrap on, one glyph the terminal draws a cell wider
 *  than we count pushes a row past the edge, and on the last row that scrolls the whole screen up a line under a
 *  painter that writes only what changed — the owner's screen after a stop: the tab strip twice, the row under a row
 *  drawn over it. Off, a row too wide only overwrites the last column. On again before the screen is handed back. */
const WRAP_OFF = `${CSI}?7l`;
const WRAP_ON = `${CSI}?7h`;
const PASTE_ON = `${CSI}?2004h`;
const PASTE_OFF = `${CSI}?2004l`;
const FOCUS_ON = `${CSI}?1004h`;
const FOCUS_OFF = `${CSI}?1004l`;
/** The kitty keyboard protocol, disambiguated escape codes only: chords arrive unambiguous, text unchanged. */
const KITTY_PUSH = `${CSI}>1u`;
const KITTY_POP = `${CSI}<u`;
/** SGR mouse reports: buttons (1000), **any motion** (1003), SGR coordinates (1006).
 *
 *  1003 was off for a while — herdr draws no hover and neither did the cockpit, so every idle move was a report,
 *  a state patch and a repaint for a picture that did not change — and 1002 (motion only while a button is held)
 *  carried the drags. The drag handles brought it back (T20): a grip lights under the pointer and the pointer
 *  wears a resize shape there, and a terminal only says where the hand is if it is asked to. What was expensive
 *  was the patch, not the report: the pointer now patches only when the handle under the hand changes
 *  (`pointing.ts hovered`), so an idle move still costs no frame. */
export const MOUSE_ON = `${CSI}?1000;1003;1006h`;
export const MOUSE_OFF = `${CSI}?1000;1003;1006l`;
/** Ask whether the terminal keeps a frame back until it is whole (DECRQM 2026); the decoder reads the answer. */
export const ASK_SYNC = `${CSI}?2026$p`;
/** Ask which kitty keyboard flags are in force (`CSI ? u`): a terminal that speaks the protocol answers
 *  `CSI ? <flags> u`, one that does not says nothing. `briefy doctor` asks it (T21); the client never needs
 *  to, because the push above is harmless where the protocol is not spoken. */
export const ASK_KITTY = `${CSI}?u`;
const RESET = `${CSI}0m`;
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

/** The members of stdin the terminal touches — a real stream has them, and so does a test's plain object. */
type TermIn = {
  readonly isTTY?: boolean;
  readonly setRawMode?: (on: boolean) => unknown;
  readonly setEncoding: (encoding: 'utf8') => unknown;
  readonly resume: () => unknown;
  readonly pause: () => unknown;
  readonly on: (event: 'data', listener: (chunk: string | Buffer) => void) => unknown;
  readonly off: (event: 'data', listener: (chunk: string | Buffer) => void) => unknown;
};
type TermOut = { readonly columns?: number; readonly rows?: number; readonly write: (bytes: string) => unknown };
export type TermIo = { readonly stdin: TermIn; readonly stdout: TermOut };

/** **A short read in raw mode**, the one way in and out of it for a read that is over in a moment (R7): the doctor's
 *  probe (`terminal-probe.ts`) and the shell's card (`clients/say-card.ts`). The terminal's bytes go to `onText` as
 *  text until the release this returns is called, which hands the terminal back as it was found — once, however
 *  often it is called. The client's own screen is `openTerminal`'s below. */
export const rawRead = (stdin: TermIn, onText: (text: string) => void): (() => void) => {
  const onData = (chunk: string | Buffer): void => {
    onText(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
  };
  let held = true;
  stdin.setRawMode?.(true);
  stdin.setEncoding('utf8');
  stdin.on('data', onData);
  stdin.resume();
  return () => {
    if (!held) return;
    held = false;
    stdin.off('data', onData);
    stdin.setRawMode?.(false);
    stdin.pause();
  };
};

export type TermOptions = {
  /** The alternate screen — off in screen-reader mode, where the conversation must stay in the scrollback. */
  readonly alt: boolean;
  readonly mouse: boolean;
  /** Push the kitty keyboard protocol where the terminal may speak it; harmless where it does not. */
  readonly kitty: boolean;
  /** The room's ground as `#rrggbb`: the terminal's own background is set to it while Briefy has the screen, so
   *  the window's padding outside the cell grid wears the same colour (the owner, 2026-09-02), and reset after.
   *  Terminals that do not take OSC 11 ignore it. */
  readonly ground?: string;
};
export const OSC = '\u001b]';
export const BEL = '\u0007';
/** The string terminator the pointer protocol answers with. */
const ST = '\u001b\\';
/** Ask whether the terminal speaks the pointer-shape protocol (OSC 22, T20): a terminal that does answers with
 *  its default shape's name, and the painter then says the resize arrows over a grip. Asked with the sync
 *  query, once, on the way in; a terminal that says nothing is sent no shape — unless the environment names it
 *  as one that takes the sequence without answering the question (`caps.pointer`). */
export const ASK_POINTER = `${OSC}22;?__default__${ST}`;
const HEX = /^#[0-9a-f]{6}$/iu;
const groundOn = (o: TermOptions): string => (o.ground !== undefined && HEX.test(o.ground) ? `${OSC}11;${o.ground}${BEL}` : '');
const groundOff = (o: TermOptions): string => (o.ground !== undefined && HEX.test(o.ground) ? `${OSC}111${BEL}` : '');

export type Term = {
  readonly size: () => Size;
  readonly write: (bytes: string) => void;
  readonly onInput: (listener: (bytes: string) => void) => () => void;
  readonly onResize: (listener: (size: Size) => void) => () => void;
  /** Mouse reporting on or off while running: `^F` frees the terminal's own selection. */
  readonly setMouse: (on: boolean) => void;
  /** Leave the screen to another program — an editor, a login — and take it back when it exits. The caller
   *  repaints from nothing afterwards: whatever the program drew is gone with it. */
  readonly handOver: (p: Program) => Promise<Result<number, string>>;
  /** Who hears a bug nothing else caught (task row 117): null, and the client carries on; words, and the terminal is
   *  handed back with them said. Nobody listening, the bug's own stack is said — as it always was. */
  readonly onCrash: (listener: (e: unknown) => string | null) => void;
  readonly close: () => void;
};

/** A thrown thing as a person pastes it: its stack where it has one. */
export const stackOf = (e: unknown): string => (e instanceof Error ? (e.stack ?? e.message) : String(e));

const sizeOf = (out: TermOut): Size => ({ cols: (out.columns ?? 0) > 0 ? (out.columns ?? 0) : DEFAULT_COLS, rows: (out.rows ?? 0) > 0 ? (out.rows ?? 0) : DEFAULT_ROWS });

export const openTerminal = (io: TermIo, o: TermOptions): Term => {
  const inputs = createListeners<string>();
  const resizes = createListeners<Size>();
  let mouse = o.mouse;
  let open = false;
  let handed = false;

  const enter = (): void => {
    if (open) return;
    open = true;
    if (io.stdin.isTTY === true) io.stdin.setRawMode?.(true);
    io.stdin.setEncoding('utf8');
    io.stdin.resume();
    io.stdout.write(`${o.alt ? `${ALT_ON}${WRAP_OFF}` : ''}${groundOn(o)}${PASTE_ON}${FOCUS_ON}${o.kitty ? KITTY_PUSH : ''}${mouse ? MOUSE_ON : ''}${ASK_SYNC}${ASK_POINTER}${ASK_IMAGES}`);
  };
  /** Every mode off, in the reverse order, whatever state the terminal was left in. `kept`: the alternate screen stays,
   *  wiped, for a program handed the terminal (`handOver`). */
  const leave = (kept = false): void => {
    if (!open) return;
    open = false;
    io.stdout.write(`${RESET}${mouse ? MOUSE_OFF : ''}${o.kitty ? KITTY_POP : ''}${FOCUS_OFF}${PASTE_OFF}${CURSOR_SHOW}${groundOff(o)}${o.alt ? `${WRAP_ON}${kept ? WIPED : ALT_OFF}` : ''}`);
    if (io.stdin.isTTY === true) io.stdin.setRawMode?.(false);
  };

  const onData = (chunk: string | Buffer): void => {
    inputs.emit(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
  };
  const onWinch = (): void => {
    resizes.emit(sizeOf(io.stdout));
  };
  // The terminal is handed back on every way out: a clean close, `process.exit`, a signal, an exception.
  const onExit = (): void => {
    leave();
  };
  // **A hang-up exits, whatever the gone terminal says** (2026-10-14): on SIGHUP the tty is revoked, the modes written
  // back to it throw EIO, and `process.exit` after them never ran — the bug survivor kept the client up, drawing to
  // nobody and asking the daemon for frames: the owner's pids 29345, 44593 and 80406 outlived their windows by days.
  const onSignal = (): void => {
    attempt(leave);
    process.exit(1);
  };
  // In cooked mode Ctrl+C reaches the whole foreground group. While the child owns the tty, it cancels that
  // program; Briefy must stay alive to take the screen back and report its interrupted exit.
  const onInterrupt = (): void => {
    if (!handed) onSignal();
  };
  let heard: ((e: unknown) => string | null) | null = null;
  const onCrash = (e: unknown): void => {
    // A listener that throws in turn is no listener: the bug's own stack is said, and the terminal handed back.
    const listener = heard;
    const told = listener === null ? null : attempt(() => listener(e));
    const words = told?.ok === true ? told.value : stackOf(e);
    if (words === null) return;
    leave();
    io.stdout.write(`${words}\n`);
    process.exit(1);
  };
  // Back from a stop (`kill -STOP`, a shell's job control): the modes the stop lost are asked for again.
  const onCont = (): void => {
    if (handed) return;
    open = false;
    enter();
    onWinch();
  };

  io.stdin.on('data', onData);
  process.on('SIGWINCH', onWinch);
  process.on('exit', onExit);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);
  process.on('SIGINT', onInterrupt);
  process.on('SIGCONT', onCont);
  process.on('uncaughtException', onCrash);
  // An unhandled rejection is the same crash by another road (R20 review): the terminal comes back either way.
  process.on('unhandledRejection', onCrash);
  enter();

  return {
    size: () => sizeOf(io.stdout),
    write: (bytes) => {
      // Reconnects and background events may still plan frames while an editor or login owns the tty.
      // Its screen stays untouched; the caller repaints the current state when handOver returns.
      if (open && bytes !== '') io.stdout.write(bytes);
    },
    onInput: inputs.add,
    onResize: resizes.add,
    setMouse: (on) => {
      if (on === mouse) return;
      mouse = on;
      if (open) io.stdout.write(on ? MOUSE_ON : MOUSE_OFF);
    },
    onCrash: (listener) => {
      heard = listener;
    },
    handOver: async (p) => {
      handed = true;
      // Taken back however the program ended — a spawn that threw included — or the client lives on deaf (row 117).
      try {
        // On Briefy's own alternate screen, wiped: what the program prints — a sign-in's address, its prompts — goes with
        // the next frame, and is never left on your terminal after Briefy quits (the first-time walk, 2026-11-28: the
        // ChatGPT sign-in's address stood under the shell prompt). A program with a screen of its own still takes it.
        leave(true);
        if (p.says !== undefined) io.stdout.write(`${p.says}\r\n`);
        io.stdin.off('data', onData);
        return await runInherited(p);
      } finally {
        handed = false;
        io.stdin.off('data', onData);
        io.stdin.on('data', onData);
        enter();
      }
    },
    close: () => {
      leave();
      io.stdin.off('data', onData);
      io.stdin.pause();
      process.off('SIGWINCH', onWinch);
      process.off('exit', onExit);
      process.off('SIGTERM', onSignal);
      process.off('SIGHUP', onSignal);
      process.off('SIGINT', onInterrupt);
      process.off('SIGCONT', onCont);
      process.off('uncaughtException', onCrash);
      process.off('unhandledRejection', onCrash);
    },
  };
};
