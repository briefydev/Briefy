// The panes' state roles (§12, complaint 6). Everything asks for a role — `needsYou`, `working` — so the screen can
// be read at 16 colours, in monochrome, and by someone who cannot tell red from green, without a second design.
// The glyphs themselves live in `core/glyphs.ts`, because the daemon puts them in the rows it sends and two copies
// of `✓` is the duplication R7 forbids; this module says what they mean.
//
// Since M17 17.0 a role is an ink of the screen system, resolved through the same palette the screens use, so a
// theme is one table and the panes cannot drift from the rows (R7). Three rules the roles keep:
//  · colour never carries meaning alone. Every state also has a glyph and a word, so `NO_COLOR` loses nothing.
//  · a model's colour is assigned, never hashed. Hashing turned an adapter into the same grey as the chrome.
//  · glyphs are BMP and one cell wide. Anything wider drifts the columns on the terminals that guess wrong.
import type { Look } from './caps.js';
import type { Ink, Surface } from './paint/model.js';
import { paintOf } from './paint/paint.js';

export type { Look };

/** Every role, so a caller can walk the whole palette (E40 checks the depths are actually different). */
export const TONES = ['needsYou', 'working', 'queued', 'ready', 'failed', 'muted', 'accent', 'plan', 'you', 'card', 'help', 'code', 'heading', 'keyword', 'string'] as const;

export type Tone = (typeof TONES)[number];

/** Which ink each role wears. The states are herdr's `status_color` (`client/shell.rs:241-253`, the owner's
 *  word of 2026-09-17: "these colors should be like herdr"): working is yellow, what needs you is red, what is
 *  finished is teal, idle is green, and nothing waiting is the quiet step. `working` and `ready` differ in
 *  lightness as well as hue — the one difference a red/green-blind reader still sees — and a card, a plan and
 *  help share the plan ink because they are the same kind of thing: something Briefy is asking of you.
 *  `accent` and `heading` wear the theme's one warm hue (the terracotta bar since 2026-09-17) and no state
 *  does: a state must not recolour when the accent does, which `working: 'accent'` used to do. */
const TONE_INK: Readonly<Record<Tone, Ink>> = {
  needsYou: 'fail',
  working: 'busy',
  queued: 't4',
  ready: 'teal',
  failed: 'fail',
  muted: 't4',
  accent: 'accent',
  plan: 'plan',
  you: 'you',
  card: 'plan',
  help: 'plan',
  code: 'warn',
  heading: 'accent',
  keyword: 'fn',
  string: 'str',
};

/** What the role means on this terminal, in this theme. `mono` returns '' — the caller draws no colour at all,
 *  and the glyph and the word still say which state it is. */
export const toneOf = (look: Look, tone: Tone): string => paintOf(look, TONE_INK[tone]).color;

// ── The cockpit's nineteen (the herdr brief) ────────────────────────────────────────────────────────────────
// herdr names its theme with Catppuccin's vocabulary, so `surface0`, `overlay1` and `subtext0` mean what that
// style guide says they mean. They are **roles, not values**: each one resolves through the palette this project
// already has, so the cockpit inherits both themes, all four depths and the ramp E63 measures, and no second
// table of colours exists to drift from the first (R7). Thirteen name an ink, six name a ground.
//
// `surface1` is the one token herdr spends two ways — a border colour and a dragged row's ground — so it names
// both an ink and a ground here. `surface0` and `surface1` are hairlines and collapse onto `edge`; `surface_dim`
// does not — in herdr's own theme it equals the terminal background, and §0 turns on that: the sidebar's edge is
// *there and invisible*. `panel_bg` as a *foreground* is the contrast colour herdr writes on its accent,
// which is our `onaccent`. All three are recorded rather than fudged, and `evals/shared/screens/remap.ts` reads this table.

/** The sixteen that ink a glyph. */
const CHROME_INK = {
  accent: 'accent',
  surface0: 'edge',
  surface1: 'edge',
  // herdr's `surface_dim` **is** its terminal background (§0): the sidebar's edge column and an unfocused
  // scrollbar's track are drawn in it, so the column is spoken for and reads as nothing at all. It was collapsed
  // onto `edge` with the other two hairlines until the brief's §0 was measured — and a visible line down column
  // 25 was the single loudest thing separating our sidebar from herdr's.
  surfaceDim: 'ground',
  panelBg: 'onaccent',
  // The focused row's ground as an ink: the lips around a focused sidebar entry (the owner, 2026-09-23).
  activeRowBg: 'lift',
  overlay0: 't4',
  overlay1: 't3',
  text: 't1',
  subtext0: 't2',
  mauve: 'plan',
  // The five state hues, each its own ink (T17, row 67): every captured `status_color` cell E44 reads back through
  // this table lands on the ink our own marks wear, so the gate proves the state and not only the token.
  green: 'ok',
  yellow: 'busy',
  red: 'fail',
  blue: 'meter',
  teal: 'teal',
  // herdr's name for the stop hue; ours is orchid (row 67). It borrowed `you` until then, and went mint with it.
  peach: 'stop',
  // Not herdr's: shell mode, the composer's and the bar's while a `!` line is typed (row 85).
  shell: 'shell',
} as const satisfies Readonly<Record<string, Ink>>;

/** The seven that fill a ground. */
const CHROME_SURFACE = {
  panelBg: 'raise',
  // **No ground.** herdr's sidebar and pane interiors are the terminal's own background (§0) and so are ours: the
  // token still exists, because every row still asks for a ground and the fall-through in `cockpit-sidebar.ts`
  // ends here, but what it resolves to is nothing at all.
  sidebarBg: 'none',
  activeRowBg: 'focus',
  selectionBg: 'spot',
  surface0: 'sink',
  surface1: 'raise',
  surfaceDim: 'dim',
} as const satisfies Readonly<Record<string, Surface>>;

export type ChromeInk = keyof typeof CHROME_INK;
export type ChromeSurface = keyof typeof CHROME_SURFACE;

/** The ink a chrome token wears. Every colour the cockpit draws goes through here or `groundOf`. */
export const inkOf = (token: ChromeInk): Ink => CHROME_INK[token];

/** The ground a chrome token fills. Below 256 colours `paint.ts` paints no ground at all, which is why the
 *  sidebar still reads there: every row that leans on a ground also differs in ink or glyph. */
export const groundOf = (token: ChromeSurface): Surface => CHROME_SURFACE[token];
