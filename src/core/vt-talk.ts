// What a terminal says back (task row 7, 2026-09-26). A program on a pseudo-terminal asks its terminal things and
// waits for the answer: where the cursor is, what the terminal is, what colour its ground is, whether a mode is on.
// Until this file Briefy's terminal (`vt.ts`) drew and never answered, and a program built on crossterm — the
// codex CLI among them — gave up at start: "The cursor position could not be read within a normal duration"
// (openai/codex #4415, #2805; Warp #7739 is the same fault in another terminal). The answers are xterm's, as
// every emulator gives them; nothing here is a Briefy invention.
//
// It also keeps what a program *tells* its terminal that the pane needs: the window title (a CLI's state lives
// there — a spinner while it works, "Action Required" when it waits), text it asks to be copied (OSC 52), how it
// wants the mouse reported, and whether it is drawing a frame that should be shown whole (mode 2026).
import type { State } from './vt-state.js';
import { keyFlags } from './vt-keys.js';

/** The terminal's own colours, `#rrggbb`: what a program asking for the ground (OSC 10/11) is told. */
export type Ground = { readonly fg: string; readonly bg: string };
/** Told where nothing says which theme the pane is painted in: a dark room, which is Briefy's default. */
export const DARK_GROUND: Ground = { fg: '#e5e5e5', bg: '#000000' };
/** Where the answers go (the program's own input) and the colours it is told. */
export type Talk = { readonly reply: (bytes: string) => void; readonly ground: Ground };
/** Which mouse reports a program asked for: none, presses (1000), presses and drags (1002), every move (1003). */
export type Tracking = 0 | 1000 | 1002 | 1003;
/** What the program told its terminal that someone looking at it needs. `clip.seq` moves once per copy. */
/** What a program knows of its pane's colours: never asked, asked once and keeps that answer (codex), or told of each
 *  change (mode 2031 — a CLI's `auto` theme asks again on the push). */
export type Colours = 'unasked' | 'once' | 'live';
export type Said = { readonly title: string; /** The bells and notifications it has sent, and its progress (OSC 9;4): a room's signals where no hook speaks. */ readonly bells: number; readonly progress: number; readonly mouse: Tracking; readonly sgr: boolean; readonly sync: boolean; readonly clip: { readonly seq: number; readonly text: string } | null; /** How it wants its keys (rooms task row 2): the keyboard flags in force (`vt-keys.ts`), a paste bracketed (2004), its focus reported (1004). */ readonly keys: number; readonly paste: boolean; readonly focus: boolean; readonly colours: Colours };

const ESC = '\u001b';
const CSI = `${ESC}[`;
const ST = `${ESC}\\`;
const BEL = '\u0007';
/** A VT220 with colour: what xterm-like emulators give for DA1, and what a program reads as "a real terminal". */
const PRIMARY = `${CSI}?62;22c`;
const SECONDARY = `${CSI}>1;10;0c`;
const VERSION = `${ESC}P>|briefy${ST}`;
/** DECRPM's answers: the mode is unknown here, set, or reset. */
const UNKNOWN = 0;
const SET = 1;
const RESET = 2;
const TITLE_MAX = 256;
/** A copy bigger than this is someone's whole file, not a selection; it is dropped rather than held. */
const CLIP_MAX = 65_536;
/** Presses (X10's successor), presses and drags, every move: the three reports a program can ask for. */
const PRESSES = 1000;
const DRAGS = 1002;
const MOVES = 1003;
const TRACKINGS: readonly Tracking[] = [PRESSES, DRAGS, MOVES];
const SGR_MODE = 1006;
const SYNC_MODE = 2026;
/** Focus in and out reported to the program (`CSI I`, `CSI O`): which pane holds the keys is its news too. */
const FOCUS_MODE = 1004;
/** Told when the pane's colours change (contour's dark/light report, which Ghostty and agent CLIs read): `CSI ?997;1n`
 *  for a dark ground, `;2n` for a light one, pushed on a change and answered to `CSI ?996n`. */
const THEME_MODE = 2031;
const THEME_ASK = '996';
const DARK_SCHEME = 1;
const LIGHT_SCHEME = 2;
/** The private modes `vt-csi.ts` draws, named once here, where their state is also reported (DECRQM). */
export const PASTE_MODE = 2004;
/** What a paste is wrapped in when its program asked for bracketed paste (2004). */
export const PASTE_ON = `${CSI}200~`;
export const PASTE_OFF = `${CSI}201~`;
export const CURSOR_MODE = 25;
export const AUTOWRAP_MODE = 7;
/** The alternate screen under its three names; 1049 also keeps the cursor, which `useAlt` does for all of them. */
const ALT_MODE = 47;
const ALT_MODE_CLEARED = 1047;
const ALT_MODE_SAVED = 1049;
export const ALT_MODES: readonly number[] = [ALT_MODE, ALT_MODE_CLEARED, ALT_MODE_SAVED];

/** The modes a program sets that `vt-csi.ts` does not draw: kept here, where they are answered and read. */
export const trackMode = (st: State, mode: number, final: 'h' | 'l'): void => {
  const on = final === 'h';
  const tracking = TRACKINGS.find((t) => t === mode);
  if (tracking !== undefined) st.mouse = on ? tracking : st.mouse === tracking ? 0 : st.mouse;
  else if (mode === SGR_MODE) st.sgrMouse = on;
  else if (mode === SYNC_MODE) st.sync = on;
  else if (mode === FOCUS_MODE) st.focus = on;
  else if (mode === THEME_MODE) st.themed = on;
};

/** Whether a private mode is on, for the modes this terminal keeps; null for every other. */
const MODES: Readonly<Record<number, (st: State) => boolean>> = {
  [CURSOR_MODE]: (st) => st.cursorVisible,
  [AUTOWRAP_MODE]: (st) => st.autowrap,
  [PASTE_MODE]: (st) => st.paste,
  ...Object.fromEntries(ALT_MODES.map((m) => [m, (st: State) => st.onAlt])),
  ...Object.fromEntries(TRACKINGS.map((m) => [m, (st: State) => st.mouse === m])),
  [SGR_MODE]: (st) => st.sgrMouse,
  [SYNC_MODE]: (st) => st.sync,
  [FOCUS_MODE]: (st) => st.focus,
  [THEME_MODE]: (st) => st.themed,
};

/** DECRQM's answer: an ANSI mode is none this terminal keeps; a private one is set, reset, or unknown. */
const modeReport = (st: State, rest: string, marker: string): string => {
  const mode = Number(rest.slice(0, -1)) || 0;
  const on = marker === '?' ? MODES[mode]?.(st) : undefined;
  const status = on === undefined ? UNKNOWN : on ? SET : RESET;
  return `${CSI}${marker}${String(mode)};${String(status)}$y`;
};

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

const cursorReport = (st: State, marker: string): string => {
  const s = st.onAlt ? st.alt : st.main;
  return `${CSI}${marker}${String(s.row + 1)};${String(s.col + 1)}R`;
};

/** A question, by its final byte: the answer, '' for one consumed with none, or null for no question at all. */
type Ask = (st: State, rest: string, marker: string) => string | null;
const ASKS: Readonly<Record<string, Ask>> = {
  n: (st, rest, marker) => (rest === '6' ? cursorReport(st, marker) : rest === '5' ? `${CSI}0n` : marker === '?' && rest === THEME_ASK && st.talk !== null ? schemeReport(st.talk.ground) : null),
  c: (_st, rest, marker) => (marker === '>' ? SECONDARY : marker === '' && (rest === '' || rest === '0') ? PRIMARY : null),
  q: (_st, _rest, marker) => (marker === '>' ? VERSION : null),
  p: (st, rest, marker) => (rest.endsWith('$') ? modeReport(st, rest, marker) : null),
  t: (st, rest) => (rest === '18' ? `${CSI}8;${String(st.size.rows)};${String(st.size.cols)}t` : null),
  // The kitty keyboard query, answered with the flags in force (`vt-keys.ts`): a program that hears an answer
  // pushes its own, and the keys this pane sends it are the protocol's from then on (`ui/key-bytes.ts`).
  u: (st, _rest, marker) => (marker === '?' ? `${CSI}?${String(keyFlags(st))}u` : null),
};

/** A CSI sequence that asks: answered, and true — nothing else is to be done with it. `body` is everything
 *  between `ESC [` and the final byte, marker and intermediates included. */
export const answered = (st: State, body: string, final: string): boolean => {
  if (st.talk === null) return false;
  const marker = /^[?<>=]/u.exec(body)?.[0] ?? '';
  const answer = ASKS[final]?.(st, body.slice(marker.length), marker) ?? null;
  if (answer === null) return false;
  if (answer !== '') st.talk.reply(answer);
  return true;
};

/** `#rrggbb` as X11 spells a colour in an answer: `rgb:rrrr/gggg/bbbb`. */
const x11 = (hex: string): string => {
  const pairs = HEX_RGB.exec(hex);
  return pairs === null ? 'rgb:0000/0000/0000' : `rgb:${pairs.slice(1).map((p) => `${p}${p}`).join('/')}`;
};

/** An operating-system command, its terminator already cut off: a title kept, a colour asked for answered, a copy
 *  kept for the one who is looking, a notification and a progress bar counted for a room (rooms P1b). Anything else —
 *  a hyperlink — draws nothing and is dropped. A program asking for the clipboard's *contents* (`52;c;?`) is never
 *  answered: what was copied last is the developer's, a password among it. */
export const osc = (st: State, body: string, terminator: string): void => {
  const at = body.indexOf(';');
  const ps = at < 0 ? body : body.slice(0, at);
  OSCS[ps]?.(st, { ps, pt: at < 0 ? '' : body.slice(at + 1), terminator });
};

type Osc = { readonly ps: string; readonly pt: string; readonly terminator: string };

const titled = (st: State, o: Osc): void => {
  st.title = o.pt.slice(0, TITLE_MAX);
};
const colourFor = (st: State, o: Osc): void => {
  if (o.pt === '?') colourAsked(st, o.ps, o.terminator);
};
/** A notification is kept as a count, the way a bell is (`control`). */
const rang = (st: State): void => {
  st.bells += 1;
};
/** OSC 9 whose text starts `4;` is a progress report (ConEmu's, which Ghostty and iTerm2 read); any other is a
 *  notification. */
const PROGRESS_SET = '4;';
const nineOf = (st: State, o: Osc): void => {
  if (o.pt.startsWith(PROGRESS_SET)) st.progress = Number(o.pt.split(';')[1] ?? '0') || 0;
  else rang(st);
};

/** The commands a pane needs, by number: the title (0, 2), the colours asked for (10–12), a copy (52), a
 *  notification (9, 99, 777) and the progress bar (9;4). */
const OSCS: Readonly<Record<string, (st: State, o: Osc) => void>> = { '0': titled, '2': titled, '10': colourFor, '11': colourFor, '12': colourFor, '52': (st, o) => { copied(st, o.pt); }, '9': nineOf, '99': rang, '777': rang };

/** A colour asked for, answered in the terminator it was asked in, as xterm does: a reader waiting for BEL may not
 *  read ST. */
const colourAsked = (st: State, ps: string, terminator: string): void => {
  if (st.talk === null) return;
  st.asked = true;
  const colour = ps === BG_ASK ? st.talk.ground.bg : st.talk.ground.fg;
  st.talk.reply(`${ESC}]${ps};${x11(colour)}${terminator === BEL ? BEL : ST}`);
};

const BG_ASK = '11';

/** The pane's colours changed under the program (`/theme`, row 90): the next question is answered in the new ones,
 *  and a program that asked to be told (2031) is told now. One that asked once and never again keeps its picture
 *  until it starts over — codex, measured on 0.160: no new question on focus, on a resize, or ever. */
export const reground = (st: State, ground: Ground): void => {
  if (st.talk === null) return;
  st.talk = { ...st.talk, ground };
  if (st.themed) st.talk.reply(schemeReport(ground));
};

const copied = (st: State, pt: string): void => {
  const data = pt.slice(pt.indexOf(';') + 1);
  if (data === '?') return;
  const text = Buffer.from(data, 'base64').toString('utf8');
  if (text.length <= CLIP_MAX) st.clip = { seq: (st.clip?.seq ?? 0) + 1, text };
};

/** A number off the wire as the tracking it names; anything else is none. */
export const asTracking = (n: number): Tracking => TRACKINGS.find((t) => t === n) ?? 0;

export const saidOf = (st: State): Said => ({ title: st.title, bells: st.bells, progress: st.progress, mouse: st.mouse, sgr: st.sgrMouse, sync: st.sync, clip: st.clip, keys: keyFlags(st), paste: st.paste, focus: st.focus, colours: st.themed ? 'live' : st.asked ? 'once' : 'unasked' });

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

/** Whether the program asked to hear of this move: 1000 hears none, 1002 only a drag, 1003 every one. */
const heard = (mouse: Tracking, p: Pointer): boolean => p.kind !== 'move' || mouse === MOVES || (mouse === DRAGS && p.button !== NO_BUTTON);

export const mouseBytes = (said: Pick<Said, 'mouse' | 'sgr'>, p: Pointer): string => {
  if (said.mouse === 0 || !heard(said.mouse, p)) return '';
  const code = p.button + (p.kind === 'move' ? MOTION : 0);
  if (said.sgr) return `${CSI}<${String(code)};${String(p.col + 1)};${String(p.row + 1)}${p.kind === 'up' ? 'm' : 'M'}`;
  if (p.col > X10_MAX || p.row > X10_MAX) return '';
  const button = p.kind === 'up' ? RELEASE_X10 : code;
  return `${CSI}M${String.fromCharCode(button + X10_OFFSET, p.col + 1 + X10_OFFSET, p.row + 1 + X10_OFFSET)}`;
};
