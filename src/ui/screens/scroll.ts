// Scroll geometry is shared by panes and sidebar lists. Reserve one cell so content never reflows
// when overflow begins; paint only a thin marker, leaving the track invisible. A pane's own mark is on its
// border (`marksOf`), and every mark is lit only while its region is scrolled (`litOf`).
export const TRACK = ' ';
export const THUMB = '│';

/** Which end a region opens at. A terminal opens at its **live end** and is read backwards; a document opens at
 *  its **top** and is read downwards. `back` means the same thing in both — how far you have moved from where
 *  the region opened — so one number, one clamp and one bar serve both (§3, the diff pane). */
export type Anchor = 'end' | 'top';

/** Where a region is: how many rows it holds, how many it can show, and how far from its opening position you
 *  have scrolled. `back` is clamped by every reader, so a wheel spun past the end costs nothing. */
export type View = { readonly total: number; readonly shown: number; readonly back: number; readonly anchor?: Anchor };

/** How far back you can actually be: nothing to scroll is nothing to scroll back through. */
const backMax = (v: Pick<View, 'total' | 'shown'>): number => Math.max(0, v.total - v.shown);

/** How much of a region there is and how much of it is on screen — what a scroll is held inside — and, for the
 *  diff, how far the widest line in view runs past its field: what a slide sideways is held inside
 *  (`diff-slide.ts`). Absent, nothing in view is cut and nothing slides. `from` is where a region that keeps no
 *  place of its own is drawn from — the board, while its list follows its lit row — so the first notch moves on
 *  from the picture on screen and not from the region's opening position. */
export type Room = Pick<View, 'total' | 'shown'> & {
  /** The dock: every option of its open offer is on screen. */
  readonly keys?: boolean;
  readonly wide?: number;
  readonly from?: number;
};

/** `back`, held inside what the region holds. **Every writer clamps with this, not only every reader** (§8).
 *  `scrolledIn` used to write `Math.max(0, back + up)` with no upper bound and `anchoredBack` added to it with
 *  none either, so `back` could sit far above what the pane can show: the read-time clamp drew the top row
 *  correctly, and every notch back then ate invisible surplus — nothing moved for several notches, which is
 *  exactly what "scrolling gets stuck" feels like. One owner, and the readers below use it too. */
export const clampBack = (back: number, room: Room): number => Math.max(0, Math.min(backMax(room), back));

/** Where a region stands before a scroll moves it: its own `back`, or — while it keeps none — where it is drawn
 *  from (`Room.from`): the board following its lit row, so the first notch moves on from what is on screen. */
export const placeOf = (at: { readonly back: number } | undefined, room: Room): number => at?.back ?? room.from ?? 0;

/** How far you actually are from where the region opened, held inside what it holds. */
const held = (v: View): number => clampBack(v.back, v);

/** The first visible index. Exported because a caret has to land on the same row the window put it on:
 *  `cockpit-panes.ts` computed the top a second way (`total - back - shown`) and that one does not clamp
 *  `back`, so a wheel spun on a pane that cannot scroll walked the worker's own cursor down the pane a row per
 *  notch. One owner of the arithmetic (R7) — and one that answers both anchors, so the diff pane's window is
 *  this window and not a second one beside it. */
export const topOf = (v: View): number => (v.anchor === 'top' ? held(v) : Math.max(0, backMax(v) - held(v)));

/** What a window can be cut from: an array, or a document that lays a row out only when it is asked for — the
 *  diff pane's rows (`diff.ts`), which are thousands of lines lit one token at a time and were laid out whole on
 *  every frame and every wheel report. A window only ever needs the count and the slice, so that is the shape. */
export type Windowed<T> = { readonly length: number; readonly slice: (from: number, to: number) => readonly T[] };

/** The rows in view: a region opens at its own end — the live one for a terminal, the top for a document. */
export const windowOf = <T>(items: Windowed<T>, o: { readonly shown: number; readonly back: number; readonly anchor?: Anchor }): readonly T[] => {
  const top = topOf({ total: items.length, shown: o.shown, back: o.back, ...(o.anchor === undefined ? {} : { anchor: o.anchor }) });
  return items.slice(top, top + Math.max(0, o.shown));
};

/** Which rows of the bar are thumb, or nothing at all when the region fits. Booleans rather than glyphs: the
 *  glyph *and* the ink both depend on whether the pane has the keys (§0), which is the caller's to know. */
export const thumbsOf = (v: View): readonly boolean[] => {
  if (v.shown <= 0 || v.total <= v.shown) return [];
  const thumb = Math.max(1, Math.round((v.shown * v.shown) / v.total));
  const room = v.shown - thumb;
  const at = Math.round((room * topOf(v)) / backMax(v));
  return Array.from({ length: v.shown }, (_, i) => i >= at && i < at + thumb);
};

/** The mark a pane wears on its own right border, rather than a bar in every pane: the border's line drawn heavy where
 *  the window is, in **half rows** — a thin line has no finer glyph — so the mark glides rather than jumping a row. It
 *  spends no column: a worker's terminal keeps its last. */
export const MARK = { whole: '┃', upper: '╿', lower: '╽' } as const;
export type Mark = keyof typeof MARK;

/** A row is two half rows, and a fade is two steps. */
const HALVES = 2;

/** How long a region's mark stays lit after it was scrolled, in frames of the motion clock, and how many of the
 *  last of them it dims over. Afterwards it is gone at the place the region opened at, and quiet anywhere else. */
export const GLOW = { frames: 21, fade: 6 } as const;
/** A region's key in the flash map (`motion.ts`), beside a row's and a pane's pulse — and the regions lit in
 *  one, each with the frames it has left. */
const GLOW_KEY = 'scroll:';
export const glowKey = (region: string): string => `${GLOW_KEY}${region}`;
export const glowsIn = (flashes: Readonly<Record<string, { readonly left: number }>> | undefined): { readonly glow?: Readonly<Record<string, number>> } => {
  const lit = Object.entries(flashes ?? {}).flatMap(([key, flash]) => (key.startsWith(GLOW_KEY) ? [[key.slice(GLOW_KEY.length), flash.left] as const] : []));
  return lit.length === 0 ? {} : { glow: Object.fromEntries(lit) };
};

/** Whether you have moved from where the region opened: its live end, or a document's top. */
export const awayOf = (v: View): boolean => held(v) > 0;

/** How lit a mark is: `lit` just scrolled, `dim` on its way out, `rest` when the region is left scrolled away —
 *  or nothing at all, which is every region at the place it opened at. */
export type Lit = 'lit' | 'dim' | 'rest';
export const litOf = (o: { readonly glow: number | undefined; readonly away: boolean }): Lit | null => {
  const left = o.glow ?? 0;
  if (left > GLOW.fade) return 'lit';
  if (left > GLOW.fade / HALVES) return 'dim';
  return left > 0 || o.away ? 'rest' : null;
};

/** Which half rows of the border are thumb — the same measure as `thumbsOf`, at twice the grain — or nothing
 *  when the region fits. A thumb is never shorter than one whole row. */
export const marksOf = (v: View): readonly (Mark | null)[] => {
  if (v.shown <= 0 || v.total <= v.shown) return [];
  const halves = v.shown + v.shown;
  const thumb = Math.max(HALVES, Math.round((halves * v.shown) / v.total));
  const at = Math.round(((halves - thumb) * topOf(v)) / backMax(v));
  const on = (half: number): boolean => half >= at && half < at + thumb;
  return Array.from({ length: v.shown }, (_, i) => {
    const up = on(i + i), down = on(i + i + 1);
    return up && down ? 'whole' : up ? 'upper' : down ? 'lower' : null;
  });
};

/** A **list's** thumb — a sidebar half's — which measures entries rather than rows (herdr's `shell/scroll.rs:5-54`,
 *  `ui/scrollbar.rs:37-71`): `fits` entries of `max + fits` are in view from entry `from`, over `shown` rows. */
export const listBar = (o: { readonly fits: number; readonly max: number; readonly from: number; readonly shown: number }): readonly boolean[] => {
  if (o.max === 0 || o.shown === 0) return [];
  const total = o.max + o.fits;
  const length = Math.min(o.shown, Math.max(1, Math.round((o.fits * o.shown) / total)));
  const top = Math.min(o.shown - length, Math.round((o.from * (o.shown - length)) / o.max));
  return Array.from({ length: o.shown }, (_, i) => i >= top && i < top + length);
};
