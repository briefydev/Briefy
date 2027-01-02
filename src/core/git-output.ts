// The shared git runner: preserve stdout, and report failures in git's own words.
import { err, ok, tryCatch, type Result } from './result.js';
import { isObject } from './schema.js';
import { asLaunched } from '../workers/owner-mark.js';
import { execOff } from '../workers/spawn-off.js';

const BUFFER_MB = 16;
const MB = 1_048_576;
export const BUFFER_BYTES = BUFFER_MB * MB;
const ERROR_TAIL_LINES = 2;
const OVER_BUFFER = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
const TOO_BIG = `that is more than ${String(BUFFER_MB)} MB of output — too much to read here`;

/** Whether git was asked for NUL-ended records (`-z`, `--null`) before any `--`. */
const nulEnded = (args: readonly string[]): boolean => {
  const end = args.indexOf('--');
  return (end === -1 ? args : args.slice(0, end)).some((a) => a === '-z' || a === '--null');
};
/** stdout as a trimming runner answers it. NUL-ended records keep their front, where a space begins a name or a status;
 *  their end is trimmed as any other, which leaves the last NUL, so each reader splits them as before. */
export const asAnswered = (args: readonly string[], stdout: string): string => (nulEnded(args) ? stdout.trimEnd() : stdout.trim());

const carried = (e: Error, stream: 'stdout' | 'stderr'): string => {
  const said: unknown = isObject(e) ? e[stream] : undefined;
  return typeof said === 'string' ? said.trim() : '';
};

const NAMED_REASON = /^(?:fatal|error):\s*/u;
const REFUSED = /^(?:!\s*\[(?:remote )?rejected\]|remote:\s*(?:error|fatal):)/u;
/** git's whole word where the repo's own pre-push hook refused: the hook said why on the lines before it, and this one
 *  alone read as a network down and as six merges racing (goals g197, g199, g205, 2026-10-29). */
const PUSH_FAILED = /^failed to push some refs\b/u;
const GITS_OWN = /^(?:To |hint:)/u;
const reasonIn = (text: string): string => {
  const said = text.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const refused = said.find((l) => REFUSED.test(l));
  if (refused !== undefined) return refused;
  const named = said.filter((l) => NAMED_REASON.test(l)).map((l) => l.replace(NAMED_REASON, ''));
  const hook = PUSH_FAILED.test(named[0] ?? '') ? said.filter((l) => !NAMED_REASON.test(l) && !GITS_OWN.test(l)) : [];
  if (hook.length > 0) return hook.slice(0, ERROR_TAIL_LINES).join(' ');
  return (named.length > 0 ? named.slice(0, 1) : said.slice(-ERROR_TAIL_LINES)).join(' ');
};

/** Why a process failed, by its stderr alone: its stdout may hold what another program printed first. */
export const errorSaidBy = (e: Error): string => reasonIn(stderrOf(e));

/** What a failed process said on stderr, or its error where it said nothing there. */
export const stderrOf = (e: Error): string => {
  const said = carried(e, 'stderr');
  return said === '' ? e.message : said;
};

/** Merge failures speak on stdout; fetch failures on stderr; buffer overflow is never raw output. */
export const saidBy = (e: Error): string => {
  if (isObject(e) && e['code'] === OVER_BUFFER) return TOO_BIG;
  const out = carried(e, 'stdout');
  const said = out === '' ? carried(e, 'stderr') : out;
  return reasonIn(said === '' ? e.message : said);
};

/** **A push hands its hook no owner of ours** (2026-10-27): a repo's pre-push hook may start work meant to outlive the push —
 *  this repo's starts the merge queue's runner and its full run — and the daemon's own mark (`owner-mark.ts ownChildren`) rode
 *  along, so the next daemon's sweep stopped that run as a stray of a gone owner: "red check killed by signal 15" at
 *  14:56 and 21:13, each just after a restart. A push carries the mark the daemon was started with, as a successor does. */
export const pushEnv = (args: readonly string[]): { readonly env?: NodeJS.ProcessEnv } => (args[0] === 'push' ? { env: asLaunched(process.env) } : {});

export const git = async (cwd: string, args: readonly string[], maxBuffer = BUFFER_BYTES): Promise<Result<string, string>> => {
  const r = await tryCatch(() => execOff('git', ['-C', cwd, ...args], { maxBuffer, ...pushEnv(args) }));
  return r.ok ? ok(r.value.stdout) : err(saidBy(r.error));
};
