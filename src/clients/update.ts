// `briefy update` (the owner, 2026-10-13, as agent CLIs have it): what the daemon does by itself, now. The
// release's signed `latest.json` read, the newer binary fetched, checked and linked (`harness/self-update.ts`), and
// a running daemon asked to restart onto it at its next safe point — never cut mid-turn (`safe-update.ts`). Only an
// install updates itself; any other copy is told how it updates.
import { newestRelease, releaseBase } from '../core/latest-release.js';
import { paths } from '../core/paths.js';
import { err, ok, type Result } from '../core/result.js';
import { installedAs, runningCopy, runningVersion, upgradeWith } from '../harness/install.js';
import { updateTo } from '../harness/self-update.js';
import { connect } from '../ui/client.js';

/** The daemon, where one answers, asked to restart at its safe point: what it said, or '' where none runs. */
const daemonTold = async (): Promise<string> => {
  const client = await connect(paths.socket);
  if (!client.ok) return '';
  const said = await client.value.call('daemon.update');
  client.value.close();
  return said.ok && typeof said.value === 'string' ? said.value : '';
};

const WHOLE = 100;
/** How much has come, on one line of the terminal, where there is one. */
const drawn = (version: string) => (p: number): void => {
  if (process.stderr.isTTY) process.stderr.write(`\rDownloading Briefy ${version} · ${String(p)}%${p === WHOLE ? '\n' : ''}`);
};

export const updateVerb = async (env: NodeJS.ProcessEnv = process.env): Promise<Result<string, string>> => {
  const copy = runningCopy(env);
  const { layout } = copy;
  const current = runningVersion();
  if (current === null || installedAs(copy) !== 'line') return err(`This copy does not update itself. Update it with: ${upgradeWith(copy)}`);
  const latest = await newestRelease({ base: releaseBase(env) });
  if (!latest.ok) return latest;
  const done = await updateTo({ layout, current, latest: latest.value, base: releaseBase(env), percent: drawn(latest.value.version) });
  if (!done.ok) return done;
  const doubt = latest.value.doubt === '' ? '' : ` · ${latest.value.doubt}`;
  if ('current' in done.value) return ok(doubt === '' ? `Briefy ${current} is the latest version` : `Briefy ${current}: no newer version found${doubt}`);
  const said = await daemonTold();
  return ok(`Updated to ${done.value.to} (was ${done.value.from})${said === '' ? '' : ` · ${said}`}${doubt}`);
};
