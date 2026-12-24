/** **The worker says only what Briefy cannot read for itself** (2026-11-16). This asked for every Accept and Omission line
 *  with a command and the tail of its output: 53% of a first report's text on 11 recorded agent legs, written in 19 to
 *  37 s after the last command, and read by no gate — the verifier runs the repo's checks itself. The commands were
 *  paraphrased (23 of 109 matched no command the leg had run as written) and the "output" was a summary (`tsc=0`).
 *  Kept within a few words of the old length: it rides every spec, under the brief's spec budget. */
export const EVIDENCE_RULE =
  'run the checks your change needs; Briefy reruns the repo’s checks itself, so copy no output. In done_when list only the Accept and Omission lines you did not meet (`met: false`) or that do not apply (`applies: false`, never ticked; those Omission lines share one entry), each with why in evidence. Restate every Assumed and Answered line in decisions.';
export const FINAL_MESSAGE_RULE = 'When finished, give your final message. For unfinished work, return a structured checkpoint.';

/** What a worker reads first where the one before it went silent: git kept the work. */
export const CHECKOUT_RECOVERY = 'Read git status, git diff and the commits in this checkout; preserve completed work and continue the task. The previous session stopped responding.';
/** …and where it took up that one's conversation, whose brief is in it. */
export const RETAKEN = 'Your last turn stopped responding and was ended there, so a command it was running may not have finished. Read git status and git diff in this checkout, then go on with the task from where you were.';
/** …and where it was ended because the task goes on in the sandbox. */
export const MOVED = 'Your last turn was ended there, so a command it was running may not have finished. Read git status and git diff in this checkout, then go on with the task from where you were.';
