// **Who stopped the work**: the reading behind `scripts/blocks.mts`. A measure, never a gate: a wrong row here blocks
// nothing. A stop by checks is the project's only where the record says the project declared every check that refused
// it (`verify.ts Check.declared`); the words a check is named by say nothing about who asked for it.
import { BY_YOUR_STOP, CHECKS_REFUSED } from '../../core/words.js';

export type Who = 'owner' | 'project' | 'outside' | 'tidy' | 'briefy';
/** One check of the task's last verdict, as its `task.verified` keeps it. */
export type VerdictRow = { readonly ok: boolean; readonly warning?: boolean; readonly declared?: true };

const OWNER = /^(?:killed by you|stopped by you|stopped with \/kill|by you\b)/iu;
/** Briefy dropping its own side job nobody waits on (an early review a newer question replaced, a conflict's fix whose
 *  work landed without it): no work stopped. */
const TIDY = /^stopped by Briefy: its (?:early review no longer wanted|work landed without it)/iu;
/** Sign-ins, quotas, a folder gone. A restart or an update is not here: Briefy paused that work, nothing outside did. */
const OUTSIDE = /not signed in|refused its login|repo folder is gone|daemon that asked for it is gone|usage is incomplete|"status":\s*[45]\d\d/iu;

/** Who stopped a task that failed or paused with `said`, given its last verdict before the stop (none on record:
 *  `undefined`). A refusal by checks is the project's where every red check is one its own `.briefy.json` declared;
 *  a guessed check, a row Briefy makes itself ("committed", "suite held") or no verdict on record is Briefy's. */
export function whoStopped(said: string, verdict: readonly VerdictRow[] | undefined): Who {
  // The daemon went because the user stopped Briefy: theirs, though a restart's pause is Briefy's.
  if (OWNER.test(said) || said.startsWith(BY_YOUR_STOP)) return 'owner';
  if (TIDY.test(said)) return 'tidy';
  if (said.startsWith(CHECKS_REFUSED)) {
    const red = (verdict ?? []).filter((c) => !c.ok && c.warning !== true);
    return red.length > 0 && red.every((c) => c.declared === true) ? 'project' : 'briefy';
  }
  return OUTSIDE.test(said) ? 'outside' : 'briefy';
}
