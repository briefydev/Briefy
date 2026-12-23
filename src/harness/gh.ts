// GitHub, through the developer's own `gh` login (row 1). Run as the developer, unjailed, like `/pr`'s push
// (13.8): this is the owner's remote and the owner's login — a worker never reaches it. One runner, typed so a test hands
// in a stand-in, and the one door every word posted to GitHub passes: a secret in one is hidden (`providers/posted.ts`).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gitSaid } from '../core/sentences.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { postedArgs } from '../providers/posted.js';

const run = promisify(execFile);
/** What a `gh` answer may buffer: a PR's whole read, or a failed run's log. */
const BUFFER_BYTES = 8_388_608;

/** `gh <args>` in `cwd`: stdout, or gh's own reason. `timeoutMs` and `signal`: a person waits on it, so a slow network or
 *  Esc ends the call. `env`: added to the daemon's, for the git gh starts (`git-shut.ts shutEnv`). */
export type Gh = (cwd: string, args: readonly string[], o?: { readonly timeoutMs?: number; readonly signal?: AbortSignal; readonly env?: Readonly<Record<string, string>> }) => Promise<Result<string, string>>;

export const gh: Gh = async (cwd, args, o = {}) => {
  const r = await tryCatch(() => run('gh', [...postedArgs(args)], { cwd, maxBuffer: BUFFER_BYTES, ...(o.env === undefined ? {} : { env: { ...process.env, ...o.env } }), ...(o.timeoutMs === undefined ? {} : { timeout: o.timeoutMs }), ...(o.signal === undefined ? {} : { signal: o.signal }) }));
  if (r.ok) return ok(r.value.stdout);
  const e: unknown = r.error, said = typeof e === 'object' && e !== null && 'stderr' in e && typeof e.stderr === 'string' && e.stderr.trim() !== '' ? e.stderr.trim() : r.error.message;
  return err(gitSaid(said, 'gh'));
};
