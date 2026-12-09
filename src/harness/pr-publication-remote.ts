import type { PublicationIntent } from './pr-publication.js';
// The authoritative PR observation identifies both repositories and refs, not the caller's current checkout.
import { z } from 'zod';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Gh } from './gh.js';

export const publicationUnresolved = 'PR publication outcome is unresolved; Briefy will only look for its existing result, not create another PR';
/** As much of a commit as a line needs to name it. */
const SHORT_SHA = 12;
/** A recorded push is never sent again (plan S3: a recorded effect is not re-executed), so the way on is yours to take. */
const pushYourself = (intent: Pick<PublicationIntent, 'workId' | 'head' | 'sha'>): string => `push ${intent.sha.slice(0, SHORT_SHA)} to ${intent.head} yourself, then /pr ${intent.workId} finds it`;
export const pushUnresolved = (intent: Pick<PublicationIntent, 'workId' | 'head' | 'sha'>): string => `PR branch push outcome is unresolved: ${intent.head} is not at ${intent.sha.slice(0, SHORT_SHA)} on the remote, and Briefy never sends a recorded push again — ${pushYourself(intent)}`;
/** What a restart left a publication waiting on, said by what was recorded — a network wait only where it was one — and
 *  the command that takes it up from there. */
const STOPPED_AT: Readonly<Record<string, string>> = { planned: 'before anything was sent', pushed: 'after its branch was pushed, before the PR was made' };
type Recorded = Pick<PublicationIntent, 'state' | 'head' | 'sha' | 'workId' | 'update'>;
/** A push or a create sent with no outcome recorded: never sent again, only looked for. */
const dispatched = (id: string, intent: Recorded): string | null => {
  if (intent.state === 'pushing') return `its PR branch push was interrupted when Briefy restarted, and Briefy never sends a recorded push again — ${pushYourself(intent)}`;
  if (intent.state !== 'creating') return null;
  return intent.update === undefined ? `its PR creation was interrupted when Briefy restarted — /pr ${id} looks for the PR it may have made, never makes another` : `its PR update was interrupted when Briefy restarted — /pr ${id} reconciles it by reading the PR back, never editing it twice`;
};
export const droppedPublication = (id: string, intent: Recorded | null, o: { readonly kept: boolean; readonly waited: string | null }): string => {
  const verb = o.kept ? 'reconciles' : 'opens', sent = intent === null ? null : dispatched(id, intent);
  if (sent !== null) return sent;
  const at = intent === null || o.waited !== null ? undefined : STOPPED_AT[intent.state];
  return at === undefined ? `${o.waited ?? 'its PR publication was interrupted when Briefy restarted'} — /pr ${id} ${verb} it` : `its PR publication was interrupted when Briefy restarted, ${at} — /pr ${id} ${verb} it`;
};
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
export const publicationObservation = async (gh: Gh, repo: string, at: Target, number: number): Promise<Result<{ readonly body: string; readonly state: 'open' | 'closed' | 'merged'; readonly headSha: string; readonly baseSha: string; readonly mergedSha: string | null }, string>> => {
  const [host, ...path] = at.target.split('/');
  const read = await gh(repo, ['api', '--hostname', host ?? '', `repos/${path.join('/')}/pulls/${String(number)}`]);
  if (!read.ok) return err(publicationUnresolved);
  const parsed = attempt(() => remotePr.parse(JSON.parse(read.value)));
  if (!parsed.ok) return err(publicationUnresolved);
  const value = parsed.value;
  if (!validLifecycle(value)) return err(publicationUnresolved);
  if (!identityMatches(at, number, value)) return err(publicationUnresolved);
  return ok({ body: value.body ?? '', state: value.merged_at === null ? value.state : 'merged', headSha: value.head.sha, baseSha: value.base.sha ?? '', mergedSha: value.merge_commit_sha ?? null });
};
export const publicationRemote = async (gh: Gh, repo: string, at: Target, number: number): Promise<Result<{ readonly body: string }, string>> => {
  const read = await publicationObservation(gh, repo, at, number);
  if (!read.ok) return read;
  return read.value.state === 'open' ? ok({ body: read.value.body }) : err(`the recorded publication exists but is ${read.value.state}; reconcile that PR, no new PR was created`);
};

export const publicationMarker = (intent: PublicationIntent): string => `<!-- briefy:pr-publication:${intent.id} -->`;
const listedSha = z.string().regex(/^[0-9a-f]{40,64}$/u);
export type PublishedPr = { readonly number: number; readonly url: string; readonly base: string; readonly adopted: boolean; readonly uploaded: string };
const pr = z.object({ number: z.number().int().positive(), url: z.string(), baseRefName: z.string(), headRefName: z.string(), headRefOid: listedSha, body: z.string(), headRepository: z.object({ nameWithOwner: z.string() }), state: z.enum(['OPEN', 'CLOSED', 'MERGED']) });
const matched = (intent: PublicationIntent, value: z.infer<typeof pr>, o: { readonly marked: boolean }): boolean => value.baseRefName === intent.base && value.headRefName === intent.head && value.headRefOid === intent.sha && value.headRepository.nameWithOwner.toLowerCase() === intent.target.split('/').slice(1).join('/').toLowerCase() && value.url === `https://${intent.target}/pull/${String(value.number)}` && (!o.marked || value.body.includes(publicationMarker(intent)));
const madeOf = (value: z.infer<typeof pr>, o: { readonly adopted: boolean }): Result<PublishedPr, string> => value.state === 'OPEN' ? ok({ number: value.number, url: value.url, base: value.baseRefName, adopted: o.adopted, uploaded: '' }) : err(`the recorded publication exists but is ${value.state.toLowerCase()}; reconcile that PR, no new PR was created`);
const findRecorded = async (gh: Gh, repo: string, intent: PublicationIntent): Promise<Result<PublishedPr, string>> => {
    const owner = intent.target.split('/')[1] ?? '';
    const read = await gh(repo, ['api', '--paginate', '--slurp', '--hostname', intent.target.split('/')[0] ?? '', `repos/${intent.target.split('/').slice(1).join('/')}/pulls?state=all&head=${encodeURIComponent(`${owner}:${intent.head}`)}&per_page=100`]);
    if (!read.ok) return err(publicationUnresolved);
    const parsed = attempt(() => z.array(z.array(z.object({ number: z.number(), html_url: z.string(), body: z.string().nullable(), state: z.enum(['open', 'closed']), merged_at: z.string().nullable(), head: z.object({ ref: z.string(), sha: listedSha, repo: z.object({ full_name: z.string() }) }), base: z.object({ ref: z.string() }) }))).parse(JSON.parse(read.value)).flat().map((row) => pr.parse({ number: row.number, url: row.html_url, body: row.body ?? '', headRefName: row.head.ref, headRefOid: row.head.sha, baseRefName: row.base.ref, headRepository: { nameWithOwner: row.head.repo.full_name }, state: row.merged_at === null ? row.state.toUpperCase() : 'MERGED' })));
    if (!parsed.ok) return err(publicationUnresolved);
    const found = parsed.value.filter((row) => matched(intent, row, { marked: true }));
    const first = found[0];
    return found.length === 1 && first !== undefined ? madeOf(first, { adopted: true }) : err(publicationUnresolved);
};
const findInitial = async (gh: Gh, repo: string, intent: PublicationIntent): Promise<Result<PublishedPr | null, string>> => {
  const read = await gh(repo, ['pr', 'list', '--repo', intent.target, '--head', intent.head, '--state', 'open', '--json', 'number,url,baseRefName,headRefName,headRefOid,body,headRepository,state', '--limit', '100']);
  if (!read.ok) return read;
  const parsed = attempt(() => z.array(pr).parse(JSON.parse(read.value)));
  if (!parsed.ok) return err('cannot read existing pull requests; no create was attempted');
  if (parsed.value.length === 0) return ok(null);
  const first = parsed.value[0];
  return parsed.value.length === 1 && first !== undefined && matched(intent, first, { marked: false }) ? madeOf(first, { adopted: true }) : err('existing pull request does not match the captured publication');
};
export const findPublication = (gh: Gh, repo: string, intent: PublicationIntent, o: { readonly uncertain: boolean }): Promise<Result<PublishedPr | null, string>> => o.uncertain ? findRecorded(gh, repo, intent) : findInitial(gh, repo, intent);
export const observeCreated = async (gh: Gh, repo: string, intent: PublicationIntent, url: string): Promise<Result<PublishedPr, string>> => {
  const read = await gh(repo, ['pr', 'view', url, '--repo', intent.target, '--json', 'number,url,baseRefName,headRefName,headRefOid,body,headRepository,state']);
  if (!read.ok) return err(publicationUnresolved);
  const parsed = attempt(() => pr.parse(JSON.parse(read.value)));
  if (!parsed.ok || parsed.value.url !== url || !matched(intent, parsed.value, { marked: true })) return err(publicationUnresolved);
  const remote = await publicationRemote(gh, repo, intent, parsed.value.number);
  return remote.ok && remote.value.body.includes(publicationMarker(intent)) ? madeOf(parsed.value, { adopted: false }) : err(remote.ok ? publicationUnresolved : remote.error);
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
