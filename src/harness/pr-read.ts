// What GitHub says about one PR (row 1, step 4), in one `gh api graphql` call: its state, its head, every check
// on that head, the review's verdict, whether it can merge, and what people said on it — review threads with
// their resolved flag, and plain comments. `gh pr view --json` has no resolved flag, and a resolved thread is a
// thing already dealt with; one query instead of three keeps the watch at one call per PR per poll (Parallel
// Code's cap, learnt). `{owner}` and `{repo}` are filled by `gh` from the checkout's own remote.
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { attempt, err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { Gh } from './gh.js';
import { prFacts, type PrFacts } from '../core/rpc.js';
import { attributionOf } from './root-cause.js';

type CheckState = 'pass' | 'fail' | 'pending';
export type PrCheck = {
  readonly name: string; readonly state: CheckState; readonly url: string;
  /** The failure's own words where Briefy ran the check itself (`pr-gate.ts`), not GitHub. */
  readonly tail?: string;
  /** CI evidence is separate from tail, whose presence identifies a local check to pr-fix. */
  readonly failure?: CheckFailure;
  /** Main's merged repair this check waited on (`pr-attribution.ts`): this check's own repair brings the base in. */
  readonly waited?: string;
};

/** One thing a person said: a review thread's first comment, or a plain comment on the PR. `trusted`: said by
 *  someone with a say in the repo (`TRUSTED`). */
export type PrSaid = { readonly key: string; readonly body: string; readonly author: string; readonly bot: boolean; readonly trusted: boolean; readonly thread: string; readonly path: string };

export type PrView = {
  readonly state: 'OPEN' | 'MERGED' | 'CLOSED';
  readonly head: string;
  readonly fork: boolean;
  /** `APPROVED`, `REVIEW_REQUIRED`, `CHANGES_REQUESTED`, or '' where the repo asks for no review. */
  readonly review: string;
  /** GitHub's `mergeStateStatus`: `CLEAN`, `BLOCKED`, `DIRTY` (a conflict), `BEHIND`, `UNSTABLE`, … */
  readonly mergeable: string;
  /** The base branch's tip now — `baseRef.target`, never `baseRefOid`, which stays where the base was at the PR's last
   *  push (proof run 14: `2652a4ec` against a main already at `982ce545`): a conflict with a base that moved is new. */
  readonly base?: string;
  readonly checks: readonly PrCheck[];
  /** How many of them are running or ran: a job skipped at once checked nothing. Absent — a test's view — each did. */
  readonly ran?: number;
  readonly said: readonly PrSaid[];
  readonly facts: PrFacts;
};

/** Every reply Briefy posts carries this, so the next poll never reads its own words as a person's. */
export const OWN_MARK = '<!-- briefy -->';

const QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){
state isCrossRepository headRefOid baseRef{target{oid}} reviewDecision mergeStateStatus mergeable
commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){pageInfo{hasNextPage} nodes{__typename ... on CheckRun{name conclusion status detailsUrl} ... on StatusContext{context state targetUrl}}}}}}}
reviewThreads(first:100){pageInfo{hasNextPage} nodes{id isResolved path comments(first:100){pageInfo{hasNextPage} nodes{databaseId body url authorAssociation author{__typename login}}}}}
comments(last:40){nodes{databaseId body authorAssociation author{__typename login}}}
reviews(last:20){nodes{databaseId state body authorAssociation author{__typename login}}}
}}}`;

const FAILED: ReadonlySet<string> = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']);
const PASSED: ReadonlySet<string> = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

type Node = Record<string, unknown>;
const nodes = (v: unknown): readonly Node[] => (isObject(v) && Array.isArray(v['nodes']) ? v['nodes'].filter(isObject) : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const at = (v: unknown, ...path: readonly string[]): unknown => path.reduce<unknown>((o, k) => (isObject(o) ? o[k] : undefined), v);

const checkOf = (n: Node): PrCheck => {
  if (n['__typename'] === 'StatusContext') {
    const s = text(n['state']);
    return { name: text(n['context']), state: s === 'SUCCESS' ? 'pass' : s === 'PENDING' || s === 'EXPECTED' ? 'pending' : 'fail', url: text(n['targetUrl']) };
  }
  const c = text(n['conclusion']);
  return { name: text(n['name']), state: PASSED.has(c) ? 'pass' : FAILED.has(c) ? 'fail' : 'pending', url: text(n['detailsUrl']) };
};

/** Who may ask for a fix: the repo's owner, its organisation's members and the people it let in. Anyone can
 *  comment on a public repo's PR, and what they say becomes a fix's brief — on full-auto with nobody asked — and
 *  the fix's app is then run for the video. GitHub says who someone is to the repo (`authorAssociation`); a word
 *  that does not say so — an older answer, a stand-in — is a stranger's. */
const TRUSTED: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

const authorOf = (n: Node): { readonly author: string; readonly bot: boolean; readonly trusted: boolean } => {
  const login = text(at(n, 'author', 'login'));
  return { author: login, bot: at(n, 'author', '__typename') === 'Bot' || login.endsWith('[bot]') || login === '', trusted: TRUSTED.has(text(n['authorAssociation'])) };
};

/** What people said that still stands: unresolved threads, plain comments, and reviews that asked for changes. */
const saidOf = (pr: Node): readonly PrSaid[] => {
  const threads = nodes(pr['reviewThreads']).filter((t) => t['isResolved'] !== true).flatMap((t) => {
    const first = nodes(t['comments'])[0];
    return first === undefined ? [] : [{ key: `thread:${text(t['id'])}`, body: text(first['body']), ...authorOf(first), thread: text(t['id']), path: text(t['path']) }];
  });
  const comments = nodes(pr['comments']).map((c) => ({ key: `comment:${String(c['databaseId'])}`, body: text(c['body']), ...authorOf(c), thread: '', path: '' }));
  const reviews = nodes(pr['reviews']).filter((r) => r['state'] === 'CHANGES_REQUESTED' && text(r['body']).trim() !== '').map((r) => ({ key: `review:${String(r['databaseId'])}`, body: text(r['body']), ...authorOf(r), thread: '', path: '' }));
  return [...threads, ...comments, ...reviews].filter((s) => !s.body.includes(OWN_MARK));
};

/** GitHub lists a check once per run it had on this commit — a re-run shows twice. The last one listed is the
 *  newest, and it is the one that stands. */
const newestByName = (checks: readonly PrCheck[]): readonly PrCheck[] => [...new Map(checks.map((c) => [c.name, c])).values()];

const hasMore = (v: unknown): boolean => at(v, 'pageInfo', 'hasNextPage') === true;
const factsOf = (pr: Node, checks: readonly PrCheck[], contexts: unknown): Result<PrFacts, string> => {
  const threads = nodes(pr['reviewThreads']).filter((t) => t['isResolved'] === false);
  const parsed = prFacts.safeParse({
    checks,
    reviewDecision: pr['reviewDecision'] ?? '',
    mergeability: pr['mergeable'] ?? 'UNKNOWN',
    mergeStateStatus: text(pr['mergeStateStatus']),
    unresolvedComments: threads.flatMap((t) => nodes(t['comments']).map((comment) => ({
      thread: text(t['id']), path: text(t['path']), body: text(comment['body']),
      author: text(at(comment, 'author', 'login')), url: text(comment['url']),
    }))),
    checksTruncated: hasMore(contexts),
    commentsTruncated: hasMore(pr['reviewThreads']) || threads.some((t) => hasMore(t['comments'])),
  });
  return parsed.success ? ok(parsed.data) : err(`GitHub answered with invalid PR facts: ${parsed.error.message}`);
};

/** The parse, pure: what the query answered, or why it is not a PR. */
export const viewOf = (json: unknown): Result<PrView, string> => {
  const errors = at(json, 'errors');
  if (Array.isArray(errors) && errors.length > 0) return err('GitHub could not read all PR facts');
  const pr = at(json, 'data', 'repository', 'pullRequest');
  if (!isObject(pr)) return err('GitHub answered with no pull request');
  const state = text(pr['state']);
  if (state !== 'OPEN' && state !== 'MERGED' && state !== 'CLOSED') return err('GitHub answered with an invalid PR state');
  const commit = nodes(pr['commits'])[0];
  const contexts = at(commit, 'commit', 'statusCheckRollup', 'contexts');
  const listed = nodes(contexts);
  const checks = newestByName(listed.map(checkOf).filter((c) => c.name !== ''));
  const facts = factsOf(pr, checks, contexts);
  if (!facts.ok) return facts;
  return ok({
    state,
    head: text(pr['headRefOid']),
    fork: pr['isCrossRepository'] === true,
    review: text(pr['reviewDecision']),
    mergeable: text(pr['mergeStateStatus']),
    base: text(at(pr, 'baseRef', 'target', 'oid')),
    checks,
    ran: listed.filter((n) => text(n['conclusion']) !== 'SKIPPED').length,
    said: saidOf(pr),
    facts: facts.value,
  });
};

/** One PR, read. */
export const readPr = async (gh: Gh, repo: string, number: number): Promise<Result<PrView, string>> => {
  if (repo.trim() === '' || !Number.isSafeInteger(number) || number <= 0) return err('reading a PR needs a repo and a positive PR number');
  const answered = await gh(repo, ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', `n=${String(number)}`, '-f', `query=${QUERY}`]);
  if (!answered.ok) return answered;
  const json = attempt((): unknown => JSON.parse(answered.value));
  return json.ok ? viewOf(json.value) : err('GitHub answered with something that is not JSON');
};

/** The run id inside a check's URL (`…/actions/runs/123/job/456`), for its log. */
const runOf = (url: string): string => /\/actions\/runs\/([1-9]\d*)(?:\/|$)/u.exec(url)?.[1] ?? '';

const LOG_LINES = 20;

type CheckFailure = { readonly tail: string; readonly infrastructure: boolean; readonly run: string };

const infrastructureStep = (lines: readonly string[], step: number, start: number, error: number): boolean => {
  if (error < 0) return false;
  // The runner prints the uses: reference in an action's Run group, and shell: in a run: group's header.
  // An action after repository commands began is not setup evidence by itself.
  const setup = /^##\[group\]Run (?:[^\s@]+@\S+|\.\/\S+|docker:\/\/\S+)$/u.test(lines[step] ?? '')
    && !lines.slice(0, start).some((line) => /^\s*shell:/u.test(line));
  const message = lines[error] ?? '';
  const download = /\b(?:download(?:ing|ed)?|curl|wget)\b/iu.test(lines.slice(Math.max(0, step), error + 1).join('\n'));
  return setup || /\bHTTP\b.*\b5\d{2}\b/iu.test(message)
    || (download && /\b(?:time[ -]?out|timed out|ETIMEDOUT|ECONNRESET|connection reset)\b/iu.test(message));
};

/** A job's failed step, through its first error, without timestamps, colour or later cleanup output. */
const failedStep = (log: string): Omit<CheckFailure, 'run'> => {
  const lines = stripVTControlCharacters(log).trimEnd().split(/\r?\n/u)
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z[ \t]?/u, ''));
  const error = lines.findIndex((line) => line.startsWith('##[error]'));
  const end = error < 0 ? lines.length : error + 1;
  const step = lines.slice(0, end).findLastIndex((line) => line.startsWith('##[group]Run '));
  const headerEnd = step < 0 ? -1 : lines.indexOf('##[endgroup]', step);
  const start = headerEnd >= 0 && headerEnd < end ? headerEnd + 1 : step + 1;
  return { tail: lines.slice(Math.max(start, end - LOG_LINES), end).join('\n'), infrastructure: infrastructureStep(lines, step, start, error) };
};

/** Read attribution alongside the existing per-job evidence; unreadable evidence is not an infrastructure verdict. */
export const readFailure = async (gh: Gh, repo: string, check: PrCheck): Promise<Result<CheckFailure, string>> => {
  if (check.tail !== undefined) return ok({ tail: check.tail, infrastructure: false, run: '' });
  if (check.failure !== undefined) return ok(check.failure);
  if (repo.trim() === '') return err('reading a failed check needs a repo');
  const run = runOf(check.url);
  if (run === '') return ok({ tail: '', infrastructure: false, run: '' });
  const job = /\/actions\/runs\/\d+\/job\/([1-9]\d*)(?:\/|$)/u.exec(check.url)?.[1];
  if (job !== undefined) {
    const log = await gh(repo, ['api', '--allow-escape-sequences', `repos/{owner}/{repo}/actions/jobs/${job}/logs`]);
    return log.ok ? ok({ ...failedStep(log.value), run }) : log;
  }
  const log = await gh(repo, ['run', 'view', run, '--log-failed']);
  // A combined run log cannot prove that every failed job is infrastructure.
  return log.ok ? ok({ tail: log.value.trimEnd().split('\n').slice(-LOG_LINES).join('\n'), infrastructure: false, run }) : log;
};

/** Up to 20 lines of a red check's own failed step, available before its sibling jobs finish.
 *  Run-only URLs retain the run-log fallback. '' where the log cannot be read. */
export const logTail = async (gh: Gh, repo: string, check: PrCheck): Promise<string> => {
  const failure = await readFailure(gh, repo, check);
  return failure.ok ? failure.value.tail : '';
};

export type InfrastructureRun = { readonly id: string; readonly pending: boolean };
type FailureMemory = { readonly pushed: string; readonly seen: readonly string[] };
type Failures = {
  readonly checks: readonly PrCheck[];
  readonly runs: readonly InfrastructureRun[];
  readonly unreadable: readonly { readonly check: PrCheck; readonly run: string }[];
  readonly errors: readonly string[];
  readonly seen: readonly string[];
};

const failureMark = z.object({
  name: z.string(), url: z.string(),
  failure: z.object({ tail: z.string(), infrastructure: z.boolean(), run: z.string() }),
});

/** Keep raw GitHub facts red; only the watch's decision sees infrastructure or unreadable failures as waiting.
 *  Rerunning a run is safe only when all its red jobs are infrastructure and its siblings have finished.
 *  Reuse successful reads in seen until the head, job URL or state changes, including across daemon restarts. */
export const readFailures = async (gh: Gh, repo: string, checks: readonly PrCheck[], memory: FailureMemory): Promise<Failures> => {
  const errors: string[] = [];
  const prefix = `${memory.pushed}:failure:`;
  const cached = memory.seen.filter((mark) => mark.startsWith(prefix)).flatMap((mark) => {
    const json = attempt((): unknown => JSON.parse(mark.slice(prefix.length)));
    const parsed = failureMark.safeParse(json.ok ? json.value : undefined);
    if (parsed.success) return [parsed.data];
    errors.push('invalid saved CI evidence; reading the job again');
    return [];
  });
  const reads = await Promise.all(checks.filter((c) => c.state === 'fail').map(async (check) => ({
    check, failure: await readFailure(gh, repo, {
      ...check, ...cached.find((c) => c.name === check.name && c.url === check.url),
    }),
  })));
  const infrastructure = new Set<string>();
  const runs = new Set<string>();
  const evidence = new Map<string, CheckFailure>();
  const unreadable: Failures['unreadable'][number][] = [];
  for (const { check, failure } of reads) {
    if (!failure.ok) {
      errors.push(`could not read ${check.name} failure — ${failure.error}`);
      const run = runOf(check.url);
      unreadable.push({
        run, check: { ...check, failure: { tail: `Job log could not be read: ${failure.error}`, infrastructure: false, run } },
      });
      continue;
    }
    evidence.set(check.name, failure.value);
    if (attributionOf({ message: failure.value.tail, classification: failure.value }).kind === 'outside') {
      infrastructure.add(check.name);
      runs.add(failure.value.run);
    }
  }
  const retryable = [...runs].flatMap((run) => {
    const jobs = checks.filter((c) => runOf(c.url) === run);
    return jobs.filter((c) => c.state === 'fail').every((c) => infrastructure.has(c.name))
      ? [{ id: run, pending: jobs.some((c) => c.state === 'pending') }] : [];
  });
  const attributed = checks.map((c): PrCheck => {
    const failure = evidence.get(c.name);
    if (failure === undefined) return c.state === 'fail' ? { ...c, state: 'pending' } : c;
    return { ...c, failure, state: infrastructure.has(c.name) ? 'pending' : c.state };
  });
  const seen = [
    ...memory.seen.filter((mark) => !mark.startsWith(prefix)),
    ...attributed.flatMap((c) => c.failure === undefined ? [] : [
      `${prefix}${JSON.stringify({ name: c.name, url: c.url, failure: c.failure })}`,
    ]),
  ];
  return { errors, runs: retryable, unreadable, checks: attributed, seen };
};
