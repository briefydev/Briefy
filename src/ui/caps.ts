// What this terminal can do, decided before the first frame (§12). Capability changes *rendering*, never
// *function*: every tier gets every command, and fewer pixels. Read from the environment and the tty, so it is
// a pure function of things a test can hand it — no escape sequence written to a terminal that may not answer,
// and no probe inside the component tree, which would hang every test that renders it.
import type { ImageProtocol } from './paint/image.js';
import { asTheme, DEFAULT_THEME, type Theme } from '../core/theme.js';

export type Depth = 'truecolor' | '256' | '16' | 'mono';

/** What a painter needs to resolve a role: the depth the terminal admits to, and the theme the developer chose (M17 17.0).
 *  A `Caps` is a `Look`, so whoever holds the caps can paint. */
export type Look = { readonly depth: Depth; readonly theme: Theme };

export type Caps = {
  readonly depth: Depth;
  /** SGR mouse reporting: drag-and-drop on the board, and a click that selects a row. */
  readonly mouse: boolean;
  /** OSC 8 hyperlinks: a path that opens, rather than a path you copy. */
  readonly links: boolean;
  /** A desktop notification when a card needs you and the terminal is not in front. */
  readonly notify: boolean;
  /** Screen-reader mode (§4a "a mode, not a tier"): linear text, no box drawing, no meters, nothing said by colour,
   *  the bell on what needs you. `BRIEFY_SCREEN_READER=1`, or `reader=1` in `BRIEFY_CAPS`. */
  readonly reader: boolean;
  /** An ASCII twin for every glyph: the locale is not UTF-8, or `ascii=1` in `BRIEFY_CAPS`. */
  readonly ascii: boolean;
  /** Which inline-image protocol this terminal admits to; `none` degrades a picture to braille or blocks. */
  readonly images: ImageProtocol;
  /** OSC 22 pointer shapes (T20) **without asking**: the terminal is known to take the sequence and known not to
   *  answer the query `engine/terminal.ts` sends for it. One terminal is on that list — Ghostty, measured
   *  2026-09-17 in a throwaway window: it answered the DEC 2026 query and none of OSC 22's three query forms,
   *  and its binary carries `col-resize`, `row-resize`, `pointer`, `default`. Every other terminal earns the
   *  shapes by answering the probe (kitty, foot); one that neither answers nor is named here is sent nothing. */
  readonly pointer: boolean;
  /** **The tab's own progress bar** (ConEmu's OSC 9;4; the alive design, 2026-10-23 — the reference CLI sends `9;4;3`
   *  while it works and `9;4;0` once idle, recorded on a real terminal): a terminal known to draw it. One is, read in its
   *  installed binary (Ghostty 1.3.1: "applications running in the terminal can show graphical progress bars using the
   *  ConEmu OSC 9;4 escape sequence", on by default). Elsewhere `9;4` is not sent: iTerm2 reads OSC 9 as a notification.
   *  `progress=1` in `BRIEFY_CAPS` turns it on anywhere. */
  readonly progress?: boolean;
  /** Inside tmux or screen (`multiplexedOf`): what answers a query there is the multiplexer, not the terminal behind
   *  it. tmux built with sixel tells every program it draws sixel, and where the terminal behind it cannot, prints
   *  `SIXEL IMAGE (2x1)` over the screen for each picture, where it stays (the owner, 2026-11-28, tmux in Ghostty). So
   *  a sixel answer is not believed there (`engine/paint.ts`); `images=sixel` in `BRIEFY_CAPS` still asks for it. */
  readonly multiplexed?: boolean;
  /** Bone or Paper (M17 17.0): the daemon's config decides for the live client; `BRIEFY_THEME` decides for `briefy screens` and overrides. */
  readonly theme: Theme;
};

export type Env = Readonly<Record<string, string | undefined>>;

const TRUECOLOR = new Set(['truecolor', '24bit']);
/** Terminals whose own escape handling is known to pass SGR mouse and OSC 8 through. */
const RICH = /kitty|ghostty|iterm|wezterm|alacritty|vscode|xterm-256color|screen-256color|tmux-256color/iu;

const DEPTHS: readonly Depth[] = ['truecolor', '256', '16', 'mono'];
const FLAGS = ['mouse', 'links', 'notify', 'reader', 'ascii', 'pointer', 'progress'] as const;
const PROTOCOLS: readonly ImageProtocol[] = ['kitty', 'iterm2', 'sixel', 'none'];

/** `BRIEFY_CAPS=depth=16,mouse=0` — how the degradation matrix drives every tier without four terminals. */
const overrides = (raw: string | undefined): Partial<Caps> => {
  const said = new Map((raw ?? '').split(',').map((part) => part.split('=')).map(([k = '', v = '']) => [k.trim(), v.trim()]));
  const depth = DEPTHS.find((d) => d === said.get('depth'));
  const images = PROTOCOLS.find((p) => p === said.get('images'));
  const theme = asTheme(said.get('theme') ?? '');
  const flags = FLAGS.filter((name) => said.has(name)).map((name) => [name, said.get(name) !== '0'] as const);
  return { ...(depth === undefined ? {} : { depth }), ...(images === undefined ? {} : { images }), ...(theme === null ? {} : { theme }), ...Object.fromEntries(flags) };
};

/** Ghostty can identify itself through TERM alone when a remote or cleaned environment drops TERM_PROGRAM. */
const ghosttyOf = (env: Env, { tty }: { readonly tty: boolean }): boolean => {
  if (!tty) return false;
  const term = (env['TERM'] ?? '').toLowerCase();
  const program = (env['TERM_PROGRAM'] ?? '').toLowerCase();
  return program.includes('ghostty') || term.includes('ghostty');
};

/** tmux's and screen's own `TERM`, and the variables each sets for what runs inside it: a `TERM` the person's config
 *  renamed (`xterm-256color` is common) still leaves `TMUX` or `STY`. */
const MULTIPLEXER = /^(?:screen|tmux)(?:[.-]|$)/iu;
const multiplexedOf = (env: Env): boolean => MULTIPLEXER.test(env['TERM'] ?? '') || (env['TMUX'] ?? '') !== '' || (env['STY'] ?? '') !== '';

const truecolorOf = (env: Env): boolean => {
  // Ghostty advertises RGB in its terminfo too. A multiplexer still decides what it passes through;
  // an inherited TERM_PROGRAM must not promote its advertised colour depth.
  const multiplexed = MULTIPLEXER.test(env['TERM'] ?? '');
  return TRUECOLOR.has((env['COLORTERM'] ?? '').toLowerCase()) || (!multiplexed && ghosttyOf(env, { tty: true }));
};

const depthOf = (env: Env, { tty }: { readonly tty: boolean }): Depth => {
  if (!tty || env['TERM'] === 'dumb' || (env['NO_COLOR'] ?? '') !== '') return 'mono';
  if (truecolorOf(env)) return 'truecolor';
  return (env['TERM'] ?? '').includes('256color') ? '256' : '16';
};

/** The locale that decides the character set, in the order the C library reads them; unset means UTF-8 today. */
const asciiLocale = (env: Env): boolean => {
  const locale = env['LC_ALL'] ?? env['LC_CTYPE'] ?? env['LANG'] ?? '';
  return locale !== '' && !locale.toLowerCase().includes('utf');
};

const readerAsked = (env: Env): boolean => {
  const asked = (env['BRIEFY_SCREEN_READER'] ?? '').toLowerCase();
  return asked === '1' || asked === 'true' || asked === 'on';
};

/** Kitty, Ghostty, WezTerm and Konsole speak the kitty graphics protocol; iTerm2 speaks its own. Nothing is probed.
 *  Inside tmux or screen the environment names the terminal behind it, which these bytes never reach. */
const imagesOf = (env: Env, { tty }: { readonly tty: boolean }): ImageProtocol => {
  if (!tty || multiplexedOf(env)) return 'none';
  const program = (env['TERM_PROGRAM'] ?? '').toLowerCase();
  if (kittyBy(env) || ghosttyOf(env, { tty }) || program.includes('wezterm')) return 'kitty';
  return program.includes('iterm') ? 'iterm2' : 'none';
};
const kittyBy = (env: Env): boolean => (env['TERM'] ?? '').includes('kitty') || env['KITTY_WINDOW_ID'] !== undefined || env['KONSOLE_VERSION'] !== undefined;

/** `BRIEFY_THEME=paper` or `BRIEFY_CAPS=theme=paper`: the theme the environment asked for, or null when it did not.
 *  An environment's word beats the daemon's config for this client only, and only until the config next changes
 *  (`theme.changed` repaints every client); the config decides otherwise. */
export const themeAsked = (env: Env): Theme | null => asTheme(env['BRIEFY_THEME'] ?? '') ?? overrides(env['BRIEFY_CAPS']).theme ?? null;

export const capsOf = (env: Env, { tty }: { readonly tty: boolean }): Caps => {
  const term = `${env['TERM'] ?? ''} ${env['TERM_PROGRAM'] ?? ''}`;
  const rich = tty && RICH.test(term);
  return { depth: depthOf(env, { tty }), mouse: rich, links: rich, notify: tty, reader: readerAsked(env), ascii: asciiLocale(env), images: imagesOf(env, { tty }), pointer: ghosttyOf(env, { tty }), progress: ghosttyOf(env, { tty }), theme: themeAsked(env) ?? DEFAULT_THEME, ...(multiplexedOf(env) ? { multiplexed: true } : {}), ...overrides(env['BRIEFY_CAPS']) };
};

/** One line for `briefy doctor` and the first-run notice: what this terminal will and will not do. */
export const capsLine = (c: Caps): string => `terminal: ${c.depth} colour · theme ${c.theme} · mouse ${c.mouse ? 'on' : 'off'} · links ${c.links ? 'on' : 'off'} · notifications ${c.notify ? 'on' : 'off'}${c.reader ? ' · screen reader' : ''}${c.ascii ? ' · ascii glyphs' : ''} · images ${c.images} · pointer shapes ${c.pointer ? 'on' : 'asked'}`;

/** Why nothing may move whatever a window's switch says, in words — the developer's word, the screen reader, the ASCII
 *  locale — or '' where motion is allowed (`engine/motion.ts motionAllowed`; the settings dialog's Animations row). */
export const motionHeldBy = (env: Env, caps: { readonly reader: boolean; readonly ascii: boolean }): string => {
  const asked = (env['BRIEFY_REDUCE_MOTION'] ?? '').toLowerCase();
  // `BRIEFY_MOTION=off` is the same switch by its plainer name (T18 row 1); `/motion` is the same switch live.
  if ((env['BRIEFY_MOTION'] ?? '').toLowerCase() === 'off') return 'BRIEFY_MOTION=off was set when Briefy started';
  if (asked === '1' || asked === 'true' || asked === 'on') return 'BRIEFY_REDUCE_MOTION was set when Briefy started';
  if (caps.reader) return 'screen reader mode is on';
  return caps.ascii ? 'this terminal shows plain ASCII' : '';
};
