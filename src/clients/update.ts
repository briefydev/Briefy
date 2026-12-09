// `briefy update` (the owner, 2026-10-13, as agent CLIs have it): what the daemon does once a day, now. The
// release's signed `latest.json` read, the newer binary fetched, checked and linked (`harness/self-update.ts`), and
// a running daemon asked to restart onto it at its next safe point — never cut mid-turn (`safe-update.ts`). Only an
// install updates itself; any other copy is told how it updates.
import { paths } from '../core/paths.js';
import { err, ok, type Result } from '../core/result.js';
import { installedAs, runningCopy, runningVersion, upgradeWith } from '../harness/install.js';
import { latestRelease, releaseBase, updateTo } from '../harness/self-update.js';
import { connect } from '../ui/client.js';

/** The daemon, where one answers, asked to restart at its safe point: what it said, or '' where none runs. */
const daemonTold = async (): Promise<string> => {
  const client = await connect(paths.socket);
  if (!client.ok) return '';
  const said = await client.value.call('daemon.update');
  client.value.close();
  return said.ok && typeof said.value === 'string' ? said.value : '';
};

export const updateVerb = async (env: NodeJS.ProcessEnv = process.env): Promise<Result<string, string>> => {
  const copy = runningCopy(env);
  const { layout } = copy;
  const current = runningVersion();
  if (current === null || installedAs(copy) !== 'line') return err(`this copy is not an install that updates itself; it updates with: ${upgradeWith(copy)}`);
  const latest = await latestRelease({ base: releaseBase(env) });
  if (!latest.ok) return latest;
  const done = await updateTo({ layout, current, latest: latest.value, base: releaseBase(env) });
  if (!done.ok) return done;
  if ('current' in done.value) return ok(`briefy ${current} is the latest`);
  const said = await daemonTold();
  return ok(`updated to ${done.value.to} (was ${done.value.from})${said === '' ? '' : ` · ${said}`}`);
};
