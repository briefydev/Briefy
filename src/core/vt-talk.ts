// What a terminal says back (task row 7, 2026-09-26), and what a program tells it that a pane needs. A program on a
// pseudo-terminal asks its terminal things and waits for the answer: where the cursor is, what the terminal is, what
// colour its ground is, whether a mode is on. Briefy's terminal once drew and never answered, and a program built on
// crossterm — the codex CLI among them — gave up at start: "The cursor position could not be read within a normal
// duration" (openai/codex #4415, #2805; Warp #7739 is the same fault in another terminal).
//
// xterm's terminal (`vt.ts`) answers what xterm answers — the cursor, the device attributes, its size, a mode's state —
// through its `onData`. Kept here is only what it does not: the pane's colours asked for (OSC 10–12) and the dark or
// light report (mode 2031, `CSI ? 996 n`), the version (XTVERSION), and what the program tells its terminal that the
// pane reads: the window title (a CLI's state lives there — a spinner while it works, "Action Required" when it
// waits), the bells and notifications and the progress bar a room reads, text it asks to be copied (OSC 52), its
// mouse encoding and the cursor's visibility, and its keyboard flags (`vt-keys.ts`).
import type { Terminal as XTerm } from '@xterm/headless';
import { keyStacks } from './vt-keys.js';

/** The terminal's own colours, `#rrggbb`: what a program asking for the ground (OSC 10/11) is told. */
export type Ground = { readonly fg: string; readonly bg: string };
/** Told where nothing says which theme the pane is painted in: a dark room, which is Briefy's default. */
export const DARK_GROUND: Ground = { fg: '#e5e5e5', bg: '#000000' };
/** Where the answers go (the program's own input) and the colours it is told. */
export type Talk = { readonly reply: (bytes: string) => void; readonly ground: Ground };
/** Which mouse reports a program asked for: none, presses (1000), presses and drags (1002), every move (1003). */
export type Tracking = 0 | 1000 | 1002 | 1003;
/** What a program knows of its pane's colours: never asked, asked once and keeps that answer (codex), or told of each
 *  change (mode 2031 — a CLI's `auto` theme asks again on the push). */
export type Colours = 'unasked' | 'once' | 'live';
/** What the program told its terminal that someone looking at it needs. `clip.seq` moves once per copy. */
export type Said = { readonly title: string; /** The bells and notifications it has sent, and its progress (OSC 9;4): a room's signals where no hook speaks. */ readonly bells: number; readonly progress: number; readonly mouse: Tracking; readonly sgr: boolean; readonly sync: boolean; readonly clip: Clip | null; /** How it wants its keys (rooms task row 2): the keyboard flags in force (`vt-keys.ts`), a paste bracketed (2004), its focus reported (1004). */ readonly keys: number; readonly paste: boolean; readonly focus: boolean; readonly colours: Colours };

const ESC = '\u001b';
const CSI = `${ESC}[`;
const ST = `${ESC}\\`;
const BEL = '\u0007';
const VERSION = `${ESC}P>|briefy${ST}`;
/** DECRPM's answers for a mode this file keeps: set or reset. */
const SET = 1;
const RESET = 2;
const TITLE_MAX = 256;
/** A copy bigger than this is someone's whole file, not a selection; it is counted rather than held, and the pane says so. */
export const CLIP_MAX = 65_536;
/** A copy the program asked for: its text, or for one over `CLIP_MAX` how many characters it was (`dropped`). */
type Clip = { readonly seq: number; readonly text: string; readonly dropped?: number };
/** Presses (X10's successor), presses and drags, every move: the three reports a program can ask for. */
const PRESSES = 1000;
const DRAGS = 1002;
const MOVES = 1003;
const TRACKINGS: readonly Tracking[] = [PRESSES, DRAGS, MOVES];
/** The reports as xterm names them; its X10 mode (9, presses alone) is none here, as it always was. */
const TRACKING_OF: Readonly<Record<string, Tracking>> = { vt200: PRESSES, drag: DRAGS, any: MOVES };
const SGR_MODE = 1006;
const CURSOR_MODE = 25;
/** Told when the pane's colours change (contour's dark/light report, which Ghostty and agent CLIs read): `CSI ?997;1n`
 *  for a dark ground, `;2n` for a light one, pushed on a change and answered to `CSI ?996n`. */
const THEME_MODE = 2031;
const THEME_ASK = 996;
const DARK_SCHEME = 1;
const LIGHT_SCHEME = 2;
/** What a paste is wrapped in when its program asked for bracketed paste (2004). */
export const PASTE_ON = `${CSI}200~`;
export const PASTE_OFF = `${CSI}201~`;
/** The operating-system commands kept: a notification and the progress bar (9, 99, 777), a copy (52), the colours
 *  asked for (10–12). */
const NOTIFY = 9;
const KITTY_NOTIFY = 99;
const URXVT_NOTIFY = 777;
const CLIPBOARD = 52;
const FG_ASK = 10;
const BG_ASK = 11;
const CURSOR_ASK = 12;
const COLOUR_ASKS: readonly number[] = [FG_ASK, BG_ASK, CURSOR_ASK];
/** OSC 9 whose text starts `4;` is a progress report (ConEmu's, which Ghostty and iTerm2 read); any other is a
 *  notification. Its state: 0 none, 1 going, 2 an error, 3 going with no end known, 4 paused. */
const PROGRESS_SET = '4;';
/** A colour asked for, by its terminator, as it arrives. xterm does not tell its handler how a string ended, and the
 *  answer goes back in the terminator it was asked in, as xterm itself does: a reader waiting for BEL may not read ST.
 *  The longest such question is eight characters, so that much of a write is carried to the next. */
const ASKED = /\u001b\]1[0-2];\?(\u0007|\u001b\\)/gu;
const ASKED_MAX = 8;

/** `#rrggbb`, its three channels as pairs of hex digits. */
const HEX_RGB = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu;
/** Rec. 709's weights: light where the ground's luma is past half, as an agent CLI reads an OSC 11 answer itself. */
const LUMA_R = 0.2126;
const LUMA_G = 0.7152;
const LUMA_B = 0.0722;
const HALF = 0.5;
const BYTE = 255;
const HEX = 16;
const lightGround = (hex: string): boolean => {
  const [r = 0, g = 0, b = 0] = (HEX_RGB.exec(hex)?.slice(1) ?? []).map((pair) => parseInt(pair, HEX) / BYTE);
  return LUMA_R * r + LUMA_G * g + LUMA_B * b > HALF;
};
const schemeReport = (ground: Ground): string => `${CSI}?997;${String(lightGround(ground.bg) ? LIGHT_SCHEME : DARK_SCHEME)}n`;

/** `#rrggbb` as X11 spells a colour in an answer: `rgb:rrrr/gggg/bbbb`. */
const x11 = (hex: string): string => {
  const pairs = HEX_RGB.exec(hex);
  return pairs === null ? 'rgb:0000/0000/0000' : `rgb:${pairs.slice(1).map((p) => `${p}${p}`).join('/')}`;
};

/** A number off the wire as the tracking it names; anything else is none. */
export const asTracking = (n: number): Tracking => TRACKINGS.find((t) => t === n) ?? 0;

/** What this file keeps of one terminal; a full reset (RIS) starts it over, but for a copy already counted — the next
 *  would read as the one before — and colours already asked for. */
type Kept = { title: string; bells: number; progress: number; sgr: boolean; themed: boolean; visible: boolean; asked: boolean; clip: Clip | null };

/** One terminal's talk: what it was told, the cursor's visibility, the pane's colours changing under the program, and
 *  each write seen before xterm reads it. */
type Told = { readonly said: () => Said; readonly visible: () => boolean; readonly ground: (ground: Ground) => void; readonly heard: (bytes: string) => void };

const copied = (k: Kept, pt: string): void => {
  const data = pt.slice(pt.indexOf(';') + 1);
  // A program asking for the clipboard's *contents* is never answered: what was copied last is the developer's.
  if (data === '?') return;
  const text = Buffer.from(data, 'base64').toString('utf8');
  const seq = (k.clip?.seq ?? 0) + 1;
  k.clip = text.length <= CLIP_MAX ? { seq, text } : { seq, text: '', dropped: text.length };
};

/** The private modes a pane reads that xterm keeps to itself, as a program sets (`h`) or resets (`l`) them. */
const moded = (k: Kept, final: 'h' | 'l') => (params: readonly (number | readonly number[])[]): boolean => {
  const on = final === 'h';
  for (const mode of params) {
    if (mode === CURSOR_MODE) k.visible = on;
    else if (mode === SGR_MODE) k.sgr = on;
    else if (mode === THEME_MODE) k.themed = on;
  }
  // xterm keeps its own state of each too.
  return false;
};

/** What `term`'s program tells it and asks it beyond xterm's own answers; `talk` is where the answers go and the
 *  colours it is told — a terminal made only to read bytes back (a replay, a test) has none and answers nothing. */
export const listen = (term: XTerm, talk: Talk | null): Told => {
  const reply = (bytes: string): void => {
    talk?.reply(bytes);
  };
  const answer = (bytes: string): boolean => {
    reply(bytes);
    return true;
  };
  let ground = talk?.ground ?? DARK_GROUND;
  const k: Kept = { title: '', bells: 0, progress: 0, sgr: false, themed: false, visible: true, asked: false, clip: null };
  const keys = keyStacks(term, reply);
  const terminators: string[] = [];
  let carried = '';
  const { parser } = term;
  term.onData(reply);
  term.onBell(() => {
    k.bells += 1;
  });
  term.onTitleChange((title) => {
    k.title = title.slice(0, TITLE_MAX);
  });
  parser.registerOscHandler(NOTIFY, (pt) => {
    if (pt.startsWith(PROGRESS_SET)) k.progress = Number(pt.split(';')[1] ?? '0') || 0;
    else k.bells += 1;
    return true;
  });
  for (const id of [KITTY_NOTIFY, URXVT_NOTIFY]) {
    parser.registerOscHandler(id, () => {
      k.bells += 1;
      return true;
    });
  }
  parser.registerOscHandler(CLIPBOARD, (pt) => {
    copied(k, pt);
    return true;
  });
  for (const id of COLOUR_ASKS) {
    parser.registerOscHandler(id, (pt) => {
      if (pt !== '?') return false;
      const terminator = terminators.shift() ?? ST;
      if (talk === null) return true;
      k.asked = true;
      return answer(`${ESC}]${String(id)};${x11(id === BG_ASK ? ground.bg : ground.fg)}${terminator}`);
    });
  }
  parser.registerCsiHandler({ prefix: '?', final: 'h' }, moded(k, 'h'));
  parser.registerCsiHandler({ prefix: '?', final: 'l' }, moded(k, 'l'));
  parser.registerCsiHandler({ prefix: '?', final: 'n' }, (p) => p[0] === THEME_ASK && answer(schemeReport(ground)));
  parser.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, (p) => p[0] === THEME_MODE && answer(`${CSI}?${String(THEME_MODE)};${String(k.themed ? SET : RESET)}$y`));
  parser.registerCsiHandler({ prefix: '>', final: 'q' }, () => answer(VERSION));
  // DECSTR shows the cursor again, as xterm's own soft reset does.
  parser.registerCsiHandler({ intermediates: '!', final: 'p' }, () => {
    k.visible = true;
    return false;
  });
  parser.registerEscHandler({ final: 'c' }, () => {
    Object.assign(k, { title: '', bells: 0, progress: 0, sgr: false, themed: false, visible: true });
    keys.reset();
    return false;
  });
  return {
    said: () => {
      const { modes } = term;
      return { title: k.title, bells: k.bells, progress: k.progress, mouse: TRACKING_OF[modes.mouseTrackingMode] ?? 0, sgr: k.sgr, sync: modes.synchronizedOutputMode, clip: k.clip, keys: keys.flags(), paste: modes.bracketedPasteMode, focus: modes.sendFocusMode, colours: k.themed ? 'live' : k.asked ? 'once' : 'unasked' };
    },
    visible: () => k.visible,
    // The pane's colours changed under the program (`/theme`, row 90): the next question is answered in the new ones,
    // and a program that asked to be told (2031) is told now. One that asked once and never again keeps its picture
    // until it starts over — codex, measured on 0.160: no new question on focus, on a resize, or ever.
    ground: (next) => {
      if (talk === null) return;
      ground = next;
      if (k.themed) reply(schemeReport(next));
    },
    heard: (bytes) => {
      const text = carried + bytes;
      for (const m of text.matchAll(ASKED)) if (m.index + m[0].length > carried.length) terminators.push(m[1] === BEL ? BEL : ST);
      carried = text.slice(-ASKED_MAX);
    },
  };
};

/** A pointer event as the program asked to be told it, or '' when it did not ask for this one. `col` and `row` are
 *  0-based cells of the program's own screen; `button` is 0 left, 1 middle, 2 right, or the wheel's 64/65. */
export type Pointer = { readonly kind: 'down' | 'up' | 'move' | 'wheel'; readonly button: number; readonly col: number; readonly row: number };

const MOTION = 32;
/** The button a bare move carries: none held. */
const NO_BUTTON = 3;
const RELEASE_X10 = 3;
const X10_OFFSET = 32;
/** X10's cells are one byte each: past this the legacy form cannot say where. */
const X10_MAX = 222;
const NONE = new Uint8Array(0);

/** Whether the program asked to hear of this move: 1000 hears none, 1002 only a drag, 1003 every one. */
const heardMove = (mouse: Tracking, p: Pointer): boolean => p.kind !== 'move' || mouse === MOVES || (mouse === DRAGS && p.button !== NO_BUTTON);

/** The bytes the program asked to hear for `p`, none where it did not: X10's cells are single bytes, not text. */
export const mouseBytes = (said: Pick<Said, 'mouse' | 'sgr'>, p: Pointer): Uint8Array => {
  if (said.mouse === 0 || !heardMove(said.mouse, p)) return NONE;
  const code = p.button + (p.kind === 'move' ? MOTION : 0);
  if (said.sgr) return Buffer.from(`${CSI}<${String(code)};${String(p.col + 1)};${String(p.row + 1)}${p.kind === 'up' ? 'm' : 'M'}`);
  if (p.col > X10_MAX || p.row > X10_MAX) return NONE;
  const button = p.kind === 'up' ? RELEASE_X10 : code;
  return Uint8Array.from([...Buffer.from(`${CSI}M`), button + X10_OFFSET, p.col + 1 + X10_OFFSET, p.row + 1 + X10_OFFSET]);
};

/** Whether what a pane was sent is a report of its mouse or its focus, each sent on its own, and nothing the user typed. */
export const isReport = (bytes: Uint8Array): boolean => {
  const text = Buffer.from(bytes).toString('latin1');
  return text === `${CSI}I` || text === `${CSI}O` || text.startsWith(`${CSI}<`) || text.startsWith(`${CSI}M`);
};
