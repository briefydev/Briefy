// The tab the hands are on, followed as a person follows it (2026-09-24, "anything a human can do"): a click that
// opens a tab or a popup — a link to a new tab, a "Sign in with Google" window — takes the hands to it once the
// batch that opened it is over, and a tab that closes under them — the popup done with its sign-in — takes them
// back to the one that opened it. What moved is said, for the validator and the next plan.
import type { Ears } from './read.js';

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
