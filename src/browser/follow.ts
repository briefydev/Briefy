// The tab the hands are on, followed as a person follows it: a click that opens a tab or a popup — a link to a new tab,
// a "Sign in with Google" window — takes the hands to it once the batch that opened it is over, and a tab that closes
// under them — the popup done with its sign-in — takes them back to the one that opened it. What moved is said, for the
// validator and the next plan.
import { isBlank } from './protocol.js';
import { landedOn, settled, type Ears } from './read.js';
import { isUnknownTab } from './tied.js';

type Place = { readonly tabId: number; readonly url: string };

export type Follow = {
  /** Every tab the hands have been on: whose facts are the goal's. */
  readonly visited: ReadonlySet<number>;
  /** The tab opened from `from` since the hands last moved, if any: the hands go there, `from` kept to come back to. */
  readonly opened: (from: Place) => Place | null;
  /** The tab to come back to when the one the hands are on has closed, if any. */
  readonly back: () => Place | null;
  readonly off: () => void;
};

/** Where a tab that a page opened came to once it has loaded, or null when it did not say in `ms`: it stands at a blank
 *  address until its own is committed. */
export const arrived = async (ears: Ears, to: Place, o: { readonly ms: number; readonly signal?: AbortSignal | undefined }): Promise<string | null> => {
  const until = Date.now() + o.ms;
  let quiet = true, from = 0, url = '';
  while (quiet && isBlank(url)) {
    quiet = await settled(ears, to.tabId, { from, ms: until - Date.now(), routed: false, signal: o.signal });
    from = ears.heard.length;
    url = landedOn(ears, to.tabId, to.url);
  }
  return isBlank(url) ? null : url;
};

/** Why the hands are back on the tab behind the one they were on. */
export const cameBack = (error: string, to: Place): string =>
  `${isUnknownTab(error) ? 'the browser\'s extension was started anew and no longer knows the tab the page opened, which may still be open' : 'the tab closed'} — back on ${to.url}`;

export const createFollow = (ears: Ears, first: number): Follow => {
  const visited = new Set([first]);
  const behind: Place[] = [];
  /** Tabs opened, by the tab that opened them: the newest last. */
  const opens = new Map<number, Place[]>();
  const off = ears.onMore((h) => {
    if (h.fact.kind !== 'opened' || h.frame !== undefined) return;
    opens.set(h.tabId, [...(opens.get(h.tabId) ?? []), { tabId: h.fact.data.tabId, url: h.fact.data.url }]);
  });
  return {
    visited,
    opened: (from) => {
      const list = opens.get(from.tabId) ?? [];
      opens.delete(from.tabId);
      const to = list.at(-1);
      if (to === undefined) return null;
      behind.push(from);
      visited.add(to.tabId);
      return to;
    },
    back: () => behind.pop() ?? null,
    off,
  };
};
