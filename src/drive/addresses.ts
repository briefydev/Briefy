// The planner sees a link's words, never its address, so a path it types is a guess. Its navigate goes only where
// somebody gave: the person's words, the goal, where it started, a page this goal has been on, an address the page
// prints, or the site's home. Anything else is a click on the link that goes there.
import { siteOf, urlsIn } from './scope.js';

/** An address as two are compared: no fragment, no trailing slash — the run matched from its first slash, as a
 *  page's address of 20k of them costs the square of it from each. */
const plain = (url: string): string => {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/(?<!\/)\/+$/u, '')}${u.search}`;
  } catch {
    return url;
  }
};

const isHome = (url: string): boolean => {
  try {
    const u = new URL(url);
    return u.pathname.replace(/(?<!\/)\/+$/u, '') === '' && u.search === '';
  } catch {
    return false;
  }
};

export type Given = { readonly goal: string; readonly said?: string; readonly been: Iterable<string>; readonly text: string };

/** Whether somebody gave this address: the person, the goal, a page the goal was on, the page's own words. */
export const given = (url: string, g: Given): boolean => {
  if (isHome(url)) return true;
  const want = plain(url);
  const known = [...urlsIn(`${g.said ?? ''}\n${g.goal}\n${g.text}`), ...g.been];
  return known.some((k) => plain(k) === want);
};

/** An address whole, a route behind `#` and a sign-in inside it included. */
const whole = (url: string): string => {
  try {
    return new URL(url).href.replace(/(?<!\/)\/+$/u, '');
  } catch {
    return url;
  }
};
export const sameWhole = (a: string, b: string): boolean => whole(a) === whole(b);

/** Whether the user's own words or the goal give this address, the goal has been on it, or it is a site's home. */
export const own = (url: string, g: Omit<Given, 'text'>): boolean =>
  sameWhole(url, siteOf(url)) || [...urlsIn(`${g.said ?? ''}\n${g.goal}`), ...g.been].some((k) => sameWhole(k, url));
/** Whether an address carries a name or a password. */
export const signsIn = (url: string): boolean => {
  try {
    const { username, password } = new URL(url);
    return username !== '' || password !== '';
  } catch {
    return false;
  }
};
