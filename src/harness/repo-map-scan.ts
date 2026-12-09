// What one TS or JS file holds for the repo map (task row 52, `repo-map.ts`): the names it exports, and each module it
// reads from with the names it takes and how often it uses each — aider's "defines" and "references" (`repomap.py`
// get_ranked_tags, Aider-AI/aider at 5dc9490b), read off tokens rather than tree-sitter tags, which this repo has not
// got. Not bun's own transpiler: T13 keeps bun's API out of `src` (eslint.config.js, E106), and its `scan()` drops every
// `import type` and every exported type (bun 1.4.2, tried 2026-10-03) — 1,900 of this repo's 10,950 import lines and
// 1,272 of its 5,126 exports, the very names a worker looks for. Other languages are not read: the map is TS and JS.
//
// **Linear in the file** (row 41): each character is read once — a quote left open ends at its line, a block comment
// or a template at the file's end, and a slash that opens no regex on its line makes every later slash there a division
// — and a clause is read on only to the next `import` or `export`, which is where the reading goes on from anyway.

/** A name a file takes from a module and how often the file uses it; `*` is the module whole — a namespace, a side
 *  effect, a dynamic import, a `require` — and what a file passes on (`export … from`) counts once. */
type Taken = { readonly name: string; readonly uses: number };
type Ref = { readonly from: string; readonly names: readonly Taken[] };
export type Scanned = { readonly exports: readonly string[]; readonly refs: readonly Ref[] };

type Token = { readonly kind: 'name' | 'string' | 'mark'; readonly text: string };

const code = (ch: string): number => ch.charCodeAt(0);
const [NL, BACKSLASH, SLASH, STAR, BACKTICK, DOLLAR, OPEN_BRACE, CLOSE_BRACE, OPEN_BRACKET, CLOSE_BRACKET, CLOSE_PAREN, QUOTE, APOSTROPHE, SPACE, ZERO, NINE] = [
  code('\n'),
  code('\\'),
  code('/'),
  code('*'),
  code('`'),
  code('$'),
  code('{'),
  code('}'),
  code('['),
  code(']'),
  code(')'),
  code('"'),
  code("'"),
  code(' '),
  code('0'),
  code('9'),
] as const;
/** `*\/`, `${` and an escape are two characters. */
const PAIR = 2;
/** The token after next, and the one after that. */
const SECOND = 2;
const THIRD = 3;
const BOM = '﻿';
/** Past ASCII every character is read as a name's: no punctuation a module statement needs lives there. */
const ASCII = 128;
const NAME_CHARS = new Uint8Array(ASCII);
for (const ch of 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$') NAME_CHARS[code(ch)] = 1;
const isNameCode = (c: number): boolean => c >= ASCII || NAME_CHARS[c] === 1;

/** The words after which a slash opens a regex: they are followed by an expression, not by a value. */
const BEFORE_EXPRESSION: ReadonlySet<string> = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

/** `value`: what was read last ends a value, so a slash divides. `divisionTo`: a regex opened on this line never closed,
 *  so every slash before this index divides. `templates`: the brace depth each open `${` closes at. */
type Lexer = { readonly src: string; readonly out: Token[]; at: number; value: boolean; depth: number; divisionTo: number; readonly templates: number[] };

const lineEnd = (src: string, at: number): number => {
  const nl = src.indexOf('\n', at);
  return nl < 0 ? src.length : nl;
};

const blockEnd = (src: string, at: number): number => {
  const shut = src.indexOf('*/', at + PAIR);
  return shut < 0 ? src.length : shut + PAIR;
};

const nameEnd = (src: string, at: number): number => {
  let i = at;
  while (i < src.length && isNameCode(src.charCodeAt(i))) i += 1;
  return i;
};

/** Past the quote that closes a string opened at `at`, or at its line's end: a quoted string cannot cross one. */
const quotedEnd = (src: string, at: number): number => {
  const quote = src.charCodeAt(at);
  let i = at + 1;
  while (i < src.length) {
    const c = src.charCodeAt(i);
    if (c === quote) return i + 1;
    if (c === NL) return i;
    i += c === BACKSLASH ? PAIR : 1;
  }
  return i;
};

/** A template's text from `at`: past its closing backtick, or past a `${` that opens a substitution. */
const templateEnd = (src: string, at: number): { readonly end: number; readonly opened: boolean } => {
  let i = at;
  while (i < src.length) {
    const c = src.charCodeAt(i);
    if (c === BACKTICK) return { end: i + 1, opened: false };
    if (c === DOLLAR && src.charCodeAt(i + 1) === OPEN_BRACE) return { end: i + PAIR, opened: true };
    i += c === BACKSLASH ? PAIR : 1;
  }
  return { end: i, opened: false };
};

/** Past the flags of a regex opened at `at`, or -1 where its line ends first: then the slash was a division. */
const regexEnd = (src: string, at: number): number => {
  let inClass = false;
  for (let i = at + 1; i < src.length; i += 1) {
    const c = src.charCodeAt(i);
    if (c === NL) return -1;
    if (c === BACKSLASH) i += 1;
    else if (c === OPEN_BRACKET) inClass = true;
    else if (c === CLOSE_BRACKET) inClass = false;
    else if (c === SLASH && !inClass) return nameEnd(src, i + 1);
  }
  return -1;
};

/** A template from `from` on, to its close or into a substitution — whose `}` at this depth reads on in the template. */
const template = (l: Lexer, from: number): void => {
  const { end, opened } = templateEnd(l.src, from);
  l.at = end;
  if (opened) l.templates.push(l.depth);
  l.value = !opened;
};

/** One punctuation character. A `}` ends a block more often than an object, so a slash after it opens a regex. */
const mark = (l: Lexer, c: number): void => {
  l.at += 1;
  if (c === CLOSE_BRACE && l.templates.at(-1) === l.depth) {
    l.templates.pop();
    template(l, l.at);
    return;
  }
  if (c === OPEN_BRACE) l.depth += 1;
  else if (c === CLOSE_BRACE) l.depth -= 1;
  l.out.push({ kind: 'mark', text: String.fromCharCode(c) });
  l.value = c === CLOSE_PAREN || c === CLOSE_BRACKET;
};

const regex = (l: Lexer): void => {
  const end = regexEnd(l.src, l.at);
  if (end >= 0) {
    l.at = end;
    l.value = true;
    return;
  }
  l.divisionTo = lineEnd(l.src, l.at);
  mark(l, SLASH);
};

/** A comment is skipped and leaves `value` as it was; any other slash divides or opens a regex. */
const slash = (l: Lexer): void => {
  const next = l.src.charCodeAt(l.at + 1);
  if (next === SLASH) l.at = lineEnd(l.src, l.at);
  else if (next === STAR) l.at = blockEnd(l.src, l.at);
  else if (l.value || l.at < l.divisionTo) mark(l, SLASH);
  else regex(l);
};

const quoted = (l: Lexer): void => {
  const end = quotedEnd(l.src, l.at);
  l.out.push({ kind: 'string', text: l.src.slice(l.at + 1, end - 1) });
  l.at = end;
  l.value = true;
};

/** A word, or a number — which no statement here reads, so it is not kept; a slash after either divides. */
const word = (l: Lexer): void => {
  const end = nameEnd(l.src, l.at);
  const first = l.src.charCodeAt(l.at);
  const text = l.src.slice(l.at, end);
  l.at = end;
  const numeric = first >= ZERO && first <= NINE;
  if (!numeric) l.out.push({ kind: 'name', text });
  l.value = numeric || !BEFORE_EXPRESSION.has(text);
};

const step = (l: Lexer): void => {
  const c = l.src.charCodeAt(l.at);
  if (c <= SPACE) l.at += 1;
  else if (c === SLASH) slash(l);
  else if (c === QUOTE || c === APOSTROPHE) quoted(l);
  else if (c === BACKTICK) template(l, l.at + 1);
  else if (isNameCode(c)) word(l);
  else mark(l, c);
};

const lex = (src: string): readonly Token[] => {
  const l: Lexer = { src, out: [], at: src.startsWith(BOM) ? 1 : 0, value: false, depth: 0, divisionTo: -1, templates: [] };
  while (l.at < src.length) step(l);
  return l.out;
};

/** A name a statement binds: the module's own name for it, and this file's — null where the file keeps no name it
 *  could use again (a re-export, a module taken whole by a call). */
type Binding = { readonly name: string; readonly local: string | null };
type Found = { readonly refs: { readonly from: string; readonly bound: readonly Binding[] }[]; readonly exports: Set<string> };

const WHOLE: Binding = { name: '*', local: null };

const isName = (t: Token | undefined, text: string): boolean => t?.kind === 'name' && t.text === text;
const isMark = (t: Token | undefined, text: string): boolean => t?.kind === 'mark' && t.text === text;
/** What a `{ … }` list may name: a word, or a string (`"a-b" as c`). */
const isEntry = (t: Token | undefined): t is Token => t?.kind === 'name' || t?.kind === 'string';

const took = (found: Found, from: string, bound: readonly Binding[], next: number): number => {
  found.refs.push({ from, bound });
  return next;
};

/** `(` and a string: the module `import(…)` and `require(…)` take whole. Anything else names no module to read. */
const calledWith = (t: readonly Token[], open: number, found: Found): number => {
  const spec = t[open + 1];
  return isMark(t[open], '(') && spec?.kind === 'string' ? took(found, spec.text, [WHOLE], open + SECOND) : open;
};

/** A `{ … }` list from `at`, each entry as its two names — `a as b` is `a`, then `b` — and `type` read as the reference
 *  it is: where it stops, which is its `}` when the list is one. Anything but an entry, a comma or `as` stops it. */
const listAt = (t: readonly Token[], at: number, each: (first: string, second: string) => void): number => {
  let i = at;
  while (isEntry(t[i]) || isMark(t[i], ',')) {
    const lead = isName(t[i], 'type') && isEntry(t[i + 1]) && !isName(t[i + 1], 'as') ? i + 1 : i;
    const first = t[lead];
    const alias = isName(t[lead + 1], 'as') ? t[lead + SECOND] : undefined;
    if (isEntry(first)) each(first.text, isEntry(alias) ? alias.text : first.text);
    i = isEntry(alias) ? lead + THIRD : lead + 1;
  }
  return i;
};

/** `type` before a clause is a modifier, unless it is the default's own name (`import type from …`). */
const typeModifier = (t: readonly Token[], i: number): boolean => isName(t[i], 'type') && !isName(t[i + 1], 'from') && !isMark(t[i + 1], ',');

/** What a clause from `from` to `to` binds: a default, `* as ns`, a `{ … }` list. */
const bindings = (t: readonly Token[], from: number, to: number): readonly Binding[] => {
  const out: Binding[] = [];
  let i = typeModifier(t, from) ? from + 1 : from;
  while (i < to) {
    const tok = t[i];
    if (isMark(tok, '*')) out.push({ name: '*', local: t[i + SECOND]?.text ?? null });
    else if (isMark(tok, '{')) i = listAt(t, i + 1, (name, local) => out.push({ name, local }));
    else if (tok?.kind === 'name') out.push({ name: 'default', local: tok.text });
    i += isMark(tok, '*') ? THIRD : 1;
  }
  return out;
};

const STOPS: ReadonlySet<string> = new Set(['import', 'export']);
const endsClause = (t: Token | undefined): boolean => t === undefined || t.kind === 'string' || isMark(t, ';') || (t.kind === 'name' && STOPS.has(t.text));

/** `import` and its clause up to `from '…'`. A clause that meets the next import or export, a `;` or a string with no
 *  `from` before it is none — `import x = require(…)` among them, whose `require` is read on its own. */
const clauseAt = (t: readonly Token[], from: number, found: Found): number => {
  let end = from;
  while (!endsClause(t[end])) end += 1;
  const spec = t[end];
  if (spec?.kind !== 'string' || !isName(t[end - 1], 'from')) return from;
  return took(found, spec.text, bindings(t, from, end - 1), end + 1);
};

const importAt = (t: readonly Token[], i: number, found: Found): number => {
  const next = t[i + 1];
  if (isMark(next, '(')) return calledWith(t, i + 1, found);
  if (next?.kind === 'string') return took(found, next.text, [WHOLE], i + SECOND);
  return clauseAt(t, i + 1, found);
};

/** `export { … }`: what it names, and what it passes on when a `from` follows — the module's names, counted once. */
const exportListAt = (t: readonly Token[], open: number, found: Found): number => {
  const pairs: (readonly [string, string])[] = [];
  const close = listAt(t, open + 1, (first, second) => pairs.push([first, second]));
  if (!isMark(t[close], '}')) return open;
  for (const [, second] of pairs) found.exports.add(second);
  const spec = t[close + SECOND];
  if (!isName(t[close + 1], 'from') || spec?.kind !== 'string') return close + 1;
  return took(found, spec.text, pairs.map(([name]) => ({ name, local: null })), close + THIRD);
};

/** `export * from …`, and `export * as ns from …`, which exports `ns`. */
const exportStarAt = (t: readonly Token[], star: number, found: Found): number => {
  const named = isName(t[star + 1], 'as') ? t[star + SECOND] : undefined;
  const at = named === undefined ? star + 1 : star + THIRD;
  const spec = t[at + 1];
  if (!isName(t[at], 'from') || spec?.kind !== 'string') return star;
  if (named !== undefined) found.exports.add(named.text);
  return took(found, spec.text, [WHOLE], at + SECOND);
};

const MODIFIERS: ReadonlySet<string> = new Set(['declare', 'abstract', 'async']);
const DECLARES: ReadonlySet<string> = new Set(['const', 'let', 'var', 'function', 'class', 'interface', 'type', 'enum', 'namespace', 'module']);
const isModifier = (t: readonly Token[], k: number): boolean => (t[k]?.kind === 'name' && MODIFIERS.has(t[k].text)) || (isName(t[k], 'const') && isName(t[k + 1], 'enum'));

/** `export` and a declaration: the name it declares. A destructured one names nothing here, and is read on as code. */
const declarationAt = (t: readonly Token[], at: number, found: Found): number => {
  let k = at;
  while (isModifier(t, k)) k += 1;
  const keyword = t[k];
  if (keyword?.kind !== 'name' || !DECLARES.has(keyword.text)) return at;
  k += isMark(t[k + 1], '*') ? SECOND : 1;
  const named = t[k];
  if (named?.kind !== 'name') return at;
  found.exports.add(named.text);
  return k + 1;
};

const exportAt = (t: readonly Token[], i: number, found: Found): number => {
  const k = isName(t[i + 1], 'type') && isMark(t[i + SECOND], '{') ? i + SECOND : i + 1;
  const tok = t[k];
  if (isMark(tok, '{')) return exportListAt(t, k, found);
  if (isMark(tok, '*')) return exportStarAt(t, k, found);
  if (!isName(tok, 'default')) return declarationAt(t, k, found);
  found.exports.add('default');
  return k + 1;
};

type Reading = { readonly found: Found; readonly counts: Map<string, number> };

/** A member's name (`x.ok`) is the object's, not the module's; a spread (`...ok`) is the name itself. */
const isMember = (t: readonly Token[], i: number): boolean => isMark(t[i - 1], '.') && !isMark(t[i - SECOND], '.');

const readAt = (t: readonly Token[], i: number, r: Reading): number => {
  const tok = t[i];
  if (tok?.kind !== 'name' || isMember(t, i)) return i + 1;
  r.counts.set(tok.text, (r.counts.get(tok.text) ?? 0) + 1);
  if (tok.text === 'import') return importAt(t, i, r.found);
  if (tok.text === 'export') return exportAt(t, i, r.found);
  if (tok.text === 'require') return calledWith(t, i + 1, r.found);
  return i + 1;
};

/** One file's exports and what it reads, in the order it says them. */
export const scanSource = (src: string): Scanned => {
  const t = lex(src);
  const r: Reading = { found: { refs: [], exports: new Set() }, counts: new Map() };
  let i = 0;
  while (i < t.length) i = readAt(t, i, r);
  const uses = (b: Binding): number => (b.local === null ? 1 : (r.counts.get(b.local) ?? 0));
  return { exports: [...r.found.exports], refs: r.found.refs.map((ref) => ({ from: ref.from, names: ref.bound.map((b) => ({ name: b.name, uses: uses(b) })) })) };
};
