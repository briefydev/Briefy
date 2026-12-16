// The resolved paint, per screen per look (E63): what `paint.ts` hands off — colour, weight, background — for
// every cell, before Ink turns that into terminal bytes. Ink's own SGR encoding is a vendor library's job (R3,
// not owned code); this is the boundary Briefy's own code controls, and the one E44 never looks past — it
// compares ink *names* ('t2' vs 'plain'), never what they resolve to, so two roles sharing one colour was
// invisible to it. This is that check, in both themes since M17 17.0.
import { paintRow } from '../../../ui/paint/paint.js';
import { screenIds, screenOf } from '../../../ui/screens/index.js';
import { ADAPTER_IDS } from '../../../workers/adapter.js';
import { THEMES, type Theme } from '../../../core/theme.js';
import type { Depth, Look } from '../../../ui/caps.js';
import type { Span } from '../../../ui/markdown.js';
import type { Ink } from '../../../ui/paint/model.js';

const DEPTHS: readonly Depth[] = ['truecolor', '256', '16', 'mono'];

/** Every look a screen can be painted in: each theme at each depth. */
export const LOOKS: readonly Look[] = THEMES.flatMap((theme) => DEPTHS.map((depth): Look => ({ depth, theme })));

/** The ramp proper, plus the neutral `plain` role: the steps a reader tells apart by shading alone. The other
 *  inks carry a hue and are out of scope here; the five that are states have their own check below. */
export const NEUTRAL_INKS: readonly Ink[] = ['plain', 't1', 't2', 't3', 't4'];

/** The five state hues, each its own ink since T17 (2026-09-17): idle, stuck, working, done, and stopped since
 *  row 67 — left out, it drifted onto mint with `you` and no gate saw it. A crew row
 *  wears one of them beside another, so no two may resolve to one colour at any depth that names colours, and
 *  at the two that name a hue they must read apart — measured as CIE76 ΔE over L*, a* and b* together, not L*
 *  alone: four readable inks on one dark ground cannot all sit 20 L* from each other (the ground is L* 5 and a
 *  one-cell mark needs L* ≳ 52 for 4.5:1), so hue carries part of the distance and the glyph and the word the
 *  rest, as the screens spec always said they must. */
export const STATE_INKS: readonly Ink[] = ['ok', 'fail', 'busy', 'teal', 'stop'];

export type Resolved = { readonly id: string; readonly theme: Theme; readonly depth: Depth; readonly rows: readonly (readonly Span[])[] };

/** One screen, fully resolved in one look — null when the id names no renderer (E44 catches that separately). */
export const resolvedOf = (id: string, look: Look): Resolved | null => {
  const screen = screenOf(id);
  return screen === null ? null : { id, theme: look.theme, depth: look.depth, rows: screen.rows.map((r) => paintRow(r, look)) };
};

/** Every vendor name a demo screen can show, each its own placeholder (R18) — one screen names the worker on
 *  the current task and a second, contrasting one for a sibling task, so more than the first adapter can appear.
 *  Same convention as E44's `{a0}` in `spec.jsonl`, extended to every declared adapter. Substituted as plain text
 *  on the raw JSON line, before it is parsed — the placeholder sits inside an already-quoted string value, so
 *  swapping it changes no JSON structure, and this file never has to carry `Span`'s stricter optional typing
 *  just to shuttle a string through. */
const PLACEHOLDERS: readonly (readonly [string, string])[] = ADAPTER_IDS.map((id, i) => [id, `{a${String(i)}}`]);

/** Longest `from` first: past nine adapters `{a1}` is a substring of `{a10}`, and replacing the shorter token
 *  first would corrupt the longer one mid-swap (R20 review — not live today at five adapters, confirmed no id
 *  is a substring of another, but the ordering bug would be silent once it happened). */
export const swapAll = (pairs: readonly (readonly [string, string])[], text: string): string =>
  [...pairs].sort((a, b) => b[0].length - a[0].length).reduce((t, [from, to]) => t.replaceAll(from, to), text);

/** Written to disk: every live adapter name becomes its placeholder. */
export const forDisk = (line: string): string => swapAll(PLACEHOLDERS, line);

/** Read back from disk: every placeholder becomes its real adapter name again, so the comparison is against
 *  today's declared adapters even if the snapshot was recorded with a different one first in the list. */
export const fromDisk = (line: string): string => swapAll(PLACEHOLDERS.map(([id, ph]) => [ph, id]), line);

export const allResolved = (): readonly Resolved[] => screenIds().flatMap((id) => LOOKS.map((look) => resolvedOf(id, look)).filter((r): r is Resolved => r !== null));

/** What a neutral ink actually looks like in one look: colour, weight and dimness — everything that makes two
 *  steps tell apart on screen. Two inks with the same colour but different weight (t3 vs t4's `dim`) are not a
 *  collision; the same colour *and* the same weight is. */
const neutralPaint = (ink: Ink, look: Look): string | undefined => {
  const span = paintRow({ surface: 'base', cells: [{ ink, text: 'x' }] }, look)[0];
  return span?.color === undefined ? undefined : `${span.color}|${String(span.bold ?? false)}|${String(span.dim ?? false)}`;
};

export type Collision = { readonly look: Look; readonly a: Ink; readonly b: Ink; readonly paint: string };

/** Every unordered pair from a list, as `[item, item]` tuples — the shape a collision check walks. */
const pairs = <T>(items: readonly T[]): readonly (readonly [T, T])[] => items.flatMap((a, i) => items.slice(i + 1).map((b): readonly [T, T] => [a, b]));

const collisionAt = (look: Look, [a, b]: readonly [Ink, Ink]): Collision | null => {
  const pa = neutralPaint(a, look);
  const pb = neutralPaint(b, look);
  return pa !== undefined && pa === pb ? { look, a, b, paint: pa } : null;
};

/** Mono is excluded on purpose, not because nothing can collide there. `plain`, `t2` and `t3` are genuinely
 *  identical at mono (no colour, no weight) — confirmed directly: `neutralPaint` returns the same string for
 *  all three. That is the tier's own stated design (`paint.ts`: "monochrome names nothing at all" — it
 *  reasons that the glyph and the word already carry the state at that depth), not a defect: the ramp collapses
 *  to two distinctions there — t1's bold, t4's dim — by design. Flagging it would fail the gate on the tier's
 *  intended shape. (R20 review: the comment here used to claim a collision was impossible at mono "by
 *  construction," which was false — it happens, and is simply not what this check exists to catch.) */
const collisionsOf = (inks: readonly Ink[]): readonly Collision[] =>
  LOOKS.filter((look) => look.depth !== 'mono').flatMap((look) => pairs(inks).map((pair) => collisionAt(look, pair)).filter((c): c is Collision => c !== null));

export const rampCollisions = (): readonly Collision[] => collisionsOf(NEUTRAL_INKS);

/** The same check over the five state inks: a working mark and a done mark that resolve to one colour — at
 *  sixteen names as much as at truecolor — is a crew you cannot read. */
export const stateCollisions = (): readonly Collision[] => collisionsOf(STATE_INKS);

/** The ramp's other half of the job (the open surface list, 2.1b ii). A collision check proves two steps are not *identical*;
 *  it says nothing about whether four steps read as four. t1→t2 was a 12 L* step and t2→t3 a 28 L* cliff, so the
 *  top of the ramp carried almost no separation while the middle carried too much — measured, not guessed, on
 *  the same CIE lightness the eye uses.
 *
 *  Only the two tiers that name a colour can be measured: at 16 the ramp is four palette names plus bold and
 *  dim, and mono has no hue at all. */
const sRgbToLinear = (channel: number): number => {
  const c = channel / MAX_CHANNEL;
  return c <= LINEAR_KNEE ? c / LINEAR_SLOPE : ((c + GAMMA_OFFSET) / (1 + GAMMA_OFFSET)) ** GAMMA;
};

const MAX_CHANNEL = 255;
const LINEAR_KNEE = 0.04045;
const LINEAR_SLOPE = 12.92;
const GAMMA_OFFSET = 0.055;
const GAMMA = 2.4;
const HEX = 16;
/** The three channel pairs of a six-digit hex, as a match rather than three offsets. */
const HEX_PAIRS = /../gu;
/** Rec. 709, the weights sRGB's own luminance is defined with. */
const RED = 0.2126;
const GREEN = 0.7152;
const BLUE = 0.0722;
const LAB_KNEE = 0.008856;
const LAB_SCALE = 116;
const LAB_OFFSET = 16;
const LAB_LOW = 903.3;

/** The other two rows of sRGB → XYZ (D65), and the white point the Lab axes are taken against. */
const X_RED = 0.4124;
const X_GREEN = 0.3576;
const X_BLUE = 0.1805;
const Z_RED = 0.0193;
const Z_GREEN = 0.1192;
const Z_BLUE = 0.9505;
const WHITE_X = 0.95047;
const WHITE_Z = 1.08883;
const A_SCALE = 500;
const B_SCALE = 200;

/** Lab's own curve: a cube root above the knee, a straight line under it. */
const labCurve = (t: number): number => (t > LAB_KNEE ? Math.cbrt(t) : (LAB_LOW * t + LAB_OFFSET) / LAB_SCALE);

/** CIE L*a*b*: lightness, then the red–green and yellow–blue axes. Equal numeric steps are equal *visible*
 *  steps, which plain luminance is not — that is exactly why a ramp spaced by eye reads unevenly. */
const labOf = (hex: string): readonly [number, number, number] => {
  const [r = 0, g = 0, b = 0] = (hex.replace('#', '').match(HEX_PAIRS) ?? []).map((pair) => sRgbToLinear(parseInt(pair, HEX)));
  const fx = labCurve((X_RED * r + X_GREEN * g + X_BLUE * b) / WHITE_X);
  const fy = labCurve(RED * r + GREEN * g + BLUE * b);
  const fz = labCurve((Z_RED * r + Z_GREEN * g + Z_BLUE * b) / WHITE_Z);
  return [LAB_SCALE * fy - LAB_OFFSET, A_SCALE * (fx - fy), B_SCALE * (fy - fz)];
};

const lightnessOf = (hex: string): number => labOf(hex)[0];

/** CIE76: the straight-line distance between two colours in Lab. */
const deltaE = (a: readonly [number, number, number], b: readonly [number, number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const colourOf = (ink: Ink, look: Look): string => paintRow({ surface: 'base', cells: [{ ink, text: 'x' }] }, look)[0]?.color ?? '#000000';

/** The four type steps, t1 first — the ramp the screens spec calls a substitute for type sizes. Dark themes run
 *  bright to faint and light themes dark to faint; a step is the distance either way. */
const RAMP: readonly Ink[] = ['t1', 't2', 't3', 't4'];

const MEASURABLE: readonly Depth[] = ['truecolor', '256'];

/** Every step but the last: the last ink has no successor to be measured against. */
const LAST = -1;

export type Spacing = { readonly look: Look; readonly steps: readonly number[]; readonly spread: number };

/** How far apart the ramp's steps are in each measurable look, and how unequal the widest and narrowest are. */
export const rampSpacing = (): readonly Spacing[] =>
  LOOKS.filter((look) => MEASURABLE.includes(look.depth)).map((look) => {
    const ls = RAMP.map((ink) => lightnessOf(colourOf(ink, look)));
    const steps = ls.slice(0, LAST).map((l, i) => Math.abs(l - (ls[i + 1] ?? 0)));
    return { look, steps, spread: Math.max(...steps) - Math.min(...steps) };
  });

export type StateGap = { readonly look: Look; readonly a: Ink; readonly b: Ink; readonly deltaE: number };

/** The closest pair of state inks in each measurable look, and how far apart they are in ΔE. */
export const stateSpacing = (): readonly StateGap[] =>
  LOOKS.filter((look) => MEASURABLE.includes(look.depth)).map((look) => {
    const gaps = pairs(STATE_INKS).map(([a, b]): StateGap => ({ look, a, b, deltaE: deltaE(labOf(colourOf(a, look)), labOf(colourOf(b, look))) }));
    return gaps.reduce((closest, gap) => (gap.deltaE < closest.deltaE ? gap : closest));
  });

/** How many moved rows a line names: a check keeps the last 600 characters of what this printed (S105). */
const NAMED = 6;

/** The rows where what is drawn now and what was recorded differ, by index: a row added or gone counts too. */
export const rowsApart = (drawn: readonly unknown[], recorded: readonly unknown[]): readonly number[] =>
  Array.from({ length: Math.max(drawn.length, recorded.length) }, (_, i) => i).filter((i) => JSON.stringify(drawn[i]) !== JSON.stringify(recorded[i]));
export const rowWords = (rows: readonly number[]): string => `row${rows.length === 1 ? '' : 's'} ${rows.slice(0, NAMED).join(', ')}${rows.length > NAMED ? ' …' : ''}`;

/** The last line when paint drifted: which screen and row (`K3 row 11`) and in how many looks, and the script to run
 *  when the change is meant. A ramp or a state red gets no such words — re-recording a snapshot does not mend two inks
 *  that meet — and keeps the gate's. */
export const movedLine = (moved: ReadonlyMap<string, number>): string => {
  const places = [...moved].map(([place, looks]) => `${place} (${String(looks)} look${looks === 1 ? '' : 's'})`);
  const more = places.length > NAMED ? ` and ${String(places.length - NAMED)} more` : '';
  return `moved: ${places.slice(0, NAMED).join(', ')}${more} — if the change is meant, re-record: bun scripts/e63-record.mts`;
};
