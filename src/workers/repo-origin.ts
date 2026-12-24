// The remotes a repo has, read through the daemon's own git door, and whether one is `origin`: what a push or a pull
// request can go to at all.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { commonDirOf } from '../core/repo.js';
import { ok, tryCatch, type Result } from '../core/result.js';
import { daemonGit } from './daemon-git.js';

const remotesRead = async (repo: string): Promise<Result<readonly string[], Error>> =>
  daemonGit(repo, ['remote']).then((read) => (read.ok ? ok(read.value.split('\n').filter((name) => name !== '')) : read));

/** The names of this repo's remotes, none where git would not say. */
export const remotesOf = async (repo: string): Promise<readonly string[]> => remotesRead(repo).then((read) => (read.ok ? read.value : []));

/** Whether each repo asked about has an origin, as git last said, and the config file it said it of. The rows are asked
 *  for often and a remote is written in that file: git runs again only once the file is another one. */
const origins = new Map<string, { readonly config: string; readonly origin: boolean }>();
const originOf = async (repo: string): Promise<{ readonly origin?: boolean }> => {
  const store = commonDirOf(repo);
  const file = store.ok ? await tryCatch(() => stat(join(store.value, 'config'))) : store;
  if (!file.ok) return {};
  const config = [file.value.ino, file.value.size, file.value.mtimeMs].join(':'), held = origins.get(repo);
  if (held?.config === config) return { origin: held.origin };
  // A read that failed says nothing and is not kept, so the next one asks again.
  const read = await remotesRead(repo);
  if (!read.ok) return {};
  const origin = read.value.includes('origin');
  origins.set(repo, { config, origin });
  return { origin };
};

/** The repo rows as `repos.list` answers them: an attached repo, the only kind whose board is open, also says whether it
 *  has an origin. */
export const withOrigin = async <R extends { readonly repo: string; readonly attached: boolean }>(rows: Result<readonly R[], string>): Promise<Result<readonly (R & { readonly origin?: boolean })[], string>> =>
  rows.ok ? ok(await Promise.all(rows.value.map(async (r) => (r.attached ? { ...r, ...(await originOf(r.repo)) } : r)))) : rows;
