// Your name for a worker, where the cockpit draws one (task row 66): its sidebar row, its tab and its pane title. The
// name is the task's (`tree.ts TaskNode.name`, off the board and `task.renamed`), so every surface reads the one field.
import type { Tree, WorkerNode } from '../tree.js';
import type { FrameInput } from './frame.js';
import { ownName } from '../work-title.js';
import { workLabel } from '../../core/goal.js';

/** Your name for a task, as a field to spread: absent where it has none, so a row with none is the row it always was. A
 *  name Briefy wrote on its own review row (`Review #3085 · …`) is none of yours (`work-title.ts ownName`): a tab and a
 *  pane title drew it whole, an id in it (2026-10-29). */
export const namedTask = (tree: Tree, taskId: string): { readonly name?: string } => {
  const t = tree.tasks[taskId];
  const name = t === undefined ? '' : ownName(t);
  return name === '' ? {} : { name };
};

/** The task a tab is named for, by the number its label ends on — `#57`, `⬢ #57`. A tab still waiting (`#…`) names none. */
const NAMED_FOR = /#(\d+)$/u;

/** A tab named for a task wears your name in its number's place: `⬢ eth-check`. Only the drawing does — the label kept
 *  is the number's, which a reopen and the CLI's mark find the tab by (`agent-tabs.ts`). */
export const namedLabel = (tree: Tree, label: string): string => {
  const task = NAMED_FOR.exec(label)?.[1];
  const name = task === undefined ? undefined : namedTask(tree, task).name;
  return task === undefined || name === undefined ? label : `${label.slice(0, label.length - task.length - 1)}${name}`;
};

/** A pane's title: the task's number, and your name for it beside it — the number is what a link in the chat reads. */
export const paneTitle = (tree: Tree, subject: string): string => {
  const name = namedTask(tree, subject).name;
  return name === undefined ? workLabel(subject) : `${workLabel(subject)} · ${name}`;
};

/** **Where a task's work goes**, quiet after its pane's title (task row 123; the owner, 2026-10-10: "which branch will it
 *  get merged to ? and from which branch and whats its own branch ?"): its branch and the branch it lands on, as the
 *  daemon said them — then the landing alone where a narrow pane has no room for both. Null for a task that has not said
 *  both: a goal's lands with its goal. As a field to spread on the pane: absent where there is nothing to say. */
export const landingAside = (tree: Tree, subject: string | null): { readonly aside?: readonly string[] } => {
  const t = subject === null ? undefined : tree.tasks[subject];
  return t === undefined || t.branch === '' || t.landsOn === '' ? {} : { aside: [`${t.branch} → ${t.landsOn}`, `→ ${t.landsOn}`] };
};

type Paid = Pick<WorkerNode, 'adapter' | 'meter'>;
/** What pays for this worker: a CLI that can run on a plan or a key says which on its meter, and that is read before the
 *  one word its CLI has for every worker. */
export const paidOn = (f: Pick<FrameInput, 'fronts'>, w: Paid): string =>
  w.meter?.billing === 'api' ? 'key' : f.fronts?.workers?.find((x) => x.id === w.adapter)?.paid ?? '';

/** **An agent by its name and what pays for its work** (task row 125): `◇ Gemini · own key`, `◇ Briefy · API key` — what
 *  the sidebar says under an agent that is not mid-call, as the daemon names them (`providers/index.ts workerFaces`). A
 *  daemon that names none leaves the adapter's id. */
export const faceSaid = (f: Pick<FrameInput, 'fronts'>, w: Paid): string => {
  const face = f.fronts?.workers?.find((x) => x.id === w.adapter);
  return face === undefined ? w.adapter : [`${face.mark} ${face.name}`.trim(), paidOn(f, w)].filter((part) => part !== '').join(' · ');
};
