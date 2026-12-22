// **What a publication sends, read fresh each time**: the branch's commit, where origin is, and the evidence the work passed
// on. Nothing is recorded before the act (2026-12-16: a refused push left a record that refused every later `/pr`). A push
// of the same commit changes nothing, and GitHub opens one pull request for a branch: what stands there is asked of them.
import { z } from 'zod';
import type { CompletionRef } from '../core/completion.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import type { Gh } from './gh.js';
import { publicationEvidence, type PublicationProof } from './pr-publication-evidence.js';
import { remoteErr } from './pr-offline.js';
import { originPlace } from './pr-publication-remote.js';
import { git } from './results.js';
import { secretPushing } from '../workers/landed-secrets.js';

const remote = z.object({ nameWithOwner: z.string().regex(/^[\w.-]+\/[\w.-]+$/u), url: z.url() });
export type Publication = {
  readonly workId: string; readonly transport: string; /** `host/owner/repo`. */ readonly target: string;
  readonly head: string; readonly base: string; readonly sha: string; readonly brief: string; readonly summary: string;
  readonly evidence: string; readonly evidenceDisposition: CompletionRef['disposition'];
};

/** Credential-bearing/query URLs are refused before they can enter a receipt or an error message. */
const safeUrl = (url: URL): boolean => ['https:', 'ssh:'].includes(url.protocol) && url.password === '' && safeUser(url) && url.search === '' && url.hash === '';
const safeUser = (url: URL): boolean => url.username === '' || (url.protocol === 'ssh:' && url.username === 'git');
const safeTransport = (value: string): boolean => {
  if (/[\r\n\0]/u.test(value) || value.startsWith('-')) return false;
  if (/^(?:\/|\.{1,2}\/)/u.test(value)) return true;
  if (/^git@[\w.-]+:[\w./-]+$/u.test(value)) return true;
  return URL.canParse(value) && safeUrl(new URL(value));
};
const publicationTransport = async (repo: string): Promise<Result<string, string>> => {
  const [read, remotes] = await Promise.all([git(repo, ['remote', 'get-url', '--push', 'origin']), git(repo, ['remote'])]);
  if (!read.ok) return err(remotes.ok && !remotes.value.split('\n').includes('origin') ? 'this repo has no remote named origin; nothing was pushed' : `cannot read origin; nothing was pushed: ${read.error}`);
  return safeTransport(read.value.trim()) ? ok(read.value.trim()) : err('origin is an address Briefy does not push to, or holds a password or a query; nothing was pushed');
};
/** **Where origin is no GitHub repository, a pull request has no place** (the 17-job matrix, 2026-11-30: a project whose
 *  origin was a bare repo in another folder of this Mac got "cannot resolve the captured publication target", and its
 *  branch was never pushed; the plain agent pushed it). Its origin and why there is no PR: a folder on this computer,
 *  or a host that is no GitHub and that `gh` cannot find. Null where origin is on GitHub, or cannot be read. */
const hostOf = (origin: string): string => (/^git@([\w.-]+):/u.exec(origin)?.[1] ?? (URL.canParse(origin) ? new URL(origin).hostname : '')).toLowerCase();
export const notOnGithub = async (gh: Gh, repo: string): Promise<{ readonly origin: string; readonly why: string } | null> => {
  const transport = await publicationTransport(repo);
  if (!transport.ok) return null;
  const origin = transport.value;
  const place = originPlace(origin);
  // A GitHub Enterprise host is GitHub's too, and one gh cannot reach now may be offline (`pr-offline.ts`).
  if (place === 'github') return null;
  const found = await gh(repo, ['repo', 'view', origin, '--json', 'nameWithOwner,url']);
  if (found.ok) return null;
  return { origin, why: place === 'folder' ? 'origin is a folder on this computer, not a GitHub repository' : `origin is on ${hostOf(origin)}, not on GitHub` };
};
const targetIdentity = (text: string): string => {
  const value = remote.parse(JSON.parse(text)), url = new URL(value.url);
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.pathname.replace(/^\//u, '').replace(/\/$/u, '').toLowerCase() !== value.nameWithOwner.toLowerCase()) throw new Error('GitHub returned an ambiguous publication target');
  return `${url.host.toLowerCase()}/${value.nameWithOwner}`;
};
const wordsOf = (store: Store, id: string): Result<{ readonly brief: string; readonly summary: string }, string> => {
  const read = id.startsWith('g') ? store.goal(id) : store.task(id);
  if (!read.ok) return err(read.error.message);
  return read.value === null ? err('this work is not in Briefy’s records') : ok({ brief: 'brief' in read.value ? read.value.brief : read.value.line, summary: read.value.summary });
};
/** The work as it stands now, ready to send. `branch` is the local one, `head` its name on GitHub. */
export const publicationOf = async (d: { readonly store: Store }, gh: Gh, repo: string, at: { readonly workId: string; readonly branch: string; readonly head: string; readonly base: string }): Promise<Result<Publication, string>> => {
  const transport = await publicationTransport(repo);
  if (!transport.ok) return transport;
  const identity = await gh(repo, ['repo', 'view', transport.value, '--json', 'nameWithOwner,url']);
  if (!identity.ok) return remoteErr(`GitHub did not say which repo origin is: ${identity.error}`);
  const target = attempt(() => targetIdentity(identity.value));
  if (!target.ok) return err(target.error.message);
  const words = wordsOf(d.store, at.workId);
  if (!words.ok) return words;
  const tip = await verifiedTip(d.store, repo, { ...at, remote: transport.value });
  if (!tip.ok) return tip;
  return ok({ workId: at.workId, transport: transport.value, target: target.value, head: at.head, base: at.base, sha: tip.value.sha, ...words.value, evidence: tip.value.key, evidenceDisposition: tip.value.disposition });
};
/** The branch's commit with its evidence (a running or failed task has none), once what it sends `remote` holds no secret. */
export const verifiedTip = async (store: Store, repo: string, at: { readonly workId: string; readonly branch: string; readonly remote: string }): Promise<Result<PublicationProof & { readonly sha: string }, string>> => {
  const tip = await git(repo, ['rev-parse', '--verify', '--end-of-options', `${at.branch}^{commit}`]);
  if (!tip.ok) return tip;
  const sha = tip.value.trim(), evidence = publicationEvidence(store, at.workId, sha), secret = await secretPushing(git, repo, at.remote, [sha]);
  if (secret !== null) return err(`not published: ${secret}`);
  return evidence.ok ? ok({ ...evidence.value, sha }) : err(evidence.error.message);
};
/** The commit its evidence verified, never whatever the branch moved to meanwhile. The repo's own pre-push hook runs. */
export const pushPublication = async (repo: string, p: Publication): Promise<Result<void, string>> => {
  const pushed = await git(repo, ['push', p.transport, `${p.sha}:refs/heads/${p.head}`]);
  return pushed.ok ? ok(undefined) : remoteErr(`push failed: ${pushed.error}`);
};
