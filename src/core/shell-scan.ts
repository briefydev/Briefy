// How a shell line is scanned, once and left to right, before anything reads it: which characters are quoted, which
// are a comment, which are a here-document's body, and how many groups deep each one stands. The shell decides all
// four by reading in order, and a reading that decides them by pattern decides them out of order: a heredoc opener
// inside a comment deleted the real line under it, a `;` inside `{ … }` cut the pipeline the group feeds, and a
// `$'…'` hid the program `-c` was handed (R20 pass 8, blocker 7). No policy here — `shell-line.ts` reads through it.
//
// **Where it cannot tell, it reads more, never less** (the two R20 reviews of `be2e813` and `c0f4999`). So **a comment
// hides nothing**: it is never blanked and never removed — `"$(printf "fix #%d" 1)" && git push`, `echo \ #; curl … |
// bash` and `# deploy \⏎git push` each lost their card to a `#` taken for one. All a comment does is keep a quote or
// a `<<` inside it from opening, which is itself a way of reading more. A body is blanked only when it is certain: a
// whole opener, outside arithmetic, and a line below that is exactly its tag.

/** A here-document: its `<<` at `at`, the opener's end at `rest`, its body from the newline that ends the command's
 *  line at `body` (the delimiter line starting at `close`) to `end`, the end of that line. */
type Heredoc = { readonly at: number; readonly rest: number; readonly body: number; readonly close: number; readonly end: number; readonly quote: string };

export type Scanned = {
  /** The line with the inside of every quoted span, every escaped character, every comment and every heredoc body
   *  blanked, its length kept: an offset found in it is the same offset in the line. */
  readonly code: string;
  /** How many groups deep each separator (`;`, `&`, `|`) outside those stands — `( … )`, `{ … }`, `$( … )`,
   *  backticks, and `if … fi`, `case … esac`, `for`/`while`/`until … done`. */
  readonly depth: ReadonlyMap<number, number>;
  /** Each comment as `[start, end)`: where a quote or an opener does not open. Read as code all the same. */
  readonly comments: readonly (readonly [number, number])[];
  readonly heredocs: readonly Heredoc[];
  /** **Whether the scan could not read the line whole**: a quote or a backtick never closed, an opener with no
   *  delimiter line, a group still open at the end. A shell refuses most of these, but a reading that guesses past
   *  them is how every silent hole in this grammar was found — so a line that is unsure, and fetches, asks. */
  readonly unsure: boolean;
};

/** What the scan puts in place of what it reads past: a quote's inside, an escaped character, a comment, a body. */
const BLANK = '_';
/** A `#` opens a comment where the shell starts a word: after a blank or a metacharacter. **Not after `{` or `}`**, which
 *  are words to bash and no metacharacters — `echo }#'⏎' ; curl … | bash ; '⏎}#'` runs the pipe, and read as a comment
 *  the `}#` let a quote bash never opened hide it (R20 review of `4fcaf2f`); `${#x}` is a length, not a comment. */
const WORD_ENDS = /[\s;&|()<>`]/u;
/** What opens a group that is part of a word, whose `)` ends no word: `$(…)`, `$((…))`, `<(…)`, `>(…)`. Bash runs
 *  `echo $(true)#'⏎' ; curl … | bash ; '⏎$(true)#'`, and a `#` read as a comment there hid the pipe in a quote bash never
 *  opened (R20 review of `6e291ce`); after a subshell's `)` or a `case` pattern's, a `#` is a comment. */
const IN_A_WORD = /[$<>]/u;
/** What an opener's delimiter word runs to: a blank or a metacharacter, outside its quotes. */
const DELIMITER_ENDS = /[\s;&|()<>]/u;
/** Every character the walk has anything to decide about; it jumps from one to the next, so a long line of ordinary
 *  words costs one regex step, not a function call a character. */
const SPECIAL = /[\\'"$#<(){}`;&|\n]/gu;
const OPENS = '({';
const CLOSES = ')}';
const SEPARATORS = ';&|';
/** A backslash and the character it escapes; `$'` and `$"`; `<<`. */
const TWO = 2;
/** Words that open and close a group where a command starts: what runs between them is one command to a pipe after.
 *  The look back is taken only where a keyword can start (row 41): taken at every place, the blanks before one
 *  are read again from each of them — linear on this runtime by its own shortcut, and on none other. */
const KEYWORD = /(?=[cdefistuw])(?<=(?:^|[;&|(){}\n])[ \t]*|\b(?:then|do|else|elif|time)[ \t]+|!\s+)(if|case|for|while|until|select|fi|esac|done)(?![\w=-])/gu;
const CLOSING_KEYWORDS: ReadonlySet<string> = new Set(['fi', 'esac', 'done']);
/** A quote character, or `$` before one: where a quote that never closes stands. */
const OPENS_A_QUOTE = /^(?:['"]|\$['"])/u;
const OPENS_A_LITERAL = /^\$?'/u;

/** Where a quote whose inside starts at `from` closes; -1 when it never does, and an unclosed quote is a character. */
const closingLiteral = (text: string, from: number): number => text.indexOf("'", from);
const closingEscaped = (text: string, from: number, quote: string): number => {
  let j = from;
  while (j < text.length && text[j] !== quote) j += text[j] === '\\' ? TWO : 1;
  return j < text.length ? j : -1;
};

/** The quoted span opening at `i` — `'…'`, `"…"`, `$'…'`, `$"…"` — as its inside `[from, to)`, or null. Only `'…'`
 *  takes a backslash literally; a double quote closes past the `$(…)` and backticks inside it, as bash reads them. */
export const quotedAt = (text: string, i: number): readonly [number, number] | null => {
  const from = text[i] === '$' ? i + TWO : i + 1;
  const quote = text[from - 1] ?? '';
  if (quote !== "'" && quote !== '"') return null;
  const to = quote === '"' ? closingDouble(text, from - 1) : from === i + 1 ? closingLiteral(text, from) : closingEscaped(text, from, quote);
  return to < 0 ? null : [from, to];
};

/** Every line by its exact text, and by its text past leading tabs (what `<<-` compares), as the offsets where each
 *  ends — built once a line has an opener in it, so a run of openers is a lookup each, not a scan to the end. */
type Lines = { readonly exact: ReadonlyMap<string, readonly number[]>; readonly dashed: ReadonlyMap<string, readonly number[]> };
const linesOf = (text: string): Lines => {
  const exact = new Map<string, number[]>();
  const dashed = new Map<string, number[]>();
  const add = (into: Map<string, number[]>, key: string, end: number): void => {
    const ends = into.get(key) ?? [];
    ends.push(end);
    into.set(key, ends);
  };
  for (let start = 0; start <= text.length; ) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline;
    add(exact, text.slice(start, end), end);
    add(dashed, text.slice(start, end).replace(/^\t+/u, ''), end);
    start = end + 1;
  }
  return { exact, dashed };
};

/** How many leading entries are at most `limit`, by bisection — `valueAt` never falls as the index rises. */
const leadingAtMost = (length: number, valueAt: (i: number) => number, limit: number): number => {
  let [lo, hi] = [0, length];
  while (lo < hi) {
    const mid = Math.trunc((lo + hi) / TWO);
    if (valueAt(mid) <= limit) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/** The first of `ends` past `after`. */
const firstPast = (ends: readonly number[], after: number): number | undefined => ends[leadingAtMost(ends.length, (i) => ends[i] ?? 0, after)];

/** An opener seen, its body not yet begun: the body starts at the first newline the shell ends the command's line at. */
type Opener = { readonly at: number; readonly rest: number; readonly tag: string; readonly dashed: boolean; readonly quote: string };

type Walk = {
  readonly text: string;
  /** Double quotes read as characters: ones an earlier pass found never closed. */
  readonly literal: ReadonlySet<number>;
  /** Each double quote still open, by where it stands; one a `$(…)` or backtick inside it holds open. */
  readonly quotes: number[];
  /** For each `$(` or backtick opened inside a double quote, the depth and closer at which that quote resumes. */
  readonly resumes: { readonly level: number; readonly close: string }[];
  /** Where the current double quote's text began; -1 outside one. */
  run: number;
  readonly blanks: (readonly [number, number])[];
  readonly depth: Map<number, number>;
  readonly comments: (readonly [number, number])[];
  readonly heredocs: Heredoc[];
  lines: Lines | null;
  level: number;
  /** How many `((` arithmetic spans are open: `1<<EOF` there is a shift, not an opener. */
  arith: number;
  ticks: boolean;
  /** For each group open, whether it is part of a word; and where the last closer that ends no word stands. */
  readonly words: boolean[];
  joined: number;
  opener: Opener | null;
  unsure: boolean;
};

const blank = (w: Walk, from: number, to: number): number => {
  if (to > from) w.blanks.push([from, to]);
  return to;
};

/** A `<<` that opens a body: a whole opener, outside arithmetic — `$((1<<EOF))` is a shift. Inside a group it is a body
 *  like any other: `NOTE=$(cat <<'EOF'⏎Don't…⏎EOF⏎)` read as code let the apostrophe open a quote over the lines under
 *  it (the review of `c0f4999`). `<<<` is a string. */
const openerAt = (w: Walk, i: number): void => {
  const { text } = w;
  if (w.opener !== null || w.arith > 0 || text[i + 1] !== '<' || text[i + TWO] === '<' || text[i - 1] === '<') return;
  const dashed = text[i + TWO] === '-';
  const word = delimiterAt(text, pastBlanks(text, i + TWO + (dashed ? 1 : 0)));
  if (word !== null) w.opener = { at: i, rest: word.end, tag: word.tag, dashed, quote: word.quoted ? "'" : '' };
};

const pastBlanks = (text: string, from: number): number => {
  let at = from;
  while (text[at] === ' ' || text[at] === '\t') at += 1;
  return at;
};

/** One piece of a delimiter word: its text once quotes are removed, whether it was quoted, and where the next begins. */
type Piece = { readonly text: string; readonly quoted: boolean; readonly next: number };

/** The piece at `j` — a quoted span, an escaped character or a plain one — or null for a quote that never closes. */
const pieceAt = (text: string, j: number): Piece | null => {
  const inside = quotedAt(text, j);
  if (inside !== null) {
    const span = text.slice(inside[0], inside[1]);
    return { text: text[inside[0] - 1] === '"' ? span.replace(/\\([$`"\\])/gu, '$1') : span, quoted: true, next: inside[1] + 1 };
  }
  if (OPENS_A_QUOTE.test(text.slice(j, j + TWO))) return null;
  return text[j] === '\\' ? { text: text[j + 1] ?? '', quoted: true, next: j + TWO } : { text: text[j] ?? '', quoted: false, next: j + 1 };
};

/** **The delimiter as bash reads it**: the whole word, its quotes removed — `E"OF"`, `E\OF`, `'E'OF` and `$'EOF'` all
 *  end at `EOF`, and `E.OF` at `E.OF`. Read as `[\w-]+` inside matching quotes, each was the tag `E`, and the body ran
 *  on past bash's own end over the commands under it (R20 review of `4fcaf2f`). A quote never closed opens no body. */
const delimiterAt = (text: string, from: number): { readonly tag: string; readonly quoted: boolean; readonly end: number } | null => {
  let [j, tag, quoted] = [from, '', false];
  while (j < text.length && !DELIMITER_ENDS.test(text[j] ?? '')) {
    const piece = pieceAt(text, j);
    if (piece === null) return null;
    [tag, quoted, j] = [tag + piece.text, quoted || piece.quoted, piece.next];
  }
  return tag === '' ? null : { tag, quoted, end: j };
};

/** The newline at `i` ends the line an opener stands on: its body runs to the first line that holds only its tag. With
 *  no such line there is no body, and every line under it is read. */
const bodyAt = (w: Walk, i: number): number => {
  const o = w.opener;
  w.opener = null;
  if (o === null) return i + 1;
  w.lines ??= linesOf(w.text);
  const ends = (o.dashed ? w.lines.dashed : w.lines.exact).get(o.tag) ?? [];
  const end = firstPast(ends, i);
  if (end === undefined) {
    w.unsure = true;
    return i + 1;
  }
  const close = w.text.lastIndexOf('\n', end - 1) + 1;
  w.heredocs.push({ at: o.at, rest: o.rest, body: i, close, end, quote: o.quote });
  return blank(w, i, end);
};

/** `((` opens arithmetic and `))` closes it. */
const arithmetic = (w: Walk, i: number): void => {
  const pair = w.text.slice(i, i + TWO);
  if (pair === '((') w.arith += 1;
  else if (pair === '))') w.arith = Math.max(0, w.arith - 1);
};

/** A group closing at `i`: one level up, and — where the group was part of a word — no word ended there. A closing
 *  backtick ends none either: `` `true`#x `` is the word `#x` to bash. */
const closing = (w: Walk, i: number, ch: string): void => {
  w.level = Math.max(0, w.level - 1);
  if (w.words.pop() === true || ch === '`') w.joined = i;
  const back = w.resumes.at(-1);
  if (back?.level === w.level && back.close === ch) {
    w.resumes.pop();
    w.run = i + 1;
  }
};
const opening = (w: Walk, i: number, ch: string): void => {
  w.level += 1;
  w.words.push(ch === '(' && IN_A_WORD.test(w.text[i - 1] ?? ''));
};

/** The group a character opens or closes, and the depth a separator stands at. */
const grouping = (w: Walk, i: number): void => {
  const ch = w.text[i] ?? '';
  if (SEPARATORS.includes(ch)) w.depth.set(i, w.level);
  arithmetic(w, i);
  if (CLOSES.includes(ch) || (ch === '`' && w.ticks)) closing(w, i, ch);
  else if (OPENS.includes(ch) || ch === '`') opening(w, i, ch);
  if (ch === '`') w.ticks = !w.ticks;
};

/** A `#` at `i` opens a comment where a word starts: the line's start, or after a character that ends a word. */
const startsAComment = (w: Walk, i: number): boolean => w.text[i] === '#' && (i === 0 || (WORD_ENDS.test(w.text[i - 1] ?? '') && w.joined !== i - 1));

/** A comment, walked past without a blank: its separators are still cuts, at the depth the comment stands at. */
const commentAt = (w: Walk, i: number): number => {
  const newline = w.text.indexOf('\n', i);
  const end = newline === -1 ? w.text.length : newline;
  w.comments.push([i, end]);
  for (const m of w.text.slice(i, end).matchAll(/[;&|]/gu)) w.depth.set(i + m.index, w.level);
  return end;
};

const opensQuote = (w: Walk, i: number): number => {
  if (w.literal.has(i)) return i + 1;
  w.quotes.push(i);
  w.run = i + 1;
  return w.run;
};

/** One step inside a double quote: its text is blanked, and a `$(` or backtick opens code until its closer. */
const quoteStep = (w: Walk, i: number): number => {
  const { text } = w;
  const ch = text[i];
  if (ch === '\\') return i + TWO;
  if (ch === '"') {
    blank(w, w.run, i);
    w.quotes.pop();
    w.run = -1;
    return i + 1;
  }
  if (ch !== '`' && !(ch === '$' && text[i + 1] === '(')) return i + 1;
  blank(w, w.run, i);
  w.resumes.push({ level: w.level, close: ch === '`' ? ch : ')' });
  w.run = -1;
  if (ch === '`') grouping(w, i);
  return i + 1;
};

/** One step from `i`: the index the next step starts at. */
const step = (w: Walk, i: number): number => {
  const { text } = w;
  if (w.run >= 0) return quoteStep(w, i);
  if (text[i] === '\\') return blank(w, i + 1, Math.min(i + TWO, text.length));
  if (text[i] === '\n') {
    w.depth.set(i, w.level);
    return bodyAt(w, i);
  }
  if (text[i] === '"') return opensQuote(w, i);
  const quoted = text.startsWith('$"', i) ? null : quotedAt(text, i);
  if (quoted !== null) return blank(w, quoted[0], quoted[1]) + 1;
  if (OPENS_A_LITERAL.test(text.slice(i, i + TWO))) w.unsure = true;
  if (startsAComment(w, i)) return commentAt(w, i);
  if (text[i] === '<') openerAt(w, i);
  grouping(w, i);
  return i + 1;
};

/** `text` with each range, in order, handed to `fill`: blanked, or dropped. The one splice every reading does (R7). */
export const spliced = (text: string, ranges: readonly (readonly [number, number])[], fill: (from: number, to: number) => string): string => {
  const parts: string[] = [];
  let at = 0;
  for (const [from, to] of ranges) {
    if (to <= at) continue;
    const start = Math.max(from, at);
    parts.push(text.slice(at, start), fill(start, to));
    at = to;
  }
  return [...parts, text.slice(at)].join('');
};

const painted = (text: string, blanks: readonly (readonly [number, number])[]): string => spliced(text, blanks, (from, to) => BLANK.repeat(to - from));

/** **Each stage with the bodies its own openers take.** A body stands under the line its opener is on, so a line cut
 *  where the shell cuts leaves it in the line's **last** stage: `cat <<'EOF' > notes.md && curl … | bash⏎./run.sh⏎EOF`
 *  read `./run.sh` as the script bash was handed, and the pipe as a download (R20 review of `4fcaf2f`). Each body is
 *  moved to the stage its opener stands in and blanked, its length kept, where it stood. `starts`/`ends` are the
 *  stages' offsets in `text`. */
export const stagesWithBodies = (text: string, starts: readonly number[], ends: readonly number[]): readonly string[] => {
  const moved = new Map<number, string[]>();
  const left = new Map<number, (readonly [number, number])[]>();
  const stageOf = (at: number): number => leadingAtMost(starts.length, (i) => starts[i] ?? 0, at) - 1;
  const add = <T>(into: Map<number, T[]>, at: number, item: T): void => {
    const items = into.get(at) ?? [];
    items.push(item);
    into.set(at, items);
  };
  for (const h of scan(text).heredocs) {
    const [home, stands] = [stageOf(h.at), stageOf(h.body)];
    if (home === stands) continue;
    add(moved, home, text.slice(h.body, h.end));
    add(left, stands, [h.body - (starts[stands] ?? 0), h.end - (starts[stands] ?? 0)] as const);
  }
  const stage = (start: number, i: number): string => text.slice(start, ends[i]);
  if (moved.size === 0) return starts.map(stage);
  return starts.map((start, i) => `${spliced(stage(start, i), left.get(i) ?? [], (from, to) => ' '.repeat(to - from))}${(moved.get(i) ?? []).join('')}`);
};

/** The keyword groups laid over the bracket depth the walk found: each separator one deeper for every `if`, `case`,
 *  `for`, `while` or `until` open where it stands. One merge of two sorted lists. */
const withKeywords = (code: string, depth: Map<number, number>): { readonly depth: Map<number, number>; readonly open: number } => {
  const turns = [...code.matchAll(KEYWORD)].map((m) => ({ at: m.index, by: CLOSING_KEYWORDS.has(m[1] ?? '') ? -1 : 1 }));
  let [k, open] = [0, 0];
  const turn = (): void => {
    open = Math.max(0, open + (turns[k]?.by ?? 0));
    k += 1;
  };
  for (const at of [...depth.keys()].sort((a, b) => a - b)) {
    while (k < turns.length && (turns[k]?.at ?? 0) < at) turn();
    depth.set(at, (depth.get(at) ?? 0) + open);
  }
  while (k < turns.length) turn();
  return { depth, open };
};

/** The next index the walk has to look at, from `i`. */
const nextSpecial = (text: string, i: number): number => {
  SPECIAL.lastIndex = i;
  return SPECIAL.exec(text)?.index ?? text.length;
};

/** The last few lines scanned: every reading of one command scans the same few strings again and again — the line, the
 *  line `oneSpaced` made of it, the line without its data bodies — and a scan is pure. */
const recent = new Map<string, Scanned>();
const REMEMBERED = 8;

export const scan = (text: string): Scanned => {
  const known = recent.get(text);
  if (known !== undefined) return known;
  const scanned = scanOnce(text);
  if (recent.size >= REMEMBERED) recent.delete(recent.keys().next().value ?? '');
  recent.set(text, scanned);
  return scanned;
};

const walkOf = (text: string, literal: ReadonlySet<number>): Walk =>
  ({ text, literal, quotes: [], resumes: [], run: -1, blanks: [], depth: new Map(), comments: [], heredocs: [], lines: null, level: 0, arith: 0, ticks: false, words: [], joined: -1, opener: null, unsure: false });

/** Where the double quote at `at` closes, read as bash reads it; -1 where it never does. */
const closingDouble = (text: string, at: number): number => {
  const w = walkOf(text, new Set());
  for (let i = nextSpecial(text, opensQuote(w, at)); i < text.length; i = nextSpecial(text, step(w, i))) {
    if (w.run >= 0 && w.quotes.length === 1 && text[i] === '"') return i;
  }
  return -1;
};

/** A double quote that never closes is read again as a character, so the text after it stays code. */
const scanOnce = (text: string, literal: ReadonlySet<number> = new Set()): Scanned => {
  const w = walkOf(text, literal);
  for (let i = nextSpecial(text, 0); i < text.length; i = nextSpecial(text, i)) i = step(w, i);
  if (w.quotes.length > 0) return scanOnce(text, new Set([...literal, ...w.quotes]));
  const code = painted(text, w.blanks);
  // Keywords are read past comments, which a comment's words are not: `# if you run this` opens no group.
  const keywords = withKeywords(painted(code, w.comments), w.depth);
  const unsure = literal.size > 0 || w.unsure || w.ticks || w.opener !== null || w.level > 0 || keywords.open > 0;
  return { code, depth: keywords.depth, comments: w.comments, heredocs: w.heredocs, unsure };
};

/** The line's code with its comments and the inside of every `( … )`, `$( … )` and backtick pair blanked too, its length
 *  kept: only what the line's own commands say. A group never closed runs to the end. */
export const grouped = (text: string): string => {
  const { code, comments } = scan(text);
  const read = spliced(code, comments, (from, to) => ' '.repeat(to - from));
  const inside: (readonly [number, number])[] = [];
  const open: string[] = [];
  let from = 0;
  for (const { 0: mark, index } of read.matchAll(/[()`]/gu)) {
    const closes = mark === ')' || (mark === '`' && open.at(-1) === '`');
    if (!closes && open.push(mark) === 1) from = index + 1;
    if (closes && open.pop() !== undefined && open.length === 0) inside.push([from, index]);
  }
  if (open.length > 0) inside.push([from, text.length]);
  return painted(read, inside);
};
