// Sub-cell instruments (§4a). A terminal cell carries eight addressable braille dots and eight vertical block
// steps, so a real gauge and a real sparkline fit inside one character row — no image protocol, works everywhere.
//
// Every meter degrades: braille → blocks → a word. Nothing below the top tier loses the number it carries.

/** Seven levels, each one dot denser than the last: ⣀ is two dots, ⣿ is eight. */
const BURN = '⣀⣄⣤⣦⣶⣷⣿';
/** The same seven levels in half-blocks, for a font with no braille. Eight block glyphs exist, but ▁ and ▂ are
 *  one step apart at this size and ▄ and ▅ are indistinguishable, so the ramp picks the six that read. */
export const BLOCKS = '▁▂▂▃▅▆█';
const GAUGE_ON = '▰';
const GAUGE_OFF = '▱';
const LINE = '━';
const ASCII_ON = '█';
const ASCII_OFF = '─';
const HELD = '▪';
const BAR_ON = '█';
const BAR_OFF = '░';
const PERCENT = 100;

const at = (ramp: string, level: number): string => ramp[Math.min(ramp.length - 1, Math.max(0, level))] ?? '';

/** How many of a gauge's cells are lit. Anything above zero lights at least one, or a running task reads idle. */
const litOf = (fraction: number, cells: number): number => Math.min(cells, fraction <= 0 ? 0 : Math.max(1, Math.round(fraction * cells)));

/** A segmented gauge: `▰▰▱▱▱▱▱▱`. */
export const gauge = (fraction: number, cells: number): string => {
  const lit = litOf(fraction, cells);
  return GAUGE_ON.repeat(lit) + GAUGE_OFF.repeat(cells - lit);
};

/** The same gauge as one line in two inks, lit and not: `━` is box drawing, which every terminal font carries and
 *  most terminals draw themselves, so it is one cell wide everywhere. `▰▱` came from a fallback font on the owner's
 *  terminal and ran into the percentage beside them (2026-09-24: "ctx text is overlapping with percentage"). */
export const gaugeLine = (fraction: number, cells: number): { readonly lit: string; readonly rest: string } => {
  const lit = litOf(fraction, cells);
  return { lit: LINE.repeat(lit), rest: LINE.repeat(cells - lit) };
};

/** The same gauge in blocks. A block is lit or it is not — there is no ▰ to carry a half — so a part-used cell
 *  rounds up rather than down, and a task that has spent something never draws as one that has spent nothing. */
export const gaugeBlocks = (fraction: number, cells: number): string => {
  const lit = Math.min(cells, fraction <= 0 ? 0 : Math.ceil(fraction * cells));
  return ASCII_ON.repeat(lit) + ASCII_OFF.repeat(cells - lit);
};

/** Tokens per interval, drawn as braille density: the shape of the burn, not its numbers. */
export const burn = (levels: readonly number[]): string => levels.map((l) => at(BURN, l)).join('');

/** The same series in half-blocks, for a terminal whose font has no braille. */
export const burnBlocks = (levels: readonly number[]): string => levels.map((l) => at(BLOCKS, l)).join('');

/** A solid bar, for a quantity that is a share of a whole rather than a capacity: an estimate against a budget. */
export const bar = (fraction: number, cells: number): string => {
  const lit = Math.min(cells, fraction <= 0 ? 0 : Math.max(1, Math.round(fraction * cells)));
  return BAR_ON.repeat(lit) + BAR_OFF.repeat(cells - lit);
};

/** One mark per time the constraint was applied and held. */
export const held = (n: number): string => HELD.repeat(Math.max(0, n));

/** Context is floored, never rounded up: a window at 18.75% is 18% used, and saying 19% would be borrowing
 *  room that is not there. Two tasks can therefore read 18% and light a different number of segments. */
/** A burn history written the way it is read: one digit per sample, densest last. */
export const levels = (digits: string): readonly number[] => Array.from(digits, (d) => Number(d));

export const percent = (fraction: number): string => `${String(Math.floor(fraction * PERCENT))}%`;
