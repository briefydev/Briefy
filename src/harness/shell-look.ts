// What a jailed line's run tells the look: whether the jail started at all. Whether it turned something away is no
// guess made from the words a program printed.
import type { Result } from '../core/result.js';
import type { ShellRun } from './shell.js';

/** **A jail that did not start is a refusal, never a card.** A backend that fails as it starts prints its own name
 *  first (`sandbox-exec: sandbox_apply: …`, `bwrap: setting up uid map: …`): the line never ran, and it never runs
 *  unjailed unasked. Only where those words open the output: a program that ran and started a sandbox of its own
 *  (SwiftPM, for every build) did start, and its words are its own. */
const JAIL_BROKE = /^\s*(?:sandbox-exec|bwrap): [^\n]*/u;
export const NO_JAIL_STARTED = 'the jail could not start, so the line did not run, and it does not run outside the jail unasked: type it as your own line, or with !, to run it as you';

/** A jailed run as the look reads it: a jail that never started refused, else the run as it ended. */
export const lookOf = (command: string, r: Result<string, string>): ShellRun => {
  const broke = r.ok ? null : JAIL_BROKE.exec(r.error);
  if (broke !== null) return { command, output: `${NO_JAIL_STARTED}: ${broke[0].trim()}`, ok: false };
  return r.ok ? { command, output: r.value, ok: true } : { command, output: r.error, ok: false };
};
