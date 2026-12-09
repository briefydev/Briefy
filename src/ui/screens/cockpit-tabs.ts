// The cockpit's tab bar (the herdr brief, step "tab bar"), which is `render_tab_bar` from herdr's
// `src/client/shell/tabs.rs` lines 7 to 135, implemented as written rather than derived from a capture. Four
// attempts to reverse the chip pitch out of the pixels all failed; the source states it in six numbers.
//
//   chip width   max(displayWidth(label) + 4, 8)
//   gap          one cell after each chip
//   label        centred, left pad floor(padding / 2) and the remainder on the right
//   buttons      ` < ` and ` > `, three cells each, only when overflowing and the mouse is captured — four on
//                Briefy's own strip since task row 80, each counting the tabs out of sight its way: `< 3 `, ` 16>`
//   new tab      ` + `, three cells at the right, only when the mouse is captured
//   status       the right-hand entries reserve their own width plus one
//
// Two things the brief gets wrong here and the source settles (the owner's standing rule): there is **no rule
// between chips** — the gap is a space — and the focused chip is **contrast on the accent**, not `text` on
// `activeRowBg`. The `…` at either end is not part of a chip: it is one cell drawn over whatever is under it,
// which is why a clipped last label reads `sch…` where the chip alone would have said `sche`.
//
// **Nothing on the strip wears a ground** (the owner, 2026-11-28: "the tabs are growing vertically"). The strip is the
// screen's top row, and a terminal that paints its window's padding with the edge cells' own ground (Ghostty's
// `window-padding-color = extend`) carried the band and every chip's fill up into that padding — taller the more
// padding there was, and `window-padding-balance` changes that with the window's height. Nothing here can keep a fill
// off the padding, so there is none to carry: a tab is its label in the quiet ink, and the one with the keys is the
// accent in bold — what its fill already degraded to below 256 colours (`paint/model.ts` `onaccent`). The six numbers
// above are as they were, and so is every hit column: only what a cell wears changed.
import { takeCells } from '../paint/lay.js';
import { groundOf, inkOf } from '../theme.js';
import { c, widthOf, type Cell, type Ink, type Pen, type Row } from '../paint/model.js';
import type { Rect } from './layout.js';
import { iconCell } from '../paint/icons.js';

export type Tab = {
  readonly iconId?: string;
  readonly label: string;
  readonly id: string;
  readonly active?: boolean;
  readonly zoomed?: boolean;
  /** A tab the owner renamed: its own ink, and bold when it also has the keys. */
  readonly custom?: boolean;
  /** A card waits on this tab's task and is not drawn (`card-home.ts`): the chip wears the warn ink. */
  readonly asks?: boolean;
};

export type TabBar = {
  readonly tabs: readonly Tab[];
  /** The clock first, then anything else. */
  readonly right?: readonly string[];
  readonly sep?: string;
  /** The chrome only a pointer can use — the two scroll buttons and `+` — is drawn only when there is one. */
  readonly mouse?: boolean;
  /** How far the strip is scrolled, in whole tabs. Absent, the focused chip is centred. */
  readonly scroll?: number;
  /** The first chip stays at the strip's left while the rest scroll (task row 78): the Briefy tab, home — with twelve
   *  agents open under two hundred columns it had scrolled out of reach, and the one click back to the board with it.
   *  `scroll` then counts the tabs after it. Absent, every chip scrolls: herdr's own strip. */
  readonly pinned?: true;
  /** The scroll buttons count the tabs out of sight each way (task row 80): with twenty-five agents open, half of them
   *  were behind an arrow that said only that there were some. Absent, herdr's own ` < ` and ` > `, three cells. */
  readonly counts?: true;
  /** The settings gear at the strip's far right (2026-10-01), and whether its dialog is open — then it wears the
   *  open chip's fill, so the gear says what it opened. Absent, there is none: a golden of herdr's own strip. Since task
   *  row 70 it stands here only where the sidebar's foot has no room for it (`sidebar-foot.ts`). */
  readonly gear?: 'shut' | 'open';
  /** `▸ agents` (2026-10-05): your own agent CLIs — the ones open here, and a new one — for whoever came for those rather
   *  than for Briefy's own work. At the strip's right end since task row 72, where it never moves: the tabs and `+` grow
   *  towards it and scroll a cell before they would touch it. Open while its form is up; absent, there is none. */
  readonly agents?: 'shut' | 'open';
  /** `✕ exit` at the strip's very right (2026-10-05): Briefy stopped in one press — every agent and the daemon with it —
   *  where `^C ^C` leaves them running. Always in view, in the fail ink, so whoever wants out can see the way: here
   *  when the sidebar's foot cannot hold it, there when it can (task row 70). */
  readonly exit?: true;
};

const MIN_TAB_WIDTH = 8;
const NEW_TAB_WIDTH = 3;
const SCROLL_BUTTON_WIDTH = 3;
/** …or, counting: an arrow, the count of tabs it hides in two cells, and a cell of air on the tabs' side (task row 80). */
const COUNTING_BUTTON_WIDTH = 4;
const buttonOf = (v: TabBar): number => (v.counts === true ? COUNTING_BUTTON_WIDTH : SCROLL_BUTTON_WIDTH);
/** Two spaces each side of a label, before the minimum applies. */
const CHIP_PAD = 4;
/** Two of a thing: the two scroll buttons, and the two halves a label is centred between. */
const SIDES = 2;
/** One cell after each chip. Not a rule — the brief says `│`, and no capture has one. */
const GAP = 1;
const DEFAULT_SEP = '  ';
const ZOOM = 'Z';
const MORE = '…';
const LEFT_BUTTON = ' < ';
const RIGHT_BUTTON = ' > ';
const NEW_TAB = ' + ';
/** `≡`, one cell, in the face the terminal's own font draws: ⚙ is not in JetBrains Mono, Ghostty's default and the
 *  owner's, so it came from Menlo and sat smaller and lower than the `✕` beside it (the owner, task row 100). A lone
 *  glyph read as a speck (owner, 2026-10-02) — so it wears a word and a chip like the tabs', which is what makes it
 *  big enough to see and to hit. */
const GEAR = ' ≡ settings ';
/** The agents chip: a word on a chip like the gear's, so it reads as a thing to press and not as a tab. */
const AGENTS = ' ▸ agents ';
/** The exit chip: a word as the gear's is, in the fail ink, so it reads as the way out and nothing else. */
const EXIT = ' ✕ exit ';

/** What `▸ agents` keeps at the strip's right end: itself and a cell of air before it, or nothing where none is drawn. */
const agentsRoom = (v: TabBar): number => (v.agents === undefined ? 0 : GAP + widthOf(AGENTS));
/** What the tabs leave room for: `+` when there is a pointer, and `▸ agents` at the right end (task row 72). */
const tailOf = (v: TabBar): number => (v.mouse === false ? 0 : NEW_TAB_WIDTH) + agentsRoom(v);

/** `tab_label`. */
const labelOf = (t: Tab): string => (t.zoomed === true ? `${t.label} ${ZOOM}` : t.label);
/** `desired_widths`. */
const desiredOf = (t: Tab): number => Math.max(widthOf(labelOf(t)) + CHIP_PAD, MIN_TAB_WIDTH);

/** `centered_tab_scroll`: the start that leaves the focused chip nearest the middle of what is available. */
const centredScroll = (focused: number, widths: readonly number[], available: number): number => {
  let best = focused;
  let bestDistance = Number.MAX_SAFE_INTEGER;
  for (let start = 0; start <= focused; start += 1) {
    let before = 0;
    for (let i = start; i < focused; i += 1) before += (widths[i] ?? 0) + GAP;
    if (before >= available) continue;
    const wide = Math.min(widths[focused] ?? 0, Math.max(0, available - before));
    const distance = Math.abs(before * SIDES + wide - available);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = start;
    }
  }
  return best;
};

/** `max_tab_scroll`, to the first start that shows the last tab **whole** (task row 78). herdr's `last_visible_tab`
 *  counts a chip cut at the edge as shown, so the strip stopped a tab short: the tab in front, last on the strip, lost
 *  the last digit of its number — another agent's number — with no `…` to say it was cut. */
const maxScrollOf = (widths: readonly number[], available: number): number => {
  let used = -GAP;
  for (let start = widths.length - 1; start >= 0; start -= 1) {
    used += (widths[start] ?? 0) + GAP;
    if (used > available) return Math.min(widths.length - 1, start + 1);
  }
  return 0;
};

type Chip = { readonly id: string; readonly x: number; readonly w: number; readonly text: string; readonly tab: Tab };
type Laid = {
  readonly chips: readonly Chip[];
  readonly overflow: boolean;
  readonly scroll: number;
  readonly tabRight: number;
  readonly contentRight: number;
  readonly contentX: number;
  readonly first: number | null;
  readonly last: number | null;
  /** The first tab the scroll moves: 1 behind a pinned chip, else 0 — a `…` before `first` says tabs are hidden there. */
  readonly from: number;
  /** The last chip drawn is narrower than its label (task row 78): a `…` says so, as for tabs hidden past it — a cut
   *  `✳ #1` with nothing after it read as another agent's tab. */
  readonly cut: boolean;
  readonly newTabAt: number;
  /** Where `▸ agents` starts: the strip's right end, before the gear's air, however many tabs there are (task row 72). */
  readonly agentsAt: number;
};

/** `render_tab_bar`'s arithmetic, with nothing drawn. */
/** `tab_bar_content_area` and the overflow test: how much room the chips actually get, and whether they need
 *  the two buttons to reach the rest. */
const roomFor = (v: TabBar, rect: Rect, widths: readonly number[]): { readonly contentW: number; readonly overflow: boolean; readonly scrolling: boolean; readonly available: number; readonly newTab: number } => {
  const mouse = v.mouse !== false;
  const right = (v.right ?? []).join(v.sep ?? DEFAULT_SEP);
  const contentW = Math.max(0, rect.w - (right === '' ? 0 : widthOf(right) + 1) - gearRoom(v));
  const newTab = tailOf(v);
  const total = widths.reduce((n, w) => n + w, 0) + Math.max(0, widths.length - 1) + newTab;
  // Under one chip, what follows the tabs and the two buttons, the buttons cannot be drawn: a narrow strip clips.
  const button = buttonOf(v);
  const overflow = total > contentW && (!mouse || contentW >= MIN_TAB_WIDTH + newTab + button + button);
  const scrolling = overflow && mouse;
  const available = Math.max(0, contentW - (scrolling ? newTab + button + button : newTab));
  return { contentW, overflow, scrolling, available, newTab };
};

/** The tabs that scroll, laid out in `rect`. */
const laidScroller = (v: TabBar, rect: Rect): Laid => {
  const widths = v.tabs.map(desiredOf);
  const room = roomFor(v, rect, widths);
  const focused = v.tabs.findIndex((t) => t.active === true);
  const wanted = v.scroll ?? (focused < 0 ? 0 : centredScroll(focused, widths, room.available));
  const scroll = room.overflow ? Math.min(wanted, maxScrollOf(widths, room.available)) : 0;
  const contentRight = rect.x + room.contentW;
  const button = buttonOf(v);
  const tabRight = contentRight - (room.scrolling ? room.newTab + button : room.newTab);
  const walk = chipsFrom(v.tabs, widths, { from: scroll, x: room.scrolling ? rect.x + button : rect.x, tabRight });
  // Never past `tabRight`: a clipped strip whose last chip ends on it walks one gap further, and what follows the tabs
  // would run a cell into the gear's air.
  const newTabAt = room.scrolling ? tabRight + button : Math.min(walk.x, tabRight);
  return { ...walk, from: 0, overflow: room.overflow, scroll, tabRight, contentRight, contentX: rect.x, newTabAt, agentsAt: contentRight - widthOf(AGENTS) };
};

/** The part of the strip that scrolls, and where: every tab — or, with the first pinned on a strip too full for them
 *  all, the rest, a chip and a gap further in, the pinned chip drawn where it always is. A strip that fits is laid out
 *  as it always was. */
const scrollerOf = (v: TabBar, rect: Rect): { readonly pin: Chip | null; readonly v: TabBar; readonly rect: Rect } => {
  const [home, ...rest] = v.tabs;
  const widths = v.tabs.map(desiredOf);
  if (v.pinned !== true || home === undefined || rest.length === 0 || !roomFor(v, rect, widths).overflow) return { pin: null, v, rect };
  const w = widths[0] ?? 0;
  return { pin: { id: home.id, x: rect.x, w, text: centred(labelOf(home), w), tab: home }, v: { ...v, tabs: rest }, rect: { ...rect, x: rect.x + w + GAP, w: Math.max(0, rect.w - w - GAP) } };
};

const laidOut = (v: TabBar, rect: Rect): Laid => {
  const part = scrollerOf(v, rect);
  const laid = laidScroller(part.v, part.rect);
  if (part.pin === null) return laid;
  const behind = (i: number | null): number | null => (i === null ? null : i + 1);
  return { ...laid, chips: [part.pin, ...laid.chips], first: behind(laid.first), last: behind(laid.last), from: 1 };
};

/** The chips that fit, left to right. The gap belongs *before* each chip after the first, not after every one:
 *  `+` sits where the last chip ends, with no cell between them, in every non-overflowing capture. */
const chipsFrom = (tabs: readonly Tab[], widths: readonly number[], o: { readonly from: number; readonly x: number; readonly tabRight: number }): { readonly chips: readonly Chip[]; readonly first: number | null; readonly last: number | null; readonly x: number; readonly cut: boolean } => {
  const chips: Chip[] = [];
  let first: number | null = null;
  let last: number | null = null;
  let x = o.x;
  for (let i = o.from; i < tabs.length; i += 1) {
    const tab = tabs[i];
    if (tab === undefined) break;
    if (first !== null) x += GAP;
    const desired = widths[i] ?? 0;
    const width = Math.min(desired, Math.max(0, o.tabRight - x));
    if (width === 0) break;
    chips.push({ id: tab.id, x, w: width, text: centred(labelOf(tab), width), tab });
    first = first ?? i;
    last = i;
    x += width;
    if (width < desired) break;
  }
  return { chips, first, last, x, cut: cutOf(chips, widths, last) };
};

/** Whether the last chip drawn is narrower than its label wants. */
const cutOf = (chips: readonly Chip[], widths: readonly number[], last: number | null): boolean => {
  const end = chips.at(-1);
  return last !== null && end !== undefined && end.w < (widths[last] ?? 0);
};

/** A label centred in its chip: `floor(padding / 2)` on the left, the remainder on the right. */
const centred = (name: string, width: number): string => {
  const padding = Math.max(0, width - widthOf(name));
  const left = Math.floor(padding / SIDES);
  return takeCells(`${' '.repeat(left)}${name}${' '.repeat(padding - left)}`, width);
};

/** The id the `+` chip answers to. It is not a tab, so it cannot collide with one: `newTab` only ever mints
 *  `t<n>`. §B10 gives it something to do, and until it had an id a click on it resolved to nothing at all. */
export const NEW_TAB_HIT = '+';
/** …and the gear's: the settings dialog (2026-10-01). Its own id and its own hit kind (`cockpit-hit.ts`). */
export const GEAR_HIT = 'settings';
/** …and the agents chip's (2026-10-05): its own kind too, so a press on it is never read as a tab. */
export const AGENTS_HIT = 'agents';

/** …and the exit chip's (2026-10-05): Briefy stopped, its own kind as well. */
export const EXIT_HIT = 'exit';

/** What a cell of the strip wears: an ink, and weight where it has the keys. Never a ground (the note at the top). */
type Wear = { readonly ink: Ink; readonly bold?: true };
/** The tab that has the keys, and a chip whose form is open: the accent, bold. */
const HERE: Wear = { ink: inkOf('accent'), bold: true };
/** One pen for every bold cell: the canvas joins columns whose paint is the same object (`canvas.ts joins`). */
const BOLD: Pen = { bold: true };

/** The gear — and the agents chip — shut is a quiet word, as a tab without the keys; open, it wears what the tab with
 *  the keys does — what it opened is on screen. */
const ownWear = (state: 'shut' | 'open'): Wear => (state === 'open' ? HERE : { ink: inkOf('overlay1') });

/** Briefy's own chips — the gear and exit — left to right: what each says and wears at the strip's right. The sidebar's
 *  foot says the same words where it has the room (`sidebar-foot.ts`, task row 70). `mark`, where there is one, is the
 *  glyph's own ink. */
type RightChip = Wear & { readonly id: string; readonly text: string; readonly mark?: Ink };

/** A chip that opens something of Briefy's — the gear, `▸ agents` — shut or open. */
/** Its glyph wears the theme's accent, as `+ new`'s `+` does (the owner, task row 100), shut or open. */
const ownChip = (id: string, text: string, state: 'shut' | 'open'): RightChip => ({ id, text, ...ownWear(state), mark: inkOf('accent') });

/** The gear, shut or open. */
export const gearChip = (state: 'shut' | 'open'): RightChip => ownChip(GEAR_HIT, GEAR, state);
/** Exit, in the fail ink. */
export const EXIT_CHIP: RightChip = { id: EXIT_HIT, text: EXIT, ink: inkOf('red') };

const rightChips = (v: TabBar): readonly RightChip[] => [...(v.gear === undefined ? [] : [gearChip(v.gear)]), ...(v.exit === true ? [EXIT_CHIP] : [])];

/** What the strip's right end keeps: each chip there and a cell of air after it, and a cell of air before the first — so
 *  a chip that runs up to them, `▸ agents` on a full strip, never reads as one block with the gear (task row 70). With
 *  none there, the cell of air the agents chip keeps from the strip's edge, as the gear kept it; with neither, nothing. */
const gearRoom = (v: TabBar): number => {
  const chips = rightChips(v);
  if (chips.length === 0) return v.agents === undefined ? 0 : GAP;
  return chips.reduce((n, chip) => n + widthOf(chip.text) + GAP, GAP);
};

/** Where each is drawn: flush right, one cell in, a cell of air between them. */
const rightAt = (v: TabBar, rect: Rect): readonly (RightChip & { readonly from: number })[] => {
  let x = rect.x + rect.w - 1;
  return rightChips(v)
    .toReversed()
    .map((chip) => {
      x -= widthOf(chip.text);
      const from = x;
      x -= 1;
      return { ...chip, from };
    })
    .toReversed();
};

/** The two scroll buttons' ids (2026-10-05): they were drawn, and nothing answered a press on them. */
export const SCROLL_LEFT_HIT = '<';
export const SCROLL_RIGHT_HIT = '>';

/** Where the strip stands `by` whole tabs on from where it is drawn: clamped to its first tab and to the last start that
 *  still shows the last tab — the `<`, the `>` and the wheel over the strip. */
export const stripScrollBy = (v: TabBar, rect: Rect, by: number): number => {
  const part = scrollerOf(v, rect);
  const laid = laidScroller(part.v, part.rect);
  const widths = part.v.tabs.map(desiredOf);
  return Math.max(0, Math.min(laid.scroll + by, maxScrollOf(widths, roomFor(part.v, part.rect, widths).available)));
};

/** Where each tab is drawn — and the `+` after them, and the scroll buttons — so a click resolves against the strip
 *  that was drawn and not a copy of it. */
export const tabColumnsOf = (v: TabBar, rect: Rect = { x: 0, y: 0, w: Number.MAX_SAFE_INTEGER, h: 1 }): readonly { readonly id: string; readonly from: number; readonly to: number }[] => {
  const laid = laidOut(v, rect);
  const plus = v.mouse === false ? [] : [{ id: NEW_TAB_HIT, from: laid.newTabAt, to: laid.newTabAt + NEW_TAB_WIDTH }];
  const agents = v.agents === undefined ? [] : [{ id: AGENTS_HIT, from: laid.agentsAt, to: laid.agentsAt + widthOf(AGENTS) }];
  const right = rightAt(v, rect).map((chip) => ({ id: chip.id, from: chip.from, to: chip.from + widthOf(chip.text) }));
  const button = buttonOf(v);
  const buttons = laid.overflow && v.mouse !== false ? [{ id: SCROLL_LEFT_HIT, from: laid.contentX, to: laid.contentX + button }, { id: SCROLL_RIGHT_HIT, from: laid.tabRight, to: laid.tabRight + button }] : [];
  return [...laid.chips.map((chip) => ({ id: chip.id, from: chip.x, to: chip.x + chip.w })), ...buttons, ...plus, ...agents, ...right];
};

/** What a tab wears: the accent in bold when it has the keys, the warn ink while a card waits on it, its own ink when
 *  it was renamed, and the quiet step otherwise. `paint.ts` carries dim on the ink, so `overlay0` is already it. */
const wearOf = (t: Tab): Wear => (t.active === true ? HERE : { ink: t.asks === true ? 'warn' : t.custom === true ? inkOf('overlay1') : inkOf('overlay0') });

/** The strip, exactly `rect.w` wide and one row tall. */
type Put = (at: number, text: string, wear: Wear) => void;

/** A chip in its ink, then its glyph — the first after its air — in the glyph's own, where it has one. */
const putChip = (put: Put, at: number, chip: RightChip): void => {
  put(at, chip.text, chip);
  const air = chip.text.length - chip.text.trimStart().length;
  if (chip.mark !== undefined) put(at + air, chip.text.trimStart().split(' ')[0] ?? '', { ...chip, ink: chip.mark });
};

/** The chrome only a pointer can use, and the two `…`. Each `…` is one cell drawn over whatever is beneath it,
 *  not part of any chip — which is why a clipped last label reads `sch…`. */
const chrome = (put: Put, v: TabBar, laid: Laid): void => {
  const more = laid.cut || (laid.last !== null && laid.last + 1 < v.tabs.length);
  const scrolling = laid.overflow && v.mouse !== false;
  if (scrolling) buttons(put, v, laid, hiddenOf(v, laid));
  if (v.mouse !== false) put(laid.newTabAt, NEW_TAB, { ink: inkOf('overlay1') });
  if (v.agents !== undefined) putChip(put, laid.agentsAt, ownChip(AGENTS_HIT, AGENTS, v.agents));
  // A clipped strip's `…` is the last cell the tabs have — before `>`, `+` or `▸ agents`, whichever follows them.
  ellipses(put, laid, { more, scrolling, hidden: laid.first !== null && laid.first > laid.from, end: laid.tabRight, button: buttonOf(v) });
};

/** The tabs out of sight either way (task row 80): the ones scrolled past, and those after the last chip drawn whole. */
const hiddenOf = (v: TabBar, laid: Laid): { readonly left: readonly Tab[]; readonly right: readonly Tab[] } => ({
  left: v.tabs.slice(laid.from, laid.from + laid.scroll),
  right: laid.last === null ? [] : v.tabs.slice(laid.cut ? laid.last : laid.last + 1),
});

/** A button's count, in the two cells beside its arrow; more than fits reads as the most that does. */
const COUNT_CELLS = 2;
const MOST_COUNTED = 99;

/** `<` and `>`, each with how many tabs are out of sight that way — `< 3 `, ` 16>` (task row 80: with twenty-five agents
 *  open, half of them were behind an arrow that said only that there were some). The arrow keeps its cell whatever the
 *  count, so nothing moves as you scroll. Bright when there is something that way, quiet when there is not, and in the
 *  warn ink while one of them waits on you — the mark its chip wears. */
const buttons = (put: Put, v: TabBar, laid: Laid, hidden: { readonly left: readonly Tab[]; readonly right: readonly Tab[] }): void => {
  const inkFor = (tabs: readonly Tab[]): Ink => (tabs.some((t) => t.asks === true) ? 'warn' : tabs.length > 0 ? inkOf('overlay1') : inkOf('overlay0'));
  const count = (tabs: readonly Tab[]): string => (tabs.length === 0 ? '' : String(Math.min(tabs.length, MOST_COUNTED)));
  const counts = v.counts === true;
  put(laid.contentX, counts ? `<${count(hidden.left).padStart(COUNT_CELLS)} ` : LEFT_BUTTON, { ink: inkFor(hidden.left) });
  put(laid.tabRight, counts ? ` ${count(hidden.right).padEnd(COUNT_CELLS)}>` : RIGHT_BUTTON, { ink: inkFor(hidden.right) });
};

const ellipses = (put: Put, laid: Laid, o: { readonly more: boolean; readonly scrolling: boolean; readonly hidden: boolean; readonly end: number; readonly button: number }): void => {
  if (o.hidden) put(o.scrolling ? laid.contentX + o.button : laid.contentX, MORE, { ink: inkOf('overlay0') });
  if (o.more) put(o.end - 1, MORE, { ink: inkOf('overlay0') });
};

const markIcon = (cells: (Cell | undefined)[], chip: Chip, rect: Rect): void => {
  if (chip.tab.iconId === undefined) return;
  const mark = chip.tab.label.split(' ')[0] ?? '';
  const icon = iconCell('plain', chip.tab.iconId, mark).icon;
  const start = chip.text.indexOf(`${mark} `);
  if (icon === undefined || start < 0) return;
  const at = chip.x - rect.x + start;
  for (let i = at; i < at + widthOf(icon.text); i += 1) {
    const cell = cells[i];
    if (cell !== undefined) cells[i] = { ...cell, icon };
  }
};

export const tabRows = (v: TabBar, rect: Rect): readonly Row[] => {
  if (rect.h <= 0 || rect.w <= 0) return [];
  const laid = laidOut(v, rect);
  const cells: (Cell | undefined)[] = Array.from({ length: rect.w }, () => undefined);
  const put: Put = (at, text, wear) => {
    let i = 0;
    for (const glyph of text) {
      const col = at - rect.x + i;
      if (col >= 0 && col < rect.w) cells[col] = wear.bold === true ? { ink: wear.ink, text: glyph, paint: BOLD } : c(wear.ink, glyph);
      i += widthOf(glyph);
    }
  };
  for (const chip of laid.chips) {
    put(chip.x, chip.text, wearOf(chip.tab));
    markIcon(cells, chip, rect);
  }
  chrome(put, v, laid);
  const right = (v.right ?? []).join(v.sep ?? DEFAULT_SEP);
  if (right !== '') put(rect.x + rect.w - widthOf(right) - 1 - gearRoom(v), right, { ink: inkOf('overlay0') });
  for (const chip of rightAt(v, rect)) putChip(put, chip.from, chip);
  return [{ surface: groundOf('sidebarBg'), cells: cells.map((cell) => cell ?? c('plain', ' ')) }];
};
