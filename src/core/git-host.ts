// Which host a git remote is on, and whether GitHub answers there.
import { z } from 'zod';
import { attempt, tryCatch, type Result } from './result.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';

const exec = promisify(execFile);

/** An address ssh takes as git writes it, `[user@]host:path`: its first colon comes before any slash. */
const SCP = /^(?:[^/:@]+@)?([^/:@]+):(?!\/\/)/u;
/** The host an address names; '' where it names none. */
export const hostOf = (origin: string): string => (SCP.exec(origin)?.[1] ?? (URL.canParse(origin) ? new URL(origin).hostname : '')).toLowerCase();
/** **Where origin is, read off its address alone**: a folder on this computer, a GitHub host (GitHub Enterprise's too, by
 *  name), or another host. What the offer says before anything is asked (`lands-on.ts sayLanding`), and the first half of
 *  `pr-publication.ts notOnGithub`, which asks `gh` of another host before it says no pull request can open there. */
type OriginPlace = 'folder' | 'github' | 'host';
export const originPlace = (origin: string): OriginPlace => {
  if (/^(?:\/|\.{1,2}\/)/u.test(origin)) return 'folder';
  const host = hostOf(origin);
  return host === '' || host.includes('github') ? 'github' : 'host';
};

/** Reading ssh's config asks no host; past this it is not answering. */
const SSH_CONFIG_MS = 5000;
/** **The host ssh connects to for `host`**, an alias in your ssh config resolved as ssh itself does; `host` where ssh cannot say. */
const sshHostOf = async (host: string): Promise<string> => {
  const read = await tryCatch(() => exec('ssh', ['-G', '--', host], { encoding: 'utf8', timeout: SSH_CONFIG_MS }));
  return (read.ok ? /^hostname (\S+)$/mu.exec(read.value.stdout)?.[1] : undefined) ?? host;
};

/** The host an address reaches: only ssh reads an alias. */
const reached = (origin: string): Promise<string> => (SCP.test(origin) || origin.startsWith('ssh://') ? sshHostOf(hostOf(origin)) : Promise.resolve(hostOf(origin)));
/** `originPlace`, an ssh alias read as the host it stands for. */
export const placeOf = async (origin: string): Promise<OriginPlace> => {
  const place = originPlace(origin);
  return place === 'host' ? originPlace(`https://${await reached(origin)}`) : place;
};

/** `gh` with these arguments, in the repo's folder. */
type AskGh = (args: readonly string[]) => Promise<Result<string, string>>;
const signedIn = z.object({ hosts: z.record(z.string(), z.unknown()) });
/** Whether `gh` is signed in to `host`, by its own list; a gh too old to give one says it by how it ends. */
const ghHolds = async (gh: AskGh, host: string): Promise<boolean> => {
  const ask = ['auth', 'status', '--hostname', host], said = await gh([...ask, '--json', 'hosts']);
  if (!said.ok) return (await gh(ask)).ok;
  const read = attempt(() => signedIn.parse(JSON.parse(said.value)));
  return read.ok && Object.keys(read.value.hosts).length > 0;
};
/** Whether a remote's address may be GitHub's: by its host's name, or, for any other host, by the hosts `gh` is signed in
 *  to, as a GitHub Enterprise host's name tells nothing. */
const githubAt = async (gh: AskGh, remote: string): Promise<boolean> => {
  const place = await placeOf(remote);
  if (place !== 'host') return place === 'github';
  const named = hostOf(remote), real = await reached(remote);
  return (await ghHolds(gh, named)) || (real !== named && (await ghHolds(gh, real)));
};

/** When `gh` last wrote its sign-ins, in the folder it keeps them in (`gh help environment`); 0 where it has none. */
const signedInAt = async (): Promise<number> => {
  const env = process.env, folder = env['GH_CONFIG_DIR'] ?? join(env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'gh');
  const file = await tryCatch(() => stat(join(folder, 'hosts.yml')));
  return file.ok ? file.value.mtimeMs : 0;
};
/** **`githubAt`, for a caller that asks on a clock**: a yes stands, and a no stands until `gh`'s sign-ins change, so no
 *  program is started again for a host already answered. */
export const githubAsker = (gh: AskGh): ((remote: string) => Promise<boolean>) => {
  const known = new Map<string, { readonly yes: boolean; readonly at: number }>();
  return async (remote) => {
    const had = known.get(remote), at = await signedInAt();
    if (had !== undefined && (had.yes || had.at === at)) return had.yes;
    const yes = await githubAt(gh, remote);
    known.set(remote, { yes, at });
    return yes;
  };
};

/** The addresses `git remote -v` lists, each once. */
export const addressesIn = (listed: string): readonly string[] =>
  [...new Set(listed.split('\n').filter((line) => line !== '').map((line) => line.split('\t')[1]?.split(' (')[0] ?? ''))];
/** The other hosts a repo's remotes are on, where none of them is GitHub's. */
export const otherHosts = async (gh: AskGh, addresses: readonly string[]): Promise<readonly string[]> => {
  const github = await Promise.all(addresses.map((at) => githubAt(gh, at)));
  return github.includes(true) ? [] : [...new Set(addresses.filter((at) => originPlace(at) === 'host').map(hostOf))];
};
