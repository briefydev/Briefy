// Which model a worker's node holds, and how every screen says it.
import { servedSaid } from '../core/model-said.js';
import type { WorkerNode } from './tree.js';

/** **A worker's model as every screen says it**: marked where its last answer named none, and '' where none is known. */
export const modelOf = (w: Pick<WorkerNode, 'model' | 'unnamed'>): string => (w.unnamed === true ? servedSaid(null, w.model) : w.model);

const assignedTo = (w: WorkerNode | undefined, asked: string | undefined): string | undefined => w?.assigned ?? asked;
/** The node shows the model that served the last turn, apart from the row's assignment a resume reads (`legs-usage.ts`),
 *  and the assignment itself, as that, where the turn named none;
 *  after a live switch, the calls from before it finish on the old model under the switched one. */
export const usageModel = (w: WorkerNode | undefined, served: string | null, asked?: string): Pick<WorkerNode, 'model' | 'switching' | 'unnamed'> => {
  const { model, switching = '' } = w ?? { model: '' };
  if (served === null) return { model: assignedTo(w, asked) ?? model, switching, unnamed: true };
  return switching === '' || switching === served ? { model: served, switching: '', unnamed: false } : { model, switching, unnamed: false };
};

/** The window a reading says. A call from before a switch finishes on the model it left, and says that one's; a reading
 *  that names no model is taken at its word, as some CLIs never name it. */
export const windowSaid = (e: { readonly model: string | null; readonly window?: number | null | undefined }, ran: Pick<WorkerNode, 'switching'>): Pick<WorkerNode, 'window'> | null => {
  const left = e.model !== null && (ran.switching ?? '') !== '';
  return typeof e.window === 'number' && !left ? { window: e.window } : null;
};

/** After a switch the window is the model's it left, in the node and in what its CLI said: not known until the next says. */
export const windowLeft = (w: WorkerNode | undefined): Partial<WorkerNode> =>
  w?.meter === undefined ? { window: 0 } : { window: 0, meter: { ...w.meter, context: undefined } };
