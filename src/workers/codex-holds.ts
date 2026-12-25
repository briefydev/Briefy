// Whether Briefy can ask about the calls of a Codex session with no sandbox: only its own hook hears of them, so a Codex that
// does not run that hook, or does not say in it where a command runs, has its sessions in the sandbox.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { newer } from '../core/update-check.js';
import type { RoomCli } from './adapter.js';
import { writeRoomHooks, type HookTrust } from './codex-hooks.js';
import { listed } from './codex-hooks-list.js';
import { CODEX_READS, theirHooks } from './codex-own.js';
import { NeedsSandbox, UNASKED, type OwnStart } from './own-start.js';
import { roomHome } from './room-home.js';

/** Codex's first version whose hook names the folder a command runs in; before it, the session's own. */
const NAMES_FOLDER_FROM = '0.166.0';

type Listing = { readonly home: string; readonly cwd: string; readonly file: string; /** The session's own variables. */ readonly env?: NodeJS.ProcessEnv; /** All the command line has Codex trust. */ readonly trust: HookTrust; readonly ours: readonly string[] };
/** Whether this Codex lists each hook of Briefy's as trusted and on; null where it does not answer. */
const listsOurs = async ({ ours, ...at }: Listing): Promise<boolean | null> => {
  const said = await tryCatch(() => listed(at));
  if (!said.ok || !said.value.ok) return null;
  const on = new Set(said.value.value.data.flatMap(({ hooks }) => hooks).filter((hook) => hook.enabled && hook.trustStatus === 'trusted').map(({ key }) => key));
  return ours.every((key) => on.has(key));
};
// A task that starts in the sandbox stays there, so a Codex that does not answer is asked once more.
const runsOurs = async (at: Listing): Promise<boolean | null> => await listsOurs(at) ?? await listsOurs(at);

/** The hooks of a session with no sandbox written into its home, Briefy's after the user's. `all`: what its command line has
 *  Codex trust. `ours`: Briefy's of these. */
export const ownHooks = ({ home, facts, own }: { readonly home: string; readonly facts: string; readonly own: OwnStart }): { readonly all: HookTrust; readonly ours: readonly string[] } => {
  const { file, trust } = theirHooks(home, own), ours = writeRoomHooks(home, facts, { theirs: { file, trust: {} }, asks: { reads: CODEX_READS } });
  return { all: { ...trust, ...ours }, ours: Object.keys(ours) };
};
/** Has Codex say, before each start of such a session, that it runs Briefy's hooks in the session's own home and checkout. It
 *  tells no event before its first turn, so this is the sign that it has them. */
export const hooksHeard = async ({ home, cwd, file, own, env }: Omit<Listing, 'trust' | 'ours'> & { readonly own: OwnStart }): Promise<void> => {
  const { all, ours } = ownHooks({ home, facts: roomHome({ vendorHome: home, workerId: '' }).facts, own }), runs = await runsOurs({ home, cwd, file, trust: all, ours, ...(env === undefined ? {} : { env }) });
  if (runs === null) throw new NeedsSandbox(`Codex did not answer which hooks it runs in this tab, ${UNASKED}`);
  if (!runs) throw new NeedsSandbox(`Codex does not list Briefy’s hook as one it runs in this tab, ${UNASKED}`);
};

/** The same in a home with nothing else in it. */
const runsAlone = async (file: string): Promise<boolean | null> => {
  const home = await mkdtemp(join(tmpdir(), 'briefy-codex-hooks-')), runs = await tryCatch(async () => {
    const trust = writeRoomHooks(home, join(home, 'facts'), { asks: { reads: CODEX_READS } });
    return runsOurs({ home, cwd: home, file, trust, ours: Object.keys(trust) });
  });
  await tryCatch(() => rm(home, { recursive: true, force: true }));
  return runs.ok ? runs.value : null;
};
/** Why a session of this Codex has the sandbox, or null. */
export const unheld = async ({ file, version }: Pick<RoomCli, 'file' | 'version'>): Promise<string | null> => {
  if (newer(NAMES_FOLDER_FROM, version)) return `Codex ${version} does not say which folder a command runs in, ${UNASKED}. Codex ${NAMES_FOLDER_FROM} and later say it`;
  const runs = await runsAlone(file);
  if (runs === null) return `Codex ${version} did not answer which hooks it runs, ${UNASKED}`;
  return runs ? null : `Codex ${version} does not list Briefy’s hook as one it runs, ${UNASKED}`;
};
