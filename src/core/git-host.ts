// Which host a git remote is on, and whether GitHub answers there.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { attempt, tryCatch, type Result } from './result.js';

const exec = promisify(execFile);

/** The host an address names; '' where it names none. */
export const hostOf = (origin: string): string => (/^git@([\w.-]+):/u.exec(origin)?.[1] ?? (URL.canParse(origin) ? new URL(origin).hostname : '')).toLowerCase();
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
 *  to, as a GitHub Enterprise host's name tells nothing. An ssh alias counts as the host it stands for. */
export const githubAt = async (gh: AskGh, remote: string): Promise<boolean> => {
  const place = originPlace(remote);
  if (place !== 'host') return place === 'github';
  const named = hostOf(remote), real = await sshHostOf(named);
  return originPlace(`https://${real}`) === 'github' || (await ghHolds(gh, named)) || (real !== named && (await ghHolds(gh, real)));
};
