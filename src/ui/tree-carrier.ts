// The fix that lands a task's refused merge, kept on the task's own node: a board row is built from its node alone and
// kept while that node stands, so what a fix's move means for the work has to change the work's node.
import { offerRow, waitsOnMerge, type Carrier } from './offer.js';
import type { TaskNode, Tree } from './tree.js';

export type { Carrier } from './offer.js';

/** A node as the carrier reads it: what its offer reads, where it came from, and its fixes. */
type Node = Parameters<typeof offerRow>[0]['tasks'][string] & Partial<Pick<TaskNode, 'origin' | 'fixes' | 'dismissed'>>;
type Tasks = Readonly<Record<string, Node>>;

/** A fix that ended merged or failed, or was dismissed, lands nothing more (`land-fix.ts onItsWay`). */
const FIX_OVER: ReadonlySet<string> = new Set(['merged', 'failed']);

/** The work a fix was filed to land: its `origin`, where that is a refused landing. */
const landedBy = (t: Pick<TaskNode, 'origin'> | undefined): string => (t?.origin?.kind === 'land' ? t.origin.ref : '');

/** The fix of the work still able to land it: one whose own merge is on offer first, else the first still on its way. */
const carrierAmong = (tasks: Tasks, fixes: readonly string[]): Carrier | undefined => {
  const live = fixes.filter((id) => { const f = tasks[id]; return f !== undefined && !FIX_OVER.has(f.state) && f.dismissed !== true; });
  const ready = live.find((id) => waitsOnMerge(offerRow({ tasks }, id)));
  const id = ready ?? live[0];
  return id === undefined ? undefined : { id, done: ready !== undefined };
};

const sameCarrier = (a: Carrier | undefined, b: Carrier | undefined): boolean => a?.id === b?.id && a?.done === b?.done;

/** What the work's node takes after its fix `fixId` moved: its fixes and their carrier, or null where neither changed. */
const carrierPatch = (tasks: Tasks, fixId: string): { readonly ref: string; readonly patch: Pick<TaskNode, 'fixes' | 'carrier'> } | null => {
  const ref = landedBy(tasks[fixId]), work = tasks[ref];
  if (work === undefined) return null;
  const fixes = work.fixes?.includes(fixId) === true ? work.fixes : [...(work.fixes ?? []), fixId];
  const carrier = carrierAmong(tasks, fixes);
  return fixes === work.fixes && sameCarrier(carrier, work.carrier) ? null : { ref, patch: { fixes, carrier } };
};

/** The tree after a task's node was written: where that task is a fix, the work it lands takes its carrier, written
 *  the same way (`tree.ts filed`) — so a fix of a fix settles its own work in turn. */
export const carried = (t: Tree, taskId: string, write: (t: Tree, taskId: string, patch: Pick<TaskNode, 'fixes' | 'carrier'>) => Tree): Tree => {
  const moved = landedBy(t.tasks[taskId]) === '' ? null : carrierPatch(t.tasks, taskId);
  return moved === null ? t : write(t, moved.ref, moved.patch);
};

/** Every carrier of a restored board, in its one pass: a fix's own carrier decides whether its merge is on offer, so
 *  the newest work is settled first. */
export const carriersRestored = <N extends Node>(tasks: Record<string, N>, order: readonly string[]): Record<string, N> => {
  const fixesOf = new Map<string, string[]>();
  for (const id of order) { const ref = landedBy(tasks[id]); if (ref !== '' && tasks[ref] !== undefined) fixesOf.set(ref, [...(fixesOf.get(ref) ?? []), id]); }
  for (const ref of [...order].reverse()) {
    const work = tasks[ref], fixes = fixesOf.get(ref);
    if (work !== undefined && fixes !== undefined) tasks[ref] = { ...work, fixes, carrier: carrierAmong(tasks, fixes) };
  }
  return tasks;
};
