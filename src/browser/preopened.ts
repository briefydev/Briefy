// The tabs opened ahead of their goal (2026-09-24, "beat Jev in every area"): the moment the person sends a line that
// names a site, the front's own tab starts loading it while the model is still reading the line — so the page load,
// one to three seconds of every goal, is off the person's wait. The goal or read that follows takes the tab as it
// is, and never loads it again (a navigate to the URL a tab is on reloads it). A tab opened ahead is taken once,
// fresh, by the caller it was opened for, for the address it was opened on; any other navigate forgets it.
/** How long a tab opened ahead is the goal's to take: the model's turn before it calls the browser, with room. */
const FRESH_MS = 90_000;

type Ahead = { readonly url: string; readonly tabId: number; readonly landed: string; readonly at: number };
const ahead = new Map<string, Ahead>();
let version = 0;

/** Captured before a preload queues, so a connection change also discards its unfinished result. */
export const aheadVersion = (): number => version;

/** Numeric tab IDs belong to the connection that opened them. */
export const forgetAhead = (): void => {
  version += 1;
  ahead.clear();
};

/** One address as a navigate compares it: no fragment, no trailing slash on the path. */
const same = (a: string, b: string): boolean => {
  const bare = (u: string): string => {
    try {
      const x = new URL(u);
      x.hash = '';
      return x.href.replace(/\/$/u, '');
    } catch {
      return u;
    }
  };
  return bare(a) === bare(b);
};

/** The caller's tab, loaded ahead on this address and still fresh: taken, once. Null otherwise — and forgotten. */
export const takeAhead = (caller: string, url: string, now = Date.now()): { readonly tabId: number; readonly url: string } | null => {
  const a = ahead.get(caller);
  ahead.delete(caller);
  return a !== undefined && now - a.at <= FRESH_MS && same(a.url, url) ? { tabId: a.tabId, url: a.landed } : null;
};

export const keepAhead = (caller: string, a: Omit<Ahead, 'at'>, openedVersion: number, now = Date.now()): void => {
  if (openedVersion !== version) return;
  ahead.set(caller, { ...a, at: now });
};
