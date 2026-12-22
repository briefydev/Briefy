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
