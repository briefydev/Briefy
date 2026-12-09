// A line's page, loaded before its goal (`preopened.ts`): the person sends a line that names an address, and while the
// front's model is still reading it, the front's own tab starts loading that address — on the person's own browser
// only, connected now, never a question and never a window of Briefy's own. **Only for a line that asks for that page, and an
// address whose load changes nothing** (2026-11-24): a one-time link in a bug report was used up as the person, and a script's
// name, `gate.sh`, was a visit to somebody's site. Anything else is opened when the front asks for it. A line that turns out
// to need no browser leaves a tab loaded in the background, as the front's tab always stays where it was last left.
import { attempt } from '../core/result.js';
import { addressIn } from '../drive/scope.js';
import { browserBackends } from './backend.js';
import { preopen } from './read.js';

/** The front's own caller (T42): the tab its reads and goals run in. */
export const FRONT_CALLER = 'front';

/** A word that asks for a page, at most this many words before its address. */
const ASKS: ReadonlySet<string> = new Set(['open', 'visit', 'read', 'go', 'check', 'browse', 'show', 'view', 'see', 'load', 'summarize', 'summarise']);
const NEAR_WORDS = 4;
/** A bare name whose ending is a file's or a program's as much as a site's. */
const FILE_LIKE = /\.(?:sh|in|app|me|ai)$/iu;
/** A path that acts as whoever opens it, by its words or by a part long enough to be a key. */
const ACTS = /invit|reset|verif|confirm|unsubscribe|log-?out|sign-?out|sign-?in|log-?in|magic|token|auth|accept|activat|delete|callback/iu;
const KEY_CHARS = 20;

/** Whether loading this address only reads it: no query, no fragment, no login in it, and no path that acts. */
const onlyReads = (address: string): boolean => {
  const read = attempt(() => new URL(address));
  if (!read.ok) return false;
  const { username, password, search, hash, pathname } = read.value;
  const keyed = pathname.split('/').some((part) => part.length >= KEY_CHARS && /\d/u.test(part));
  return [username, password, search, hash].every((part) => part === '') && !ACTS.test(pathname) && !keyed;
};

/** The address this line asks to have opened, or null. */
export const pageAsked = (line: string): string | null => {
  const url = addressIn(line);
  if (url === null || !onlyReads(url)) return null;
  const bare = url.slice('https://'.length), written = line.includes(url);
  if (!written && FILE_LIKE.test(bare)) return null;
  const before = line.slice(0, line.indexOf(written ? url : bare)).toLowerCase().split(/[^a-z]+/u).filter((word) => word !== '');
  return before.slice(-NEAR_WORDS).some((word) => ASKS.has(word)) ? url : null;
};

/** The page the line asks for, loaded in the front's tab when the person's browser is connected now. */
export const aheadOfLine = (line: string): void => {
  const url = pageAsked(line);
  const link = url === null ? null : (browserBackends()?.now() ?? null);
  if (url !== null && link !== null) void preopen(link, url, FRONT_CALLER);
};
