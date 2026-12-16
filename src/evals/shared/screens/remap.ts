// herdr's colours, said in ours (the herdr brief, acceptance 2b, colour). A capture is painted in herdr's own
// Catppuccin Mocha (`app/state.rs:78-100`); we paint the same screen in Clay. Comparing the two hexes
// directly would only ever prove the themes differ, so every captured colour is first read back to the **token**
// it stands for, and that token is resolved through `theme.ts` — the table the cockpit itself draws from. What
// the gate then asserts is the thing worth asserting: *every cell wears the role herdr gave it*.
//
// Three collapses are knowingly made, because our system has one thing where herdr has two. They are named here
// rather than hidden in a fudge factor:
//  · `surface0`, `surface1` and `surface_dim` are all hairlines; we have one hairline ink (`edge`).
//  · `selection_bg` and `surface0` are the same value in herdr's own palette; both read as `surface0`.
//  · a background herdr leaves at the terminal's default is its `sidebar_bg` — which since §0 was measured is
//    our `sidebarBg` too, and resolves to **no ground at all**. Both sides then hold the same nothing.
import { groundOf, inkOf, type ChromeInk, type ChromeSurface } from '../../../ui/theme.js';
import { paintOf, surfaceBackground } from '../../../ui/paint/paint.js';
import type { Look } from '../../../ui/caps.js';

/** Catppuccin Mocha as a foreground, by the token herdr calls it (`app/state.rs:80-98`). The four state hues —
 *  `yellow` working, `red` blocked, `teal` done, `green` idle (`status_color`) — resolve through `theme.ts`'s
 *  chrome table to the inks our own marks wear (`busy`, `fail`, `teal`, `ok` since T17), so a captured state
 *  cell is proved against the state and not only the token. */
const FG: Readonly<Record<string, ChromeInk>> = {
  '#89b4fa': 'accent',
  '#45475a': 'surface1',
  '#313244': 'surface0',
  '#1e1e2e': 'surfaceDim',
  '#6c7086': 'overlay0',
  '#7f849c': 'overlay1',
  '#cdd6f4': 'text',
  '#a6adc8': 'subtext0',
  '#cba6f7': 'mauve',
  '#a6e3a1': 'green',
  '#f9e2af': 'yellow',
  '#f38ba8': 'red',
  '#94e2d5': 'teal',
  '#fab387': 'peach',
  // The contrast colour herdr writes on its accent (`panel_contrast_fg`): the panel's own ground, inverted out.
  '#181825': 'panelBg',
};

/** The same palette as a background. `''` is the terminal's default, which is what herdr's `sidebar_bg` is. */
const BG: Readonly<Record<string, ChromeSurface>> = {
  '': 'sidebarBg',
  '#181825': 'panelBg',
  '#1e1e2e': 'activeRowBg',
  '#313244': 'surface0',
  '#45475a': 'surface1',
  '#89b4fa': 'selectionBg',
};

/** What we should have drawn where the capture drew this foreground. An unmapped colour comes back unchanged, so
 *  a report shows the raw value rather than quietly agreeing with whatever we drew. */
export const fgOf = (colour: string, look: Look): string => {
  const token = FG[colour];
  return token === undefined ? colour : paintOf(look, inkOf(token)).color;
};

/** The same for a ground. */
export const bgOf = (colour: string, look: Look): string => {
  const token = BG[colour];
  return token === undefined ? colour : surfaceBackground(groundOf(token), look) ?? '';
};
