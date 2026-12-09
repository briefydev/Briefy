// The two palettes (M17 17.0, plan.md section 12 "two themes"): every ink at the three tiers that name a colour,
// the surfaces, and the ink the room collapses to behind an overlay. `paint.ts` resolves a role through one of
// these; nothing else names a hex. Both keep the ramp at ~20 L* steps (E63 `rampSpacing`), the accent outside
// the state hues, the five state hues apart in ΔE (E63 `stateSpacing`), the meter its own hue, and colour
// never the only signal.
//
// Clay (dark, the default; the owner's call of 2026-09-17 — it was Verdigris from 2026-09-03, and Bone before
// that, both retired): a green-black ground, a grey-green ramp and a terracotta bar. The accent is the one warm
// hue on the floor, which is the whole reason a theme ships with one: nothing else on the screen is orange, so
// the bar, the chip, the rule under the focused pane and the `full-auto` mark can answer *where are my keys*.
// The roles that used to be orange-ish (`you`, `num`, `kw`, `vaccent`) live in the teal family Verdigris's
// accent vacated, each at its own lightness; `ok` stays lime and the meter sky, so three of one hue never meet.
// Paper (light) takes the same accent on warm paper: an ink-dark ramp at the same steps, and the roles that
// were orange there moved to the ink-blue its old accent vacated. The truecolor ramps were solved for
// L* 96.7 · 77.5 · 57.5 · 37.6 (dark) and 10 · 30 · 50 · 70 (light); `plain` is the midpoint of t2 and t3. The
// 256 tier uses xterm's own greys for the ramp — the cube holds no tinted grey at those steps — so its spread is
// 2.2 and the theme is carried there by the accent and the state hues.
import type { Theme } from '../../core/theme.js';
import type { Ink, Surface } from './model.js';

export type Paint = { readonly color: string; readonly bold?: boolean; readonly italic?: boolean; readonly dim?: boolean };
export type Inks = Readonly<Record<Ink, Paint>>;
/** The tiers that name a colour; mono is the same for every theme and lives in `paint.ts`. */
type Tier = 'truecolor' | '256' | '16';

export type Palette = {
  readonly inks: Readonly<Record<Tier, Inks>>;
  /** Depth without a border; tuned tiers keep nearby grounds distinct on xterm's coarse colour cube. */
  readonly surfaces: Readonly<Record<Surface, string | Readonly<Record<'truecolor' | '256', string>>>>;
  /** Under a dim surface every ink collapses to this: an overlay is open and this is the room behind it. */
  readonly dimmed: string;
};

/** **The failure's glass** (task row 117): the same sheet tinted the red of what went wrong — its ground (`blush`, a
 *  surface), that ground as an ink for the half-cell edges that round it, and its lit top edge. */
const glassOf = (blush: string, glint: string) => ({ blushed: { color: blush }, glint: { color: glint } }) as const;
const CLAY_BLUSH = '#251a24';
const PAPER_BLUSH = '#f8e3e0';

/** **The card tray's lit edge** (the owner, 2026-10-14): the plan's lilac, or the amber of a card that asks, at about 60%
 *  over the ground (on paper, half way to white) — the state's colour lives on the rim, and the body stays neutral so the
 *  words keep crisp. */
const trayRims = (plan: string, ask: string) => ({ planRim: { color: plan }, askRim: { color: ask } }) as const;

/** The card's glass (task row 115), the same at truecolor and at 256: the `raise` ground as an ink for the half-cell
 *  edges that round it, its lit top edge, and a bar's empty track. */
const CLAY_GLASS = { raised: { color: '#1f1e2e' }, sheen: { color: '#3a3a57' }, track: { color: '#33334c' }, ...glassOf(CLAY_BLUSH, '#5c3340'), ...trayRims('#726aa5', '#a3833f') } as const;
/** The same on paper: the page's raised ground, a white lit edge, a track a step under the glass. */
const PAPER_GLASS = { raised: { color: '#fbf8f2' }, sheen: { color: '#ffffff' }, track: { color: '#e8e1d5' }, ...glassOf(PAPER_BLUSH, '#fff8f7'), ...trayRims('#b4a7e0', '#d2b685') } as const;

/** Sixteen names every terminal since the eighties agrees on; both themes share the state names and differ only
 *  in the neutrals and the bar — a dark room writes in white, a light page in black. */
const SIXTEEN_STATES = {
  ok: { color: 'green' },
  fail: { color: 'red' },
  warn: { color: 'yellow' },
  // herdr's four state hues at sixteen names: working yellow, done cyan (the nearest name to teal), idle green,
  // stuck red — four names, so a crew of four states never shares one. `busy` shares `warn`'s name here, as
  // `ok` shares `str`'s: at this depth the glyph and the word carry what the name cannot.
  busy: { color: 'yellow' },
  teal: { color: 'cyan' },
  // A stop you asked for (row 67): the one name left that no state wears, so five states are five names.
  stop: { color: 'magenta' },
  plan: { color: 'magenta' },
  kw: { color: 'red' },
  str: { color: 'green' },
  cmt: { color: 'gray', italic: true },
  fn: { color: 'magenta' },
  typ: { color: 'green' },
  t3: { color: 'gray' },
  t4: { color: 'gray', dim: true },
  edge: { color: 'gray', dim: true },
  // No ground is painted at sixteen names, so "the ground" is not a colour here: the hairline is what is left.
  ground: { color: 'gray', dim: true },
  lift: { color: 'gray', dim: true },
  raised: { color: 'gray', dim: true },
  sheen: { color: 'gray', dim: true },
  track: { color: 'gray', dim: true },
  // No ground at sixteen names: the failure's glass is its red hairline.
  blushed: { color: 'red', dim: true },
  glint: { color: 'red', dim: true },
  // No ground at sixteen names: the tray's rim is its state's name, dimmed.
  planRim: { color: 'magenta', dim: true },
  askRim: { color: 'yellow', dim: true },
  vaccent: { color: 'magenta' },
  vdim: { color: 'gray' },
  // The six identity hues at sixteen names (T18 row 8): six names, so six adjacent workers never share one.
  hue0: { color: 'magenta' },
  hue1: { color: 'yellow' },
  hue2: { color: 'green' },
  hue3: { color: 'cyan' },
  hue4: { color: 'blue' },
  hue5: { color: 'magentaBright' },
  // Shell mode (row 85): the bright magenta every terminal names, a pink on most.
  shell: { color: 'magentaBright' },
} as const;

/** `plain` spends the one name-and-weight pair nothing else uses — white, dimmed — rather than repeat a step.
 *  At sixteen names the ramp has no hue to spend, so the theme is the accent: `redBright` is the nearest name
 *  to terracotta (`yellow` is `warn` and `red` is `fail`), and the meter keeps blue so the two never share one.
 *  The vendor's accent was `redBright` and moves to `magenta`, so a worker's own accent never reads as ours. */
const SIXTEEN_CLAY: Inks = { ...SIXTEEN_STATES, plain: { color: 'white', dim: true }, t1: { color: 'whiteBright', bold: true }, t2: { color: 'white' }, prose: { color: 'whiteBright' }, accent: { color: 'redBright' }, bar: { color: 'redBright', bold: true }, onaccent: { color: 'redBright', bold: true }, meter: { color: 'blue' }, you: { color: 'yellow' }, num: { color: 'yellow' }, vtext: { color: 'white' } };
const SIXTEEN_PAPER: Inks = { ...SIXTEEN_STATES, plain: { color: 'black', dim: true }, t1: { color: 'black', bold: true }, t2: { color: 'black' }, prose: { color: 'black' }, accent: { color: 'redBright' }, bar: { color: 'redBright', bold: true }, onaccent: { color: 'redBright', bold: true }, meter: { color: 'cyan' }, you: { color: 'blue' }, num: { color: 'blue' }, vtext: { color: 'black' } };

const CLAY: Palette = {
  inks: {
    truecolor: {
      plain: { color: '#9ca7a2' },
      t1: { color: '#ebf9f2', bold: true },
      t2: { color: '#b7c2bd' },
      prose: { color: '#e4ebe6' },
      t3: { color: '#848c88' },
      t4: { color: '#545a57' },
      accent: { color: '#d97757' },
      bar: { color: '#d97757', bold: true },
      ok: { color: '#a6e06a' },
      fail: { color: '#ff6b6b' },
      warn: { color: '#ffd166' },
      // The state hues herdr spends (`status_color`, 2026-09-17): `busy` is the working mark's yellow — paler
      // and softer than `warn`'s gold, so a mark and a warning are two yellows, not one — and `teal` is done, the
      // `#3fcdb0` the old accent vacated (it is also `vaccent`, which no screen paints at this depth). With `ok`
      // and `fail` they are the four E63 keeps apart in ΔE, not only in L*: four readable inks on one dark
      // ground cannot all sit 20 L* from each other, so hue carries part of the distance and the glyph the rest.
      busy: { color: '#f6e2a6' },
      teal: { color: '#3fcdb0' },
      // Stopped, paused, closed — a stop you asked for (row 67): orchid, the one hue no other state is near.
      // Peach was the old pick and fails here: ΔE 27 from the working yellow and from the accent.
      stop: { color: '#e58ad6' },
      plan: { color: '#b3a6ff' },
      meter: { color: '#86b7ff' },
      // The teal family, three lightnesses: `kw` is ≥ 20 L* under `str` so a keyword and a string never read as
      // one tone in a code block; `you` and `num` share the middle step (they never meet — a turn's label and a
      // number in code). `vaccent` is a fourth step no screen paints at this depth (the vendor's pen wins).
      you: { color: '#5fd7af' },
      kw: { color: '#1fa88a' },
      str: { color: '#8fe0c0' },
      num: { color: '#5fd7af' },
      cmt: { color: '#545a57', italic: true },
      fn: { color: '#b3a6ff' },
      typ: { color: '#a6e06a' },
      onaccent: { color: '#141413' },
      // The vendor's own rectangle keeps the vendor's own colours: that region is theirs and we do not restyle it.
      edge: { color: '#1f2b26' },
      // The room's own ground, so the sidebar's edge column is spoken for and invisible (§0).
      ground: { color: '#11111d' },
      lift: { color: '#33201a' },
      ...CLAY_GLASS,
      vaccent: { color: '#3fcdb0' },
      vdim: { color: '#73807a' },
      vtext: { color: '#e4ebe6' },
      // The identity hues (T18 row 8): six, sixty degrees apart, at one lightness on the dark ground — rose,
      // amber, lime, mint, sky, lilac — softer than the state hues so a title never reads as a state.
      hue0: { color: '#e88ca0' },
      hue1: { color: '#e5b56d' },
      hue2: { color: '#b8dc7a' },
      hue3: { color: '#7ad9c4' },
      hue4: { color: '#7fb8f0' },
      hue5: { color: '#c6a3f2' },
      // Shell mode (row 85): a pink of our own, ΔE ≥ 28 from every ink near it (orchid stop, rose hue0, coral fail).
      shell: { color: '#ff5fa8' },
    },
    '256': {
      plain: { color: '#949494' },
      t1: { color: '#eeeeee', bold: true },
      t2: { color: '#bcbcbc' },
      prose: { color: '#e4e4e4' },
      t3: { color: '#8a8a8a' },
      t4: { color: '#585858' },
      accent: { color: '#d7875f' },
      bar: { color: '#d7875f', bold: true },
      ok: { color: '#afd75f' },
      fail: { color: '#ff5f5f' },
      warn: { color: '#ffd75f' },
      busy: { color: '#ffd787' },
      teal: { color: '#00d7af' },
      stop: { color: '#d787d7' },
      plan: { color: '#afafff' },
      meter: { color: '#87afff' },
      you: { color: '#5fd7af' },
      kw: { color: '#00af87' },
      str: { color: '#87d7af' },
      num: { color: '#5fd7af' },
      cmt: { color: '#585858', italic: true },
      fn: { color: '#afafff' },
      typ: { color: '#afd75f' },
      onaccent: { color: '#121212' },
      edge: { color: '#262626' },
      ground: { color: '#121212' },
      lift: { color: '#33201a' },
      ...CLAY_GLASS,
      vaccent: { color: '#00d7af' },
      vdim: { color: '#808080' },
      vtext: { color: '#e4e4e4' },
      hue0: { color: '#ff87af' },
      hue1: { color: '#ffaf5f' },
      hue2: { color: '#afd787' },
      hue3: { color: '#5fd7d7' },
      hue4: { color: '#87afff' },
      hue5: { color: '#d7afff' },
      shell: { color: '#ff5faf' },
    },
    '16': SIXTEEN_CLAY,
  },
  surfaces: {
    // No ground at all: the cockpit's sidebar and its pane interiors are the terminal's own background (§0), so
    // nothing is written for them. The value is never read — `paint.ts` answers null for `none` at every depth —
    // and it is the palette's `base` here only so that a reader of this table is not left guessing.
    none: '#11111d',
    // The owner's own values (2026-09-06): the window's ground, and the chrome raised off it — the floor's tab
    // strip and the room's header both sit on `raise`, so one pair sets both.
    base: '#11111d',
    raise: '#1f1e2e',
    // `sink` is one step under the ground and `dim` is the ground behind an overlay, so both follow it: left at
    // their old green-black they read as a different theme's colours sitting inside this one.
    sink: '#0a0a13',
    // The accent's own hue at one step above the ground (L* 14.5, where the old tint sat), and the accent as a fill.
    focus: '#33201a',
    spot: '#d97757',
    bad: '#281413',
    blush: CLAY_BLUSH,
    warn: '#26230f',
    good: '#12281e',
    dim: '#11111d',
    // Xterm's grey ramp keeps the five raised grounds apart; its darkest green/red distinguish changed lines.
    pick: { truecolor: '#1f1f2b', '256': '#262626' },
    inspect: { truecolor: '#191925', '256': '#1c1c1c' },
    menu: { truecolor: '#252530', '256': '#303030' },
    chip: { truecolor: '#30303b', '256': '#3a3a3a' },
    'menu-pick': { truecolor: '#3f4a3c', '256': '#444444' },
    'diff-add': { truecolor: '#1b1f22', '256': '#005f00' },
    'diff-del': { truecolor: '#221722', '256': '#5f0000' },
  },
  dimmed: '#474e4b',
};

/** Light: the ramp runs dark to faint, `raise` is lighter than the ground and `sink` darker, as paper reads. */
const PAPER: Palette = {
  inks: {
    truecolor: {
      plain: { color: '#645d54' },
      t1: { color: '#1e1b18', bold: true },
      t2: { color: '#4b463f' },
      prose: { color: '#2a2622' },
      t3: { color: '#7e766b' },
      t4: { color: '#b5a99a' },
      accent: { color: '#d97757' },
      bar: { color: '#d97757', bold: true },
      ok: { color: '#2f8f5b' },
      fail: { color: '#c43d3d' },
      warn: { color: '#a66d0c' },
      // On paper the working yellow is an olive gold (a pale yellow has no contrast on cream) and done leans
      // blue, so it stays its own hue beside the green `ok` and the teal meter.
      busy: { color: '#8c7500' },
      teal: { color: '#0d7a8c' },
      stop: { color: '#a3359a' },
      plan: { color: '#6a4fc2' },
      meter: { color: '#1f8c86' },
      // The ink-blue family the old accent vacated, the same three steps as the dark room's teal.
      you: { color: '#2b4bb5' },
      kw: { color: '#1b3796' },
      str: { color: '#1f6f4a' },
      num: { color: '#2b4bb5' },
      cmt: { color: '#b5a99a', italic: true },
      fn: { color: '#6a4fc2' },
      typ: { color: '#2f8f5b' },
      onaccent: { color: '#f4efe6' },
      edge: { color: '#d8d0c2' },
      ground: { color: '#f4efe6' },
      lift: { color: '#f5e1d7' },
      ...PAPER_GLASS,
      vaccent: { color: '#3557c8' },
      vdim: { color: '#8c8579' },
      vtext: { color: '#2a2622' },
      // The identity hues on paper (T18 row 8): the same six, deep enough to read on cream.
      hue0: { color: '#b83b5e' },
      hue1: { color: '#a8620a' },
      hue2: { color: '#4f8a1a' },
      hue3: { color: '#0f8a75' },
      hue4: { color: '#2a6fc9' },
      hue5: { color: '#7a4fc9' },
      shell: { color: '#e0218a' },
    },
    '256': {
      plain: { color: '#626262' },
      t1: { color: '#1c1c1c', bold: true },
      t2: { color: '#444444' },
      prose: { color: '#303030' },
      t3: { color: '#767676' },
      t4: { color: '#a8a8a8' },
      accent: { color: '#d7875f' },
      bar: { color: '#d7875f', bold: true },
      ok: { color: '#00875f' },
      fail: { color: '#d70000' },
      warn: { color: '#af5f00' },
      busy: { color: '#878700' },
      teal: { color: '#005f87' },
      stop: { color: '#af00af' },
      plan: { color: '#5f5fd7' },
      meter: { color: '#008787' },
      you: { color: '#005faf' },
      kw: { color: '#0000d7' },
      str: { color: '#005f5f' },
      num: { color: '#005faf' },
      cmt: { color: '#a8a8a8', italic: true },
      fn: { color: '#5f5fd7' },
      typ: { color: '#00875f' },
      onaccent: { color: '#eeeeee' },
      edge: { color: '#d0d0d0' },
      ground: { color: '#eeeeee' },
      lift: { color: '#f5e1d7' },
      ...PAPER_GLASS,
      vaccent: { color: '#0087d7' },
      vdim: { color: '#8a8a8a' },
      vtext: { color: '#303030' },
      hue0: { color: '#af005f' },
      hue1: { color: '#af5f00' },
      hue2: { color: '#5f8700' },
      hue3: { color: '#008787' },
      hue4: { color: '#005fd7' },
      hue5: { color: '#875fd7' },
      shell: { color: '#d70087' },
    },
    '16': SIXTEEN_PAPER,
  },
  surfaces: {
    none: '#f4efe6',
    base: '#f4efe6',
    raise: '#fbf8f2',
    sink: '#e8e1d4',
    focus: '#f5e1d7',
    spot: '#d97757',
    bad: '#f3d9d6',
    blush: PAPER_BLUSH,
    warn: '#f6eccf',
    good: '#e2f0e4',
    dim: '#f4efe6',
    // Four neutral steps below white, then distinct green selections/additions and a red deletion ground.
    pick: { truecolor: '#e8e3da', '256': '#dadada' },
    inspect: { truecolor: '#fbf8f2', '256': '#e4e4e4' },
    menu: { truecolor: '#fffdf9', '256': '#eeeeee' },
    chip: { truecolor: '#e2dfda', '256': '#d0d0d0' },
    'menu-pick': { truecolor: '#d5e7d9', '256': '#afd7af' },
    'diff-add': { truecolor: '#e6e8dc', '256': '#d7ffd7' },
    'diff-del': { truecolor: '#f1e3da', '256': '#ffd7d7' },
  },
  dimmed: '#b3aba0',
};

export const PALETTES: Readonly<Record<Theme, Palette>> = { clay: CLAY, paper: PAPER };
