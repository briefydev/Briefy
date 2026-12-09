// **Where a throw stands for a changed place** (the owner's quality rule, 2026-10-16; task #444's review). The throw-probe
// (`throw-probe.ts`) reads zero hits as proof that a failing test never ran the change, and that holds only where every
// changed place had a throw that runs before its code can: a line added, a cut where old lines were taken out. Planted
// only before lines that began a plain statement, an `export const`, an object literal's entry, a function's head or a
// closing brace took none, and a red the change broke was taken as unrelated.
//
// So each changed place is climbed to the statement it belongs to — out of a multi-line expression, an object literal or
// a class body — and the throw goes before that statement where one may stand, or else first in the nearest block around
// it that it opens. A place no throw can stand for is said as missed, and one miss makes a zero prove nothing. A blank
// line, a comment and a type-only line run nothing and need none, nor does any line of a type, an interface or a
// type-only import that spans several (S174): TypeScript erases them. Static imports run before the module's body, so no
// throw in it stands for them: they are missed.
//
// The source is read line by line, strings, templates, regexes and comments taken out of what is counted, so no line
// ever moves and no brace inside a string opens anything.

/** The changed places of one path at the head: the new numbers of the lines it adds, and of the line each cut of old
 *  lines now stands before — one past the last line where the cut took the file's end. */
export type Changed = { readonly added: readonly number[]; readonly cut: readonly number[] };

const GIT = 'diff --git ';
const A_SIDE = 'a/';
const B_SIDE = ' b/';
/** The head's path; git ends it with a tab where it holds a space. */
const FILE = /^\+\+\+ b\/(.+?)\t?$/u;
const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

/** A header's path: `a/p b/p` read as `p`, spaces in it and all; anything else as it stands. */
const headerPath = (rest: string): string => {
  for (let i = rest.indexOf(B_SIDE); i !== -1; i = rest.indexOf(B_SIDE, i + 1)) {
    const p = rest.slice(A_SIDE.length, i);
    if (rest.startsWith(A_SIDE) && rest.slice(i + B_SIDE.length) === p) return p;
  }
  return rest;
};

type Places = { added: number[]; cut: number[] };
type Reading = { readonly lines: Map<string, Places>; readonly paths: string[]; into: Places | null; header: boolean; at: number };

/** A hunk's head: where its new lines start, and the cut it makes where it takes old lines out. */
const hunk = (r: Reading, m: RegExpExecArray): void => {
  r.header = false;
  r.at = Number(m[2]);
  if (m[1] !== '0') r.into?.cut.push(m[3] === '0' ? r.at + 1 : r.at);
};

const step = (r: Reading, line: string): void => {
  if (line.startsWith(GIT)) {
    r.paths.push(headerPath(line.slice(GIT.length)));
    [r.header, r.into] = [true, null];
    return;
  }
  const file = r.header ? FILE.exec(line)?.[1] : undefined;
  if (file !== undefined) {
    r.into = { added: [], cut: [] };
    r.lines.set(file, r.into);
    return;
  }
  const m = HUNK.exec(line);
  if (m !== null) hunk(r, m);
  else if (!r.header && r.into !== null && line.startsWith('+')) {
    r.into.added.push(r.at);
    r.at += 1;
  }
};

/** What a `git diff -U0 --no-renames` changes: the places in each path the head still has, and every path it touches —
 *  a deleted one, a binary one and one that only changed its mode included, though none has a place to plant in. */
export const changedLines = (diff: string): { readonly lines: ReadonlyMap<string, Changed>; readonly paths: readonly string[] } => {
  const r: Reading = { lines: new Map(), paths: [], into: null, header: false, at: 0 };
  for (const line of diff.split('\n')) step(r, line);
  return { lines: r.lines, paths: r.paths };
};

/** What a bracket opened: a block, a switch's body, anything else in braces (an object, a class body, a type), a paren
 *  or square bracket, a template, a template's `${`. */
type Kind = 'block' | 'switch' | 'other' | 'paren' | 'tpl' | 'interp';
type Opener = { readonly line: number; readonly kind: Kind };
type Mode = 'code' | 'tpl' | 'note';
/** One line, read: `code`, its code with strings and comments out, trimmed; `at`, what it began inside; `open`, what was
 *  open as it began; `low`, how many of those stayed open through it; `shut`, what is open as it ends. */
type Line = { readonly raw: string; readonly code: string; readonly at: Mode; readonly open: readonly Opener[]; readonly low: number; readonly shut: readonly Opener[] };
type Scan = { mode: Mode; readonly stack: Opener[]; low: number; code: string; line: number };

/** The brace a block opens with: after `)` (a return type allowed), `=>`, `else`, `try`, `finally`, `do` or `catch`. */
const BLOCK = /(?:\)|=>|\b(?:else|try|finally|do|catch))$/u;
const TYPED = /\)\s*:[^=;{}()]+$/u;
const SWITCH = /\bswitch\s*\(.*\)$/u;
const kindOf = (before: string): Kind => {
  const at = before.trimEnd();
  if (/\bclass\b/u.test(at)) return 'other';
  if (SWITCH.test(at)) return 'switch';
  return BLOCK.test(at) || TYPED.test(at) ? 'block' : 'other';
};

/** What a `/` that starts a regex follows; after anything else it divides. */
const REGEX_AFTER = /(?:^|[(,=:[!&|?{};+\-*%~^]|\b(?:return|typeof|case|do|else|in|of|void|yield|await|delete|throw|new|instanceof))$/u;
const OPENS = new Set(['(', '[', '{']);
const CLOSES = new Set([')', ']', '}']);
/** A backslash and the character it escapes. */
const ESCAPED = 2;

const pop = (s: Scan): void => {
  const o = s.stack.pop();
  s.low = Math.min(s.low, s.stack.length);
  if (o?.kind === 'interp') s.mode = 'tpl';
};

/** Where a string that opens at `i` ends: past its closing quote, or the line's end. */
const quoteEnd = (t: string, i: number): number => {
  for (let j = i + 1; j < t.length; j += 1) {
    if (t.charAt(j) === '\\') j += 1;
    else if (t.charAt(j) === t.charAt(i)) return j + 1;
  }
  return t.length;
};

/** Where a regex that opens at `i` ends: past its closing slash, a slash in a class `[…]` not one. */
const regexEnd = (t: string, i: number): number => {
  let inClass = false;
  for (let j = i + 1; j < t.length; j += 1) {
    const c = t.charAt(j);
    if (c === '\\') j += 1;
    else if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) return j + 1;
  }
  return t.length;
};

/** A comment, a string, a template or a regex starting at `i`: how much of the line it takes, 0 where none starts. */
const skipped = (s: Scan, t: string, i: number): number => {
  const two = t.slice(i, i + ESCAPED);
  if (two === '//') return t.length - i;
  if (two === '/*') {
    s.mode = 'note';
    return two.length;
  }
  const c = t.charAt(i);
  if (c === '`') {
    s.stack.push({ line: s.line, kind: 'tpl' });
    s.mode = 'tpl';
  }
  const end = c === "'" || c === '"' ? quoteEnd(t, i) : c === '/' && REGEX_AFTER.test(s.code.trimEnd()) ? regexEnd(t, i) : c === '`' ? i + 1 : i;
  if (end > i) s.code += "''";
  return end - i;
};

const inCode = (s: Scan, t: string, i: number): number => {
  const skip = skipped(s, t, i);
  if (skip > 0) return skip;
  const c = t.charAt(i);
  if (OPENS.has(c)) s.stack.push({ line: s.line, kind: c === '{' ? kindOf(s.code) : 'paren' });
  else if (CLOSES.has(c)) pop(s);
  s.code += c;
  return 1;
};

const inTpl = (s: Scan, t: string, i: number): number => {
  if (t.charAt(i) === '\\') return ESCAPED;
  if (t.startsWith('${', i)) {
    s.stack.push({ line: s.line, kind: 'interp' });
    s.mode = 'code';
    return ESCAPED;
  }
  if (t.charAt(i) === '`') {
    pop(s);
    s.mode = 'code';
  }
  return 1;
};

const inNote = (s: Scan, t: string, i: number): number => {
  const end = t.indexOf('*/', i);
  if (end === -1) return t.length - i;
  s.mode = 'code';
  return end + ESCAPED - i;
};

const STEP: Readonly<Record<Mode, (s: Scan, t: string, i: number) => number>> = { code: inCode, tpl: inTpl, note: inNote };

const scan = (text: string): readonly Line[] => {
  const s: Scan = { mode: 'code', stack: [], low: 0, code: '', line: 0 };
  return text.split('\n').map((raw, n) => {
    const [at, open] = [s.mode, [...s.stack]];
    [s.line, s.low, s.code] = [n, open.length, ''];
    for (let i = 0; i < raw.length; i += STEP[s.mode](s, raw, i));
    return { raw, code: s.code.trim(), at, open, low: s.low, shut: [...s.stack] };
  });
};

/** A line that starts a statement a `throw` may stand before. Static `import` and `export {`/`export *` do not: they run
 *  before the module's body. */
const STATEMENT =
  /^(?:(?:export\s+(?:default\s+)?)?(?:const|let|var|class|abstract\s+class|enum|(?:async\s+)?function)\b|export\s+default\b|(?:return|throw|if|for|while|do|switch|try|await|yield|new|delete|void|break|continue)\b|this\.|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*(?:\(|[-+*/%&|^]?=(?!=)|\+\+|--|\[))/u;
const FUNC = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\b/u;
/** A line that is all type, which runs nothing: a declaration, an interface, a type alias, a type-only import. */
const TYPE_ONLY = /^(?:(?:export\s+)?(?:declare\s|interface\s|type\s+[A-Za-z_$])|(?:import|export)\s+type\b)/u;
/** A line after which the next one starts a statement of its own. */
const ENDS = /[;{}]$|^(?:case\b.*|default\s*):$/u;
/** A line whose end asks for more, so the next one goes on its statement however it starts: `type T =`, `A |`. */
const CARRIES = /(?:[=|&,<?:.]|\b(?:extends|keyof|typeof|infer|as|satisfies|is))$/u;
/** A function head that runs code of its own before its body: a default, a destructured parameter. */
const HEAD_RUNS = /[[{=]/u;

const blank = (l: Line | undefined): boolean => l?.code === '' && l.at !== 'tpl';
/** A nested function declaration is hoisted: a throw before it does not run before a call of it. */
const standsBefore = (l: Line): boolean => l.at === 'code' && STATEMENT.test(l.code) && (l.open.length === 0 || !FUNC.test(l.code));

/** What statements stand in: a block, a switch's body. */
const HOLDS: ReadonlySet<Kind> = new Set(['block', 'switch']);

/** The opener of the outermost bracket line `l` closes, or of the bracket it is in where that holds no statements. */
const enclosing = (l: Line): number | undefined => {
  const closed = l.open[l.low];
  if (closed !== undefined) return closed.line;
  const inner = l.open.at(-1);
  return inner === undefined || HOLDS.has(inner.kind) ? undefined : inner.line;
};

/** The line `i` belongs to, a step up: the line `enclosing` says, or the line above where that did not end a
 *  statement; null where `i` starts one. */
const up = (ls: readonly Line[], i: number): number | null => {
  const l = ls[i];
  if (l === undefined) return null;
  const opener = enclosing(l);
  if (opener !== undefined) return opener;
  let p = i - 1;
  while (p >= 0 && blank(ls[p])) p -= 1;
  return p < 0 || ENDS.test(ls[p]?.code ?? '') ? null : p;
};

/** The line the statement that holds line `i` starts on. Climbed, never recursed: code without semicolons climbs far. */
const cover = (ls: readonly Line[], i: number): number => {
  let j = i;
  for (let n = up(ls, j); n !== null; n = up(ls, j)) j = n;
  return j;
};

/** Line `j` starts a statement of its own, the climb to `n` a step to the line above. A line the one above `CARRIES`
 *  into starts none, however it reads: `Values[` under `type T =` is the alias's indexed access. */
const startsOwn = (ls: readonly Line[], j: number, n: number): boolean => {
  const at = ls[j];
  return at !== undefined && enclosing(at) === undefined && STATEMENT.test(at.code) && !CARRIES.test(ls[n]?.code ?? '');
};

/** Line `i` runs nothing for being type: it is in a type's brackets, or goes on a type's statement — a union's member,
 *  an `extends`, a generic's argument — without starting one of its own. Climbed as `cover` climbs: a step out of a
 *  bracket starts nothing, so a member `size(): number;` in a brace opened past the `interface` line stays type, but a
 *  step to the line above from one that `startsOwn` leaves it code. */
const inType = (ls: readonly Line[], i: number): boolean => {
  const l = ls[i];
  if (l === undefined) return false;
  if (l.open.some((o) => TYPE_ONLY.test(ls[o.line]?.code ?? ''))) return true;
  let j = i;
  for (let n = up(ls, j); n !== null; n = up(ls, j)) {
    if (startsOwn(ls, j, n)) return false;
    j = n;
  }
  return j !== i && TYPE_ONLY.test(ls[j]?.code ?? '');
};

type Site = { readonly at: number; readonly how: 'before' | 'entry' };

/** A block whose opening brace ends its line, a throw put after it running first in the block. */
const entryFits = (ls: readonly Line[], o: Opener): boolean => {
  const l = ls[o.line];
  return o.kind === 'block' && l !== undefined && l.code.endsWith('{') && l.raw.trimEnd().endsWith('{') && l.shut.at(-1) === o;
};

/** The throws for a statement starting on line `k`, or null where none stands before it. A function at the top is
 *  hoisted, so it takes a throw first in its body as well, for a call that runs before its line does. */
const sitesAt = (ls: readonly Line[], k: number): readonly Site[] | null => {
  const l = ls[k];
  if (l === undefined || !standsBefore(l)) return null;
  const before: Site = { at: k, how: 'before' };
  if (l.open.length > 0 || !FUNC.test(l.code)) return [before];
  const body = l.shut.at(-1);
  return body?.line === k && entryFits(ls, body) && !HEAD_RUNS.test(l.code.slice(0, -1)) ? [before, { at: k, how: 'entry' }] : null;
};

/** The nearest bracket around that a throw can stand for: first in the block, or before the statement that holds it. */
const outward = (ls: readonly Line[], open: readonly Opener[]): readonly Site[] | null => {
  for (const o of [...open].reverse()) {
    if (entryFits(ls, o)) return [{ at: o.line, how: 'entry' }];
    const sites = sitesAt(ls, cover(ls, o.line));
    if (sites !== null) return sites;
  }
  return null;
};

/** The throws for the statement holding line `i`: null where none can stand. */
const holding = (ls: readonly Line[], i: number): readonly Site[] | null => {
  const k = cover(ls, i);
  return sitesAt(ls, k) ?? outward(ls, ls[k]?.open ?? []);
};

/** The throws for an added line `i` (zero-based): none needed where it runs nothing. */
const forLine = (ls: readonly Line[], i: number): readonly Site[] | null => {
  const l = ls[i];
  if (l === undefined || blank(l) || (l.at === 'code' && TYPE_ONLY.test(l.code)) || inType(ls, i)) return [];
  return holding(ls, i);
};

/** The throws for the last statement at the top that takes any, or null where none does. */
const lastTop = (ls: readonly Line[]): readonly Site[] | null => {
  for (let k = ls.length - 1; k >= 0; k -= 1) {
    const sites = ls[k]?.open.length === 0 && cover(ls, k) === k ? sitesAt(ls, k) : null;
    if (sites !== null) return sites;
  }
  return null;
};

/** The throws for a cut before line `n` (one-based): whatever holds the next line with code, as the cut code ran just
 *  before it; past the file's end, the last statement at the top. A cut inside a type took out no code. */
const forCut = (ls: readonly Line[], n: number): readonly Site[] | null => {
  let j = n - 1;
  while (j < ls.length && blank(ls[j])) j += 1;
  const l = ls[j];
  if (l === undefined) return lastTop(ls);
  return inType(ls, j) ? [] : holding(ls, j);
};

/** The marker in two halves, joined only when the planted code runs: a syntax error that prints the source never fakes
 *  a hit. */
const throwAt = (where: string): string => `throw new Error('briefy-throw' + '-probe:' + ${JSON.stringify(where)});`;

/** `text` with a throw for each changed place that can take one, every line where it was: `at`, the lines that took a
 *  throw (one-based); `missed`, the changed places none could stand for, by the numbers `changed` gave. */
export const planted = (text: string, path: string, changed: Changed): { readonly text: string; readonly at: readonly number[]; readonly missed: readonly number[] } => {
  const ls = scan(text);
  const sites: Site[] = [];
  const missed = new Set<number>();
  const take = (n: number, found: readonly Site[] | null): void => {
    if (found === null) missed.add(n);
    else sites.push(...found);
  };
  for (const n of changed.added) take(n, forLine(ls, n - 1));
  for (const n of changed.cut) take(n, forCut(ls, n));
  const out = ls.map((l, k) => {
    const marker = throwAt(`${path}:${String(k + 1)}`);
    const indent = /^\s*/u.exec(l.raw)?.[0] ?? '';
    const head = sites.some((s) => s.at === k && s.how === 'before') ? `${indent}${marker} ${l.raw.slice(indent.length)}` : l.raw;
    return sites.some((s) => s.at === k && s.how === 'entry') ? `${head.trimEnd()} ${marker}` : head;
  });
  return { text: out.join('\n'), at: [...new Set(sites.map((s) => s.at + 1))].sort((a, b) => a - b), missed: [...missed] };
};
