// Test-only: how a test weighs a reader of text someone else wrote (row 41). One ladder for the readers of a raw line
// (`front-speed.test.ts`), the readers of long output (`output-speed.test.ts`) and a key pressed on a long draft
// (`ui/draft-speed.test.ts`), so all three are held to one rule (R7).
// **Weighed in reads, never in milliseconds** (the owner's rule 3, 2026-10-18): a clock read under a full suite's load
// timed the machine, not the reader — 116 to 119 ms at 128k on a draft that takes 9 alone. A reader is weighed
// by what the builtins it calls are handed: the characters a regex or a string method scans or makes, the elements an
// array method visits, each step of a loop over a string, an array, a map or a set. One line weighs the same on every
// machine at any load. What one regex does inside a single scan is no count's: `regexp/no-super-linear-*`
// (eslint.config.js) reads every product regex for that shape.
import { writeFileSync } from 'node:fs';

export type Read = (text: string) => unknown;

export const fill = (unit: string, chars: number): string => unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars);

/** A log's tail with no record in it, by the line that is not one, on a ladder that ends on the 256 KiB tail a log
 *  reader reads: what every reader of a CLI's own log must pass over in time (row 41 — `core/schema.ts recordOf`). */
const TAIL_LADDER = { first: 4096 } as const;
const NO_RECORDS = {
  'blank lines': (n: number): string => fill('\n', n),
  'blanks with spaces': (n: number): string => fill(' \n', n),
  'words, never an object': (n: number): string => fill('x\n', n),
  'braces that never close': (n: number): string => fill('{\n', n),
} as const;

/** The ladder each line climbs: fourfold steps to the size that matters, so a reader that is quadratic fails at
 *  the first step it shows — and never runs the next step, which could take minutes. */
const FIRST = 1250;
const STEP = 4;
const STEPS = 4;
const ladder = (first: number): readonly number[] => Array.from({ length: STEPS }, (_, i) => first * STEP ** i);
export const SIZES: readonly number[] = ladder(FIRST);
/** A fourfold line may weigh at most this many times more: linear is four, quadratic sixteen. */
const GROWTH = 8;
/** What a reader may weigh per character of the ladder's top line: this many passes over it. The heaviest readers
 *  here weigh about 306 (the `:` menu opened and taken back on a 128k draft, which took 9 ms alone — #858) and 296
 *  (`ruleFor` on a long git flag, every rule's regex over the command), measured 2026-10-20. */
const PER_CHAR = 384;

/** What one call read, from what it was called on and handed, what it gave back, and — a regex — where it started. */
type Weigh = (self: unknown, args: readonly unknown[], result: unknown, lastIndex: number) => number;
type Patch = { readonly on: object; readonly name: PropertyKey; readonly weigh: Weigh | 'turns' };

const sized = (v: unknown): number => (typeof v === 'string' || Array.isArray(v) ? v.length : 0);
const whole: Weigh = (self) => sized(self) + 1;
const made: Weigh = (_self, _args, result) => sized(result) + 1;
const step: Weigh = () => 1;
const needle: Weigh = (_self, args) => sized(args[0]) + 1;
/** `indexOf` reads from where it was told to start to where it found the needle, or to the end. */
const sought: Weigh = (self, args, result) => {
  const from = typeof args[1] === 'number' ? Math.max(args[1], 0) : 0;
  const at = typeof result === 'number' && result >= 0 ? result + sized(args[0]) : sized(self);
  return Math.max(at - from, 0) + 1;
};
/** A JSON text read or written: its characters. */
const json: Weigh = (_self, args, result) => sized(args[0]) + sized(result) + 1;
/** A regex reads from where it starts — `lastIndex` for a global or sticky one — to the end of what it found, or to
 *  the end of the text when it found nothing; a sticky one that found nothing tried one place. */
const scanned: Weigh = (self, args, result, lastIndex) => {
  const sticky = self instanceof RegExp && self.sticky;
  const from = self instanceof RegExp && (self.global || sticky) ? lastIndex : 0;
  const index: unknown = Array.isArray(result) ? Reflect.get(result, 'index') : undefined;
  const matched: unknown = Array.isArray(result) ? result[0] : undefined;
  const to = typeof index === 'number' ? index + sized(matched) : sticky ? from : sized(args[0]);
  return Math.max(to - from, 0) + 1;
};

const strings = (names: readonly string[], weigh: Weigh): readonly Patch[] => names.map((name) => ({ on: String.prototype, name, weigh }));
const arrays = (names: readonly string[], weigh: Weigh | 'turns'): readonly Patch[] => names.map((name) => ({ on: Array.prototype, name, weigh }));
const nextOf = (it: object): Patch => ({ on: Reflect.getPrototypeOf(it) ?? {}, name: 'next', weigh: step });

/** Every builtin a reader's work goes through. Regex reads are weighed at `exec`, which `match`, `replace`, `split`,
 *  `search`, `test` and `matchAll` all call once the prototype has been touched. */
const PATCHES: readonly Patch[] = [
  ...strings(['includes', 'lastIndexOf', 'split', 'replace', 'replaceAll', 'trim', 'trimStart', 'trimEnd', 'toLowerCase', 'toUpperCase', 'normalize', 'localeCompare', 'padStart', 'padEnd'], whole),
  ...strings(['slice', 'substring', 'substr', 'repeat', 'concat'], made),
  ...strings(['charAt', 'charCodeAt', 'codePointAt', 'at'], step),
  ...strings(['startsWith', 'endsWith'], needle),
  ...strings(['indexOf'], sought),
  ...arrays(['indexOf'], sought),
  ...arrays(['includes', 'lastIndexOf', 'reverse', 'fill', 'splice', 'toReversed'], whole),
  ...arrays(['slice', 'concat', 'flat', 'join'], made),
  ...arrays(['map', 'filter', 'forEach', 'reduce', 'reduceRight', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'sort', 'toSorted'], 'turns'),
  { on: Map.prototype, name: 'forEach', weigh: 'turns' },
  { on: Set.prototype, name: 'forEach', weigh: 'turns' },
  { on: JSON, name: 'parse', weigh: json },
  { on: JSON, name: 'stringify', weigh: json },
  ...['keys', 'values', 'entries'].map((name) => ({ on: Object, name, weigh: made })),
  { on: RegExp.prototype, name: 'exec', weigh: scanned },
  nextOf([][Symbol.iterator]()),
  nextOf(''[Symbol.iterator]()),
  nextOf(new Map()[Symbol.iterator]()),
  nextOf(new Set()[Symbol.iterator]()),
];

let weight = 0;

/** A callback a builtin calls once a turn of its loop, counted as one. */
const counting = (args: readonly unknown[]): unknown[] => {
  const [callback, ...rest] = args;
  if (typeof callback !== 'function') return [...args];
  return [
    function (this: unknown, ...inner: unknown[]): unknown {
      weight += 1;
      return Reflect.apply(callback, this, inner);
    },
    ...rest,
  ];
};

type Builtin = Parameters<typeof Reflect.apply>[0];

/** A builtin that weighs each call: by what it was handed, or — one with a callback — by the turns its loop took.
 *  `sort` with no comparer reads every element. */
const wrapped = (original: Builtin, weigh: Weigh | 'turns') =>
  function (this: unknown, ...args: unknown[]): unknown {
    if (weigh === 'turns') {
      weight += typeof args[0] === 'function' ? 1 : sized(this) + 1;
      return Reflect.apply(original, this, counting(args));
    }
    const lastIndex = this instanceof RegExp ? this.lastIndex : 0;
    const result: unknown = Reflect.apply(original, this, args);
    weight += weigh(this, args, result, lastIndex);
    return result;
  };

let weighing = false;

/** Each patched builtin, put back as it was. */
const install = (): (() => void) => {
  if (weighing) throw new Error('a weighing inside a weighing counts its reads twice');
  weighing = true;
  const kept = PATCHES.flatMap((p) => {
    const original: unknown = Reflect.get(p.on, p.name);
    if (typeof original !== 'function') return [];
    Reflect.defineProperty(p.on, p.name, { value: wrapped(original, p.weigh), writable: true, configurable: true });
    return [{ on: p.on, name: p.name, original }];
  });
  return () => {
    for (const k of kept) Reflect.defineProperty(k.on, k.name, { value: k.original, writable: true, configurable: true });
    weighing = false;
  };
};

// Each returns its weight before it puts the builtins back: the putting back steps a patched iterator.
/** What one call weighs, in reads: the same on every machine, at any load. */
export const weighed = (run: () => unknown): number => {
  const restore = install();
  weight = 0;
  try {
    run();
    return weight;
  } finally {
    restore();
  }
};

/** …and one that answers later: everything the loop runs while it waits is weighed with it. */
export const weighedAsync = async (run: () => Promise<unknown>): Promise<number> => {
  const restore = install();
  weight = 0;
  try {
    await run();
    return weight;
  } finally {
    restore();
  }
};

/** How a reader is had: a fresh one per call, for a reader that keeps what it read — handed the line first, and not
 *  weighed for it, for one that has to be stood up on the line before it can read: a draft in the composer (row 41). */
type Make = (line: string) => Read;

const weighs = (make: Make, line: string): number => {
  const read = make(line);
  return weighed(() => read(line));
};

/** What went wrong for one reader on one shape, or null: past the ceiling — `PER_CHAR` reads a character of the
 *  ladder's top line — at some size, or growing faster than the line does over the last step. Only the last: a reader
 *  bounded by a cap of its own may grow faster below it (`casesIn`'s `CASE_TEXT_CHARS`, row 41). Below its line's own
 *  length a reading says nothing of its growth. */
const slowness = (make: Make, shape: (chars: number) => string, sizes: readonly number[]): string | null => {
  const top = sizes.at(-1) ?? FIRST;
  const ceiling = PER_CHAR * top;
  let before = 0;
  let last = 0;
  for (const size of sizes) {
    before = last;
    last = weighs(make, shape(size));
    if (last > ceiling) return `${String(last)} reads at ${String(size)} chars, past ${String(ceiling)}`;
  }
  const from = top / STEP;
  return last > GROWTH * Math.max(before, from) ? `${String(last)} reads at ${String(top)} chars after ${String(before)} at ${String(from)}` : null;
};

/** Every shape this reader is slow on, said as the shape and what it weighed; empty where it keeps up with all.
 *  `first` starts the ladder somewhere else: a draft's climbs to the 32k and 128k a paste was measured at (row 41). */
export const slowShapes = (make: Make, shapes: Readonly<Record<string, (chars: number) => string>>, o: { readonly first?: number } = {}): readonly string[] =>
  Object.entries(shapes).flatMap(([shape, of]) => {
    const said = slowness(make, of, ladder(o.first ?? FIRST));
    return said === null ? [] : [`${shape}: ${said}`];
  });

/** The shapes past the ceiling for a reader of a log's tail: the file written with each tail, then read. */
export const slowTail = (file: string, read: (path: string) => unknown): readonly string[] =>
  slowShapes((text) => {
    writeFileSync(file, text);
    return () => read(file);
  }, NO_RECORDS, TAIL_LADDER);
