/** Shared wording in a worker's brief and the daemon's interpretation of its report. */
export const TESTER_OPENING = 'You are the tester. Write the acceptance tests for this task, and nothing else.';
/** **The worker says only what Briefy cannot read for itself** (2026-11-16). This asked for every Accept and Omission line
 *  with a command and the tail of its output: 53% of a first report's text on 11 recorded agent legs, written in 19 to
 *  37 s after the last command, and read by no gate — the verifier runs the repo's checks itself. The commands were
 *  paraphrased (23 of 109 matched no command the leg had run as written) and the "output" was a summary (`tsc=0`).
 *  Kept within a few words of the old length: it rides every spec, under the brief's spec budget. */
export const EVIDENCE_RULE =
  'run the checks your change needs; Briefy reruns the repo’s checks itself, so copy no output. In done_when list only the Accept and Omission lines you did not meet (`met: false`) or that do not apply (`applies: false`, never ticked; those Omission lines share one entry), each with why in evidence. Restate every Assumed and Answered line in decisions.';
export const AGENT_REFUSAL = 'a worker starts no agents of its own: the fleet is Briefy’s, and a sub-agent runs outside its jail, its budget and its board';
export const FINAL_MESSAGE_RULE = 'When finished, give your final message. For unfinished work, return a structured checkpoint.';
