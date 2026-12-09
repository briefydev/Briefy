// What a program in another language says in its strings, and in Perl's and Ruby's command quotes: what
// `shell-line.ts` reads it for, to find the shell lines it may hand a shell (R20 review of `4fcaf2f`). Apart from that
// file, which is at the 300-line rule. **Each is read once from the left** (row 41): as regexes, a string left open was
// read on to the program's end from every quote after it, and a `qx(` with no `)` from each — a worker's
// `python -c '…'` of 16k characters held the daemon's loop over 300 ms, 64k over a second.
import { closingQuote, firstFrom } from './ahead.js';

/** One string literal, `[index, end)`: on one line in `'…'` or `"…"`, across lines in a template. */
type Literal = { readonly index: number; readonly end: number };

const QUOTES = /['"`]/gu;

/** Each string literal, in order — as `'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`` reads them. */
const literalsIn = (program: string): readonly Literal[] => {
  const closers = new Map([
    ["'", closingQuote(program, "'", { cross: false })],
    ['"', closingQuote(program, '"', { cross: false })],
    ['`', closingQuote(program, '`', { cross: true })],
  ]);
  const found: Literal[] = [];
  const quote = new RegExp(QUOTES);
  for (let m = quote.exec(program); m !== null; m = quote.exec(program)) {
    const shut = closers.get(m[0])?.(m.index) ?? -1;
    if (shut < 0) continue;
    found.push({ index: m.index, end: shut + 1 });
    quote.lastIndex = shut + 1;
  }
  return found;
};

const ARGV_GAP = /^\s*,\s*$/u;

/** A program's string literals as words, those only a comma apart as one command's: `subprocess.run(["sh", "i.sh"])`
 *  runs `sh i.sh`. */
export const argvOf = (program: string): string => {
  let [line, last] = ['', -1];
  for (const m of literalsIn(program)) {
    line += `${last < 0 ? '' : ARGV_GAP.test(program.slice(last, m.index)) ? ' ' : '\n'}${program.slice(m.index + 1, m.end - 1)}`;
    last = m.end;
  }
  return line;
};

/** Perl's `qx` and Ruby's `%x` where code may have one, and the blanks after: a command quote opens after them. */
const QX_HEAD = /(?<![\w$@%])(?:qx|%x)\s*/gu;
const QX = 'qx';
/** The brackets a command quote may open with, and what closes each. */
const BRACKETS: Readonly<Record<string, string>> = { '(': ')', '{': '}', '[': ']', '<': '>' };
/** Or any mark that is no blank, no word character and no opening bracket, closed by the same mark. */
const MARK = /[^\s\w({[<]/uy;

/** For each position that starts a character, the next that starts the same one — a code point whole — or -1. */
const nextSame = (text: string): Int32Array => {
  const next = new Int32Array(text.length).fill(-1);
  const seen = new Map<number, number>();
  for (let i = text.length - 1; i >= 0; i -= 1) {
    const inside = /[\udc00-\udfff]/u.test(text[i] ?? '') && /[\ud800-\udbff]/u.test(text[i - 1] ?? '');
    const c = text.codePointAt(i) ?? -1;
    next[i] = seen.get(c) ?? -1;
    if (!inside) seen.set(c, i);
  }
  return next;
};

/** Each command quote — `qx(…)`, `%x{…}`, `qx!…!` — as `(?:qx|%x)\s*(?:\(([^)]*)\)|…|([^\s\w({[<])(.*?)\5)` read them:
 *  where it starts, and the line it runs. */
const commandQuotesIn = (program: string): readonly { readonly index: number; readonly line: string }[] => {
  const closers = new Map(Object.entries(BRACKETS).map(([open, close]) => [open, firstFrom(program, close)]));
  let same: Int32Array | null = null;
  /** Where the mark opening a quote at `at` comes again: -1 where it does not, or `at` holds no mark. */
  const marked = (at: number): number => {
    MARK.lastIndex = at;
    if (!MARK.test(program)) return -1;
    same ??= nextSame(program);
    return same[at] ?? -1;
  };
  const found: { index: number; line: string }[] = [];
  const head = new RegExp(QX_HEAD);
  for (let m = head.exec(program); m !== null; m = head.exec(program)) {
    const at = head.lastIndex;
    const bracket = closers.get(program[at] ?? '');
    const width = bracket === undefined ? String.fromCodePoint(program.codePointAt(at) ?? 0).length : 1;
    const shut = bracket === undefined ? marked(at) : bracket(at + 1);
    head.lastIndex = shut < 0 ? m.index + 1 : shut + width;
    if (shut >= 0) found.push({ index: m.index, line: program.slice(at + width, shut) });
  }
  return found;
};

/** The program with each string literal blanked, its length kept. */
const blanked = (program: string): string => {
  const pieces: string[] = [];
  let from = 0;
  for (const l of literalsIn(program)) {
    pieces.push(program.slice(from, l.index), ' '.repeat(l.end - l.index));
    from = l.end;
  }
  return pieces.join('') + program.slice(from);
};

/** The lines a program's command quotes run, read where its code has them — never inside its strings: `print "qx(…)"`
 *  writes the words down. Matched on the program as written, since blanking its strings first blanked `qx'…'` and
 *  `qx"…"` whole (R20 review of `4c307bc`). */
export const commandQuotes = (program: string): readonly string[] => {
  const code = blanked(program);
  return commandQuotesIn(program)
    .filter((q) => code.startsWith(program.slice(q.index, q.index + QX.length), q.index))
    .map((q) => q.line);
};
