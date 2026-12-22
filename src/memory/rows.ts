import type { TaskRow } from './store-tasks.js';
// Every row on the board starts the same way (R7): the short id and the two clocks the tree sorts by.
export type RowHead = { readonly id: string; readonly at: number; readonly updatedAt: number };

export const rowHead = (row: Record<string, unknown>): RowHead => ({ id: String(row['id']), at: Number(row['at']), updatedAt: Number(row['updated_at']) });

/** Every row that carries work carries the same six columns: what it did, where the checkout is, which branch
 *  holds it, what came back, the commit that landed it, and what the gate passed on that commit (R7 — the board
 *  and the goals table agree by construction).
 *
 *  `landed` is the merge's own sha (v28, T72). Before it, `^Z` found the commit to undo by grepping the
 *  history for `Merge <label>` — which finds the *newest* commit whose message happens to contain those words,
 *  so a second task with a similar subject, an amend, or a message a developer wrote themselves could hand the
 *  undo somebody else's commit to revert. The sha is written at the merge, by the only code that knows it.
 *
 *  `gated` is the gate's record of that commit (v39, S2: `merge-after.ts Gated`), as JSON: its sha and tree, the ref the
 *  checks were read at, each check's verdict and when. Written by the daemon's own merge alone — this store is denied to
 *  every jail — so a later push can prove it pushes what the gate passed. '' or null where no gate vouched for it. */
export type RowWork = { readonly summary: string; readonly worktree: string | null; readonly branch: string | null; readonly report: string | null; readonly landed: string | null; readonly gated: string | null };

export const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export const rowWork = (row: Record<string, unknown>): RowWork => ({ summary: String(row['summary']), worktree: str(row['worktree']), branch: str(row['branch']), report: str(row['report']), landed: str(row['landed']), gated: str(row['gated']) });

/** The task routing columns use the same null-to-empty convention as other row readers. */
export const routingFields = (row: Record<string, unknown>): Pick<TaskRow, 'taskPin' | 'switchAdapter' | 'switchModel' | 'effort' | 'modelUnnamed'> => ({
  taskPin: str(row['task_pin']) ?? '', switchAdapter: str(row['switch_adapter']) ?? '',
  switchModel: str(row['switch_model']) ?? '', effort: str(row['effort']) ?? '',
  ...(row['unnamed'] === 1 ? { modelUnnamed: true } : {}),
});
