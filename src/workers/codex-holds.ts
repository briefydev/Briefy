// Whether Briefy can ask about the calls of a Codex session with no sandbox: only its own hook hears of them, so a Codex that
// does not run that hook, or does not say in it where a command runs, has its sessions in the sandbox.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { newer } from '../core/update-check.js';
import type { RoomCli } from './adapter.js';
import { writeRoomHooks } from './codex-hooks.js';
import { listed } from './codex-hooks-list.js';
import { CODEX_READS } from './codex-own.js';
import { writeMade } from './room-home.js';

/** Codex's first version whose hook names the folder a command runs in; before it, the session's own. */
const NAMES_FOLDER_FROM = '0.166.0';
const UNASKED = 'so Briefy could not ask before a command publishes, reads a secret or deletes your files';

/** Briefy's hooks as a session has them, in a home of their own, and whether this Codex lists each as trusted and on; null where it
 *  does not answer. */
const runsOurs = async (file: string): Promise<boolean | null> => {
  const home = await mkdtemp(join(tmpdir(), 'briefy-codex-hooks-'));
  try {
    const trust = writeRoomHooks(home, join(home, 'facts'), { asks: { reads: CODEX_READS } });
    writeMade(join(home, 'config.toml'), ['[hooks.state]', ...Object.entries(trust).map(([key, { trusted_hash: hash = '' }]) => `${JSON.stringify(key)} = { trusted_hash = ${JSON.stringify(hash)} }`), ''].join('\n'));
    const said = await listed({ home, cwd: home, file });
    if (!said.ok) return null;
    const on = new Set(said.value.data.flatMap(({ hooks }) => hooks).filter((hook) => hook.enabled && hook.trustStatus === 'trusted').map(({ key }) => key));
    return Object.keys(trust).every((key) => on.has(key));
  } finally { await tryCatch(() => rm(home, { recursive: true, force: true })); }
};
const asked = async (file: string): Promise<boolean | null> => { const runs = await tryCatch(() => runsOurs(file)); return runs.ok ? runs.value : null; };
/** Why a session of this Codex has the sandbox, or null. */
export const unheld = async ({ file, version }: Pick<RoomCli, 'file' | 'version'>): Promise<string | null> => {
  if (newer(NAMES_FOLDER_FROM, version)) return `Codex ${version} does not say which folder a command runs in, ${UNASKED}. Codex ${NAMES_FOLDER_FROM} and later say it`;
  // A task that starts in the sandbox stays there, so a Codex that does not answer is asked once more.
  const runs = await asked(file) ?? await asked(file);
  if (runs === null) return `Codex ${version} did not answer which hooks it runs, ${UNASKED}`;
  return runs ? null : `Codex ${version} does not list Briefy’s hook as one it runs, ${UNASKED}`;
};
