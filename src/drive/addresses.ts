// An address nobody gave (2026-09-24, ETHGlobal: the planner typed `/account/applications` and "the event dashboard
// URL" — both made up, one a 404, while the Dashboard link was on the screen). The planner sees a link's words,
// never its address, so a path it types is a guess; BrowserArena names "direct navigation to URLs" one of the three
// failures that repeat on the live web. A planner's navigate goes where somebody gave: the person's words, the
// goal, where it started, a page this goal has been on, an address the page prints, or the site's home. Anything
// else is a click on the link that goes there.
import { urlsIn } from './scope.js';

/** An address as two are compared: no fragment, no trailing slash — the run matched from its first slash, as a
 *  page's address of 20k of them cost the square of it from each (row 41). */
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
