// The authoritative PR observation identifies both repositories and refs, not the caller's current checkout.
import { z } from 'zod';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Gh } from './gh.js';
import { remoteErr } from './pr-offline.js';

const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u);
const repository = z.object({ full_name: z.string() });
const PR_PATH_PARTS = 5;
const remotePr = z.object({ number: z.number().int().positive(), html_url: z.string(), body: z.string().nullable(), state: z.enum(['open', 'closed']), merged_at: z.iso.datetime().nullable(), head: z.object({ ref: z.string(), sha, repo: repository }), base: z.object({ ref: z.string(), sha: sha.optional(), repo: repository }), merge_commit_sha: sha.nullable().optional() });
type Target = { readonly target: string; readonly head: string; readonly base: string; /** Absent where the owner's own commits on it may stand: the PR is read, never its head vouched for. */ readonly sha?: string };
const publicTarget = (at: URL): boolean => at.protocol === 'https:' && at.username === '' && at.password === '' && at.search === '' && at.hash === '';
export const publicationTarget = (url: string, number: number): Result<string, string> => {
  const parsed = attempt(() => new URL(url));
  if (!parsed.ok) return err('recorded PR target is invalid');
  const at = parsed.value, path = at.pathname.split('/');
  if (!publicTarget(at) || path.length !== PR_PATH_PARTS || path[3] !== 'pull' || path[4] !== String(number)) return err('recorded PR target is ambiguous');
  return ok(`${at.host}/${path[1] ?? ''}/${path[2] ?? ''}`);
};
const identityMatches = (at: Target, number: number, value: z.infer<typeof remotePr>): boolean => {
  const expectedRepo = at.target.split('/').slice(1).join('/').toLowerCase();
  return value.number === number && value.html_url === `https://${at.target}/pull/${String(number)}` &&
    value.head.repo.full_name.toLowerCase() === expectedRepo && value.base.repo.full_name.toLowerCase() === expectedRepo &&
    value.head.ref === at.head && value.base.ref === at.base && (at.sha === undefined || value.head.sha === at.sha);
};
const validLifecycle = (value: z.infer<typeof remotePr>): boolean => value.merged_at === null || (value.state === 'closed' && value.merge_commit_sha !== null && value.merge_commit_sha !== undefined);
const notAsKept = (number: number): string => `PR #${String(number)} on GitHub is not the one Briefy kept: its repo, branch or commit differs`;
export const publicationObservation = async (gh: Gh, repo: string, at: Target, number: number): Promise<Result<{ readonly body: string; readonly state: 'open' | 'closed' | 'merged'; readonly headSha: string; readonly baseSha: string; readonly mergedSha: string | null }, string>> => {
  const [host, ...path] = at.target.split('/');
  const read = await gh(repo, ['api', '--hostname', host ?? '', `repos/${path.join('/')}/pulls/${String(number)}`]);
  if (!read.ok) return remoteErr(`cannot read PR #${String(number)} on GitHub: ${read.error}`);
  const parsed = attempt(() => remotePr.parse(JSON.parse(read.value)));
  if (!parsed.ok) return err(notAsKept(number));
  const value = parsed.value;
  if (!validLifecycle(value)) return err(notAsKept(number));
  if (!identityMatches(at, number, value)) return err(notAsKept(number));
  return ok({ body: value.body ?? '', state: value.merged_at === null ? value.state : 'merged', headSha: value.head.sha, baseSha: value.base.sha ?? '', mergedSha: value.merge_commit_sha ?? null });
};
export const publicationRemote = async (gh: Gh, repo: string, at: Target, number: number): Promise<Result<{ readonly body: string }, string>> => {
  const read = await publicationObservation(gh, repo, at, number);
  if (!read.ok) return read;
  return read.value.state === 'open' ? ok({ body: read.value.body }) : err(`PR #${String(number)} is ${read.value.state} on GitHub; nothing was pushed or opened`);
};

export type PublishedPr = { readonly number: number; readonly url: string; readonly base: string; readonly adopted: boolean; /** Why its text was not made this work's, where it was not. */ readonly unedited?: string };
const listed = z.array(z.object({ number: z.number().int().positive(), url: z.string(), baseRefName: z.string(), isCrossRepository: z.boolean() }));
type Sent = { readonly target: string; readonly head: string; readonly base: string };
/** The open pull request of this branch on GitHub, a fork's branch of the same name aside, or null where there is none. */
export const findOpen = async (gh: Gh, repo: string, at: Sent): Promise<Result<PublishedPr | null, string>> => {
  const read = await gh(repo, ['pr', 'list', '--repo', at.target, '--head', at.head, '--state', 'open', '--json', 'number,url,baseRefName,isCrossRepository', '--limit', '100']);
  if (!read.ok) return remoteErr(`cannot read the open pull requests of ${at.head}: ${read.error}`);
  const parsed = attempt(() => listed.parse(JSON.parse(read.value)));
  if (!parsed.ok) return err(`cannot read the open pull requests of ${at.head}: GitHub answered in a shape Briefy does not know`);
  const own = parsed.value.filter((row) => !row.isCrossRepository);
  const found = own.find((row) => row.baseRefName === at.base), other = own[0];
  if (found === undefined && other !== undefined) return err(`PR #${String(other.number)} is already open for ${at.head}, into ${other.baseRefName} and not ${at.base} · ${other.url}`);
  return ok(found === undefined ? null : { number: found.number, url: found.url, base: found.baseRefName, adopted: true });
};

/** **Where origin is, read off its address alone**: a folder on this computer, a GitHub host (GitHub Enterprise's too, by
 *  name), or another host. What the offer says before anything is asked (`lands-on.ts sayLanding`), and the first half of
 *  `pr-publication.ts notOnGithub`, which asks `gh` of another host before it says no pull request can open there. */
type OriginPlace = 'folder' | 'github' | 'host';
export const originPlace = (origin: string): OriginPlace => {
  if (/^(?:\/|\.{1,2}\/)/u.test(origin)) return 'folder';
  const host = (/^git@([\w.-]+):/u.exec(origin)?.[1] ?? (URL.canParse(origin) ? new URL(origin).hostname : '')).toLowerCase();
  return host === '' || host.includes('github') ? 'github' : 'host';
};

/** **What a push with no pull request is said as** (`pr-open.ts pushOnly`), and read back for the act's own row: "Opened
 *  the pull request for #1" stood over it (the 17-job matrix, 2026-11-30), though origin was a folder and no PR existed. */
export const pushedOnly = (head: string, at: { readonly origin: string; readonly why: string }): string => `pushed ${head} to origin (${at.origin}) — no pull request: ${at.why}`;
const PUSHED_ONLY = /^pushed (\S+) to origin \(.*\) — no pull request: ([^,\n]+)/u;
/** The row's headline of that answer — `pushed briefy/task-1 to origin; no pull request: origin is a folder on this
 *  computer` — or null where the answer is no push alone. */
export const pushedOnlyHeadline = (said: string): string | null => {
  const read = PUSHED_ONLY.exec(said.trim());
  return read === null ? null : `pushed ${read[1] ?? ''} to origin; no pull request: ${read[2] ?? ''}`;
};
