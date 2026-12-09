// Your own agents' tabs, kept across a reopen (task row 65, 2026-10-05). A client opens with no worker tab (row 57), so
// the `⬢ #N` tab of each agent you drive was gone after every reopen — a daemon update, a quit — and a click on its
// row then showed it in whatever tab was in front. The daemon keeps them per folder beside the layout (`cockpit.sizes`,
// T20), and the next client opens them again behind the Briefy tab, for the agents still open here.
import { newTab, panesIn, showIn, type Cockpit, type CockpitTab } from './cockpit-tree.js';
import { openRoom, type Tree } from './tree.js';

/** An agent's tab as the daemon keeps it: the task it shows and the label it wears. */
export type KeptAgent = { readonly task: string; readonly label: string };

/** The task a tab is on: what its first pane shows. */
const shownBy = (t: CockpitTab): string | null => t.panes[panesIn(t.tree)[0] ?? '']?.subject ?? null;

const shows = (c: Cockpit, task: string): boolean => c.tabs.some((t) => panesIn(t.tree).some((id) => t.panes[id]?.subject === task));

/** The tabs worth keeping: each labelled one on an agent open here, in strip order. */
export const agentTabsToKeep = (c: Cockpit, tree: Tree): readonly KeptAgent[] =>
  c.tabs.flatMap((t) => {
    const task = shownBy(t);
    return task !== null && t.label !== undefined && t.pending !== true && openRoom(tree.tasks[task]) ? [{ task, label: t.label }] : [];
  });

/** Those tabs open again after any already on the strip, for the agents still open here. The screen stays where it
 *  was — the Briefy tab, which every client opens on — and the keys with it. */
export const agentTabsKept = (c: Cockpit, kept: readonly KeptAgent[] | undefined, tree: Tree): Cockpit =>
  (kept ?? []).reduce((was, k) => (!openRoom(tree.tasks[k.task]) || shows(was, k.task) ? was : { ...showIn(newTab(was, { label: k.label }), k.task), at: was.at, front: was.front }), c);

/** The tab opened on an agent before its CLI's mark was known (`#N`) — or wearing another CLI's, its agent switched (task
 *  row 113) — given the label that wears the one it runs now. */
export const markedTab = (c: Cockpit, task: string, label: string): Cockpit => ({ ...c, tabs: c.tabs.map((t) => ((t.label === `#${task}` || t.label?.endsWith(` #${task}`) === true) && shownBy(t) === task ? { ...t, label } : t)) });
