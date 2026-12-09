// **An agent's tab follows its CLI** (task row 113). A tab where you drive an agent wears its CLI's mark — `✳ #57` — set
// once, when it opened (`room-open.ts driveLabel`). A switch now carries the agent on in another CLI under its own number,
// in that same tab, so the mark it opened with would name a CLI no longer there: once the agent's CLI changes under its
// tab, the tab wears the new CLI's mark, read off the daemon's list as a tab opened from a row reads it (`markTab`), and
// the layout kept for the next client keeps it (`effects.ts remember`).
import { panesIn } from '../ui/cockpit-tree.js';
import { lastWorkerOf } from '../ui/tree.js';
import { markTab } from './room-open.js';
import type { Session } from './session.js';

/** The agents the labelled tabs show — a tab you drive an agent in wears a label — each with the CLI it runs now. */
const agentsTabbed = (st: ReturnType<Session['state']>): readonly { readonly taskId: string; readonly cli: string }[] =>
  st.ui.cockpit.tabs.flatMap((tab) => {
    const taskId = tab.label === undefined ? null : (tab.panes[panesIn(tab.tree)[0] ?? '']?.subject ?? null);
    const cli = taskId === null ? '' : (lastWorkerOf(st.tree, taskId)?.adapter ?? '');
    return taskId === null || cli === '' ? [] : [{ taskId, cli }];
  });

/** The effect: each pass, every labelled tab's agent's CLI compared with the one seen last; one that moved is marked. */
export const tabMarks = (s: Session): (() => void) => {
  const seen = new Map<string, string>();
  return () => {
    for (const { taskId, cli } of agentsTabbed(s.state())) {
      const was = seen.get(taskId);
      seen.set(taskId, cli);
      if (was !== undefined && was !== cli) markTab(s, taskId, cli);
    }
  };
};
