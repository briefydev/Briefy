// What the composer takes of the files pasted or dropped on it, before any is read: PNG and JPEG pictures, as many as a
// line carries and as large as the panel's socket takes (`src/browser/sizes.ts`). What it leaves is said, by name.
import type { SentImage, ToPanel } from '../src/browser/protocol.js';
import { LOCAL_PICTURE_CHARS, PICTURES_PER_LINE } from '../src/browser/sizes.js';

/** A file as the page is given it. */
export type Offered = { readonly name: string; readonly type: string; readonly size: number };
const KINDS: readonly string[] = ['image/png', 'image/jpeg'] satisfies readonly SentImage['mediaType'][];
const BYTES_PER_MB = 1_048_576;
const BASE64_IN = 3;
const BASE64_OUT = 4;
/** The number a second picture of one name takes. */
const SECOND = 2;

/** How many base64 characters a file of `bytes` becomes. */
export const charsOf = (bytes: number): number => Math.ceil(bytes / BASE64_IN) * BASE64_OUT;
const inWords = (names: readonly string[]): string => (names.length === 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`);
const were = (names: readonly string[]): string => `${inWords(names)} ${names.length === 1 ? 'was' : 'were'} not added`;
/** The whole of a line's pictures in megabytes of files, as a person counts them. */
const MOST_MB = Math.floor((LOCAL_PICTURE_CHARS / BASE64_OUT) * BASE64_IN / BYTES_PER_MB);

/** The files taken, given `held` base64 characters in `count` pictures already, and the words for those left. */
export const takes = <F extends Offered>(offered: readonly F[], held: { readonly count: number; readonly chars: number }): { readonly taken: readonly F[]; readonly refused: string | null } => {
  const taken: F[] = [], kind: string[] = [], large: string[] = [];
  let count = held.count, chars = held.chars, over = 0;
  for (const f of offered) {
    if (!KINDS.includes(f.type)) kind.push(f.name);
    else if (count >= PICTURES_PER_LINE) over += 1;
    else if (chars + charsOf(f.size) > LOCAL_PICTURE_CHARS) large.push(f.name);
    else {
      taken.push(f);
      count += 1;
      chars += charsOf(f.size);
    }
  }
  const said = [
    kind.length === 0 ? '' : `${were(kind)}: only PNG and JPEG pictures can be added here. Drop other files on the chat in the terminal.`,
    over === 0 ? '' : `${over === 1 ? 'One picture was' : `${String(over)} pictures were`} not added: a line carries at most ${String(PICTURES_PER_LINE)} pictures.`,
    large.length === 0 ? '' : `${were(large)}: one line's pictures together can be at most ${String(MOST_MB)} MB.`,
  ].filter((s) => s !== '');
  return { taken, refused: said.length === 0 ? null : said.join(' ') };
};

/** Whether the daemon on this connection takes pictures: it says so first (`takes`), so anything else heard before it
 *  is a daemon that drops them. */
export type Sign = 'unknown' | 'takes' | 'drops';
export const signAfter = (now: Sign, heard: ToPanel['type']): Sign => (heard === 'takes' ? 'takes' : now === 'unknown' ? 'drops' : now);
/** Why pictures were not added where the daemon drops them. */
export const notTaken = (names: readonly string[]): string => `${were(names)}: this Briefy does not take pictures from the side panel yet. Updating Briefy does.`;

/** What a picture is called beside those held: a pasted one has no name of its own, and a second of a name is numbered. */
export const nameFor = (held: readonly string[], given: string | null): string => {
  const base = given ?? 'pasted picture';
  let name = base;
  for (let n = SECOND; held.includes(name); n += 1) name = `${base} ${String(n)}`;
  return name;
};

/** The line as it is sent: the words typed, or the pictures' names where it has none. */
export const lineOf = (typed: string, names: readonly string[]): string => (typed === '' ? names.join(', ') : typed);

/** Whether a turn's line is the line sent: the daemon adds a mention of each picture kept after the words
 *  (`sent-pictures.ts`). */
export const isSentAs = (sent: { readonly input: string; readonly pictured?: true }, input: string): boolean => input === sent.input || (sent.pictured === true && input.startsWith(`${sent.input} @`));
