// Where a call goes, read off the words it is written in, for the permit that would let it go (R20 review of
// floors-host, rounds 1–4; the owner: the whole class in one pass).
//
// **Two readings, and the difference between them is the design.** `hostsIn` is a host briefy **quotes** back — in a
// lift ("x is fine") and on a card — so it is read only where the line addresses one, and a file, a method or a
// version is never quoted. `destinationsIn` is every word that **could** be where the call goes: a permit lifts a
// call only when it covers those too, and one it does not makes the call a card that cannot name where. Wrong in the
// first costs a sentence; wrong in the second, a lift nobody meant.
//
// **The space: a spelling by the place it stands.** Q is quoted, C is carded, and a blank cell says below why it is safe.
//
// | spelling                                                            | `scheme://`, `//` | before `/`, `:port/` | after `user@` | a bare word |
// |---------------------------------------------------------------------|---|---|---|---|
// | a name — any script and case, `_` and `-` inside, a trailing dot, a last label of letters or `xn--` | Q | Q | Q | C; Q in lower case under a listed TLD |
// | IPv4 in four parts, each decimal, octal or hex                      | Q | Q | Q | C |
// | IPv4 in one to three parts (`3405803781`, `0xCB007105`, `203.0.29957`) | Q | Q at a word's start or after `=` | C | C at a word's start, outside 0.0.0.0/8 |
// | IPv6 in brackets, with a zone or an IPv4 tail                       | Q | Q | Q | C |
// | IPv6 without brackets (`2001:db8::1`)                               |   |   | C | C |
// | one label (`payhost`)                                               | Q |   | Q before `:path` |   |
//
// Before any of it, the shell's own quoting is taken off a word as the shell takes it off (`"evil".example.in`,
// `ev\il.example.in`), a brace group is the words the shell makes of it (`{evil,api}.example.in`), and a scheme written
// with one or three slashes (`http:evil.example.in`) is carded.
//
// **The inverse default** (the security follow-on to that round, 2026-09-15). The table reads the spellings it knows,
// and for four rounds each fix was one more spelling; what a resolver takes is wider than any table. A fullwidth
// full stop (`evil．example．in`) is a dot to IDNA, a zero-width space or a soft hyphen inside a name is nothing to
// it, a combining mark makes another name, curl's own `{a,b}` is two requests, wget decodes `%2e` in a host. So
// where a destination **stands** — after a scheme's slashes, after two at a word's start, after a user's `@` — the
// word is read **whole**, and one the table cannot spell is a destination briefy cannot name: a card, never a lift,
// and never a quote of the half it could read (`evil is fine`). A word ends where a URL's authority ends or at the
// shell's own operators, so `(see https://x.io)` and `https://x.io, https://y.io` are read as before; a scheme whose
// slashes end a quoted word (`"https:/ /evil.example.in/charge"`) is a URL in two halves that one argument carries,
// carded, while a quote or a bracket after the slashes is a string or a pattern (`-d base=https://`, `grep 'https://[^"]*'`). After `user@` **outside a URL** the word
// goes to `getaddrinfo`, which takes no mapping, so a plain-ASCII word the table cannot read there is a version, a
// range or a variable (`pkg@^1.2`, `x@git+https`, `u@$HOST`) and stays as it was; one with a character beyond ASCII
// is carded.
//
// **The blank cells.** IPv6 cannot follow a scheme or stand before a path without brackets: a URL does not parse
// without them. A bare number after `=` is a value (`amount=10.50`), and one inside 0.0.0.0/8 (`30`, `0.5`, `12345678`) is
// an address no packet is sent to. One label before a path is a relative directory in the same spelling (`notes/`),
// and a name with no dot resolves only through this machine's hosts file and search domains, or a top-level domain's
// own record: nobody can register one, so a worker cannot aim one at a server it controls. **Out of reach on purpose**:
// a destination assembled as the line runs (`$HOST`, `$(…)`, a config file, stdin) and one an option redirects
// (`--resolve`, `--connect-to`, `-x`) — read from flags, not spellings, and their own lane.

const reading = (source: string): RegExp => new RegExp(source, 'giu');

const CHAR = String.raw`[\p{L}\p{N}_]`;
/** A name: a first label that starts as a word does — a word starting with `-` is an option to every program here —
 *  and any run of label characters after each dot, since a resolver takes `evil-.example.in` and `_x.example.in`. */
const NAME = String.raw`${CHAR}[\p{L}\p{N}_-]*(?:\.[\p{L}\p{N}_-]+)*`;
const V6 = String.raw`(?:[\da-f]{0,4}:){2,7}(?:[\da-f]{1,4}|(?:\d{1,3}\.){3}\d{1,3})?`;
const HOST = String.raw`(?:${NAME}|\[${V6}(?:%[\w.~-]+)?\])`;
const NUMBER = String.raw`(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+)){0,3}`;
/** Where a word ends: not inside a longer one, not called, and not the front of `t.create`. A trailing dot may follow. */
const END = String.raw`(?![\p{L}\p{N}_(-]|\.[\p{L}\p{N}_-])`;
/** Not a path's segment, a file's `@`, a port's or a line's `:`, a percent-escape's tail — or the tail of a word joined
 *  by a character beyond ASCII the table does not read (`evil‐example.in`): a name it cannot read has no tail. */
const NOT_INSIDE = String.raw`(?<![\p{L}\p{N}_.@/:%-]|[^\p{ASCII}\s])`;
/** What ends a word as a resolver is handed one: a space, a quote, a URL's `/?#`, a port's `:`, the shell's own
 *  operators, and `*` (a pattern's, never a host's). Not `(` — a call is not a word's end, and `END` says so — and not
 *  `[`: `evil[1-2].example.in` is one word, a range curl expands, so a name followed by `[` is not whole. */
const BREAK = String.raw`\s'"/?#:;|&<>(),=\]*` + '`';
/** The whole of a word standing where a destination stands, `@` ending a user's name; a bracket or brace group — an
 *  IPv6 address, a range, a brace group left whole — is part of the word whatever it holds, its commas too. */
const WORD = String.raw`(?:\[[^\]\s'"]*\]|\{[^}\s'"]*\}|[^${BREAK}@\[{])+`;
/** A host is quoted only whole: `https://evil．example．in` quotes nothing, since `evil` is not where it goes. */
const WHOLE = String.raw`(?=\.?(?:[${BREAK}]|$))`;

/** A name whose last label is letters in any script, or punycode (`xn--p1ai`): not `4.17.21`, not `conf.d`. */
const DOTTED = /\.(?:\p{L}{2,}|xn--[a-z\d-]+)$/iu;
/** Extensions no top-level domain is spelled as, so a name ending in one is a file whatever else it could be. Only
 *  names certain never to be delegated: a domain on this list would be a destination nobody reads. */
const FILE_ONLY: ReadonlySet<string> = new Set(['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'json', 'txt', 'yml', 'yaml', 'toml', 'csv', 'xml', 'html', 'css', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'pdf', 'gz', 'tgz', 'lock', 'log', 'env', 'ini']);
/** The top-level domains a **bare** lower-case name is quoted under. Short on purpose — `.py` `.sh` `.md` are domains
 *  too — and a bare name under any other is still carded, never lifted. */
const LISTED: ReadonlySet<string> = new Set(['com', 'net', 'org', 'edu', 'gov', 'io', 'dev', 'app', 'ai', 'co', 'me', 'cloud', 'xyz', 'uk', 'eu', 'us', 'de', 'fr', 'nl', 'ch', 'se', 'jp', 'ca', 'au']);

const lastLabel = (name: string): string => name.slice(name.lastIndexOf('.') + 1).toLowerCase();
const named = (word: string): boolean => DOTTED.test(word) && !FILE_ONLY.has(lastLabel(word));
const listed = (word: string): boolean => named(word) && word === word.toLowerCase() && LISTED.has(lastLabel(word));

const OCTETS = 4;
const OCTET = 256;
const BYTE = 255;
const HEX = 16;
const OCTAL = 8;
const PART = /^(?:0x[\da-f]+|0[0-7]*|[1-9]\d*)$/iu;
const HEX_PREFIX = '0x';
const partOf = (part: string): number => {
  if (part.toLowerCase().startsWith(HEX_PREFIX)) return parseInt(part.slice(HEX_PREFIX.length), HEX);
  return part.startsWith('0') ? parseInt(part, OCTAL) : Number(part);
};

/** The IPv4 address `inet_aton` reads a word as — one to four parts, each decimal, octal or hex, the last filling
 *  what is left — or null. It is how curl, wget and ssh read a numeric host. */
const inetAton = (word: string): number | null => {
  const parts = word.split('.');
  if (parts.length > OCTETS || !parts.every((p) => PART.test(p))) return null;
  const values = parts.map(partOf);
  const last = values.pop() ?? 0;
  const room = OCTET ** (OCTETS - values.length);
  if (values.some((v) => v > BYTE) || last >= room) return null;
  return values.reduce((at, v) => at * OCTET + v, 0) * room + last;
};

/** An address outside 0.0.0.0/8, which no packet is sent to. */
const routable = (word: string): boolean => (inetAton(word) ?? 0) >= OCTET ** (OCTETS - 1);

const V6_WORD = new RegExp(String.raw`^(?:${V6}|\[${V6}(?:%[\w.~-]+)?\])$`, 'iu');
/** Six colons, or a `::`, and a hex digit: never a time (`12:30:45`) or a MAC (`aa:bb:cc:dd:ee:ff`). */
const V6_COLONS = 6;
const v6 = (word: string): boolean => V6_WORD.test(word) && /[\da-f]/iu.test(word) && (word.includes('::') || word.split(':').length > V6_COLONS);

const address = (word: string): boolean => v6(word) || (word.split('.').length === OCTETS && routable(word));
const destination = (word: string): boolean => address(word) || named(word);

/** A spelling the table reads, whole: a name with its optional trailing dot, an IPv6 address in brackets, or a
 *  number `inet_aton` takes. The rows above decide what each is; this only says the word is one of them. */
const SPELLED = new RegExp(String.raw`^(?:${NAME}\.?|\[${V6}(?:%[\w.~-]+)?\]|${NUMBER})$`, 'iu');
const unread = (word: string): boolean => !SPELLED.test(word);
const ASCII = /^[\x20-\x7e]*$/u;
/** A bracket group inside a word — a range curl expands (`evil[1-2].example.in` is `evil1…` and `evil2…`) — or a brace
 *  group the shell pre-read left whole (past `WORDS_AT_MOST`): what runs after the shell is done, so never a name.
 *  An innermost group is enough to say there is one: tried from every opener, a word of openers cost its square. */
const RANGE = /\[[^[\]]*\]|\{[^{}]*\}/u;
/** Unread past what the shell hands over: after `user@`, an ASCII word the table cannot read is a version or a
 *  variable, and a resolver takes no mapping on it — unless it holds a range, which curl expands after the shell is
 *  done. */
const unreadBeyondShell = (word: string): boolean => unread(word) && (!ASCII.test(word) || RANGE.test(word));
/** …and a bare word, or one before a path, is read only when it is dotted like a name (`💩.la`, `evil‐example.in`,
 *  `evil[1-2].example.in/charge`): prose stands bare, a directory stands before a path, and a dotless name resolves
 *  only through this machine's own hosts file — nobody can register one. */
const unreadName = (word: string): boolean => unreadBeyondShell(word) && named(word);

type Shape = readonly [RegExp, (word: string) => boolean];

/** The places a line **addresses** a host, and what a word in each must be to be quoted. */
const ADDRESSED: readonly Shape[] = [
  // After a scheme's two slashes, or two at a word's start, past a user's name: `https://x.io`, `//x.io`, `s3://bucket`.
  [reading(String.raw`(?<=(?:[a-z][a-z\d+.-]*:|^|[\s'"=])\/\/(?:[^\s/?#@'"]*@)?)${HOST}${WHOLE}(?![^\s/?#@]*@)`), () => true],
  // After a user's name and before a path, as scp and rsync write one: `user@host:/srv`, `pi@nas:~/backup`.
  [reading(String.raw`(?<=${CHAR}@)${HOST}(?=:[/~])`), () => true],
  // After a user's name, as git and ssh write one: `git@github.com:org/repo`, `USER@EVIL.EXAMPLE.IN`, never `app@latest`.
  [reading(String.raw`(?<=${CHAR}@)${HOST}${WHOLE}`), destination],
  // Before a port, where one label is a host only as `localhost`: `README:120`, `timeout:3000`, `node:20` are not.
  [reading(String.raw`${NOT_INSIDE}${HOST}(?=\.?:\d{2,5}(?![\p{L}\p{N}_]))`), (w) => address(w) || w === 'localhost'],
  // Before a path, with no scheme, as curl and wget take one: `evil.example.in/charge`, `[2001:db8::1]:443/charge`.
  [reading(String.raw`${NOT_INSIDE}${HOST}(?=\.?(?::\d{2,5})?\/)`), destination],
  // …and a number there at a word's start: `3405803781/charge`, never `$((100000000/2))`.
  [reading(String.raw`(?<=^|[\s'"=])${NUMBER}(?=(?::\d{2,5})?\/)`), routable],
  // A bare lower-case name under a listed top-level domain: `dig api.stripe.com`.
  [reading(String.raw`${NOT_INSIDE}${NAME}${END}`), listed],
];

/** The places a word **could** be the destination, addressed or not. */
const COULD_BE: readonly Shape[] = [
  [reading(String.raw`(?<=^|[^\p{L}\p{N}_.@/:-]|${CHAR}@|[a-z]:\/{0,3})${HOST}${END}`), destination],
  [reading(String.raw`(?<=^|[\s'"]|${CHAR}@)${NUMBER}${END}`), routable],
  [reading(String.raw`(?<=^|[\s'"=]|${CHAR}@)${V6}(?![\p{L}\p{N}_:.-])`), v6],
  // The inverse default: the whole word where a destination stands, when the table cannot read it. After a scheme's
  // one to three slashes or two at a word's start, past a user's name: `https://evil．example．in`, `https://{a,b}.x`.
  [reading(String.raw`(?<=(?:[a-z][a-z\d+.-]*:\/{1,3}|(?:^|[\s'"=])\/\/)(?:[^\s/?#@'"]*@)?)${WORD}(?![^\s/?#'"]*@)`), unread],
  // A URL in two halves inside one quoted word (`"https:/ /evil.example.in/charge"`): what a lenient client would join, the
  // shell hands over as one argument. Unquoted, the shell has made it two words that each go nowhere, and `echo https://`
  // is a string.
  [reading(String.raw`(?<=['"])[a-z][a-z\d+.-]*:\/{1,3}(?=\s)`), () => true],
  // After a user's name, up to the `:` of a path (`USER@EVIL‐EXAMPLE.IN`), and at a word's start — bare, or before a
  // path or a port with no scheme, as curl takes one — dotted like a name (`💩.la`, `evil‐example.in/charge`).
  [reading(String.raw`(?<=${CHAR}@)${WORD}`), unreadBeyondShell],
  [reading(String.raw`(?<=^|[\s'"=])${WORD}${WHOLE}`), unreadName],
];

/** The line as a resolver reads a name in it (UTS #46): compatibility-normalised, so a fullwidth letter is its letter
 *  and `．` is `.`; the ideographic full stop a dot; and the code points it ignores inside a name — a soft hyphen, the
 *  zero-width space and joiners, the word joiner, a byte-order mark, variation selectors — gone. So `evil．example．in`
 *  and `api.stripe.com​.evil.in` are read as the names the request goes to, and quoted as those. */
const STOP = /。/gu;
const IGNORED = /[­͏᠋-᠍​-‍⁠︀-️﻿]/gu;
const asAResolverReads = (text: string): string => text.normalize('NFKC').replace(STOP, '.').replace(IGNORED, '');

/** The alternatives of a word's first balanced brace group, each with the rest of the word around it — or null when
 *  the word has none. An unbalanced brace is left as bash leaves it. */
const groupOf = (word: string): readonly string[] | null => {
  const open = word.indexOf('{');
  if (open < 0) return null;
  const commas: number[] = [];
  let depth = 0;
  let close = -1;
  for (let at = open; at < word.length && close < 0; at++) {
    const c = word[at];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) close = at; }
    else if (c === ',' && depth === 1) commas.push(at);
  }
  if (close < 0) return null;
  const cuts = [open, ...commas, close];
  return cuts.slice(0, -1).map((from, i) => `${word.slice(0, open)}${word.slice(from + 1, cuts[i + 1])}${word.slice(close + 1)}`);
};

/** The most words one word may become. Two groups multiply, so a line can be written that bash would choke on; this
 *  runs in the daemon on every outward request, so past this the word is left whole — and a whole word holding a
 *  brace group is unread (`RANGE`), a card, never a lift (R20 review round 2, delete-90: `{a,b}` × 20 took 7.7 s and
 *  958 MB). No one writes sixty-four alternatives by hand. */
const WORDS_AT_MOST = 64;

/** The words bash makes of one word's brace groups, in bash's order — the first group first, then each result's
 *  first group: `{evil,api}.x` is `evil.x api.x`, `{a,{b,c}}.x` three words, `{a,b}{c,d}` four, `ev{i}l` one — and
 *  curl reads a quoted URL the same way (R20 review of the inverse floor, delete-90: proved on this machine, the
 *  shell's own reading, not curl's alone). */
const bracesOf = (word: string): readonly string[] => {
  const words = [word];
  for (let at = 0; at < words.length;) {
    const group = groupOf(words[at] ?? '');
    if (group === null) at++;
    else words.splice(at, 1, ...group);
    if (words.length > WORDS_AT_MOST) return [word];
  }
  return words;
};
/** Every run between blanks and quote characters, expanded. A group wholly inside quotes expands too — bash's
 *  literal, but curl's own glob on a quoted URL, which is what reaches it (`'{evil,api}.example.in'` is two names);
 *  `'{"a":1}'` survives because its inner quotes split the run. */
const bracesExpanded = (text: string): string => text.replace(/[^\s'"]+/gu, (word) => bracesOf(word).join(' '));

/** The line as the shell hands its words over: a brace group expanded, quotes spliced into a word and a backslash
 *  before a name's character taken off, so `{evil,api}.example.in`, `"evil".example.in` and `ev\il.example.in` are read
 *  as the `evil.example.in` curl is given. A run of backslashes is taken from its first: tried from each, 20k of them
 *  before a blank cost the square of the run (row 41). */
const asTheShellReads = (text: string): string =>
  bracesExpanded(text).replace(/(['"])([\p{L}\p{N}_.-]*)\1/gu, '$2').replace(/(?<!\\)\\+(?=[\p{L}\p{N}_.-])/gu, '');

/** Every word one reading finds, in the order the line names them, each once. */
const read = (shapes: readonly Shape[], text: string): readonly string[] => {
  const line = asTheShellReads(asAResolverReads(text));
  const found = shapes.flatMap(([shape, fits]) => [...line.matchAll(shape)].filter((m) => fits(m[0])));
  return [...new Set(found.sort((a, b) => a.index - b.index).map((m) => m[0]))];
};

/** Every host the line addresses, in order: what a lift and a card may quote. */
export const hostsIn = (text: string): readonly string[] => read(ADDRESSED, text);

/** Every word the line names that could be where it goes: what a permit must cover before it lifts. */
export const destinationsIn = (text: string): readonly string[] => read(COULD_BE, text);

/** **This machine, by its name**: the hosts a page on loopback is served from. One set for the page fence
 *  (`workers/browser.ts`), a goal's scope (`drive/scope.ts`) and the reading of what a click can change: a page on
 *  this machine is the task's own app, and its state is the diff. */
const LOOPBACK: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
export const isLoopback = (host: string): boolean => LOOPBACK.has(host.toLowerCase());
/** The same, asked of a URL: false for a URL that does not parse. */
export const isLoopbackUrl = (url: string): boolean => {
  try {
    return isLoopback(new URL(url).hostname);
  } catch {
    return false;
  }
};
