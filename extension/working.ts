// Which tabs Briefy works in now, and which of the browser's news is that work's: a tab's facts flow from the first call
// that names it until the daemon says its goal or read is over (`press` with no box), and a download is said while a program
// works in the page it came from. The rest is the user's own browsing.

/** The tabs whose facts flow, each until the daemon says its goal or read there is over: the ones it works in, with every
 *  site they showed meanwhile, and the ones being recorded. */
const worked = new Map<number, Set<string>>();
const recorded = new Set<number>();
/** The tabs opened from a worked one, by the tab they came from: they go with it. */
const cameFrom = new Map<number, number>();
/** The worked tabs a program ran in, the latest last: where a download is said (`opened.ts`), since Chrome's names no tab. */
const ran = new Set<number>();

export const work = (tabId: number): void => {
  if (!worked.has(tabId)) worked.set(tabId, new Set());
};
/** A tab a worked one opened (`opened.ts`): part of the same work. */
export const opened = (from: number, tabId: number): void => {
  cameFrom.set(tabId, from);
  work(tabId);
};
export const isWorked = (tabId: number): boolean => worked.has(tabId);
/** A recorded tab (T7), whose facts are part of the recording, until it is let go. */
export const recordFacts = (tabId: number, o: { readonly on: boolean }): void => {
  if (o.on) recorded.add(tabId);
  else recorded.delete(tabId);
};
export const isWatched = (tabId: number): boolean => worked.has(tabId) || recorded.has(tabId);
/** The work in a tab is over, and in those it opened: what the user does there next is theirs. */
export const rest = (tabId: number): void => {
  worked.delete(tabId);
  ran.delete(tabId);
  cameFrom.delete(tabId);
  for (const [led, from] of [...cameFrom]) if (from === tabId) rest(led);
};
/** Nobody is left to say a goal is over. */
export const restAll = (): void => {
  for (const tabId of [...worked.keys()]) rest(tabId);
};
export const actedIn = (tabId: number): void => {
  ran.delete(tabId);
  ran.add(tabId);
};
const originOf = (url: string | undefined): string => (url !== undefined && URL.canParse(url) ? new URL(url).origin : '');
/** A worked tab went to an address. */
export const showed = (tabId: number, url: string): void => { worked.get(tabId)?.add(originOf(url)); };
/** The tab a download belongs to, or null: none while no program works in a tab, nor for one that came from a site only the
 *  user's own tabs show. One that names no site may be the work's, and is said. */
export const savedFrom = async (referrer: string): Promise<number | null> => {
  const tabId = [...ran].at(-1) ?? null;
  const site = originOf(referrer);
  if (tabId === null || site === '' || [...worked.values()].some((sites) => sites.has(site))) return tabId;
  const open = await chrome.tabs.query({}).catch(() => []);
  const showing = open.filter((t) => originOf(t.url) === site);
  return showing.length > 0 && showing.every((t) => t.id === undefined || !worked.has(t.id)) ? null : tabId;
};
