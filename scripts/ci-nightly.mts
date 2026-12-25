// One read-only decider: whether main moved since its last green full run, and which commit that was.
import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { err, ok, type Result } from '../src/core/result.js';
import { gh, type Gh } from '../src/harness/gh.js';

type Platform = 'ubuntu-24.04' | 'macos-latest';
type Input = { readonly repo: string; readonly sha: string; readonly platform: Platform };
type Decision = { readonly run: boolean; readonly reason: string; readonly green: string };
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

const inputOf = (env: NodeJS.ProcessEnv): Result<Input, string> => {
  const repo = env['GITHUB_REPOSITORY'] ?? '';
  const sha = env['GITHUB_SHA'] ?? '';
  const platform = env['CI_NIGHTLY_OS'];
  if (!/^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/iu.test(repo)) return err('GITHUB_REPOSITORY must name owner/repository');
  if (!/^[a-f0-9]{40}$/u.test(sha)) return err('GITHUB_SHA must be the full main commit');
  if (platform !== 'ubuntu-24.04' && platform !== 'macos-latest') return err('CI_NIGHTLY_OS must be ubuntu-24.04 or macos-latest');
  return ok({ repo, sha, platform });
};

/** The jobs `ci.yml` cuts the suite into. */
const SHARDS: Readonly<Record<Platform, number>> = { 'ubuntu-24.04': 16, 'macos-latest': 12 };

/** A successful workflow can contain skipped jobs. Only the full set of successful checks is reusable. */
const checked = (jobs: readonly Job[], input: Input): boolean => {
  const names = [
    `gates (${input.platform})`, `cli-hooks (${input.platform})`, `evals (${input.platform})`,
    ...Array.from({ length: SHARDS[input.platform] }, (_, i) => `tests ${i + 1}/${SHARDS[input.platform]} (${input.platform})`),
  ];
  return names.every((name) => {
    const matches = jobs.filter((job) => job.name === name);
    return matches.length === 1 && matches.every((job) => job.head_sha === input.sha && job.status === 'completed' && job.conclusion === 'success');
  });
};

/** A run that can hold a full green one. No push runs macOS, and main has a push for every landing: they are not read for it. */
const candidate = (run: Run, platform: Platform): boolean =>
  !(platform === 'macos-latest' && run.event === 'push') && run.head_branch === 'main' && ['push', 'schedule', 'workflow_dispatch', 'workflow_call'].includes(run.event) &&
  run.status === 'completed' && run.conclusion === 'success';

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
    if (!candidate(previous, input.value.platform)) continue;
    const response = await run(cwd, ['api', `repos/${repo}/actions/runs/${previous.id}/jobs?filter=latest&per_page=100`, '--paginate', '--slurp'], { timeoutMs: 20_000 });
    if (!response.ok) return err(`cannot read CI run ${previous.id}: ${response.error}`);
    const pages = list(response.value, isJobPage);
    if (!pages.ok) return pages;
    if (checked(pages.value.flatMap((page) => page.jobs), { ...input.value, sha: previous.head_sha })) {
      const unchanged = previous.head_sha === sha;
      return ok({ run: !unchanged, green: previous.head_sha, reason: `${previous.head_sha} passed on ${input.value.platform} in CI run ${previous.id}; main ${unchanged ? 'unchanged' : 'moved'}` });
    }
  }
  return ok({ run: true, green: '', reason: `no successful full CI run on main for ${input.value.platform}` });
};

const main = async (): Promise<void> => {
  const output = process.env['GITHUB_OUTPUT'];
  if (output === undefined || output === '') throw new Error('GITHUB_OUTPUT is required');
  const decision = await nightlyDecision(gh, process.cwd(), process.env);
  if (!decision.ok) throw new Error(decision.error);
  await appendFile(output, `run=${String(decision.value.run)}\ngreen=${decision.value.green}\n`);
  console.log(`nightly: ${decision.value.reason}; ${decision.value.run ? 'running checks' : 'skipping checks'}`);
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error: unknown) {
    console.error(`nightly: ${error instanceof Error ? error.message : 'decision failed'}`);
    process.exitCode = 1;
  }
}
