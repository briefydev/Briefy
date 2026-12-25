// Detect the installed OS boundary once; an unavailable backend is a refusal.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { isAbsolute, resolve, sep } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import type { JailBackend } from './jail.js';
const SEATBELT = '/usr/bin/sandbox-exec';
const NO_BACKEND = 'or set BRIEFY_JAIL=off to run workers unconfined (said in the daemon log)';

/** Which backend this machine has, asked once at boot. No backend is a boot error, not a quiet downgrade. */
export const detectJailBackend = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Result<JailBackend, string> => {
  if (env['BRIEFY_JAIL'] === 'off') return ok('off');
  if (platform === 'darwin') return existsSync(SEATBELT) ? ok('seatbelt') : err(`no jail backend: ${SEATBELT} is missing, ${NO_BACKEND}`);
  if (platform === 'linux') return spawnSync('bwrap', ['--version'], { stdio: 'ignore' }).status === 0 ? ok('bwrap') : err(`no jail backend: install bubblewrap (apt install bubblewrap), ${NO_BACKEND}`);
  return err(`no jail backend on ${platform}: Briefy confines workers on macOS (seatbelt) and Linux (bubblewrap), ${NO_BACKEND}`);
};

/** **The mark every jailed process carries** (2026-10-13), set inside the jail to the backend's name — as Codex marks its
 *  own (`CODEX_SANDBOX=seatbelt`). A check knows it is jailed by it: Briefy's own suite moves its test home off the real
 *  home, which no jail lets a process write, and its tests that need the machine itself skip there (`jail-fixture.ts`). */
export const JAILED = 'BRIEFY_JAILED';

/** The lease's socket directory, carried beside TMPDIR even when a test runner gives its run a child directory.
 *  This selects socket-only tests; it grants no permission and never replaces the backend's real jail mark. */
export const SOCKET_SCRATCH = 'BRIEFY_SOCKET_SCRATCH';
/** The runtime folder your login names, '' for none. The one a jail names itself is that jail's scratch (`scratch.ts inScratch`). */
export const ownRuntime = (env: NodeJS.ProcessEnv): string => {
  const named = env['XDG_RUNTIME_DIR'] ?? '';
  return env[JAILED] === 'bwrap' && named === env[SOCKET_SCRATCH] ? '' : named;
};
export const socketScratch = (env: NodeJS.ProcessEnv = process.env): string | undefined => {
  const backend = env[JAILED], scratch = env[SOCKET_SCRATCH] ?? '', tmp = env['TMPDIR'] ?? '';
  if ((backend !== 'seatbelt' && backend !== 'bwrap') || !isAbsolute(scratch) || !isAbsolute(tmp)) return undefined;
  const at = resolve(scratch), within = resolve(tmp);
  return within === at || within.startsWith(`${at}${sep}`) ? at : undefined;
};
