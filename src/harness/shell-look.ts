// What a jailed line's run tells the look (moved from `shell.ts`): whether the jail turned something away, and whether
// the jail started at all.
import type { Result } from '../core/result.js';
import type { Look } from './shell.js';

/** A jail's refusal, as programs print one — on stderr or piped into stdout, whatever the exit code says (`ps | head`
 *  ends 0): a write or a read turned away, a name lookup that never left the machine. */
const REFUSED: readonly RegExp[] = [
  /: (?:operation not permitted|permission denied|read-only file system)\s*$/iu,
  /\[errno (?:1|13|30)\]/iu,
  /\b(?:EPERM|EACCES|EROFS)\b/u,
  /could not resolve host|getaddrinfo|nodename nor servname|name resolution|name or service not known/iu,
  // The registries' proxy turning a host away (`typed-reach.ts`): pip's "Tunnel connection failed: 403", curl's too.
  /tunnel connection failed|connect tunnel failed|proxyerror/iu,
  // A program the jail stopped dead: soffice aborts there, with nothing said (the third 17-job matrix walk, 2026-11-30).
  /\bAbort trap: 6\b|\bAborted \(core dumped\)/u,
  // A program with a window the jail kept from the window server: ffplay's words (2026-12-01).
  /Connection Invalid error for service com\.apple\.|video driver did not add any displays/u,
];
const WHY_CHARS = 160;

/** **A jail that did not start is a refusal, never a card** (2026-12-03). With no backend the line is refused
 *  (`shellJail`); but a backend that is there and fails as it starts — `sandbox-exec: sandbox_apply: Operation not
 *  permitted` inside another sandbox, `bwrap: setting up uid map: Permission denied` where user namespaces are off —
 *  said words `REFUSED` reads as the jail turning the line away, and the line went to the card or the judge, whose yes
 *  ran it with no jail at all. The line never ran: it is refused with the backend's own words. The person's own typed
 *  line, or `!`, still runs it as them. Only where those words open the output: a program that ran and then started a
 *  sandbox of its own (SwiftPM runs `sandbox-exec` for every build) did start, and its words are its own. */
const JAIL_BROKE = /^\s*(?:sandbox-exec|bwrap): [^\n]*/u;
export const NO_JAIL_STARTED = 'the jail could not start, so the line did not run, and it does not run outside the jail unasked: type it as your own line, or with !, to run it as you';

/** A jailed run as the look reads it: a jail that never started refused, else the run and the first line the jail
 *  turned away, if any. One its turn's `stop` ended needs nothing: nobody is asked. */
export const lookOf = (command: string, r: Result<string, string>, stop?: AbortSignal): Look => {
  const broke = r.ok ? null : JAIL_BROKE.exec(r.error);
  if (broke !== null) return { run: { command, output: `${NO_JAIL_STARTED}: ${broke[0].trim()}`, ok: false }, needs: null };
  const run = r.ok ? { command, output: r.value, ok: true } : { command, output: r.error, ok: false };
  const needs = stop?.aborted === true ? undefined : run.output.split('\n').find((line) => REFUSED.some((p) => p.test(line)));
  return { run, needs: needs === undefined ? null : needs.trim().slice(0, WHY_CHARS) };
};
