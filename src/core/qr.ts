// A QR code for the pairing link `briefy relay` prints (M14, owner 2026-10-01: "QR code first, paste as backup"): the
// phone's camera reads it, so nobody types or copies a key (R3: no dependency for it). Byte mode, error correction M,
// versions 1–10 (up to 213 bytes; a relay link is about 100). The steps follow ISO/IEC 18004: the data bits,
// Reed–Solomon blocks interleaved, the function patterns, the zigzag placement, the mask with the lowest penalty, then
// the format and version bits.

/** Error correction M per version: ECC codewords in each block, and how many blocks. */
const LEVEL_M: Readonly<Record<number, { readonly ecc: number; readonly blocks: number }>> = {
  1: { ecc: 10, blocks: 1 },
  2: { ecc: 16, blocks: 1 },
  3: { ecc: 26, blocks: 1 },
  4: { ecc: 18, blocks: 2 },
  5: { ecc: 24, blocks: 2 },
  6: { ecc: 16, blocks: 4 },
  7: { ecc: 18, blocks: 4 },
  8: { ecc: 22, blocks: 4 },
  9: { ecc: 22, blocks: 5 },
  10: { ecc: 26, blocks: 5 },
};
const MAX_VERSION = 10;
const BYTE = 8;
const TOP_BIT = 7;
const MODE_BYTE = 0b0100;
const MODE_BITS = 4;
const COUNT_BITS = 8;
const LONG_COUNT_BITS = 16;
const FIRST_PAD = 0xec;
const SECOND_PAD = 0x11;
const GF_REDUCE = 0x11d;
const GF_ROOT = 0x02;
const SIZE_STEP = 4;
const SIZE_BASE = 17;
const TIMING = 6;
const FINDER_CENTRE = 3;
const FINDER_REACH = 4;
const FINDER_LIGHT_RING = 2;
const ALIGN_REACH = 2;
const ALIGN_SEVENTHS = 7;
const ALIGN_BASE = 10;
const FORMAT_DATA_BITS = 10;
const FORMAT_POLY = 0x537;
const FORMAT_XOR = 0x5412;
const FORMAT_BITS = 15;
const FORMAT_SPLIT = 8;
const VERSION_FROM = 7;
const VERSION_ECC_BITS = 12;
const VERSION_POLY = 0x1f25;
const VERSION_BITS = 18;
const VERSION_ROWS = 3;
const VERSION_OFFSET = 11;
const MODULE_GROWTH = 16;
const MODULE_BASE = 128;
const MODULE_CORNER = 64;
const ALIGN_COST = 25;
const ALIGN_EDGE = 10;
const ALIGN_SHARED = 55;
const VERSION_COST = 36;
const PAIR = 2;
const THIRD = 3;
const RUN = 5;
const RUN_COST = 2;
const BLOCK_COST = 3;
const BALANCE_STEPS = 20;
const BALANCE_COST = 10;
const QUIET = 2;

type Grid = { readonly size: number; readonly dark: boolean[][]; readonly fixed: boolean[][] };
type Cell = { readonly x: number; readonly y: number; readonly dark: boolean };

const bitOf = (value: number, i: number): boolean => ((value >>> i) & 1) !== 0;

/** Codewords a version holds: every module less the function patterns, in whole bytes. */
const rawCodewords = (ver: number): number => {
  const align = Math.floor(ver / ALIGN_SEVENTHS) + PAIR;
  const aligned = ver >= PAIR ? (ALIGN_COST * align - ALIGN_EDGE) * align - ALIGN_SHARED : 0;
  const versioned = ver >= VERSION_FROM ? VERSION_COST : 0;
  return Math.floor(((MODULE_GROWTH * ver + MODULE_BASE) * ver + MODULE_CORNER - aligned - versioned) / BYTE);
};

const levelOf = (ver: number): { readonly ecc: number; readonly blocks: number } => LEVEL_M[ver] ?? { ecc: 0, blocks: 1 };
const dataCodewords = (ver: number): number => rawCodewords(ver) - levelOf(ver).ecc * levelOf(ver).blocks;
const countBits = (ver: number): number => (ver < MAX_VERSION ? COUNT_BITS : LONG_COUNT_BITS);

/** GF(256) multiply, modulo the QR polynomial x⁸ + x⁴ + x³ + x² + 1. */
const mul = (x: number, y: number): number => {
  let z = 0;
  for (let i = TOP_BIT; i >= 0; i--) z = (z << 1) ^ ((z >>> TOP_BIT) * GF_REDUCE) ^ (((y >>> i) & 1) * x);
  return z;
};

const divisor = (degree: number): number[] => {
  const result = Array.from({ length: degree }, (_, i): number => (i === degree - 1 ? 1 : 0));
  for (let i = 0, root = 1; i < degree; i++, root = mul(root, GF_ROOT)) {
    for (let j = 0; j < degree; j++) result[j] = mul(result[j] ?? 0, root) ^ (result[j + 1] ?? 0);
  }
  return result;
};

const remainder = (data: readonly number[], div: readonly number[]): number[] => {
  const result = div.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ (result.shift() ?? 0);
    result.push(0);
    div.forEach((d, i) => {
      result[i] = (result[i] ?? 0) ^ mul(d, factor);
    });
  }
  return result;
};

/** The data codewords: byte mode, the length, the bytes, a terminator, then the pad bytes. */
const dataWords = (bytes: Uint8Array, ver: number): number[] => {
  const bits: number[] = [];
  const put = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  const capacity = dataCodewords(ver) * BYTE;
  put(MODE_BYTE, MODE_BITS);
  put(bytes.length, countBits(ver));
  for (const b of bytes) put(b, BYTE);
  put(0, Math.min(MODE_BITS, capacity - bits.length));
  put(0, (BYTE - (bits.length % BYTE)) % BYTE);
  for (let pad = FIRST_PAD; bits.length < capacity; pad = pad === FIRST_PAD ? SECOND_PAD : FIRST_PAD) put(pad, BYTE);
  return Array.from({ length: bits.length / BYTE }, (_, i) => bits.slice(i * BYTE, (i + 1) * BYTE).reduce((a, b) => (a << 1) | b, 0));
};

/** The data cut into blocks, each with its ECC, then read across the blocks a codeword at a time. */
const codewords = (bytes: Uint8Array, ver: number): number[] => {
  const data = dataWords(bytes, ver);
  const { ecc, blocks } = levelOf(ver);
  const raw = rawCodewords(ver);
  const shortBlocks = blocks - (raw % blocks);
  const shortLength = Math.floor(raw / blocks);
  const div = divisor(ecc);
  const cut: (number | null)[][] = [];
  for (let i = 0, at = 0; i < blocks; i++) {
    const short = i < shortBlocks;
    const block = data.slice(at, (at += shortLength - ecc + (short ? 0 : 1)));
    cut.push([...block, ...(short ? [null] : []), ...remainder(block, div)]);
  }
  return Array.from({ length: shortLength + 1 }, (_, i) => cut.map((block) => block[i] ?? null)).flat().filter((w): w is number => w !== null);
};

const put = (grid: Grid, cell: Cell): void => {
  const row = grid.dark[cell.y];
  const lock = grid.fixed[cell.y];
  if (!row || !lock || cell.x < 0 || cell.x >= grid.size) return;
  row[cell.x] = cell.dark;
  lock[cell.x] = true;
};

const square = (grid: Grid, centre: { readonly x: number; readonly y: number }, reach: number, dark: (d: number) => boolean): void => {
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) put(grid, { x: centre.x + dx, y: centre.y + dy, dark: dark(Math.max(Math.abs(dx), Math.abs(dy))) });
  }
};

const alignments = (ver: number): number[] => {
  if (ver === 1) return [];
  const count = Math.floor(ver / ALIGN_SEVENTHS) + PAIR;
  const step = Math.ceil((ver * SIZE_STEP + SIZE_STEP) / (count * PAIR - PAIR)) * PAIR;
  const result = [TIMING];
  for (let pos = ver * SIZE_STEP + ALIGN_BASE; result.length < count; pos -= step) result.splice(1, 0, pos);
  return result;
};

/** The three alignment spots that would sit on a finder. */
const isFinderCorner = (i: number, j: number, last: number): boolean => (i === 0 && (j === 0 || j === last)) || (i === last && j === 0);

const drawPatterns = (grid: Grid, ver: number): void => {
  for (let i = 0; i < grid.size; i++) {
    put(grid, { x: TIMING, y: i, dark: i % PAIR === 0 });
    put(grid, { x: i, y: TIMING, dark: i % PAIR === 0 });
  }
  const far = grid.size - 1 - FINDER_CENTRE;
  for (const [x, y] of [[FINDER_CENTRE, FINDER_CENTRE], [far, FINDER_CENTRE], [FINDER_CENTRE, far]] as const) {
    square(grid, { x, y }, FINDER_REACH, (d) => d !== FINDER_LIGHT_RING && d !== FINDER_REACH);
  }
  const at = alignments(ver);
  const last = at.length - 1;
  at.forEach((y, i) => {
    at.forEach((x, j) => {
      if (!isFinderCorner(i, j, last)) square(grid, { x, y }, ALIGN_REACH, (d) => d !== 1);
    });
  });
};

/** Where format bit `i` goes round the top-left finder: up column 8 past the timing row, then left along row 8. */
const nearCorner = (i: number): { readonly x: number; readonly y: number } => {
  if (i < TIMING) return { x: FORMAT_SPLIT, y: i };
  if (i < FORMAT_SPLIT) return { x: FORMAT_SPLIT, y: i + 1 };
  return { x: i === FORMAT_SPLIT ? FORMAT_SPLIT - 1 : FORMAT_BITS - 1 - i, y: FORMAT_SPLIT };
};

const drawFormat = (grid: Grid, mask: number): void => {
  let rem = mask;
  for (let i = 0; i < FORMAT_DATA_BITS; i++) rem = (rem << 1) ^ ((rem >>> (FORMAT_DATA_BITS - 1)) * FORMAT_POLY);
  const bits = ((mask << FORMAT_DATA_BITS) | rem) ^ FORMAT_XOR;
  for (let i = 0; i < FORMAT_BITS; i++) {
    const dark = bitOf(bits, i);
    put(grid, { ...nearCorner(i), dark });
    put(grid, i < FORMAT_SPLIT ? { x: grid.size - 1 - i, y: FORMAT_SPLIT, dark } : { x: FORMAT_SPLIT, y: grid.size - FORMAT_BITS + i, dark });
  }
  put(grid, { x: FORMAT_SPLIT, y: grid.size - FORMAT_SPLIT, dark: true });
};

const drawVersion = (grid: Grid, ver: number): void => {
  if (ver < VERSION_FROM) return;
  let rem = ver;
  for (let i = 0; i < VERSION_ECC_BITS; i++) rem = (rem << 1) ^ ((rem >>> (VERSION_ECC_BITS - 1)) * VERSION_POLY);
  const bits = (ver << VERSION_ECC_BITS) | rem;
  for (let i = 0; i < VERSION_BITS; i++) {
    const a = grid.size - VERSION_OFFSET + (i % VERSION_ROWS);
    const b = Math.floor(i / VERSION_ROWS);
    put(grid, { x: a, y: b, dark: bitOf(bits, i) });
    put(grid, { x: b, y: a, dark: bitOf(bits, i) });
  }
};

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % PAIR === 0,
  (_, y) => y % PAIR === 0,
  (x) => x % THIRD === 0,
  (x, y) => (x + y) % THIRD === 0,
  (x, y) => (Math.floor(x / THIRD) + Math.floor(y / PAIR)) % PAIR === 0,
  (x, y) => ((x * y) % PAIR) + ((x * y) % THIRD) === 0,
  (x, y) => (((x * y) % PAIR) + ((x * y) % THIRD)) % PAIR === 0,
  (x, y) => (((x + y) % PAIR) + ((x * y) % THIRD)) % PAIR === 0,
];

/** The zigzag: two columns at a time from the right, up then down, skipping the timing column. */
const zigzag = (size: number): { readonly x: number; readonly y: number }[] => {
  const order: { x: number; y: number }[] = [];
  for (let right = size - 1; right >= 1; right -= PAIR) {
    const column = right <= TIMING ? right - 1 : right;
    const upward = ((column + 1) & PAIR) === 0;
    for (let v = 0; v < size; v++) order.push({ x: column, y: upward ? size - 1 - v : v }, { x: column - 1, y: upward ? size - 1 - v : v });
  }
  return order;
};

const symbol = (ver: number, words: readonly number[], mask: number): boolean[][] => {
  const size = ver * SIZE_STEP + SIZE_BASE;
  const grid: Grid = { size, dark: Array.from({ length: size }, () => Array<boolean>(size).fill(false)), fixed: Array.from({ length: size }, () => Array<boolean>(size).fill(false)) };
  drawPatterns(grid, ver);
  drawFormat(grid, mask);
  drawVersion(grid, ver);
  const masked = MASKS[mask] ?? MASKS[0];
  let i = 0;
  for (const { x, y } of zigzag(size).filter((c) => grid.fixed[c.y]?.[c.x] === false)) {
    const on = i < words.length * BYTE && bitOf(words[Math.floor(i / BYTE)] ?? 0, TOP_BIT - (i % BYTE));
    const row = grid.dark[y];
    if (row) row[x] = on !== (masked?.(x, y) ?? false);
    i++;
  }
  return grid.dark;
};

/** Runs of five or more in one line: N1 + 2 for each module past five. */
const runPenalty = (line: readonly boolean[]): number => {
  let score = 0;
  let run = 1;
  for (let b = 1; b <= line.length; b++) {
    if (b < line.length && line[b] === line[b - 1]) run++;
    else {
      score += run >= RUN ? run - RUN_COST : 0;
      run = 1;
    }
  }
  return score;
};

/** ISO/IEC 18004's penalty, less the finder-like rule: runs, 2×2 blocks, and dark against light. */
const penalty = (dark: readonly (readonly boolean[])[]): number => {
  const size = dark.length;
  const cell = (x: number, y: number): boolean => dark[y]?.[x] ?? false;
  const columns = Array.from({ length: size }, (_, x) => dark.map((row) => row[x] ?? false));
  let score = [...dark, ...columns].reduce((sum, line) => sum + runPenalty(line), 0);
  for (let y = 0; y + 1 < size; y++) {
    for (let x = 0; x + 1 < size; x++) score += cell(x, y) === cell(x + 1, y) && cell(x, y) === cell(x, y + 1) && cell(x, y) === cell(x + 1, y + 1) ? BLOCK_COST : 0;
  }
  const darkCount = dark.flat().filter(Boolean).length;
  return score + Math.floor(Math.abs(darkCount * BALANCE_STEPS - size * size * BALANCE_COST) / (size * size)) * BALANCE_COST;
};

/** The symbol for `text`, or null when it does not fit in version 10. */
const qrMatrix = (text: string): boolean[][] | null => {
  const bytes = new TextEncoder().encode(text);
  let ver = 1;
  while (ver <= MAX_VERSION && MODE_BITS + countBits(ver) + bytes.length * BYTE > dataCodewords(ver) * BYTE) ver++;
  if (ver > MAX_VERSION) return null;
  const words = codewords(bytes, ver);
  const scored = MASKS.map((_, mask) => symbol(ver, words, mask)).map((s) => ({ s, p: penalty(s) }));
  return scored.reduce((best, now) => (now.p < best.p ? now : best)).s;
};

/** One character for two modules, the upper and the lower, each light or not. */
const halfBlock = (pair: { readonly top: boolean; readonly bottom: boolean }): string => (pair.top ? (pair.bottom ? '█' : '▀') : pair.bottom ? '▄' : ' ');

/** `text` as terminal lines: two modules a line in half blocks, white on black set explicitly, so the code reads the
 *  right way round on a dark or a light terminal. Null when the text does not fit. */
export const qrLines = (text: string): readonly string[] | null => {
  const matrix = qrMatrix(text);
  if (!matrix) return null;
  const size = matrix.length + QUIET * PAIR;
  const light = (x: number, y: number): boolean => y < size && !(matrix[y - QUIET]?.[x - QUIET] ?? false);
  return Array.from({ length: Math.ceil(size / PAIR) }, (_, line) => {
    const cells = Array.from({ length: size }, (__, x) => halfBlock({ top: light(x, line * PAIR), bottom: light(x, line * PAIR + 1) }));
    return `\u001b[97;40m${cells.join('')}\u001b[0m`;
  });
};
