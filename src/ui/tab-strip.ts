// What the tab strip keeps beyond its tabs (2026-10-05): how far it was scrolled by hand, and the tabs a task that left
// the crew takes with it. Split from `cockpit-tree.ts` at the 300-line rule (R6).
import { dropTab, panesIn, type Cockpit, type CockpitTab } from './cockpit-tree.js';

/** A task that left the crew takes its tabs with it (2026-10-05): every tab showing nothing but that task, so a removed
 *  agent is gone from the strip as from the sidebar. A tab split with another worker keeps standing on that one. */
export const closeTaskTabs = (c: Cockpit, taskId: string): Cockpit => {
  const only = (t: CockpitTab): boolean => panesIn(t.tree).every((id) => t.panes[id]?.subject === taskId);
  return c.tabs.reduceRight((at, t, i) => (only(t) ? dropTab(at, i) : at), c);
};

/** The strip's hand scroll, while the tab it was scrolled from is still in front; absent, the strip centres on it. */
export const stripScrollOf = (c: Cockpit): { readonly scroll?: number } => (c.strip?.at === c.at && c.strip.front === c.front ? { scroll: c.strip.scroll } : {});

/** The strip scrolled to `scroll` whole tabs, by hand: the tabs in front stay as they are. */
export const scrollStrip = (c: Cockpit, scroll: number): Cockpit => ({ ...c, strip: { scroll, at: c.at, front: c.front } });
