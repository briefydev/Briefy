// **Who stopped the work**: the reading behind `scripts/blocks.mts`. A measure, never a gate: a wrong row here blocks
// nothing. A stop by checks is the project's only where the record says the project declared the check (`verify.ts
// Check.declared`) and that round placed its failure as new since the task began (`task.placed`); the words a check is
// named by say nothing about who asked for it.
import { BY_YOUR_STOP, CHECKS_REFUSED } from '../../core/words.js';
import type { Placed, SinceBy } from '../../core/red-since.js';

export type Who = 'owner' | 'project' | 'outside' | 'tidy' | 'briefy';
/** One check of the task's last verdict, as its `task.verified` keeps it. */
export type VerdictRow = { readonly name?: string; readonly ok: boolean; readonly warning?: boolean; readonly declared?: true };
/** One check of the placement written after that verdict, where there is one. */
export type PlacedRow = Pick<Placed, 'name' | 'by' | 'apart'> & { readonly since: string };

const OWNER = /^(?:killed by you|stopped by you|stopped with \/kill|by you\b)/iu;
/** Briefy dropping its own side job nobody waits on (an early review a newer question replaced, a conflict's fix whose
 *  work landed without it): no work stopped. */
const TIDY = /^stopped by Briefy: its (?:early review no longer wanted|work landed without it)/iu;
/** Sign-ins, quotas, a folder gone. A restart or an update is not here: Briefy paused that work, nothing outside did. */
const OUTSIDE = /not signed in|refused its login|repo folder is gone|daemon that asked for it is gone|usage is incomplete|"status":\s*[45]\d\d/iu;

const redOf = (verdict: readonly VerdictRow[] | undefined): readonly VerdictRow[] => (verdict ?? []).filter((c) => !c.ok && c.warning !== true);

/** **A refusal by checks, by where its round placed each red check**, or null where it cannot say: no placement after
 *  the verdict, or no new failure beside a check with no verdict (`none`, or one the placement does not name). New
 *  failures only in checks the project declared: the project's. A new failure in any other: Briefy's. Every red check
 *  before, not told apart or only past its time: Briefy's, as nothing of it was the work's. */
export const placedBy = (verdict: readonly VerdictRow[] | undefined, placed: readonly PlacedRow[] | undefined): 'project' | 'briefy' | null => {
  if (placed === undefined) return null;
  const red = redOf(verdict).map((c) => ({ c, since: placed.find((p) => p.name === c.name)?.since ?? 'none' })), fresh = red.filter((r) => r.since === 'new');
  if (fresh.length > 0) return fresh.every((r) => r.c.declared === true) ? 'project' : 'briefy';
  return red.some((r) => !['before', 'unread', 'late'].includes(r.since)) ? null : 'briefy';
};

/** Who stopped a task that failed or paused with `said`, given its last verdict before the stop (none on record:
 *  `undefined`) and the placement written after that verdict (none: `undefined`). A refusal by checks goes by
 *  `placedBy`; where that cannot say, the project's where every red check is one its own `.briefy.json` declared, and a
 *  guessed check, a row Briefy makes itself ("committed", "suite held") or no verdict on record is Briefy's. */
export function whoStopped(said: string, verdict: readonly VerdictRow[] | undefined, placed?: readonly PlacedRow[]): Who {
  // The daemon went because the user stopped Briefy: theirs, though a restart's pause is Briefy's.
  if (OWNER.test(said) || said.startsWith(BY_YOUR_STOP)) return 'owner';
  if (TIDY.test(said)) return 'tidy';
  if (said.startsWith(CHECKS_REFUSED)) {
    const red = redOf(verdict);
    return placedBy(verdict, placed) ?? (red.length > 0 && red.every((c) => c.declared === true) ? 'project' : 'briefy');
  }
  return OUTSIDE.test(said) ? 'outside' : 'briefy';
}

/** **Done, and waiting for the user's merge only over a check red before**: a task row at `done` whose last verdict is
 *  red and whose placement after it holds nothing but `before`. How it was told, by the weakest of its checks; null for
 *  any other row. */
export const waitsOnOldRed = (verdict: readonly VerdictRow[] | undefined, placed: readonly PlacedRow[] | undefined): SinceBy | 'unknown' | null => {
  const red = redOf(verdict), each = red.map((c) => placed?.find((p) => p.name === c.name));
  if (red.length === 0 || !each.every((p) => p?.since === 'before')) return null;
  return (['words', 'run', 'names'] as const).find((by) => each.some((p) => p?.by === by)) ?? 'unknown';
};
