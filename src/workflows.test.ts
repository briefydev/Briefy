// The workflows that build and ship Briefy (security pass, 2026-09-25). An action named by a tag runs whatever the
// tag points at on the day the job runs, and tags move (tj-actions/changed-files, 2025) — so each is pinned by its
// full commit, its version in a comment beside it. And the release's write token is not handed to what builds the
// binary: `npm ci` runs every dependency's install script, and the compiler is a third party's download.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { nightlyDecision } from '../scripts/ci-nightly.mjs';
import { err, ok } from './core/result.js';
import type { Gh } from './harness/gh.js';
import { onHost } from './workers/jail-fixture.js';

const DIR = join(import.meta.dirname, '..', '.github', 'workflows');
const USES = /^\s*(?:-\s*)?uses:\s*(\S+)/u;
const PINNED = /@[0-9a-f]{40}$/u;
/** A job's name line under `jobs:`, at the two-space indent this repo writes them at. */
const JOB = /^ {2}([a-z][\w-]*):\s*$/gmu;

const text = (file: string): string => readFileSync(join(DIR, file), 'utf8');

/** Evaluate the workflow's actual job conditions with GitHub's relevant expression functions. */
const enabled = (body: string, context: Record<string, unknown>): unknown => {
  const raw = /^ {4}if: (.+)$/mu.exec(body)?.[1] ?? '';
  const expression = raw === '>-' ? /^ {4}if: >-\n((?: {6}.+\n)+)/mu.exec(body)?.[1] ?? '' : raw;
  return runInNewContext(expression.replace(/^\s*\$\{\{|\}\}\s*$/gu, ''), {
    cancelled: () => false, failure: () => false, endsWith: (value: string, suffix: string) => value.endsWith(suffix),
    ...context,
  });
};

/** Each job's body by its name, and what stands above `jobs:` — the workflow's own permissions. */
const jobsOf = (yml: string): { readonly top: string; readonly jobs: ReadonlyMap<string, string> } => {
  const [top = '', rest = ''] = yml.split(/^jobs:\s*$/mu);
  const names = [...rest.matchAll(JOB)];
  return { top, jobs: new Map(names.map((m, i) => [m[1] ?? '', rest.slice(m.index, names[i + 1]?.index ?? rest.length)])) };
};

/** A workflow whose own grant is nothing — each job asks for what it needs — and the jobs of it that hold a write token. */
const granted = (file: string, write: RegExp): { readonly jobs: ReadonlyMap<string, string>; readonly writers: readonly (readonly [string, string])[] } => {
  const { top, jobs } = jobsOf(text(file));
  expect(top).toMatch(/^permissions: \{\}\s*$/mu);
  return { jobs, writers: [...jobs].filter(([, body]) => write.test(body)) };
};

/** Literal scalars in this repo's inline or block `with:` mappings; expressions stay whole. */
const inputOf = (body: string, name: string): string =>
  [...body.matchAll(/\b(ref|repository):\s*(\$\{\{.*?\}\}|"[^"]*"|'[^']*'|[^,\s}]+)/gu)]
    .find((m) => m[1] === name)?.[2]?.replace(/^['"]|['"]$/gu, '') ?? '';

/** A checked-in branch inventory: no network, credentials or clone-specific refs in worker/CI tests.
 * Cached origin/HEAD names main; update this inventory deliberately when repository branches change. */
const BRANCHES = new Set(['main']);
const literal = (ref: string): boolean => ref !== '' && !ref.includes('$');
const branchName = (ref: string): string => ref.replace(/^refs\/heads\//u, '');

/** A PR base must already exist, even if another job creates a branch for --head. */
const missingBases = (source: string): string[] =>
  [...source.matchAll(/\bgh pr (?:list|create|edit)\b[^\n]*/gu)].flatMap((command) => {
    const ref = /--base(?:=|\s+)(\$\{\{.*?\}\}|"[^"]*"|'[^']*'|[^\s)]+)/u.exec(command[0])?.[1]?.replace(/^['"]|['"]$/gu, '') ?? '';
    return literal(ref) && !BRANCHES.has(branchName(ref)) ? [`base: ${ref}`] : [];
  });

const missingFilters = (source: string): string[] =>
  [...source.matchAll(/\bbranches:\s*\[([^\]]*)\]/gu)].flatMap((list) =>
    (list[1] ?? '').split(',').flatMap((value) => {
      const ref = value.trim().replace(/^['"]|['"]$/gu, '');
      return literal(ref) && !/[*?![\]]/u.test(ref) && !BRANCHES.has(branchName(ref)) ? [`branches: ${ref}`] : [];
    }),
  );

const missingBranches = (yml: string): string[] => {
  const source = yml.replace(/^\s*#.*$/gmu, '');
  const created = new Set([...source.matchAll(/\bgit (?:switch -[cC]|checkout -[bB]) ([\w./-]+)/gu)].map((m) => m[1]));
  const missing: string[] = [];
  const checkRef = (kind: string, ref: string): void => {
    if (!literal(ref) || BRANCHES.has(branchName(ref)) || created.has(branchName(ref))) return;
    // Checkout accepts commits and release tags too; an explicit heads ref always means a branch.
    if (!ref.startsWith('refs/heads/') && /^(?:refs\/tags\/|[0-9a-f]{40}$|v\d+\.\d+\.\d+(?:[-+][\w.-]+)?$)/u.test(ref)) return;
    missing.push(`${kind}: ${ref}`);
  };
  for (const body of jobsOf(source).jobs.values()) {
    // Reusable local workflows receive refs too.
    if (/^ {4}uses: \.\//mu.test(body)) checkRef('workflow', inputOf(body, 'ref'));
    for (const step of body.split(/^ {6}- /mu)) {
      if (!/\buses:\s*actions\/checkout@/u.test(step)) continue;
      const repository = inputOf(step, 'repository');
      if (repository !== '' && repository !== '${{ github.repository }}') continue;
      checkRef('checkout', inputOf(step, 'ref'));
    }
  }
  return [...missing, ...missingBases(source), ...missingFilters(source)];
};

/** Run the workflow's own initialization script against a repository with no signature branch. */
const claStorage = () => {
  const branches = new Map([['heads/trunk', 'trusted-base-sha']]);
  const getRef = vi.fn(({ ref }: { ref: string }) => {
    const sha = branches.get(ref);
    if (sha === undefined) return Promise.reject(Object.assign(new Error(`Branch ${ref} not found`), { status: 404 }));
    return Promise.resolve({ data: { object: { sha } } });
  });
  const createRef = vi.fn(({ ref, sha }: { ref: string; sha: string }) => {
    branches.set(ref.replace(/^refs\//u, ''), sha);
    return Promise.resolve();
  });
  const run = async (): Promise<void> => {
    const workflow = text('cla.yml');
    const script = /^ {10}script: \|\n((?: {12}[^\n]*\n)+)/mu.exec(workflow)?.[1];
    if (script === undefined) throw new Error('CLA branch initialization script missing');
    const result: unknown = runInNewContext(`(async () => {${script}})()`, {
      github: { rest: { git: { getRef, createRef } } },
      context: { repo: { owner: 'owner', repo: 'repo' }, payload: { repository: { default_branch: 'trunk' } } },
    });
    await result;
  };
  return { branches, getRef, createRef, run };
};

describe('the workflows', () => {
  it('install pinned CI runtime from npm without depending on release-asset downloads', () => {
    const { jobs } = jobsOf(text('ci.yml'));
    for (const name of ['nightly', 'gates', 'near', 'tests', 'cli-hooks', 'evals', 'suspects']) {
      const body = jobs.get(name) ?? '';
      expect(body, name).toMatch(/uses: actions\/setup-node@[\s\S]+npm install --global --prefix "\$RUNNER_TEMP\/bun" bun@1\.4\.2/u);
      expect(body, name).toContain('echo "$RUNNER_TEMP/bun/bin" >> "$GITHUB_PATH"');
      expect(body, name).not.toContain('uses: oven-sh/setup-bun@');
    }
  });

  it('leave the whole suite to the queue, run macOS weekly on changed main, and restore full landings with one switch', () => {
    const { top, jobs } = jobsOf(text('ci.yml'));
    expect([...top.matchAll(/^ {4}- cron: "([^"]+)"$/gmu)].map((match) => match[1])).toEqual(['0 22 * * 6']);
    expect(top).toMatch(/^ {2}workflow_dispatch:/mu);
    const cases = [
      ['push', '', 'false', false, false, ['gates']],
      ['push', 'false', 'true', false, true, ['gates']],
      ['push', 'true', 'false', false, false, ['gates', 'tests', 'cli-hooks', 'evals']],
      ['push', 'true', 'false', false, true, ['gates', 'tests', 'cli-hooks', 'evals', 'suspects']],
      ['schedule', '', 'false', false, false, []],
      ['schedule', '', 'true', false, false, ['gates', 'tests', 'cli-hooks', 'evals']],
      ['schedule', '', 'true', false, true, ['gates', 'tests', 'cli-hooks', 'evals', 'suspects']],
      ['workflow_dispatch', '', 'false', false, false, ['gates', 'tests', 'cli-hooks', 'evals']],
      ['workflow_call', '', 'false', false, false, ['gates', 'tests', 'cli-hooks', 'evals']],
      ['pull_request', '', 'false', false, false, ['gates', 'near', 'landable']],
      ['pull_request', '', 'false', true, false, ['gates', 'near', 'tests', 'cli-hooks', 'landable']],
      // The queue's commit is the one main gets: everything a full run has, whatever the landings' switch says.
      ['merge_group', '', 'false', false, false, ['gates', 'tests', 'cli-hooks', 'evals', 'landable']],
      ['merge_group', 'true', 'true', false, true, ['gates', 'tests', 'cli-hooks', 'evals', 'landable']],
    ] as const;
    for (const [event, landing, moved, full, red, expected] of cases) {
      const context = {
        github: { event_name: event }, inputs: { ref: '' }, vars: { FULL_ON_LANDING: landing }, failure: () => red, always: () => true,
        needs: { nightly: { outputs: { run: moved } }, near: { outputs: { full: String(full) } } },
      };
      expect(['gates', 'near', 'tests', 'cli-hooks', 'evals', 'landable', 'suspects'].filter((name) =>
        enabled(jobs.get(name) ?? '', context)), `${event}/${landing}/${moved}/${String(full)}/${String(red)}`).toEqual(expected);
      expect(enabled(jobs.get('nightly') ?? '', context), `preflight ${event}/${landing}`).toBe(
        event === 'schedule' || (event === 'push' && landing === 'true'),
      );
    }
    const called = { github: { event_name: 'schedule' }, inputs: { ref: 'sdks-latest' }, vars: {}, needs: {} };
    for (const name of ['gates', 'tests', 'cli-hooks', 'evals']) expect(enabled(jobs.get(name) ?? '', called), name).toBe(true);
    expect(enabled(jobs.get('nightly') ?? '', called)).toBe(false);
    // A called workflow sees its caller's event: the release's tag push, with the tag's commit as its ref.
    const release = { github: { event_name: 'push' }, inputs: { ref: 'a'.repeat(40), macos: true, evals: 'report' }, vars: { FULL_ON_LANDING: 'true' }, failure: () => true, needs: {} };
    expect(['nightly', 'gates', 'near', 'tests', 'cli-hooks', 'evals', 'landable', 'suspects'].filter((name) => enabled(jobs.get(name) ?? '', { ...release, always: () => true }))).toEqual(['gates', 'tests', 'cli-hooks', 'evals']);
    expect(jobs.get('evals')).toContain("continue-on-error: ${{ inputs.evals == 'report' }}");
    expect(top).toMatch(/^ {6}evals: \{ type: string, default: block \}$/mu);
    for (const name of ['gates', 'tests', 'cli-hooks', 'evals', 'suspects']) expect(jobs.get(name)).toMatch(/needs:.*nightly/u);
    expect(jobs.get('nightly')).toContain('bun scripts/ci-nightly.mts');
    expect(jobs.get('nightly')).not.toContain('npm ci');
    expect(jobs.get('suspects')).toContain('green: "${{ needs.nightly.outputs.green }}"');
    expect(jobs.get('suspects')).toContain('bun scripts/near.mts suspects "$green" "$GITHUB_SHA" $red');
    expect(jobs.get('suspects')).toContain('git log --first-parent --format=\'- %h %s\' "$green..$GITHUB_SHA"');
    expect(jobs.get('suspects')).not.toContain('event=push');
    expect(jobs.get('suspects')).not.toContain('$GITHUB_SHA^1');
    const tests = jobs.get('tests') ?? '', cut = "${{ matrix.shard }}/${{ matrix.os == 'macos-latest' && 4 || 8 }}";
    expect(tests).toContain('shard: [1, 2, 3, 4, 5, 6, 7, 8]');
    expect([...tests.matchAll(/\{ os: macos-latest, shard: (\d) \}/gu)].map((left) => left[1])).toEqual(['5', '6', '7', '8']);
    expect(tests).toContain(`name: "tests ${cut} (\${{ matrix.os }})"`);
    // Each of the three runs the whole suite of kill/restarts; every other run is given '', which asks for the short one.
    expect(tests).toContain(`BRIEFY_RESTARTS: "\${{ (github.event_name == 'schedule' || inputs.ref != '' || inputs.macos) && 'all' || '' }}" }\n        run: npm test -- --shard=${cut}`);
  });

  it('skip CLA sign for owner and bot PR authors while retaining contributor signing and comment rechecks', () => {
    const sign = jobsOf(text('cla.yml')).jobs.get('sign') ?? '';
    for (const [author, expected] of [['vickyshaw29', false], ['dependabot[bot]', false], ['new-person', true], ['robot', true]] as const) {
      expect(enabled(sign, {
        github: { event_name: 'pull_request_target', event: { pull_request: { user: { login: author } } } },
      }), author).toBe(expected);
    }
    for (const [body, expected] of [['recheck', true], ['I have read the CLA Document and I hereby sign the CLA', true], ['hello', false]] as const) {
      expect(enabled(sign, {
        github: { event_name: 'issue_comment', event: { pull_request: { user: {} }, issue: { pull_request: {}, user: { login: 'contributor' } }, comment: { body } } },
      }), body).toBe(expected);
    }
    for (const author of ['vickyshaw29', 'dependabot[bot]']) {
      expect(enabled(sign, {
        github: { event_name: 'issue_comment', event: { pull_request: { user: {} }, issue: { pull_request: {}, user: { login: author } }, comment: { body: 'recheck' } } },
      }), author).toBe(false);
    }
  });

  it('pin every action by its full commit', () => {
    // A workflow of this repository's own (`./.github/workflows/…`) runs at the commit that calls it: nothing to pin.
    const loose = readdirSync(DIR).flatMap((f) =>
      text(f)
        .split('\n')
        .map((l) => USES.exec(l)?.[1] ?? '')
        .filter((u) => u !== '' && !u.startsWith('./') && !PINNED.test(u))
        .map((u) => `${f}: ${u}`),
    );
    expect(loose).toEqual([]);
  });

  it('name existing repository branches in checkouts, reusable workflows, PR bases and event filters', () => {
    const missing = readdirSync(DIR).flatMap((file) => missingBranches(text(file)).map((ref) => `${file}: ${ref}`));
    expect(missing).toEqual([]);
  });

  it('distinguishes required branches from tags, expressions, external refs and created output branches', () => {
    const workflow = `on:
  pull_request: { branches: [main, missing, 'release/**'] }
  push: { tags: ['v*'] }
jobs:
  build:
    steps:
      - uses: actions/checkout@pinned
        with: { ref: missing }
      - uses: actions/checkout@pinned
        with:
          ref: 'refs/heads/missing'
      - uses: actions/checkout@pinned
        with: { ref: main }
      - uses: actions/checkout@pinned
        with: { ref: refs/heads/main }
      - uses: actions/checkout@pinned
        with: { ref: refs/tags/v1.0.0 }
      - uses: actions/checkout@pinned
        with: { ref: "v1.0.0" }
      - uses: actions/checkout@pinned
        with: { ref: 0123456789012345678901234567890123456789 }
      - uses: actions/checkout@pinned
        with: { ref: "\${{ inputs.ref }}" }
      - uses: actions/checkout@pinned
        with: { repository: other/repo, ref: external }
      - uses: other/action@external
      - run: git switch -C output
      - uses: actions/checkout@pinned
        with: { ref: output }
      - run: gh pr create --head output --base main
      - run: gh pr list --base 'missing'
      - run: gh pr create --base=missing --head output
      - run: gh pr edit 1 --base output
  gates:
    uses: ./.github/workflows/ci.yml
    with: { ref: output }
  missing:
    uses: ./.github/workflows/ci.yml
    with: { ref: missing }
`;
    expect(missingBranches(workflow)).toEqual([
      'checkout: missing', 'checkout: refs/heads/missing', 'workflow: missing',
      'base: missing', 'base: missing', 'base: output', 'branches: missing',
    ]);
  });

  // `pull_request_target` hands a stranger's pull request a write token: checking out or running its code there is
  // how such a workflow is taken over. The CLA job reads the authors through the API and nothing else.
  it('give the CLA bot its write token without ever checking out or running a pull request', () => {
    const { writers } = granted('cla.yml', /contents: write/u);
    expect(writers.map(([name]) => name)).toEqual(['sign']);
    for (const [, body] of writers) expect(body).not.toMatch(/actions\/checkout|run:|npm |bun |setup-node|setup-bun/u);
  });

  it('initialize the missing CLA branch from the default branch before checking signatures', async () => {
    const storage = claStorage();
    await storage.run();
    expect(storage.branches.get('heads/cla-signatures')).toBe('trusted-base-sha');
    expect(storage.createRef).toHaveBeenCalledExactlyOnceWith({
      owner: 'owner', repo: 'repo', ref: 'refs/heads/cla-signatures', sha: 'trusted-base-sha',
    });
    const steps = [...text('cla.yml').matchAll(/^\s*- (?:name: ([^\n]+)|uses: ([^\n]+))/gmu)].map((m) => m[1] ?? m[2]);
    expect(steps.slice(0, 2)).toEqual([
      'Initialize CLA signature branch',
      'contributor-assistant/github-action@ca4a40a7d1004f18d9960b404b97e5f30a505a08 # v2.6.1',
    ]);
  });

  it('preserve existing CLA signatures when initialization runs again', async () => {
    const storage = claStorage();
    storage.branches.set('heads/cla-signatures', 'signed-contributors-sha');
    await storage.run();
    expect(storage.branches.get('heads/cla-signatures')).toBe('signed-contributors-sha');
    expect(storage.createRef).not.toHaveBeenCalled();
  });

  it('accept a concurrent CLA branch creation only after verifying it exists', async () => {
    const storage = claStorage();
    storage.createRef.mockImplementationOnce(() => {
      storage.branches.set('heads/cla-signatures', 'concurrent-signatures-sha');
      return Promise.reject(Object.assign(new Error('Reference already exists'), { status: 422 }));
    });
    await storage.run();
    expect(storage.getRef).toHaveBeenLastCalledWith({ owner: 'owner', repo: 'repo', ref: 'heads/cla-signatures' });
    expect(storage.branches.get('heads/cla-signatures')).toBe('concurrent-signatures-sha');
  });

  it('surface CLA storage permission errors and unsuccessful branch creation', async () => {
    const denied = claStorage();
    denied.getRef.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));
    await expect(denied.run()).rejects.toMatchObject({ status: 403 });
    expect(denied.createRef).not.toHaveBeenCalled();
    const invalid = claStorage();
    invalid.createRef.mockRejectedValueOnce(Object.assign(new Error('Validation failed'), { status: 422 }));
    await expect(invalid.run()).rejects.toMatchObject({ status: 404 });
  });

  it('give the release its write token only in the job that publishes — never where the binary is built', () => {
    const { jobs, writers } = granted('release.yml', /contents: write/u);
    expect(writers.map(([name]) => name)).toEqual(['publish']);
    for (const [, body] of writers) expect(body).not.toMatch(/npm ci|binary\.sh|setup-bun|actions\/checkout|secrets\./u);
    // What builds keeps no token in `.git/config` for `npm ci` to find, and no compiler out of a cache another
    // workflow wrote.
    const build = jobs.get('binaries') ?? '';
    expect(build).toContain('persist-credentials: false');
    expect(build).toContain('no-cache: true');
  });

  // 2026-12-11: the newest release is signed and put on briefy.sh in the workflow, after one approval. The key and the
  // site's deploy key reach only that job, which waits in the `release` environment and runs no package or compiler.
  it('sign the newest release only in the job the release environment holds, after publish, building nothing', () => {
    const { jobs } = jobsOf(text('release.yml'));
    const holders = [...jobs].filter(([, body]) => /secrets\.(RELEASE_SIGNING|SITE_DEPLOY|R2_)/u.test(body)).map(([name]) => name);
    expect(holders).toEqual(['latest']);
    const latest = (jobs.get('latest') ?? '').replace(/^\s*#.*$/gmu, '');
    expect(latest).toMatch(/^ {4}environment: release$/mu);
    expect(latest).toMatch(/^ {4}needs: publish$/mu);
    expect(latest).toContain('persist-credentials: false');
    expect(latest).toContain('scripts/publish-latest.sh "$TAG"');
    expect(latest).not.toMatch(/npm |binary\.sh|setup-bun|setup-node|cache/u);
  });

  // The release on GitHub and the packages on npm went out with no approval: only the site's step waited for one.
  it('publish nothing before the release environment approved it: the release, the site and npm', () => {
    const { jobs } = jobsOf(text('release.yml'));
    const approved = [...jobs].filter(([, body]) => /^ {4}environment: release$/mu.test(body)).map(([name]) => name);
    expect(approved).toEqual(['publish', 'latest']);
    // What sends anything out: a release's files, the site's push, a package or its name on npm.
    const sending = [...jobs].filter(([, body]) => /gh release (?:create|upload)|git -C \S+ push|npm publish|npm dist-tag|aws s3 cp/u.test(body.replace(/^\s*#.*$/gmu, ''))).map(([name]) => name);
    expect(sending).toEqual(['publish', 'latest', 'npm', 'npm-back']);
    /** The jobs a job waits for, however many steps back. */
    const waitsFor = (name: string): readonly string[] => {
      const direct = (/^ {4}needs: \[?([\w, -]+)\]?$/mu.exec(jobs.get(name) ?? '')?.[1] ?? '').split(',').map((n) => n.trim()).filter((n) => n !== '');
      return [...direct, ...direct.flatMap(waitsFor)];
    };
    for (const name of sending) expect(approved.includes(name) || waitsFor(name).some((n) => approved.includes(n)), name).toBe(true);
    // A job that waits on an approved one runs only where that one passed.
    expect(enabled(jobs.get('npm-back') ?? '', { github: { event_name: 'workflow_dispatch' }, needs: { latest: { result: 'skipped' } } })).toBe(false);
    expect(jobs.get('npm')).not.toMatch(/^ {4}if:/mu);
  });

  it('go back to an older release by hand through the approved job alone, its version checked before anything reads it', () => {
    const { top, jobs } = jobsOf(text('release.yml'));
    expect(top).toMatch(/^ {2}workflow_dispatch:\n {4}inputs:\n {6}version: \{ type: string, required: true,/mu);
    const runs = (event: string, publish: string): readonly string[] => [...jobs.keys()].filter((name) => {
      const body = jobs.get(name) ?? '';
      // No condition of its own: a job runs when every job it waits for passed.
      if (!/^ {4}if:/mu.test(body)) return name === 'binaries' ? event === 'push' : publish === 'success';
      return enabled(body, { github: { event_name: event }, needs: { publish: { result: publish }, latest: { result: 'success' } } }) === true;
    });
    expect(runs('workflow_dispatch', 'skipped')).toEqual(['latest', 'npm-back']);
    expect(runs('push', 'success')).toEqual(['verify', 'ci', 'binaries', 'builds', 'publish', 'latest', 'npm']);
    expect(runs('push', 'failure')).toEqual(['verify', 'ci', 'binaries', 'builds']);
    const latest = jobs.get('latest') ?? '';
    // The typed version reaches the shell as a variable, never as text of the script, and is checked first.
    expect(latest).toContain('env: { TAG: "${{ inputs.version || github.ref_name }}" }');
    expect([...latest.matchAll(/\$\{\{ *inputs\.[^}]*\}\}/gu)]).toHaveLength(1);
    expect(latest).toContain('with: { fetch-depth: 0, persist-credentials: false }');
    const steps = latest.split(/^ {6}- /mu).slice(1).map((step) => step.replace(/^\s*#.*$/gmu, ''));
    expect(steps[1]).toBe("if: github.event_name == 'workflow_dispatch'\n        run: scripts/release-back.sh \"$TAG\"\n");
    expect(steps.findIndex((step) => step.includes('secrets.'))).toBe(2);
    expect(latest).not.toContain('GITHUB_REF_NAME');
    const back = jobs.get('npm-back') ?? '';
    expect(back).toContain('run: npm dist-tag add "@briefydev/briefy@${TAG#v}" latest');
    expect([...back.matchAll(/\$\{\{ *inputs\.[^}]*\}\}/gu)]).toHaveLength(1);
    expect(back).toContain('TAG: "${{ inputs.version }}"');
  });

  // 2026-11-16: nothing stopped a tag pushed before the release key was committed (binaries that trust no update), or
  // a tag that is not the manifest's version (an npm version never replaced). The check runs before any build step.
  it('check the tag, the release key and that its commit is on main before a release builds anything', () => {
    const verify = jobsOf(text('release.yml')).jobs.get('verify') ?? '';
    const steps = [...verify.matchAll(/^ {6}- (?:run|uses): (.+)$/gmu)].map((m) => m[1]);
    expect(steps).toEqual([
      expect.stringMatching(/^actions\/checkout@/u),
      'scripts/release-check.sh "$GITHUB_REF_NAME"',
      expect.stringMatching(/^git merge-base --is-ancestor "\$GITHUB_SHA" origin\/main \|\| /u),
    ]);
    expect(verify).toContain('with: { fetch-depth: 0, persist-credentials: false }');
    expect(verify).toContain('permissions: { contents: read }');
  });

  it('build a release only once CI passed on its commit on Linux and macOS, passing CI no secret', () => {
    const { jobs } = jobsOf(text('release.yml'));
    expect([...jobs.keys()].slice(0, 3)).toEqual(['verify', 'ci', 'binaries']);
    const ci = jobs.get('ci') ?? '';
    expect(ci).toContain('uses: ./.github/workflows/ci.yml');
    expect(ci).toContain('with: { ref: "${{ github.sha }}", macos: true, evals: report }');
    expect(ci).toContain('permissions: { contents: read, actions: read }');
    expect(ci).not.toMatch(/secrets/u);
    expect(jobs.get('binaries')).toMatch(/^ {4}needs: \[verify, ci\]$/mu);
    expect(jobs.get('publish')).toMatch(/^ {4}needs: \[verify, ci, binaries\]$/mu);
    for (const name of ['latest', 'npm']) expect(jobs.get(name)).toMatch(/^ {4}needs: publish$/mu);
  });

  it('build real projects in the sandbox with read access alone, six Linux machines and two Macs at a time, and write outside a job’s folders on GitHub’s machines only', () => {
    const { jobs } = granted('builds.yml', /: write/u), bodies = [...jobs.values()], steps = bodies.flatMap((body) => body.split(/^ {6}- /mu).slice(1));
    expect([...jobs.keys()]).toEqual(['plan', 'terminals', 'linux', 'macos', 'report']);
    for (const body of bodies) {
      expect(body).toContain('    permissions: { contents: read }\n');
      expect(body).toMatch(/^ {4}timeout-minutes: \d+$/mu);
      expect(body).not.toMatch(/secrets|github\.token/u);
    }
    expect(steps.filter((step) => step.includes('actions/checkout@')).every((step) => step.includes('persist-credentials: false'))).toBe(true);
    const outside = steps.filter((step) => /sudo |\$HOME|run\.sh/u.test(step));
    expect(outside).toHaveLength(4);
    for (const step of outside) expect(step).toMatch(/^if: runner\.environment == 'github-hosted'/u);
    expect(jobs.get('linux')).toContain('max-parallel: 6,');
    expect(jobs.get('macos')).toMatch(/needs: \[plan, terminals\][\s\S]*max-parallel: 2/u);
    expect(jobsOf(text('release.yml')).jobs.get('builds')).toContain('    permissions: { contents: read }\n    uses: ./.github/workflows/builds.yml\n');
  });

  it('build real projects for a label of their own, and neither start nor cancel a build for another label', () => {
    const { top, jobs } = jobsOf(text('builds.yml')), plan = jobs.get('plan') ?? '';
    const group = `    if: ${/^ {2}group: builds-(\$\{\{.+\}\})$/mu.exec(top)?.[1] ?? ''}\n`;
    const on = (action: string, label?: string) => ({ github: { run_id: 'its own', event: { action, label: { name: label }, pull_request: { number: 7 } } } });
    for (const event of [on('opened'), on('synchronize'), on('reopened'), on('labeled', 'compare-builds')]) expect([enabled(plan, event), enabled(group, event)]).toEqual([true, 7]);
    expect([enabled(plan, on('labeled', 'docs')), enabled(group, on('labeled', 'docs'))]).toEqual([false, 'its own']);
    expect(top).toContain('    types: [opened, synchronize, reopened, labeled]\n');
  });

  it('build real projects on Macs and beside `main` on a pull request only where that label asks for it', () => {
    const plan = jobsOf(text('builds.yml')).jobs.get('plan') ?? '', labelled = "contains(github.event.pull_request.labels.*.name, 'compare-builds')";
    expect(plan).toContain(`COMPARE: \${{ inputs.compare || ${labelled} }}\n`);
    expect(plan).toContain(`MACS: \${{ github.event_name != 'pull_request' || ${labelled} }}\n`);
    // A pull request has no inputs, and a checkout given an empty ref takes the change itself.
    expect([...text('builds.yml').matchAll(/ref: "(.+?)"/gu)].map((m) => m[1])).toEqual(["${{ inputs.against || 'main' }}", "${{ inputs.against || 'main' }}"]);
  });

  it('plan the real builds and report on them with no Briefy home', () => {
    const { jobs } = jobsOf(text('builds.yml'));
    standIns((dir) => {
      const out = join(dir, 'out'), outcomes = join(dir, 'outcomes');
      const ran = (job: string, args: readonly string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', /bun (src\/\S+)/u.exec(jobs.get(job) ?? '')?.[1] ?? ''), ...args], { encoding: 'utf8', env: { ...process.env, BRIEFY_HOME: undefined, GITHUB_OUTPUT: out } });
      const planned = ran('plan', ['plan', 'false', 'false']);
      expect([planned.stderr, planned.status]).toEqual(['', 0]);
      expect(readFileSync(out, 'utf8')).toMatch(/^linux=\[\{.+\}\]\nmacos=\[\]\n$/u);
      mkdirSync(outcomes);
      writeFileSync(join(outcomes, 'java-linux-with.json'), JSON.stringify({ case: 'java', side: 'with', left: '', on: 'linux', steps: [] }));
      const reported = ran('report', ['report', outcomes]);
      expect([reported.stderr, reported.status]).toEqual(['', 0]);
      expect(reported.stdout).toContain('| java | linux | with |  | did not start |');
    });
  });

  it('leave the Macs out of the real builds where the plan has none, and run the terminals alone where that is asked', () => {
    const { jobs } = jobsOf(text('builds.yml'));
    const starts = (macos: string, terminals = false): readonly string[] => ['terminals', 'linux', 'macos', 'report'].filter((name) => enabled(jobs.get(name) ?? '', { inputs: { terminals }, needs: { plan: { result: 'success', outputs: { macos } } } }) === true);
    expect(starts('[]')).toEqual(['linux', 'report']);
    expect(starts('[{"case":"ios"}]')).toEqual(['terminals', 'linux', 'macos', 'report']);
    expect(starts('[{"case":"ios"}]', true)).toEqual(['terminals']);
  });

  // A binary carries other projects' code, whose licences ask that their text goes where a copy goes. One machine of
  // the four writes the file, a machine the matrix really has, and uploads it or fails; the job that publishes
  // attaches the binaries and the notices by name, never the eval results CI hands it too.
  it('write the third-party notices once and put them on the release beside the binaries (scripts/notices.mts)', () => {
    const { jobs } = jobsOf(text('release.yml'));
    const build = jobs.get('binaries') ?? '';
    expect(build).toContain('name: briefy-linux-x64 }');
    const once = "      - if: matrix.name == 'briefy-linux-x64'\n        ";
    expect(build.split(once).slice(1).map((step) => step.slice(0, step.indexOf('\n')))).toEqual([
      'run: bun scripts/notices.mts dist/THIRD-PARTY-NOTICES.txt',
      expect.stringMatching(/^uses: actions\/upload-artifact@/u),
    ]);
    expect(build).toContain('        with: { name: third-party-notices, path: dist/THIRD-PARTY-NOTICES.txt, if-no-files-found: error }\n');
    const publish = jobs.get('publish') ?? '';
    expect(publish).toContain('files="dist/briefy-* dist/THIRD-PARTY-NOTICES.txt"');
    expect(publish).toContain('gh release create "$GITHUB_REF_NAME" $files ');
    expect(publish).not.toContain('dist/*');
  });

  it('give the daily SDK job its write tokens only where no package runs, and keep none where the registry is asked (row 63)', () => {
    const { jobs, writers } = granted('sdks.yml', /(contents|pull-requests|actions): write/u);
    expect(writers.map(([name]) => name).sort()).toEqual(['pr', 'push']);
    for (const [, body] of writers) expect(body).not.toMatch(/npm |bun |setup-node|setup-bun/u);
    const bump = jobs.get('bump') ?? '';
    expect(bump).toContain('persist-credentials: false');
    expect(bump).toContain('.githooks/commit-msg');
    // Every file the bump wrote travels as one patch.
    expect(bump).toContain('git diff --binary > sdk-bump.patch');
    expect(jobs.get('push')).toContain('git apply --index bumped/sdk-bump.patch');
    // The same versions are not pushed and asked for again while a request for them is open; a merged or closed one is
    // never the one edited. Same is judged on the pins alone, so a maintainer's commit on the branch or a later edit on
    // main to a file the bump also wrote does not close the open request. With no request open the branch is cut again
    // from main. The push job reads the request and holds no write to it. It reads the whole history, so a commit on
    // the branch that main lacks is told apart (run below on a local origin).
    expect(bump).toContain('bun scripts/sdk-bump.mts --message sdk-bump.txt --pins sdk-pins.json');
    expect(bump).toMatch(/^ {12}sdk-pins\.json$/mu);
    expect(jobs.get('push')).toContain("git show FETCH_HEAD:package.json | jq -e --slurpfile pins bumped/sdk-pins.json '.dependencies as $on | $pins[0] | to_entries | all(.value == $on[.key])' > /dev/null; then");
    expect(jobs.get('push')).toContain('with: { ref: main, fetch-depth: 0 }');
    expect(jobs.get('push')).toMatch(/open=\$\(gh pr list --head sdks-latest --base main --state open [^\n]*\)\n\s+if \[ -n "\$open" \] && git fetch /u);
    expect(jobs.get('push')).toContain('permissions: { contents: write, pull-requests: read }');
    // The request opens whatever its checks will say: no gate stands between the push and it, and its checks are main's
    // CI dispatched on the branch, since a request this token opens starts no workflow itself.
    expect(jobs.has('gates')).toBe(false);
    const pr = jobs.get('pr') ?? '';
    expect(pr).toMatch(/^ {4}needs: push$/mu);
    expect(pr).toContain("if: needs.push.outputs.pushed == 'yes'");
    expect(pr).toContain('permissions: { contents: read, pull-requests: write, actions: write }');
    expect(pr).toContain('gh workflow run ci.yml --ref sdks-latest');
    expect(pr).toContain('--state open');
    expect(text('ci.yml')).toMatch(/^ {2}workflow_dispatch:/mu);
  });

  // A pull request runs static gates and its nearest tests; the merge queue runs the whole suite and evals.
  // A red weekly run names its suspects so they are reverted first. A pull request that changes how
  // the suite is built or picked runs the whole suite. macOS runs on its weekly cron, or on demand beside Linux.
  // Machines: GitHub's own, or the one CI_RUNNER names.
  it('land on main only what one always-run check saw pass whole: the gates, the suite and the evals of the queue’s own commit', () => {
    const { top, jobs } = jobsOf(text('ci.yml'));
    expect(top).toMatch(/^ {2}merge_group:$/mu);
    const landable = jobs.get('landable') ?? '';
    // A skipped job passes a required check, so this one is never skipped where it is required.
    expect(landable).toContain("if: ${{ always() && (github.event_name == 'pull_request' || github.event_name == 'merge_group') }}");
    expect(landable).toContain('needs: [gates, near, tests, cli-hooks, evals]');
    expect(landable).not.toContain('continue-on-error');
    const steps = landable.split(/^ {6}- /mu).slice(1);
    const refusing = steps.filter((step) => step.includes('exit 1'));
    expect(refusing).toHaveLength(1);
    const refused = (event: string, results: Readonly<Record<'gates' | 'near' | 'tests' | 'cli-hooks' | 'evals', string>>): unknown =>
      runInNewContext((/^if: \$\{\{ (.+) \}\}$/mu.exec(refusing[0] ?? '')?.[1] ?? ''), {
        github: { event_name: event },
        needs: Object.fromEntries(Object.entries(results).map(([name, result]) => [name, { result }])),
      });
    const queued = { gates: 'success', near: 'skipped', tests: 'success', 'cli-hooks': 'success', evals: 'success' };
    const asked = { gates: 'success', near: 'success', tests: 'skipped', 'cli-hooks': 'skipped', evals: 'skipped' };
    expect(refused('merge_group', queued)).toBe(false);
    expect(refused('pull_request', asked)).toBe(false);
    expect(refused('pull_request', { ...asked, tests: 'success', 'cli-hooks': 'success' })).toBe(false);
    // In the queue nothing owed may be red, cut short or left out; a request's suite may be left out, never red.
    for (const job of ['gates', 'tests', 'cli-hooks', 'evals'] as const) {
      for (const result of ['failure', 'cancelled', 'skipped']) expect(refused('merge_group', { ...queued, [job]: result }), `queue ${job} ${result}`).toBe(true);
    }
    for (const job of ['gates', 'near'] as const) {
      for (const result of ['failure', 'cancelled', 'skipped']) expect(refused('pull_request', { ...asked, [job]: result }), `request ${job} ${result}`).toBe(true);
    }
    for (const job of ['tests', 'cli-hooks'] as const) {
      for (const result of ['failure', 'cancelled']) expect(refused('pull_request', { ...asked, [job]: result }), `request ${job} ${result}`).toBe(true);
    }
    // An event this job was never meant for lands nothing by it.
    expect(refused('push', queued)).toBe(true);
    // The queue's commit, not a branch of the caller's: every job checks out the event's own commit.
    for (const name of ['gates', 'tests', 'cli-hooks', 'evals']) expect(jobs.get(name)).toContain('ref: "${{ inputs.ref }}"');
  });

  it('test the queue in batches: one build at a time and the newest waiting kept, asking for no more than the release grants', () => {
    const { top, jobs } = jobsOf(text('ci.yml'));
    const group = (/^ {2}group: "ci-\$\{\{ (.+) \}\}"$/mu.exec(top)?.[1] ?? '');
    const groupOf = (github: Readonly<Record<string, unknown>>): unknown => runInNewContext(group, { github: { event: { pull_request: {} }, ...github } });
    // Every first build of the queue shares one group; a build started again, and anything else, has its own.
    expect(groupOf({ event_name: 'merge_group', run_attempt: 1, run_id: 7 })).toBe('merge-queue');
    expect(groupOf({ event_name: 'merge_group', run_attempt: 2, run_id: 7 })).toBe(7);
    expect(groupOf({ event_name: 'pull_request', run_attempt: 1, run_id: 7, event: { pull_request: { number: 12 } } })).toBe(12);
    expect(groupOf({ event_name: 'push', run_attempt: 1, run_id: 7, ref: 'refs/heads/main' })).toBe('refs/heads/main');
    expect(groupOf({ event_name: 'workflow_dispatch', run_attempt: 1, run_id: 7 })).toBe(7);
    // A waiting queue build gives way only to a newer one: a running one is never cut short.
    expect(top).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
    // The release calls this workflow and a called one cannot ask for more than it is given: no job here asks for more.
    const given = /^ {4}permissions: (\{.+\})$/mu.exec(jobsOf(text('release.yml')).jobs.get('ci') ?? '')?.[1] ?? '';
    expect(given).toBe('{ contents: read, actions: read }');
    const grants = new Set([...given.matchAll(/(\S+): read/gu)].map((m) => m[1] ?? ''));
    const asks = [top, ...jobs.values()].flatMap((body) => [...body.matchAll(/^ *permissions: \{(.*)\}$/gmu)].flatMap((m) => (m[1] ?? '').split(',').map((one) => one.trim()).filter((one) => one !== '')));
    expect(asks.length).toBeGreaterThan(0);
    // Every `permissions` of the workflow is read here: one written another way would go unseen.
    expect(text('ci.yml').match(/permissions:/gu)).toHaveLength([...text('ci.yml').matchAll(/^ *permissions: \{.*\}$/gmu)].length);
    for (const ask of asks) {
      const [scope = '', level = ''] = ask.split(': ');
      expect([grants.has(scope), level], ask).toEqual([true, 'read']);
    }
  });

  it('start a left-out queue build again from a workflow of its own, which holds the one write and runs no code of the repository', () => {
    const { jobs, writers } = granted('queue-retry.yml', /: write/u);
    expect(text('queue-retry.yml')).toMatch(/^on:\n {2}workflow_run:\n {4}workflows: \[ci\]\n {4}types: \[completed\]$/mu);
    expect(writers.map(([name]) => name)).toEqual(['retry']);
    const retry = jobs.get('retry') ?? '';
    expect(retry).toContain("if: github.event.workflow_run.event == 'merge_group'");
    expect(retry).toContain('permissions: { actions: write, contents: read }');
    expect(retry).not.toContain('uses:');
    // What the event says reaches the script as variables, never as text of the script.
    expect(retry.split('steps:')[1] ?? '').not.toContain('${{');
    // A failed read stops the job: it never reads as "nothing was left out".
    expect(retry).toContain('set -euo pipefail');
    // One read of the queue's branches, whatever the number of builds.
    expect(retry.match(/gh api /gu)).toHaveLength(1);
    expect(retry).toContain('git/matching-refs/heads/gh-readonly-queue/');
    // Only a first attempt that was cancelled and whose branch the queue still holds.
    expect(retry).toContain('select(.status == "completed" and .conclusion == "cancelled" and .attempt == 1)');
    expect(retry).toContain('grep -qxF "$branch" <<< "$live"');
  });

  it('preserve PR nearest tests, full-run platforms, Linux setup and concurrency', () => {
    const { top, jobs } = jobsOf(text('ci.yml'));
    expect(top).toMatch(/^ {2}push: \{ branches: \[main\] \}$/mu);
    const weekly = [...top.matchAll(/^ {4}- cron: "([^"]+)"$/gmu)].map((match) => match[1] ?? '').find((cron) => /^\d+ \d+ \* \* [0-6]$/u.test(cron)) ?? '';
    expect(weekly).not.toBe('');
    expect(top).toMatch(/^ {6}macos: \{ type: boolean, default: false/mu);
    expect(top).toContain(`group: "ci-\${{ github.event.pull_request.number || (github.event_name == 'merge_group' && github.run_attempt == 1 && 'merge-queue') || ((github.event_name == 'push' || github.event_name == 'schedule') && github.ref) || github.run_id }}"`);
    expect(top).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
    // A fork's pull request goes to GitHub's own machine whatever CI_RUNNER names: never a stranger's code on the
    // maintainer's machine.
    const runner = "github.event.pull_request.head.repo.fork && 'ubuntu-24.04' || vars.CI_RUNNER || 'ubuntu-24.04'";
    expect(top).toContain('Require approval for all outside collaborators');
    const near = jobs.get('near') ?? '';
    expect(near).toContain("if: github.event_name == 'pull_request'");
    // No budget of its own: a worker's check picks the same tests (`near.mts` NEAR_TESTS_MS).
    expect(near).not.toContain('BRIEFY_NEAR_MS');
    expect(near).toContain('run: bun scripts/near.mts test');
    expect(near).toMatch(/scripts\/near\\\.mts\|src\/test-near\\\.ts\|\\\.github\/workflows\//u);
    const suspects = jobs.get('suspects') ?? '';
    expect(suspects).toContain('bun scripts/near.mts suspects');
    // A job's log is coloured, and `gh api` prints nothing for a body with escape codes: the red files are read by curl.
    expect(suspects).toContain('curl -fsSL -H "Authorization: Bearer $GH_TOKEN" "$GITHUB_API_URL/$api/jobs/$job/logs"');
    expect(suspects).not.toMatch(/gh api "\$api\/jobs\/\$job\/logs"/u);
    for (const name of ['near', 'landable', 'suspects']) expect(jobs.get(name)).toContain(`runs-on: "\${{ ${runner} }}"`);
    // `tests` is the suite cut into side-by-side jobs (its matrix adds the cut), on the same platforms as the rest.
    for (const name of ['gates', 'tests', 'cli-hooks', 'evals']) {
      const body = jobs.get(name) ?? '';
      expect(body).toContain('fail-fast: false');
      expect(body).toContain(`os: "\${{ fromJSON(github.event.schedule == '${weekly}' && '[\\"macos-latest\\"]' || inputs.macos && '[\\"ubuntu-24.04\\",\\"macos-latest\\"]' || '[\\"ubuntu-24.04\\"]') }}"`);
      expect(body).toContain(`runs-on: "\${{ matrix.os == 'macos-latest' && 'macos-latest' || ${runner} }}"`);
      // Inline and multiline apt-get commands belong to a Linux-only step.
      if (name === 'cli-hooks') continue; // Its CLIs run with no sandbox, so it installs none.
      const apt = body.split(/^ {6}- /mu).filter((step) => /\bapt-get\b/u.test(step));
      expect(apt.length).toBeGreaterThan(0);
      for (const step of apt) expect(step).toMatch(/^(?: {8})?if: runner\.os == 'Linux'$/mu);
      const jail = apt.find((step) => step.includes('install -y bubblewrap')) ?? '';
      expect(jail).toContain('sudo apt-get install -y bubblewrap');
    }
  });

  it('updates Ubuntu sources without depending on unrelated package servers', () => {
    const { jobs } = jobsOf(text('ci.yml'));
    for (const name of ['gates', 'near', 'tests', 'evals']) {
      const body = jobs.get(name) ?? '';
      const update = body.split('\n').find((line) => line.includes('sudo apt-get update'))?.trim();
      expect(update, `${name}: update only Ubuntu's signed package sources`).toBe('sudo apt-get update -o Dir::Etc::sourcelist=sources.list.d/ubuntu.sources -o Dir::Etc::sourceparts=-');
      expect(body.indexOf('sudo apt-get update')).toBeLessThan(body.indexOf('sudo apt-get install -y bubblewrap'));
    }
  });
});

/** The run script of a job's step, by the step's id, as the runner hands it to the shell. */
const stepRun = (job: string, id: string): string => {
  const step = job.split(/^ {6}- /mu).find((part) => part.startsWith(`id: ${id}\n`)) ?? '';
  return (/run: \|\n((?: {10}.*\n|\n)+)/u.exec(step)?.[1] ?? '').replace(/^ {10}/gmu, '');
};

/** A folder of stand-in programs to put first on the PATH, removed when `use` is done, and the last line a run said. */
const standIns = <T>(use: (bin: string) => T): T => {
  const bin = mkdtempSync(join(tmpdir(), 'briefy-bin-'));
  try { return use(bin); } finally { rmSync(bin, { recursive: true, force: true }); }
};
const lastLine = (said: string): string => said.trim().split('\n').at(-1) ?? '';

describe('the step that starts a left-out queue build again, run against a stand-in gh', () => {
  type Build = { readonly id: number; readonly branch: string; readonly ended?: 'cancelled' | 'failure' | 'success'; readonly attempt?: number };
  type Queue = { readonly conclusion: string; readonly branch: string; readonly live: readonly string[]; readonly builds: readonly Build[]; readonly refused?: boolean; readonly attemptNow?: number; readonly unread?: boolean; /** The branch the queue makes while the builds are being read. */ readonly made?: string };
  /** A `gh` that answers for that queue, and writes down the builds it is asked to start, or to end at once. */
  const ghOn = (q: Queue): string => ['#!/bin/sh', 'case "$1 $2" in', `  "api "*) ${q.unread === true ? 'exit 1' : 'cat "$FAKE/live"'} ;;`, `  "run list") cat "$FAKE/runs"; ${q.made === undefined ? '' : `echo '${q.made}' >> "$FAKE/live"`} ;;`, '  "run cancel") [ "$4" != --force ] || echo "$3" >> "$FAKE/ended" ;;', `  "run rerun") echo "$3" >> "$FAKE/asked"; ${q.refused === true ? 'exit 1' : 'exit 0'} ;;`, `  "run view") echo ${String(q.attemptNow ?? 1)} ;;`, '  *) exit 2 ;;', 'esac', ''].join('\n');
  /** The step as the runner hands it to the shell: the builds it asked to start again, in order, those it ended if any, how
   *  it ended itself and its last line. */
  const retried = (q: Queue): { readonly again: readonly string[]; readonly ended?: readonly string[]; readonly status: number | null; readonly last: string } => standIns((bin) => {
    // Oldest first, as the queue made them; one with no end is still waiting or running.
    const runs = q.builds.map((b, k) => ({ databaseId: b.id, headBranch: b.branch, attempt: b.attempt ?? 1, status: b.ended === undefined ? 'in_progress' : 'completed', conclusion: b.ended ?? '', createdAt: `2026-01-01T00:00:${String(k).padStart(2, '0')}Z` }));
    writeFileSync(join(bin, 'live'), q.live.map((branch) => `${branch}\n`).join(''));
    writeFileSync(join(bin, 'runs'), JSON.stringify(runs));
    for (const file of ['asked', 'ended']) writeFileSync(join(bin, file), '');
    writeFileSync(join(bin, 'gh'), ghOn(q), { mode: 0o755 });
    // The step's waits are the queue's to need, not the test's.
    writeFileSync(join(bin, 'sleep'), '#!/bin/sh\n', { mode: 0o755 });
    const run = spawnSync('bash', ['-c', stepRun(jobsOf(text('queue-retry.yml')).jobs.get('retry') ?? '', 'retry')], {
      encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, FAKE: bin, GITHUB_REPOSITORY: 'o/r', CONCLUSION: q.conclusion, BRANCH: q.branch },
    });
    const [again = [], ended = []] = ['asked', 'ended'].map((file) => readFileSync(join(bin, file), 'utf8').split('\n').filter((id) => id !== ''));
    return { again, ...(ended.length === 0 ? {} : { ended }), status: run.status, last: lastLine(run.stdout) };
  });
  // Four entries: the builds of the first three were left out for the fourth's, which holds them all.
  const batch = (last: Build): readonly Build[] => [{ id: 1, branch: 'q/1', ended: 'cancelled' }, { id: 2, branch: 'q/2', ended: 'cancelled' }, { id: 3, branch: 'q/3', ended: 'cancelled' }, last];

  onHost('starts every build left out after a red one the queue still holds, and none whose entry is gone or that was started before', () => {
    const builds = [...batch({ id: 4, branch: 'q/4', ended: 'failure' }), { id: 5, branch: 'q/2', ended: 'cancelled', attempt: 2 } as const];
    expect(retried({ conclusion: 'failure', branch: 'q/4', live: ['q/1', 'q/2', 'q/4'], builds })).toEqual({ again: ['2', '1'], status: 0, last: 'starting again: run 1' });
  });

  onHost('starts the newest build left out when nothing is waiting or running, after a green build and after a red one whose entry is gone', () => {
    const live = ['q/2', 'q/3'];
    for (const ended of ['success', 'failure'] as const) {
      expect(retried({ conclusion: ended, branch: 'q/4', live, builds: batch({ id: 4, branch: 'q/4', ended }) }), ended).toEqual({ again: ['3'], status: 0, last: 'starting again: run 3' });
    }
    // The build of an entry taken out of the queue while it ran is cancelled, and speaks for nothing either.
    expect(retried({ conclusion: 'cancelled', branch: 'q/4', live, builds: batch({ id: 4, branch: 'q/4', ended: 'cancelled' }) }).again).toEqual(['3']);
  });

  onHost('starts nothing while a queue build is waiting or running, or where no build left out is still held', () => {
    const rebuilt = [...batch({ id: 4, branch: 'q/4', ended: 'failure' }), { id: 5, branch: 'q/5' }];
    expect(retried({ conclusion: 'failure', branch: 'q/4', live: ['q/1', 'q/5'], builds: rebuilt })).toEqual({ again: [], status: 0, last: '1 queue build(s) waiting or running' });
    expect(retried({ conclusion: 'success', branch: 'q/4', live: [], builds: batch({ id: 4, branch: 'q/4', ended: 'success' }) })).toEqual({ again: [], status: 0, last: 'no build was left out' });
  });

  onHost('ends the builds still going whose branch is gone, first or started again, and goes on as if they were not there', () => {
    const stale = [...batch({ id: 4, branch: 'q/4' }), { id: 5, branch: 'old/5', attempt: 2 }, { id: 6, branch: 'q/6', ended: 'cancelled' } as const];
    expect(retried({ conclusion: 'cancelled', branch: 'q/6', live: ['q/6'], builds: stale })).toEqual({ again: ['6'], ended: ['4', '5'], status: 0, last: 'starting again: run 6' });
    expect(retried({ conclusion: 'cancelled', branch: 'q/6', live: ['q/4', 'q/6'], builds: stale })).toEqual({ again: [], ended: ['5'], status: 0, last: '1 queue build(s) waiting or running' });
  });

  onHost('leaves alone a build whose branch was made while the builds were being read', () => {
    const builds = batch({ id: 4, branch: 'q/4' });
    expect(retried({ conclusion: 'cancelled', branch: 'q/3', live: ['q/3'], made: 'q/4', builds })).toEqual({ again: [], status: 0, last: '1 queue build(s) waiting or running' });
  });

  onHost('asks again for a start that was refused, ends red when it stays refused, and counts one another run made as done', () => {
    const idle = { conclusion: 'success', branch: 'q/4', live: ['q/3'], builds: batch({ id: 4, branch: 'q/4', ended: 'success' }) };
    expect(retried({ ...idle, refused: true })).toEqual({ again: ['3', '3', '3'], status: 1, last: '::error::run 3 was not started again' });
    expect(retried({ ...idle, refused: true, attemptNow: 2 })).toEqual({ again: ['3'], status: 0, last: 'starting again: run 3' });
  });

  onHost('ends red, and starts nothing, where the queue could not be read', () => {
    const r = retried({ conclusion: 'failure', branch: 'q/4', live: ['q/1', 'q/4'], builds: batch({ id: 4, branch: 'q/4', ended: 'failure' }), unread: true });
    expect([r.again, r.status === 0]).toEqual([[], false]);
  });
});

describe('the first step of a job the merge queue runs', () => {
  const NAMES = ['gates', 'tests', 'cli-hooks', 'evals'] as const;
  const { jobs } = jobsOf(text('ci.yml'));

  it('is the same in every one, before anything is fetched or installed, and in the queue alone', () => {
    const first = NAMES.map((name) => ((jobs.get(name) ?? '').split(/^ {4}steps:\n/mu)[1] ?? '').split(/^ {6}- /mu)[1] ?? '');
    expect(new Set(first).size).toBe(1);
    expect(first[0]).toMatch(/^id: held\n {8}if: github\.event_name == 'merge_group'\n/u);
  });

  onHost.each([
    ['goes on while the queue holds the build', 0, 0],
    ['gives the machine back once its branch is gone', 2, 1],
    ['goes on where the branch could not be asked for', 128, 0],
  ] as const)('%s', (_, git, status) => {
    const ran = standIns((bin) => {
      writeFileSync(join(bin, 'git'), `#!/bin/sh\n[ "$*" = 'ls-remote --exit-code https://host/o/r refs/heads/q/1' ] || exit 3\nexit ${String(git)}\n`, { mode: 0o755 });
      return spawnSync('bash', ['-e', '-c', stepRun(jobs.get('tests') ?? '', 'held')], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, GITHUB_SERVER_URL: 'https://host', GITHUB_REPOSITORY: 'o/r', GITHUB_REF: 'refs/heads/q/1' } });
    });
    expect([ran.status, lastLine(ran.stdout)]).toEqual([status, status === 0 ? '' : '::error::the queue no longer holds this build: its branch is gone']);
  });
});

describe('the job that runs the real CLIs', () => {
  const body = jobsOf(text('ci.yml')).jobs.get('cli-hooks') ?? '';
  const said = (id: string, bin: string, cwd = join(import.meta.dirname, '..')): ReturnType<typeof spawnSync> => spawnSync('bash', ['-e', '-c', stepRun(body, id)], {
    cwd, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, RUNNER_TEMP: bin, GITHUB_PATH: join(bin, 'path') },
  });

  /** An npm that installs a package with a program of its CLI's name and this `package.json`. */
  const installs = (pkg: object): string => `#!/bin/sh\nname=\${4##*/}\nat="$4/lib/node_modules/\${6%@*}"\nmkdir -p "$4/bin" "$at"\nprintf '#!/bin/sh\\n' > "$4/bin/\${name%%-*}"\nchmod +x "$4/bin/\${name%%-*}"\ncat > "$at/package.json" << 'END'\n${JSON.stringify(pkg)}\nEND\n`;

  /** A curl that fetches this archive, whatever it is asked for. */
  const fetches = (archive: string): string => `#!/bin/sh\nwhile [ "$1" != --output ]; do shift; done\ncp "${archive}" "$2"\n`;

  const WRONG = '0'.repeat(64);
  onHost.each([
    ['takes the archives that a package and this repository name', {}, ['packaged-1.0.0', 'released-1.0.0']],
    ['installs no program whose checksum is not its package’s', { packaged: WRONG }, ['released-1.0.0']],
    ['installs no program whose checksum is not this repository’s', { released: WRONG }, ['packaged-1.0.0']],
  ] as const)('%s', (_, wrong: { readonly packaged?: string; readonly released?: string }, installed) => {
    standIns((bin) => {
      const folder = join(bin, 'made', 'inside'), archive = join(bin, 'made.tar.gz'), checkout = join(bin, 'checkout');
      for (const dir of [folder, join(checkout, 'src', 'workers'), join(checkout, '.github', 'clis')]) mkdirSync(dir, { recursive: true });
      for (const cli of ['packaged', 'released']) {
        writeFileSync(join(folder, cli), '#!/bin/sh\n', { mode: 0o755 });
        writeFileSync(join(checkout, 'src', 'workers', `${cli}-hook-proof.test.ts`), `const RELEASES = { cli: '${cli}', pkg: 'made/${cli}', versions: ['1.0.0'] } as const;\n`);
      }
      expect(spawnSync('tar', ['-czf', archive, '-C', join(bin, 'made'), 'inside']).status).toBe(0);
      const sum = createHash('sha256').update(readFileSync(archive)).digest('hex');
      const node = spawnSync('node', ['-p', 'process.platform + "-" + process.arch'], { encoding: 'utf8' }).stdout.trim();
      const names = (digest: string): object => ({ archives: { [node]: { url: 'https://example.com/a.tar.gz', checksum: { digest }, wrappedIn: 'inside' } } });
      writeFileSync(join(checkout, '.github', 'clis', 'released-1.0.0.json'), JSON.stringify(names(wrong.released ?? sum)));
      writeFileSync(join(bin, 'npm'), installs(names(wrong.packaged ?? sum)), { mode: 0o755 });
      writeFileSync(join(bin, 'curl'), fetches(archive), { mode: 0o755 });
      const ran = said('clis', bin, checkout), linked = readdirSync(join(bin, 'clis')).toSorted();
      expect([ran.status === 0, linked]).toEqual([installed.length === 2, installed]);
      expect(linked.every((name) => readlinkSync(join(bin, 'clis', name)).includes('/inside/'))).toBe(true);
    });
  });

  onHost('installs each release that a case names, in a folder of the job’s own, and puts it on the PATH by its version', () => {
    const workers = join(import.meta.dirname, 'workers');
    const named = readdirSync(workers).filter((file) => file.endsWith('-hook-proof.test.ts')).flatMap((file) => {
      const [, cli = '', versions = ''] = /^const RELEASES = \{ cli: '(.+?)', pkg: '.+?', versions: \[(.+)\] \} as const;$/mu.exec(readFileSync(join(workers, file), 'utf8')) ?? [];
      return versions.split(', ').map((version) => `${cli}-${version.replaceAll("'", '')}`);
    });
    standIns((bin) => {
      writeFileSync(join(bin, 'npm'), installs({}), { mode: 0o755 });
      // Goose is fetched as an archive with its program at the top, and its checksum is for the real one.
      writeFileSync(join(bin, 'goose'), '#!/bin/sh\n', { mode: 0o755 });
      expect(spawnSync('tar', ['-czf', join(bin, 'goose.tar.gz'), '-C', bin, 'goose']).status).toBe(0);
      writeFileSync(join(bin, 'curl'), fetches(join(bin, 'goose.tar.gz')), { mode: 0o755 });
      writeFileSync(join(bin, 'shasum'), '#!/bin/sh\ncat > /dev/null\n', { mode: 0o755 });
      const ran = said('clis', bin);
      expect([ran.status, ran.stderr]).toEqual([0, '']);
      expect(readdirSync(join(bin, 'clis')).toSorted()).toEqual(named.toSorted());
      expect(readFileSync(join(bin, 'path'), 'utf8')).toBe(`${join(bin, 'clis')}\n`);
    });
  });

  onHost.each([
    ['is green where every case ran', 'exit 0', 0],
    ['is red where a case was left out', 'echo "briefy-test-left-out 1 of 2 tests did not run on this machine (linux)"', 1],
    ['is red where a case failed', 'exit 1', 1],
  ] as const)('%s', (_, npm, status) => {
    standIns((bin) => {
      writeFileSync(join(bin, 'npm'), `#!/bin/sh\n${npm}\n`, { mode: 0o755 });
      expect(said('cases', bin).status).toBe(status);
    });
  });
});

describe('the static checks', () => {
  /** The checks run with an npm that fails the ones in `red`: what it was asked to run, and how the run ended. */
  const ran = (names: readonly string[], red: readonly string[]): { readonly asked: readonly string[]; readonly status: number | null; readonly last: string } => {
    return standIns((bin) => {
      writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho "asked $2"\ncase " ${red.join(' ')} " in *" $2 "*) exit 1 ;; esac\n`, { mode: 0o755 });
      const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'each-check.mts'), ...names], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}` } });
      return { asked: [...r.stdout.matchAll(/^asked (.+)$/gmu)].map((m) => m[1] ?? ''), status: r.status, last: lastLine(`${r.stdout}${r.stderr}`) };
    });
  };

  it('run every one after a red one, name each that failed, and pass only when all do', () => {
    const names = ['typecheck', 'dup', 'knip'];
    expect(ran(names, ['typecheck', 'knip'])).toEqual({ asked: names, status: 1, last: 'failed: typecheck, knip (2 of 3 checks)' });
    expect(ran(names, [])).toEqual({ asked: names, status: 0, last: 'all 3 checks passed' });
    expect(ran([], []).status).toBe(1);
  });

  it('hold every static check the package has', () => {
    const { scripts } = z.object({ scripts: z.record(z.string(), z.string()) }).parse(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')));
    expect(scripts['check:static']).toBe('bun scripts/each-check.mts typecheck lint dup knip knip:product skills:check tests:policy rules:size');
  });
});

describe('the daily SDK job\'s push, run on a local origin', () => {
  const JOB = 'sdks@briefy.local', OWNER = 'owner@example.com';
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
  // Only this run's identities and hooks: never the machine's git config.
  const quiet = (root: string): NodeJS.ProcessEnv => ({ ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'gitconfig') });
  /** The SDK pinned at `version` in package.json and the lockfile, with main's own `script` beside it. */
  const pin = (dir: string, version: string, script = 'one'): void => {
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ scripts: { main: script }, dependencies: { sdk: version, other: '1' } })}\n`);
    writeFileSync(join(dir, 'package-lock.json'), `${JSON.stringify({ main: script, sdk: version })}\n`);
  };

  /** Main, and `sdks-latest` cut from it with the job's bump to 2 and, where `owner`, a commit of the maintainer's on
   *  top (`landed`: one main holds a copy of too); `script`: main's later edit to package.json and the lockfile beside
   *  the pins. The step then runs on a checkout of main with the bump's patch to `version` and request #7 open. What it
   *  printed and returned, and the branch as the origin holds it after. */
  const push = (o: { readonly version: string; readonly owner?: 'branch' | 'landed'; readonly script?: string }) => {
    const root = mkdtempSync(join(tmpdir(), 'sdks-push-'));
    roots.push(root);
    writeFileSync(join(root, 'gitconfig'), '');
    const env = quiet(root);
    const git = (cwd: string, args: readonly string[], who = OWNER): string =>
      execFileSync('git', ['-C', cwd, '-c', `user.email=${who}`, '-c', 'user.name=t', ...args], { encoding: 'utf8', env });
    const origin = join(root, 'origin.git'), seed = join(root, 'seed'), work = join(root, 'work'), bin = join(root, 'bin');
    for (const dir of [seed, bin]) mkdirSync(dir);
    git(root, ['init', '-q', '--bare', '-b', 'main', origin]);
    git(root, ['init', '-q', '-b', 'main', seed]);
    pin(seed, '1');
    git(seed, ['add', '-A']);
    git(seed, ['commit', '-q', '-m', 'main']);
    git(seed, ['remote', 'add', 'origin', origin]);
    git(seed, ['push', '-q', 'origin', 'main']);
    git(seed, ['switch', '-q', '-c', 'sdks-latest']);
    pin(seed, '2');
    git(seed, ['commit', '-q', '-am', 'The vendor SDKs move to their latest releases'], JOB);
    if (o.owner !== undefined) {
      writeFileSync(join(seed, 'record.md'), 'a run on the new CLI\n');
      git(seed, ['add', 'record.md']);
      git(seed, ['commit', '-q', '-m', 'Record a run on the new CLI']);
    }
    git(seed, ['push', '-q', 'origin', 'sdks-latest']);
    git(seed, ['switch', '-q', 'main']);
    if (o.owner === 'landed') git(seed, ['cherry-pick', 'sdks-latest']);
    writeFileSync(join(seed, 'other.md'), 'main moves on\n');
    if (o.script !== undefined) pin(seed, o.owner === 'landed' ? '2' : '1', o.script);
    git(seed, ['add', '-A']);
    git(seed, ['commit', '-q', '-m', 'Main moves on']);
    git(seed, ['push', '-q', 'origin', 'main']);
    git(root, ['clone', '-q', origin, work]);
    const before = git(origin, ['rev-parse', 'sdks-latest']);
    // The bump job's artifact: its patch on main, and its message.
    pin(work, o.version, o.script);
    mkdirSync(join(work, 'bumped'));
    writeFileSync(join(work, 'bumped', 'sdk-bump.patch'), git(work, ['diff', '--binary']));
    writeFileSync(join(work, 'bumped', 'sdk-pins.json'), `${JSON.stringify({ sdk: o.version })}\n`);
    git(work, ['checkout', '--', '.']);
    writeFileSync(join(work, 'bumped', 'sdk-bump.txt'), 'The vendor SDKs move to their latest releases\n\nnewer\n');
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho 7\n', { mode: 0o755 });
    const output = join(root, 'output');
    writeFileSync(output, '');
    const run = spawnSync('bash', ['-e', '-c', stepRun(jobsOf(text('sdks.yml')).jobs.get('push') ?? '', 'push')], {
      cwd: work, encoding: 'utf8', env: { ...env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, GITHUB_OUTPUT: output },
    });
    const authors = git(origin, ['log', '--format=%ae', 'main..sdks-latest']).trim().split('\n');
    return { status: run.status, stderr: run.stderr, output: readFileSync(output, 'utf8'), before, after: git(origin, ['rev-parse', 'sdks-latest']), authors };
  };

  onHost('keeps the open request where the branch already pins these versions, whatever else it holds', () => {
    const r = push({ version: '2', owner: 'branch' });
    expect([r.status, r.output, r.after]).toEqual([0, 'pushed=no\n', r.before]);
  });

  // Main's own edits to package.json and the lockfile are no newer versions: the request stays, and stays green.
  onHost('keeps the open request where only main\'s other lines of package.json and the lockfile moved', () => {
    for (const owner of [undefined, 'branch'] as const) {
      const r = push({ version: '2', script: 'two', ...(owner === undefined ? {} : { owner }) });
      expect([r.status, r.output, r.after], owner).toEqual([0, 'pushed=no\n', r.before]);
    }
  });

  // Cutting the branch again from main would drop the maintainer's commit from the open request without a word.
  onHost('stops red, and leaves the branch alone, where newer versions would drop a commit the job did not make', () => {
    const r = push({ version: '3', owner: 'branch' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('sdks-latest, the branch of open request #7, holds commits this job did not make:');
    expect(r.stderr).toMatch(new RegExp(`^${OWNER} [0-9a-f]+ Record a run on the new CLI$`, 'mu'));
    expect([r.output, r.after]).toEqual(['', r.before]);
  });

  onHost('cuts the branch again from main for newer versions where it holds only the job\'s commit, or one main holds too', () => {
    for (const owner of [undefined, 'landed'] as const) {
      const r = push({ version: '3', ...(owner === undefined ? {} : { owner }) });
      expect([r.status, r.output, r.authors], owner).toEqual([0, 'pushed=yes\n', [JOB]]);
      expect(r.after).not.toBe(r.before);
    }
  });
});

const MAIN = `328749b${'0'.repeat(33)}`;
const NIGHTLY = { GITHUB_REPOSITORY: 'example/briefy', GITHUB_SHA: MAIN, CI_NIGHTLY_OS: 'ubuntu-24.04' };
const previousRun = (id = 1) => ({ id, head_sha: MAIN, head_branch: 'main', event: 'schedule', status: 'completed', conclusion: 'success' });
const completeJobs = (platform = 'ubuntu-24.04', sha = MAIN) => [
  `gates (${platform})`, `cli-hooks (${platform})`, `evals (${platform})`, ...(platform === 'macos-latest' ? [1, 2, 3, 4] : [1, 2, 3, 4, 5, 6, 7, 8]).map((shard, _, all) => `tests ${String(shard)}/${String(all.length)} (${platform})`),
].map((name) => ({ name, head_sha: sha, status: 'completed', conclusion: 'success' }));

/** GitHub's API shape at the existing runner boundary; never an account or a subprocess. */
const ciReader = (runs: readonly unknown[], jobs: Readonly<Record<number, unknown>> = {}) => vi.fn<Gh>().mockImplementation((_cwd, args) => {
  const id = /\/runs\/(\d+)\/jobs/u.exec(args[1] ?? '')?.[1];
  return Promise.resolve(ok(JSON.stringify(id === undefined ? [{ workflow_runs: runs }] : [{ jobs: jobs[Number(id)] ?? [] }])));
});

describe('scheduled CI on unchanged main (ported from bec49d06)', () => {
  it('finds the last full green through skipped schedules and gates-only pushes', async () => {
    const runs = Array.from({ length: 9 }, (_, i) => ({ ...previousRun(9 - i), event: i % 2 === 0 ? 'schedule' : 'push' }));
    const skipped = completeJobs().map((job) => ({ ...job, conclusion: 'skipped' }));
    const jobs = Object.fromEntries(runs.map((run) => [run.id, run.id === 1 ? completeJobs() : run.event === 'push' ? completeJobs().slice(0, 1) : skipped]));
    const reader = ciReader(runs, jobs);
    expect(await nightlyDecision(reader, '.', NIGHTLY)).toEqual(ok({
      run: false, green: MAIN, reason: `${MAIN} passed on ubuntu-24.04 in CI run 1; main unchanged`,
    }));
    expect(reader).toHaveBeenCalledTimes(10);
    expect(reader.mock.calls.at(-1)?.[1]).toEqual([
      'api', 'repos/example/briefy/actions/runs/1/jobs?filter=latest&per_page=100', '--paginate', '--slurp',
    ]);
  });

  it('reads every history and jobs page using compatible pagination flags', async () => {
    const jobs = completeJobs();
    const reader = vi.fn<Gh>()
      .mockResolvedValueOnce(ok(JSON.stringify([{ workflow_runs: [] }, { workflow_runs: [previousRun()] }])))
      .mockResolvedValueOnce(ok(JSON.stringify([{ jobs: jobs.slice(0, 3) }, { jobs: jobs.slice(3) }])));
    expect(await nightlyDecision(reader, '.', NIGHTLY)).toMatchObject(ok({ run: false, green: MAIN }));
    expect(reader.mock.calls[0]?.[1]).toEqual([
      'api', 'repos/example/briefy/actions/workflows/ci.yml/runs?branch=main&status=success&per_page=100',
      '--paginate', '--slurp',
    ]);
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it('runs changed main from the older full green on', async () => {
    const older = 'a'.repeat(40);
    for (const event of ['push', 'schedule', 'workflow_dispatch', 'workflow_call']) {
      const reader = ciReader([
        { ...previousRun(3), event: 'push' },
        { ...previousRun(2), head_sha: older, event },
        previousRun(1),
      ], { 3: completeJobs().slice(0, 1), 2: completeJobs('ubuntu-24.04', older), 1: completeJobs() });
      expect(await nightlyDecision(reader, '.', NIGHTLY)).toEqual(ok({
        run: true, green: older, reason: `${older} passed on ubuntu-24.04 in CI run 2; main moved`,
      }));
      expect(reader).toHaveBeenCalledTimes(3);
    }
  });

  it('runs an empty history with an explicit reason and no invented green boundary', async () => {
    expect(await nightlyDecision(ciReader([]), '.', NIGHTLY)).toEqual(ok({
      run: true, green: '', reason: 'no successful full CI run on main for ubuntu-24.04',
    }));
  });

  it('requires separate full green evidence for weekly macOS', async () => {
    for (const [platform, skip] of [['ubuntu-24.04', false], ['macos-latest', true]] as const) {
      const reader = ciReader([previousRun()], { 1: completeJobs(platform) });
      expect(await nightlyDecision(reader, '.', { ...NIGHTLY, CI_NIGHTLY_OS: 'macos-latest' })).toMatchObject(ok({ run: !skip }));
    }
  });

  it('reads no landing for macOS, which no landing runs, and finds the green weekly run behind them', async () => {
    const landings = Array.from({ length: 5 }, (_, i) => ({ ...previousRun(9 - i), event: 'push' }));
    const reader = ciReader([...landings, previousRun(1)], { 1: completeJobs('macos-latest') });
    expect(await nightlyDecision(reader, '.', { ...NIGHTLY, CI_NIGHTLY_OS: 'macos-latest' })).toMatchObject(ok({ green: MAIN }));
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it('rejects missing, red, skipped, running, duplicate or different-commit checks as green receipts', async () => {
    const jobs = completeJobs();
    const incomplete = [
      [],
      ...jobs.map((_, missing) => jobs.filter((_, i) => i !== missing)),
      jobs.map((job, i) => i === 0 ? { ...job, conclusion: 'failure' } : job),
      jobs.map((job, i) => i === 0 ? { ...job, conclusion: 'skipped' } : job),
      jobs.map((job, i) => i === 0 ? { ...job, status: 'in_progress', conclusion: null } : job),
      jobs.map((job, i) => i === 0 ? { ...job, head_sha: 'b'.repeat(40) } : job),
      [...jobs, ...jobs.slice(0, 1)],
    ];
    for (const evidence of incomplete) {
      expect(await nightlyDecision(ciReader([previousRun()], { 1: evidence }), '.', NIGHTLY)).toMatchObject(ok({ run: true, green: '' }));
    }
  });

  it('excludes other branches, PR events and failed or unfinished workflows', async () => {
    const runs = [
      { ...previousRun(), head_branch: 'topic' },
      { ...previousRun(), event: 'pull_request' },
      { ...previousRun(), conclusion: 'failure' },
      { ...previousRun(), status: 'in_progress' },
    ];
    const reader = ciReader(runs, { 1: completeJobs() });
    expect(await nightlyDecision(reader, '.', NIGHTLY)).toMatchObject(ok({ run: true, green: '' }));
    expect(reader).toHaveBeenCalledTimes(1);
  });

  it('refuses unusable inputs before calling GitHub', async () => {
    const reader = ciReader([]);
    for (const bad of [{ GITHUB_REPOSITORY: '../repo' }, { GITHUB_SHA: '328749b' }, { CI_NIGHTLY_OS: 'unknown' }]) {
      expect(await nightlyDecision(reader, '.', { ...NIGHTLY, ...bad })).toMatchObject({ ok: false });
    }
    expect(reader).not.toHaveBeenCalled();
  });

  it('reports API and malformed-response failures instead of silently skipping', async () => {
    const readers = [
      vi.fn<Gh>().mockResolvedValue(err('API unavailable')),
      vi.fn<Gh>().mockResolvedValueOnce(ok(JSON.stringify([{ workflow_runs: [previousRun()] }]))).mockResolvedValueOnce(err('jobs unavailable')),
      vi.fn<Gh>().mockResolvedValue(ok('not JSON')),
      vi.fn<Gh>().mockResolvedValue(ok('{}')),
      vi.fn<Gh>().mockResolvedValue(ok('[{}]')),
      vi.fn<Gh>().mockResolvedValue(ok('[{"workflow_runs":{}}]')),
      vi.fn<Gh>().mockResolvedValue(ok(JSON.stringify([{ workflow_runs: [previousRun()] }, { workflow_runs: [{}] }]))),
      ciReader([{}]),
      ciReader([{ ...previousRun(), head_sha: 'not-a-sha' }]),
      ciReader([previousRun()], { 1: [{}] }),
    ];
    const failures: Awaited<ReturnType<typeof nightlyDecision>>[] = [];
    for (const reader of readers) failures.push(await nightlyDecision(reader, '.', NIGHTLY));
    expect(failures).toEqual([
      err('cannot read CI history: API unavailable'), err('cannot read CI run 1: jobs unavailable'),
      err('GitHub did not return JSON'), err('GitHub did not return a list'),
      err('GitHub returned an invalid CI record'), err('GitHub returned an invalid CI record'),
      err('GitHub returned an invalid CI record'), err('GitHub returned an invalid CI record'),
      err('GitHub returned an invalid CI record'),
      err('GitHub returned an invalid CI record'),
    ]);
  });
});
