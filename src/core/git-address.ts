// **A remote's address as it is shown and logged**: without what may hold a sign-in. It says where a push goes and never
// tells two addresses apart: that takes the address as git has it.
import { piecesOf } from './shell-pieces.js';
import { scan } from './shell-scan.js';
import { shellQuoted } from './shell-word.js';

/** Between a transport helper's name and the address it takes (`gitremote-helpers(7)`), and after a scheme. */
const HELPER = '::', SCHEME = '://';
/** The schemes whose user is the account the address goes to, as in `user@host:path`, and no part of a secret. */
const KEEPS_USER: ReadonlySet<string> = new Set(['ssh:', 'git+ssh:', 'ssh+git:']);
/** The schemes whose address may end in a query and a fragment, either of which can hold a key; elsewhere `?` and `#` are part of the path. */
const WEB: ReadonlySet<string> = new Set(['http:', 'https:']);

/** What is taken out of an address: the sign-in alone, or all that may hold one. */
type Hides = 'sign-in' | 'all';
const without = (url: URL, hides: Hides): string => {
  if (!KEEPS_USER.has(url.protocol)) url.username = '';
  url.password = '';
  if (hides === 'all' && WEB.has(url.protocol)) [url.search, url.hash] = ['', ''];
  return url.href;
};
/** Null where the address cannot be read, so whether it holds a password cannot be told. A path, and `host:path` with its
 *  user, are no URL and hold none. */
export const shownAddress = (address: string, hides: Hides = 'all'): string | null => {
  const at = address.indexOf(HELPER), helper = address.slice(0, Math.max(at, 0));
  if (helper !== '' && !helper.includes('/')) {
    const inner = shownAddress(address.slice(at + HELPER.length), hides);
    return inner === null ? null : `${helper}${HELPER}${inner}`;
  }
  if (!URL.canParse(address)) return address.includes(SCHEME) ? null : address;
  const url = new URL(address), said = url.href, shown = without(url, hides);
  return shown === said ? address : shown;
};

/** Where an address starts in a word: its scheme, with any transport helper's name before it, or what stands for one. */
const STARTS = /(?<![\w+.:-])(?=(?:[\w.-]+::)*[a-z][\w+.-]*:\/\/|address-not-shown)/iu;
/** An address that may hold a sign-in: what its scheme names, up to its path, has a `:` or an `@`. And one of the web that
 *  has a query or a fragment. */
const SIGNED = /:\/\/[^/?#]*[:@]/u, ASKS = /https?:\/\/[^/?#][^?#]*[?#]/iu;
const mayHold = (part: string, hides: Hides): boolean => SIGNED.test(part) || (hides === 'all' && ASKS.test(part));
/** What stands for an address that cannot be read. */
export const NOT_SHOWN = 'address-not-shown';
/** Whether a text may hold an address, or what stands for one. */
const names = (text: string): boolean => text.includes(SCHEME) || text.includes(NOT_SHOWN);
/** What an address becomes: itself, where it stays. */
type Each = (address: string) => string;
/** `raw`, which spells what `said` reads as, with each part of `said` as `each` has it; null where one that changes is not
 *  spelled there as it reads. */
const partsAs = (raw: string, said: string, each: Each): string | null => {
  let done = '', rest = raw;
  for (const part of said.split(STARTS)) {
    const to = each(part), at = rest.indexOf(part);
    if (at < 0 && to !== part) return null;
    if (at < 0) continue;
    done += rest.slice(0, at) + to;
    rest = rest.slice(at + part.length);
  }
  return done + rest;
};
const BLANK = /\s/u;
/** A word of a shell line, as it is typed (`raw`) and as its program reads it (`said`): one that holds a line of its own is
 *  read as that line. It stays as typed but for the addresses in it. */
const wordAs = (raw: string, said: string, each: Each): string => {
  if (!names(said)) return raw;
  if (raw !== said && BLANK.test(said) && said.search(STARTS) !== 0) {
    const inner = addressesAs(said, each);
    return inner === said ? raw : raw.includes(said) ? raw.replace(said, () => inner) : shellQuoted(inner);
  }
  return partsAs(raw, said, each) ?? shellQuoted(said.split(STARTS).map(each).join(''));
};
/** A command, or a sentence that quotes one, with each address in it as `each` has it. Its words are the shell's; a comment
 *  and a heredoc's body are read word by word as text. */
const addressesAs = (text: string, each: Each): string => {
  if (!names(text)) return text;
  const { heredocs } = scan(text), words = piecesOf(text).filter((p) => p.kind === 'word' && !heredocs.some((h) => p.from < h.end && p.to > h.body));
  const plain = (between: string): string => between.replace(/\S+/gu, (word) => wordAs(word, word, each));
  return [...words.map((w, i) => plain(text.slice(words[i - 1]?.to ?? 0, w.from)) + wordAs(text.slice(w.from, w.to), w.said, each)), plain(text.slice(words.at(-1)?.to ?? 0))].join('');
};
const shownAs = (hides: Hides): Each => (part) => (mayHold(part, hides) ? shownAddress(part, hides) ?? NOT_SHOWN : part);
/** `text` with every address in it as `shownAddress` has it, and none left that cannot be read. A query is part of what a
 *  command does, so it goes only where the caller asks for that. */
export const signInsHidden = (text: string, hides: Hides = 'sign-in'): string => addressesAs(text, shownAs(hides));
/** `edited`, a person's edit of `command` as it was shown to them, with each address they left as it was shown put back as
 *  `command` has it. One they changed stays as they typed it, and so does one that stood for two. */
export const signInsBack = (edited: string, command: string, hides: Hides): string => {
  const shown = shownAs(hides), was = new Map<string, string | null>();
  addressesAs(command, (part) => { const to = shown(part), before = was.get(to); was.set(to, before === undefined || before === part ? part : null); return part; });
  return addressesAs(edited, (part) => was.get(part) ?? part);
};
