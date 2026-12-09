// How a test case is spelled in each language, and read out of one side of a file (strays row 4 C) — apart from the
// hollow pass, which reads the sides from git and judges what they hold (`hollow.ts`).
//
// **Each reading here is linear in the side it reads** (row 41). A side is a file a worker wrote, read whole on the
// daemon's loop up to `HOLLOW.readBytes`, and three readings of one cost the square of it: a `#[test` or a `test.each(`
// with no `]` or `)` after it, read on to the end from each one (319 ms at 80k chars); a string, comment or raw string
// left open in a case's body, read on to the end from every quote after it (8.5 s at 40k); and a body that never
// closes, read to the end once for every case that opens before it (4.1 s at 40k). Each answers as the regex it
// replaced did.
import { firstFrom } from '../core/ahead.js';
import { HOLLOW } from '../core/budgets.js';

/** One case as its spelling stands in the text: where it starts, and where it ends. */
type Spelled = { readonly index: number; readonly end: number };
/** Every case a text spells, in order. */
type Finder = (text: string) => readonly Spelled[];

/** How one language spells a case and a case switched off. */
export type Cases = { readonly cases: Finder; readonly neutralised: RegExp };

export const count = (text: string, re: RegExp): number => [...text.matchAll(re)].length;

/** Each match of a regex that reads every character a bounded number of times. */
const spelled =
  (re: RegExp): Finder =>
  (text) =>
    [...text.matchAll(re)].map((m) => ({ index: m.index, end: m.index + m[0].length }));

/** `it(` and `test(`, and chained `.each`, `.concurrent`, `.extend`, `.skipIf` and `.runIf` spelt before the call — and
 *  the same of each name the file binds to one (`withAliases`, S91). `describe` is not counted — moving cases between
 *  blocks is not shrinking a suite. */
const headOf = (names: readonly string[]): RegExp => new RegExp(`(?<![.\\w])(?:${['it', 'test', ...names].join('|')})\\s*(\\.\\s*(each|concurrent|extend|skipIf|runIf)\\s*)*\\(`, 'gu');
const BLANKS = /\s*/uy;
/** The modifiers a case is held on: `it.skipIf(c)` with no call after it is a name bound to one, not a case. */
const CONDITIONS: ReadonlySet<string> = new Set(['skipIf', 'runIf']);

/** Past the `(` of the call that follows a modifier's argument list opening at `open` — the table of a `.each(…)`, the
 *  condition of a `.skipIf(…)` — or -1 where the list closes with no call after it, and null where it never closes.
 *  The list is read to its own `)`, `it.skipIf(!has('a') || b())(`, by one reading of the side, made where a modifier
 *  is first spelt, and the blanks after each close once (row 41): as `[^)]*` in one regex, a file of `test.each(` with
 *  no `)` was read on to its end from each one. */
const callsAfter = (text: string): ((open: number) => number | null) => {
  let close: ((from: number) => number) | null = null;
  const calls = new Map<number, number>();
  return (open) => {
    close ??= bodyEnds(text, JS_BODY, 0);
    const shut = close(open);
    if (shut < 0) return null;
    const known = calls.get(shut);
    if (known !== undefined) return known;
    BLANKS.lastIndex = shut;
    BLANKS.test(text);
    const call = text[BLANKS.lastIndex] === '(' ? BLANKS.lastIndex + 1 : -1;
    calls.set(shut, call);
    return call;
  };
};

/** The cases a JS text spells with `it`, `test` and these names besides. A modifier's list is part of its spelling
 *  where a call follows it. */
const jsFinder =
  (names: readonly string[]): Finder =>
  (text) => {
    const found: Spelled[] = [];
    const head = headOf(names);
    const callAfter = callsAfter(text);
    for (let m = head.exec(text); m !== null; m = head.exec(text)) {
      const call = m[2] === undefined ? null : callAfter(head.lastIndex - 1);
      if (call !== null && call >= 0) head.lastIndex = call;
      // `const onHost = it.skipIf(insideJail())` binds a name; the cases are where it is called.
      if (call === -1 && CONDITIONS.has(m[2] ?? '')) continue;
      found.push({ index: m.index, end: head.lastIndex });
    }
    return found;
  };

/** A Rust `#[test]`, its path and its arguments — `#[tokio::test(flavor = …)]` — read to its `]` once, for every
 *  attribute that opens before it (row 41): as `[^\]]*` in one regex, a file of `#[test` was read on to its end from
 *  each. Past the last `]` no attribute closes. */
const RUST_HEAD = /#\[\s*(?:\w+::)*test\b/gu;
const rustCases: Finder = (text) => {
  const found: Spelled[] = [];
  const closer = firstFrom(text, ']');
  const head = new RegExp(RUST_HEAD);
  for (let m = head.exec(text); m !== null; m = head.exec(text)) {
    const shut = closer(head.lastIndex);
    if (shut < 0) break;
    head.lastIndex = shut + 1;
    found.push({ index: m.index, end: head.lastIndex });
  }
  return found;
};

/** What a case's body steps over whole (strays row 4 C): its comments and literals, so a `}` in a string is not the
 *  body's — a comment or a Zig `\\` string to the end of its line, a block comment, a quoted string with its escapes,
 *  over line breaks or not and with a prefix (`b"…"`), a Rust raw string to its own hashes, and a literal a sticky
 *  regex reads whole (a char, where a Rust lifetime is none: `&'static str`). */
type Skip =
  | { readonly kind: 'line'; readonly lead: string }
  | { readonly kind: 'block' }
  | { readonly kind: 'quoted'; readonly quote: string; readonly lines: boolean; readonly prefix?: string }
  | { readonly kind: 'raw' }
  | { readonly kind: 'literal'; readonly leads: readonly string[]; readonly re: RegExp };
type Body = { readonly open: string; readonly close: string; readonly skips: readonly Skip[] };

/** `/*` and its close are two characters. */
const PAIR = 2;
const code = (ch: string): number => ch.charCodeAt(0);
const [NL, BACKSLASH, QUOTE, HASH, R, B, SLASH, STAR] = [code('\n'), code('\\'), code('"'), code('#'), code('r'), code('b'), code('/'), code('*')] as const;

/** **Where each token a body steps over ends**, as `ends[i]`: past the token that starts at `i`, or -1 where none
 *  does — one that opens and never closes is none, as in the regex these replace. Each kind of token is read once, from
 *  the right, out of what lies after its opening, so a string or comment left open costs nothing past it (row 41). */
type Pass = (text: string, ends: Int32Array, start: number) => void;

/** Each position from the last down to `start`, with its character's code. */
const fromRight = (text: string, start: number, at: (c: number, i: number) => void): void => {
  for (let i = text.length - 1; i >= start; i -= 1) at(text.charCodeAt(i), i);
};

/** A comment, or a Zig `\\` string: to the end of its line. */
const lineEnds =
  (lead: string): Pass =>
  (text, ends, start) => {
    let nl = text.length;
    const first = code(lead);
    fromRight(text, start, (c, i) => {
      if (c === NL) nl = i;
      else if (c === first && text.startsWith(lead, i)) ends[i] = nl;
    });
  };

/** A block comment: to the first close past its opening, which may not share its `*` — the first two to the right. */
const blockEnds: Pass = (text, ends, start) => {
  let first = -1;
  let second = -1;
  fromRight(text, start, (c, i) => {
    if (c === STAR && text.charCodeAt(i + 1) === SLASH) [first, second] = [i, first];
    const shut = first === i + 1 ? second : first;
    if (c === SLASH && text.charCodeAt(i + 1) === STAR && shut >= 0) ends[i] = shut + PAIR;
  });
};

/** A quoted string, escapes and all. Read from a position, it closes where it would from the next one, unless the
 *  position holds the quote, a backslash — whose escape takes the position after too — or a break it may not cross:
 *  so `next` and `after`, where it closes read from the next two positions, are all a position needs. */
const quotedEnds =
  (s: Extract<Skip, { kind: 'quoted' }>): Pass =>
  (text, ends, start) => {
    const [quote, prefix, breaks, last] = [code(s.quote), code(s.prefix ?? ''), s.lines ? -1 : NL, text.length - 1];
    let next = -1;
    let after = -1;
    fromRight(text, start, (c, i) => {
      const opened = c === quote ? next : c === prefix && text.charCodeAt(i + 1) === quote ? after : -1;
      if (opened >= 0) ends[i] = opened + 1;
      const here = c === quote ? i : c === BACKSLASH ? (i < last ? after : -1) : c === breaks ? -1 : next;
      after = next;
      next = here;
    });
  };

/** A Rust raw string, `r#"…"#` or `br"…"`: to the first `"` with as many `#`s after it as it opened with. `firstWith[n]`
 *  is the first `"` to the right with at least `n` after it; each `"` an `r` could open with keeps what that was. */
const rawEnds: Pass = (text, ends, start) => {
  let hashes = 0;
  const firstWith: number[] = [];
  const shuts = new Map<number, number>();
  const opened = (i: number): void => {
    const shut = text.charCodeAt(i + 1 + hashes) === QUOTE ? (shuts.get(i + 1 + hashes) ?? -1) : -1;
    if (shut >= 0) ends[i] = shut + 1 + hashes;
  };
  const quoted = (i: number): void => {
    let before = 0;
    while (text.charCodeAt(i - 1 - before) === HASH) before += 1;
    if (text.charCodeAt(i - 1 - before) === R) shuts.set(i, firstWith[before] ?? -1);
    for (let n = 0; n <= hashes; n += 1) firstWith[n] = i;
  };
  fromRight(text, start, (c, i) => {
    if (c === R) opened(i);
    else if (c === B && text.charCodeAt(i + 1) === R) ends[i] = ends[i + 1] ?? -1;
    else if (c === QUOTE) quoted(i);
    hashes = c === HASH ? hashes + 1 : 0;
  });
};

/** A literal a sticky regex reads whole, at each place it can open: a char is a handful of characters, and the hex
 *  digits of one `\u{…}` are read from its own opening alone. */
const literalEnds =
  (s: Extract<Skip, { kind: 'literal' }>): Pass =>
  (text, ends, start) => {
    for (const lead of s.leads) {
      for (let at = text.indexOf(lead, start); at >= 0; at = text.indexOf(lead, at + 1)) {
        s.re.lastIndex = at;
        if (s.re.test(text)) ends[at] = s.re.lastIndex;
      }
    }
  };

const passOf = (s: Skip): Pass => {
  switch (s.kind) {
    case 'line':
      return lineEnds(s.lead);
    case 'block':
      return blockEnds;
    case 'quoted':
      return quotedEnds(s);
    case 'raw':
      return rawEnds;
    case 'literal':
      return literalEnds(s);
  }
};

/** What `a` holds just past what it holds at `i`: -1 where it holds nothing there. */
const pastOf = (a: Int32Array, i: number): number => {
  const at = a[i] ?? -1;
  return at < 0 ? -1 : (a[at + 1] ?? -1);
};

/** `opens[i]`: the first opening a scan from `i` meets at its own depth; `closes[i]`: the first closing that takes it
 *  below. A scan from `i` meets what the scan from where its token ends meets, so each is read once, from the right. */
const depths = (text: string, body: Body, ends: Int32Array, start: number): { readonly opens: Int32Array; readonly closes: Int32Array } => {
  const [open, close] = [code(body.open), code(body.close)];
  const opens = new Int32Array(text.length + 1).fill(-1);
  const closes = new Int32Array(text.length + 1).fill(-1);
  fromRight(text, start, (c, i) => {
    const next = Math.max(ends[i] ?? -1, i + 1);
    opens[i] = c === open ? i : c === close ? pastOf(opens, i + 1) : (opens[next] ?? -1);
    closes[i] = c === close ? i : c === open ? pastOf(closes, i + 1) : (closes[next] ?? -1);
  });
  return { opens, closes };
};

/** Where the body that opens first at or after a position closes, past its closing token — -1 where it never does —
 *  for every position from `start` on: a file of cases is one reading, not one per case (row 41). */
const bodyEnds = (text: string, body: Body, start: number): ((from: number) => number) => {
  const ends = new Int32Array(text.length + 1).fill(-1);
  for (const s of body.skips) passOf(s)(text, ends, start);
  const { opens, closes } = depths(text, body, ends, start);
  return (from) => {
    const opened = opens[from] ?? -1;
    const shut = opened < 0 ? -1 : (closes[opened + 1] ?? -1);
    return shut < 0 ? -1 : shut + 1;
  };
};

/** A side's cases may hold at most this many sides' worth of text in all. Cases overlap only where one nests in
 *  another or a body misreads a literal, and each is read whole — so a file of cases nested to its middle held the loop
 *  for the square of the side (row 41). Past it the side is not counted, which the pass holds as a suite that shrank. */
const CASE_TEXT_SIDES = 4;
const CASE_TEXT_CHARS = CASE_TEXT_SIDES * HOLLOW.readBytes;

/** A case's text as it is held: whitespace and a trailing comma aside, which a formatter moves and no assertion rests
 *  on — `cargo fmt` run by an honest builder is not a changed case. */
const flat = (text: string): string => text.replace(/\s+/gu, '').replace(/,(?=[)\]}])/gu, '');

/** A JS case switched off: `it.skip(`, `xit(` and their kin — and `describe.only(`, which switches off every case
 *  beside it where the runner allows it (vitest refuses one under `CI`; jest and mocha run it). */
const NEUTRALISED = /(?<![.\w])(it|test|describe)\s*\.\s*(skip|todo|failing|only)\s*\(|(?<![.\w])x(it|test|describe)\s*\(/gu;
/** A test case, in the two spellings every JS runner shares, plus the ones that neutralise one. */
export const JS: Cases = { cases: jsFinder([]), neutralised: NEUTRALISED };

/** A JS language that also counts the cases spelt by names a file binds to a case (S91): `onHost(`, imported from a
 *  fixture, or `maybe(` after `const maybe = it.skipIf(…)`. Any other language is itself. */
export const withAliases = <L extends Cases>(lang: L, names: readonly string[]): L => (lang.cases !== JS.cases || names.length === 0 ? lang : { ...lang, cases: jsFinder([...new Set(names)]) });

/** A name a JS text binds to a case — `export const onHost = it.skipIf(insideJail())`, `const t = test;`. */
const ALIAS = /\b(?:const|let|var)\s+(\w+)\s*=\s*(?:it|test)[ \t]*(?:\.\s*(?:skipIf|runIf|concurrent|sequential|extend)\b|[;,\n])/gu;
export const testAliases = (text: string): readonly string[] => [...text.matchAll(ALIAS)].map((m) => m[1] ?? '');

/** One name a JS text imports by `import { a, b as c } from './x.js'`: as the module exports it, and as the file calls it. */
export type Imported = { readonly name: string; readonly local: string; readonly from: string };
const IMPORT = /\bimport\s+(?:\w+\s*,\s*)?\{([^{}]*)\}\s*from\s*(['"])([^'"\n]*)\2/gu;
const SPECIFIER = /^(?:type\s+)?(\w+)(?:\s+as\s+(\w+))?$/u;
export const importsOf = (text: string): readonly Imported[] =>
  [...text.matchAll(IMPORT)].flatMap((m) =>
    (m[1] ?? '').split(',').flatMap((s) => {
      const [, name = '', local = name] = SPECIFIER.exec(s.trim()) ?? [];
      return name === '' ? [] : [{ name, local, from: m[3] ?? '' }];
    }),
  );

/** Host-only cases use the same spelling reader as the suite guard, including imported aliases and modifiers. */
export const hasHostCases = (text: string): boolean => {
  const names = new Set(['onHost', 'onSocket', ...importsOf(text).filter((i) => i.name === 'onHost' || i.name === 'onSocket').map((i) => i.local)]);
  const ends = new Int32Array(text.length + 1).fill(-1);
  for (const s of JS_BODY.skips) passOf(s)(text, ends, 0);
  const found = new Set(jsFinder([...names])(text).filter((c) => names.has(/^\w+/u.exec(text.slice(c.index, c.end))?.[0] ?? '')).map((c) => c.index));
  for (let i = 0; i < text.length; i = Math.max(i + 1, ends[i] ?? -1)) if (found.has(i)) return true;
  return false;
};

/** **The languages whose tests live inside a source file** — a Rust `mod tests`, a Zig `test` block, an in-source
 *  vitest suite. The builder must edit that file, so no guard can hold it whole (`testerWrote`); what can be read is
 *  its cases, and a case deleted or switched off there is the same hollow pass as one deleted from a test file.
 *  `marker` is what makes the file a suite at all, and cases are counted from it on: a Rust `#[test]` and a Zig
 *  `test "…" {` cannot be anything else, but a `test(` in a module is an ordinary call until the code branches on
 *  vitest's in-source flag — the flag *named* in a comment was a suite (R20 review: this module was one). Read by
 *  extension in a test file too, whole — a Rust file under `tests/` counts `#[test]`, where the JS spelling found none. */
export type InSource = Cases & { readonly path: RegExp; readonly marker: RegExp | null; readonly body: Body; readonly grep?: string };

const LINE_COMMENT: Skip = { kind: 'line', lead: '//' };
const BLOCK_COMMENT: Skip = { kind: 'block' };
/** A vitest case is a call: its body is the call's own parentheses, however the callback inside is written. */
const JS_BODY: Body = { open: '(', close: ')', skips: [LINE_COMMENT, BLOCK_COMMENT, { kind: 'quoted', quote: '"', lines: false }, { kind: 'quoted', quote: "'", lines: false }, { kind: 'quoted', quote: '`', lines: true }] };

export const IN_SOURCE: readonly InSource[] = [
  {
    path: /\.rs$/u,
    marker: null,
    cases: rustCases,
    grep: '#\\[[[:space:]]*([[:alnum:]_]+::)*test',
    neutralised: /#\[\s*ignore\b/gu,
    body: {
      open: '{',
      close: '}',
      skips: [LINE_COMMENT, BLOCK_COMMENT, { kind: 'raw' }, { kind: 'quoted', quote: '"', lines: true, prefix: 'b' }, { kind: 'literal', leads: ["'", "b'"], re: /b?'(\\(u\{[0-9a-fA-F]+\}|[\s\S])|[^'\\\n])'/uy }],
    },
  },
  {
    path: /\.zig$/u,
    marker: null,
    // A line's indent is its own, and the blanks around a name are read once (row 41): `^\s*` read on from every line
    // start, and a file of blank lines cost the square of them.
    cases: spelled(/^[^\S\n\r\u2028\u2029]*test\b\s*(?:("[^"\n]*"|\w+)\s*)?\{/gmu),
    grep: '^[[:space:]]*test',
    neutralised: /\berror\.SkipZigTest\b/gu,
    body: { open: '{', close: '}', skips: [LINE_COMMENT, { kind: 'line', lead: '\\\\' }, { kind: 'quoted', quote: '"', lines: false }, { kind: 'literal', leads: ["'"], re: /'(\\(u\{[0-9a-fA-F]+\}|[\s\S])|[^'\\\n])'/uy }] },
  },
  {
    path: /\.[cm]?[jt]sx?$/u,
    marker: /\bif\s*\(\s*import\.meta\.vitest\s*\)/u,
    ...JS,
    body: JS_BODY,
  },
];

/** The language whose tests can live inside a source file at this path, if any. */
export const inSource = (path: string): InSource | undefined => IN_SOURCE.find((l) => l.path.test(path));

/** **The languages whose tests live only in test files** (strays filing): `go test` builds cases from `_test.go`
 *  alone, pytest and unittest collect `test_*.py`, RSpec and Minitest their spec and test files. A case spelled in one
 *  of their source files is not a suite, so it is never counted there — and never named to the tester or the builder
 *  as a test inside a source file (`testsAddedInSource`). Go counts its `TestX`/`FuzzX` functions, not the `t.Run`
 *  inside them: the function is what the runner selects, as `it` is and `describe` is not. */
export const IN_TESTS: readonly (Cases & { readonly path: RegExp })[] = [
  { path: /\.go$/u, cases: spelled(/^func\s+(Test|Fuzz)\w*\s*\(\s*\w+\s+\*testing\.[TF]\s*\)/gmu), neutralised: /\.\s*Skip(Now|f)?\s*\(/gu },
  {
    path: /\.py$/u,
    cases: spelled(/^[ \t]*(async[ \t]+)?def[ \t]+test\w*\s*\(/gmu),
    neutralised: /@(pytest\.mark\.(skip|skipif|xfail)|unittest\.(skip|skipIf|skipUnless|expectedFailure))\b|\bpytest\.skip\s*\(|\.skipTest\s*\(/gu,
  },
  {
    path: /\.rb$/u,
    cases: spelled(/^[ \t]*((it|specify|example|scenario|test)\b(?=\s*[({'"]|\s+do\b)|def[ \t]+test_\w*)/gmu),
    neutralised: /^[ \t]*(x(it|specify|example|scenario|describe|context)|skip|pending)\b/gmu,
  },
];

/** The part of one side of a file that is a suite: all of a test file, and a source file from its marker on. */
export const suiteOf = (text: string, marker: RegExp | null): string => {
  if (marker === null) return text;
  const at = text.search(marker);
  return at < 0 ? '' : text.slice(at);
};

/** Each case one side of a source file holds, as its text from its spelling to the close of its body — or its spelling
 *  alone where the body never closes: a scan that misread a literal must not hold the rest of the file. Or why the side
 *  was not read: its cases hold more text than `CASE_TEXT_CHARS`. For test-only languages without a body reader,
 *  hold from each spelling to the next: a changed assertion still changes its case, even with the same name. */
export const casesIn = (text: string, lang: Cases & Partial<Pick<InSource, 'marker' | 'body'>>): readonly string[] | string => {
  const suite = suiteOf(text, lang.marker ?? null);
  const found = lang.cases(suite);
  const first = found[0];
  if (first === undefined) return [];
  const close = lang.body === undefined ? null : bodyEnds(suite, lang.body, first.end - 1);
  const ends = found.map((s, i) => close === null ? (found[i + 1]?.index ?? suite.length) : Math.max(close(s.end - 1), s.end));
  const held = found.reduce((sum, s, i) => sum + (ends[i] ?? s.end) - s.index, 0);
  if (held > CASE_TEXT_CHARS) return `its cases hold ${String(held)} characters between them, past the ${String(CASE_TEXT_CHARS)} one side may`;
  return found.map((s, i) => flat(suite.slice(s.index, ends[i] ?? s.end)));
};

/** A case's title, the string its call opens with — read no further than a couple of hundred characters, so a title
 *  left open costs each case a bounded read (row 41). */
const TITLE = /\s{0,200}(?:'((?:[^'\\\n]|\\.){0,200})'|"((?:[^"\\\n]|\\.){0,200})"|`((?:[^`\\]|\\[\s\S]){0,200})`)/uy;
/** The rest of a case's line, up to its body's `{`. */
const REST = /[^{\n]{0,200}/uy;
const restAt = (text: string, at: number): string => {
  REST.lastIndex = at;
  return REST.exec(text)?.[0] ?? '';
};

/** **What each case a text spells is called** (S87): the title a call opens with — `it('reads a title', …)` — or its
 *  spelling and the rest of its line, `func TestX(t *testing.T)`, and the next line after an attribute alone on its
 *  own, `#[test]` then `fn reads() {`. What a case moved between files is matched by (`hollow.ts` `movesMatched`). */
export const caseNames = (text: string, lang: Cases): readonly string[] =>
  lang.cases(text).map((s) => {
    const spelling = text.slice(s.index, s.end);
    TITLE.lastIndex = s.end;
    const title = spelling.endsWith('(') ? TITLE.exec(text) : null;
    if (title !== null) return title[1] ?? title[2] ?? title[3] ?? '';
    const rest = restAt(text, s.end);
    const next = s.end + rest.length;
    const more = rest.trim() === '' && !spelling.endsWith('{') && text[next] === '\n' ? restAt(text, next + 1) : '';
    return flat(spelling + rest + more);
  });
