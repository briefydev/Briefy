// The sidebar's foot (task row 70, the owner 2026-10-06): Briefy's own two controls on the sidebar's last row —
// `≡ settings` at its left, `✕ exit` at its right against the `«` (task row 100). They stood at the tab strip's right
// beside `▸ agents`, on the tabs' own chip, and took their cells before any tab had one: "the layout is getting a bit
// messy". The strip is for places and the two ways to a new one; what is Briefy's own sits at the foot of its repos and
// workers, where Superset keeps its settings (`WorkspaceSidebarFooter.tsx`). Where the foot cannot hold their words —
// the sidebar folded to four columns, or dragged narrow — they go back to the strip's right (`live-tabs.ts`): exit is
// always in view (2026-10-05).
//
// **Words, not chips.** A ground in the sidebar is a lift, and a lift covers its list's whole row (C6, gated by E76 B5):
// a chip there is a half-lifted row. The sidebar's own pressable words carry no ground — `+ new`, its glyph in the
// accent and its word quiet — and the foot says its two the same way.
import { EXIT_CHIP, gearChip } from './cockpit-tabs.js';
import { c, p, widthOf, type Cell, type Ink } from '../paint/model.js';
import { inkOf } from '../theme.js';
import type { Sidebar } from './cockpit-sidebar.js';

/** The first word starts a column in, where every entry's ink does. */
const INSET = 1;
/** The least air between the two words, on the narrowest foot: what the strip's two chips leave between theirs. */
const GAP = 3;
/** What the row's right end keeps for itself: a cell of air, the `«`, and the sidebar's own edge column. */
const FOLD_ROOM = 3;
/** The foot's own row and the row of air above it. */
const FOOT_ROWS = 2;

/** What the foot takes off the workers half: its own row, and a row of air above it — so a full crew stops short of the
 *  words instead of running its last entry under them (the picture of a full list, task row 70). Without a foot the
 *  half runs to the bottom and the `«` is written over its last row, as herdr's does. */
export const footRows = (foot: Sidebar['foot']): number => (foot === undefined ? 0 : FOOT_ROWS);

/** One word of the foot, as the strip's chip says it: its id, its glyph and the word after it. */
type Word = { readonly id: string; readonly glyph: string; readonly word: string };

/** The strip's chip, said as a word. The texts are the strip's, so the two places never say different things. */
const wordOf = (chip: { readonly id: string; readonly text: string }): Word => {
  const [glyph = '', ...rest] = chip.text.trim().split(' ');
  return { id: chip.id, glyph, word: ` ${rest.join(' ')}` };
};

const SETTINGS = wordOf(gearChip('shut'));
const EXIT = wordOf(EXIT_CHIP);

const span = (w: Word): number => widthOf(w.glyph + w.word);

/** The columns the foot needs: both words and the air between them, then the `«` and the edge. */
const NEEDED = INSET + span(SETTINGS) + GAP + span(EXIT) + FOLD_ROOM;

/** Whether a sidebar `width` columns wide, its edge included, holds the foot — 23 or more: the one reading the sidebar,
 *  the strip and the hit test all take (R7). Folded, or dragged under it, it does not. */
export const footFits = (width: number): boolean => width >= NEEDED;

/** Where exit starts in a sidebar `width` columns wide, its edge included: at the row's right, against the `«` (the
 *  owner, task row 100) — settings keeps the left, where every entry's ink starts. Never nearer settings than the air. */
const exitFrom = (width: number): number => Math.max(width, NEEDED) - FOLD_ROOM - span(EXIT);

/** The glyph wears the theme's accent, as `+ new`'s `+` does (task row 100); the word lifts while its dialog is open. */
const settingsInks = (state: 'shut' | 'open'): readonly [Ink, Ink] => [inkOf('accent'), inkOf(state === 'open' ? 'overlay1' : 'overlay0')];

/** The foot's cells from the row's first column, on the sidebar's own ground, in a sidebar `width` columns wide. The
 *  sidebar pads on from where they end to its `«`. Exit is the fail ink whole. */
export const footCells = (state: 'shut' | 'open', width: number): readonly Cell[] => {
  const [glyph, word] = settingsInks(state);
  const air = exitFrom(width) - INSET - span(SETTINGS);
  return [p(' '.repeat(INSET)), c(glyph, SETTINGS.glyph), c(word, SETTINGS.word), p(' '.repeat(air)), c(inkOf('red'), EXIT.glyph + EXIT.word)];
};

/** The word a column of the last row is on — its id, `settings` or `exit` (`cockpit-tabs.ts`) — or none, in a sidebar
 *  `width` columns wide. */
export const footAt = (x: number, width: number): string | null => {
  if (x >= INSET && x < INSET + span(SETTINGS)) return SETTINGS.id;
  const from = exitFrom(width);
  return x >= from && x < from + span(EXIT) ? EXIT.id : null;
};
