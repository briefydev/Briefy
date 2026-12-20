// One read-only reader of CI receipts: unchanged main's last green full run, and the runs a release tag needs.
import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { err, ok, type Result } from '../src/core/result.js';
import { gh, type Gh } from '../src/harness/gh.js';

type Platform = 'ubuntu-24.04' | 'macos-latest';
type Input = { readonly repo: string; readonly sha: string; readonly platform: Platform };
type Decision = { readonly run: boolean; readonly reason: string; readonly green: string };
type Release = { readonly problems: readonly string[]; readonly notes: readonly string[] };
type Run = { readonly id: number; readonly head_sha: string; readonly head_branch: string; readonly event: string; readonly status: string; readonly conclusion: string | null };
type Job = { readonly name: string; readonly head_sha: string; readonly status: string; readonly conclusion: string | null };

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const nullableString = (value: unknown): value is string | null => value === null || typeof value === 'string';
const isRun = (value: unknown): value is Run =>
  object(value) && Number.isSafeInteger(value['id']) && Number(value['id']) > 0 &&
  typeof value['head_sha'] === 'string' && /^[a-f0-9]{40}$/u.test(value['head_sha']) && typeof value['head_branch'] === 'string' &&
  typeof value['event'] === 'string' && typeof value['status'] === 'string' && nullableString(value['conclusion']);
const isRunPage = (value: unknown): value is { readonly workflow_runs: readonly Run[] } =>
  object(value) && Array.isArray(value['workflow_runs']) && value['workflow_runs'].every(isRun);
const isJob = (value: unknown): value is Job =>
  object(value) && typeof value['name'] === 'string' && typeof value['head_sha'] === 'string' &&
  typeof value['status'] === 'string' && nullableString(value['conclusion']);
const isJobPage = (value: unknown): value is { readonly jobs: readonly Job[] } =>
  object(value) && Array.isArray(value['jobs']) && value['jobs'].every(isJob);

/** Refuse an unexpected API shape rather than interpreting it as a green run or an empty history. */
const list = <T,>(text: string, accepts: (value: unknown) => value is T): Result<readonly T[], string> => {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return err('GitHub did not return a list');
    const values: readonly unknown[] = parsed;
    const result: T[] = [];
    for (const value of values) {
      if (!accepts(value)) return err('GitHub returned an invalid CI record');
      result.push(value);
    }
    return ok(result);
  } catch {
    return err('GitHub did not return JSON');
  }
};

const commitOf = (env: NodeJS.ProcessEnv): Result<{ readonly repo: string; readonly sha: string }, string> => {
  const repo = env['GITHUB_REPOSITORY'] ?? '';
  const sha = env['GITHUB_SHA'] ?? '';
  if (!/^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/iu.test(repo)) return err('GITHUB_REPOSITORY must name owner/repository');
  if (!/^[a-f0-9]{40}$/u.test(sha)) return err('GITHUB_SHA must be the full main commit');
  return ok({ repo, sha });
};

const inputOf = (env: NodeJS.ProcessEnv): Result<Input, string> => {
  const commit = commitOf(env);
  if (!commit.ok) return commit;
  const platform = env['CI_NIGHTLY_OS'];
  if (platform !== 'ubuntu-24.04' && platform !== 'macos-latest') return err('CI_NIGHTLY_OS must be ubuntu-24.04 or macos-latest');
  return ok({ ...commit.value, platform });
};

const suite = (platform: Platform): readonly string[] => [`gates (${platform})`, ...[1, 2, 3, 4].map((shard) => `tests ${shard}/4 (${platform})`)];

/** A successful workflow can contain skipped jobs. Only the full set of successful checks is reusable. */
const checked = (jobs: readonly Job[], input: Input): boolean => {
  const names = [...suite(input.platform), `evals (${input.platform})`];
  return names.every((name) => {
    const matches = jobs.filter((job) => job.name === name);
    return matches.length === 1 && matches.every((job) => job.head_sha === input.sha && job.status === 'completed' && job.conclusion === 'success');
  });
};

const candidate = (run: Run): boolean =>
  run.head_branch === 'main' && ['push', 'schedule', 'workflow_dispatch', 'workflow_call'].includes(run.event) &&
  run.status === 'completed' && run.conclusion === 'success';

const jobsOf = async (run: Gh, cwd: string, repo: string, id: number): Promise<Result<readonly Job[], string>> => {
  const response = await run(cwd, ['api', `repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100`, '--paginate', '--slurp'], { timeoutMs: 20_000 });
  if (!response.ok) return err(`cannot read CI run ${id}: ${response.error}`);
  const pages = list(response.value, isJobPage);
  return pages.ok ? ok(pages.value.flatMap((page) => page.jobs)) : pages;
};

/** The same full-run receipt both skips unchanged main and supplies suspects' range; gates-only pushes never count. */
export const nightlyDecision = async (run: Gh, cwd: string, env: NodeJS.ProcessEnv): Promise<Result<Decision, string>> => {
  const input = inputOf(env);
  if (!input.ok) return input;
  const { repo, sha } = input.value;
  const history = await run(cwd, [
    'api', `repos/${repo}/actions/workflows/ci.yml/runs?branch=main&status=success&per_page=100`,
    '--paginate', '--slurp',
  ], { timeoutMs: 20_000 });
  if (!history.ok) return err(`cannot read CI history: ${history.error}`);
  const runs = list(history.value, isRunPage);
  if (!runs.ok) return runs;
  for (const previous of runs.value.flatMap((page) => page.workflow_runs)) {
    if (!candidate(previous)) continue;
    const jobs = await jobsOf(run, cwd, repo, previous.id);
    if (!jobs.ok) return jobs;
    if (checked(jobs.value, { ...input.value, sha: previous.head_sha })) {
      const unchanged = previous.head_sha === sha;
      return ok({ run: !unchanged, green: previous.head_sha, reason: `${previous.head_sha} passed on ${input.value.platform} in CI run ${previous.id}; main ${unchanged ? 'unchanged' : 'moved'}` });
    }
  }
  return ok({ run: true, green: '', reason: `no successful full CI run on main for ${input.value.platform}` });
};

const RELEASE_EVENTS: readonly string[] = ['push', 'schedule', 'workflow_dispatch'];
const PLATFORMS: readonly Platform[] = ['ubuntu-24.04', 'macos-latest'];

/** Each job's best conclusion on this commit across its finished full runs: a success is never overwritten by a retry's failure. */
const seenOn = async (run: Gh, cwd: string, repo: string, sha: string): Promise<Result<ReadonlyMap<string, string>, string>> => {
  const history = await run(cwd, ['api', `repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=100`, '--paginate', '--slurp'], { timeoutMs: 20_000 });
  if (!history.ok) return err(`cannot read CI history: ${history.error}`);
  const runs = list(history.value, isRunPage);
  if (!runs.ok) return runs;
  const seen = new Map<string, string>();
  const full = runs.value.flatMap((page) => page.workflow_runs).filter((r) => r.head_sha === sha && r.status === 'completed' && RELEASE_EVENTS.includes(r.event));
  for (const previous of full) {
    const jobs = await jobsOf(run, cwd, repo, previous.id);
    if (!jobs.ok) return jobs;
    for (const job of jobs.value.filter((j) => j.head_sha === sha && j.status === 'completed' && seen.get(j.name) !== 'success')) seen.set(job.name, job.conclusion ?? 'unknown');
  }
  return ok(seen);
};

/** A tag ships only a commit on main whose gates and test shards passed on Linux and macOS; evals are reported, not required. */
export const releaseDecision = async (run: Gh, cwd: string, env: NodeJS.ProcessEnv): Promise<Result<Release, string>> => {
  const commit = commitOf(env);
  if (!commit.ok) return commit;
  const { repo, sha } = commit.value;
  const compared = await run(cwd, ['api', `repos/${repo}/compare/${sha}...main`, '--jq', '.status'], { timeoutMs: 20_000 });
  if (!compared.ok) return err(`cannot compare ${sha} with main: ${compared.error}`);
  const status = compared.value.trim();
  const seen = await seenOn(run, cwd, repo, sha);
  if (!seen.ok) return seen;
  const said = (name: string): string => `${name} ${seen.value.get(name) ?? 'never ran'}`;
  const missing = PLATFORMS.flatMap(suite).filter((name) => seen.value.get(name) !== 'success');
  return ok({
    problems: [
      ...(['ahead', 'identical'].includes(status) ? [] : [`${sha} is not on main (GitHub compares it as ${status || 'nothing'})`]),
      ...(missing.length === 0 ? [] : [`CI has not passed on ${sha}: ${missing.map(said).join(', ')}`]),
    ],
    notes: PLATFORMS.map((platform) => `evals (${platform})`).filter((name) => seen.value.get(name) !== 'success')
      .map((name) => `${said(name)} on ${sha}; a release does not wait for evals`),
  });
};

const nightly = async (): Promise<void> => {
  const output = process.env['GITHUB_OUTPUT'];
  if (output === undefined || output === '') throw new Error('GITHUB_OUTPUT is required');
  const decision = await nightlyDecision(gh, process.cwd(), process.env);
  if (!decision.ok) throw new Error(decision.error);
  await appendFile(output, `run=${String(decision.value.run)}\ngreen=${decision.value.green}\n`);
  console.log(`nightly: ${decision.value.reason}; ${decision.value.run ? 'running checks' : 'skipping checks'}`);
};

const release = async (): Promise<void> => {
  const decision = await releaseDecision(gh, process.cwd(), process.env);
  if (!decision.ok) throw new Error(decision.error);
  for (const note of decision.value.notes) console.log(`::warning::${note}`);
  for (const problem of decision.value.problems) console.log(`::error::${problem}`);
  if (decision.value.problems.length === 0) {
    console.log('release: the commit is on main and passed CI on Linux and macOS');
    return;
  }
  const tag = process.env['GITHUB_REF_NAME'] ?? '<tag>';
  console.log(`release: nothing was built. Run \`gh workflow run ci.yml --ref ${tag} -f macos=true\`, and once it is green re-run this release.`);
  process.exitCode = 1;
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2] === 'release' ? 'release' : 'nightly';
  try {
    await (mode === 'release' ? release() : nightly());
  } catch (error: unknown) {
    console.error(`${mode}: ${error instanceof Error ? error.message : 'decision failed'}`);
    process.exitCode = 1;
  }
}
