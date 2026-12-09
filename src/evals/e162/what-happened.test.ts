import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { asStamped, type Stamped } from '../../core/events.js';
import { err, ok } from '../../core/result.js';
import { freshStore } from '../../harness/fixture.js';
import type { UsageRow } from '../../memory/store.js';
import { commitFiles, fixtureRepo, gitIn, gitSync, headSha, tempDir } from '../../workers/fixture.js';
import { endedOn } from './arm-briefy.js';
import { sampleOf, type Sample } from '../runner.js';
import { ArmRefused } from './arms.js';
import { benchModes } from './briefy-settings.js';
import { tokenLimit, withinBudget } from './budget.js';
import { refuseUnanswered } from './door-chat.js';
import { hearing, NO_BRANCH, shortForm } from './hidden-check.js';
import { atBranch, testsPass } from './history.js';
import { nodeHoldsIn } from './ladder-judge.js';
import { storyLines } from './story.js';
import { readSchema, type Metrics } from './summary.js';
import { unwiredExports } from './unwired.js';
import { armLine, checksPlace, correctionCount, happenedLines, NOTHING_READ, storyDuring, versionRan, whatHappened, type Happened, type TaskRows } from './what-happened.js';

afterEach(() => { vi.unstubAllEnvs(); });

const ORACLE = (expected: string): string => `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('lowercases', () => { assert.equal('a', 'a'); });\ntest('joins words with a dash', () => { assert.equal('hello world', '${expected}'); });\n`;
/** What vitest 4.1.11 wrote to stderr for one failing case, behind what the tests wrote there (read 2026-11-16). */
const FAILED = "⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯\n\n FAIL  src/slug.test.ts > slug > joins words with a dash\nAssertionError: expected 'hello world' to be 'hello-world' // Object.is equality\n\nExpected: \"hello-world\"\nReceived: \"hello world\"\n";

describe('why a hidden check failed, kept in the row', () => {
  it("keeps node's failing output from where the failure starts, and nothing of a passing run", async () => {
    const dir = await tempDir();
    const red = hearing();
    expect(await nodeHoldsIn(dir, ORACLE('hello-world'), red.hear)).toBe(false);
    const kept = red.kept() ?? '';
    expect(kept.startsWith('✖ failing tests:')).toBe(true);
    expect(kept).toContain("'hello world'");
    expect(kept.length).toBeLessThanOrEqual(2000);
    expect(shortForm(kept)).toContain('joins words with a dash');
    expect(shortForm(kept)).toContain('AssertionError');
    const green = hearing();
    expect(await nodeHoldsIn(dir, ORACLE('hello world'), green.hear)).toBe(true);
    expect(green.kept()).toBeNull();
  });

  it('starts at the failure behind any noise, bounds what it keeps, and keeps the first thing said', () => {
    const noise = `${'stderr | src/slug.test.ts > slug > joins words with a dash\nnoise on stderr\n'.repeat(60)}\n`;
    const stderr = `${noise}${FAILED}${'      at somewhere deep\n'.repeat(200)}`;
    const check = hearing();
    check.hear({ message: `Command failed: sh -c vitest run 'src/slug.test.ts'\n${stderr}`, stdout: ' RUN  v4.1.11 /repo\n', stderr });
    check.hear('the checkout could not be removed');
    const kept = check.kept() ?? '';
    expect(kept.startsWith('⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯')).toBe(true);
    // Bounded at 2,000 characters, the cut's trailing blank trimmed.
    expect(kept.length).toBeLessThanOrEqual(2000);
    expect(kept.length).toBeGreaterThan(1990);
    expect(shortForm(kept)).toBe("FAIL  src/slug.test.ts > slug > joins words with a dash | AssertionError: expected 'hello world' to be 'hello-world' // Object.is equality | Expected: \"hello-world\"");
    const page = hearing();
    page.hear(new Error('Timeout 15000ms exceeded.'));
    expect(page.kept()).toBe('Timeout 15000ms exceeded.');
    const silent = hearing();
    silent.hear({ message: '', stdout: '', stderr: '' });
    expect(silent.kept()).toBeNull();
  });

  it('says why no check ran: no branch, a setup that threw, a command that could not start', async () => {
    const repo = await fixtureRepo({ 'oracle.test.ts': 'the hidden test\n' }, 'base');
    const none = hearing();
    expect(await atBranch(repo, null, () => Promise.resolve(true), none.hear)).toBe(false);
    expect(none.kept()).toBe(NO_BRANCH);
    expect(none.result()).toBe('unavailable');
    const setup = hearing();
    expect(await atBranch(repo, 'main', () => Promise.reject(new Error('outside install failed: no lockfile')), setup.hear)).toBe(false);
    expect(setup.kept()).toBe('outside install failed: no lockfile');
    expect(setup.result()).toBe('unavailable');
    vi.stubEnv('BRIEFY_HISTORY_REPO', repo);
    const run = hearing();
    expect(await testsPass(await tempDir(), headSha(repo), ['oracle.test.ts'], { hear: run.hear })).toBe(false);
    expect(run.kept()).toContain("vitest.mjs run 'oracle.test.ts'");
  });

  // h-d5b431b4, 2 and 3 December: the task merged, its branch went with the merge, and the check read the name.
  it('grades a merged task at the commit it ended on, and a missing ref is the fixture’s, not the history repository’s', async () => {
    const repo = await fixtureRepo({ 'a.ts': 'export const a = 1;\n' }, 'base');
    gitSync(repo, ['checkout', '-q', '-b', 'feat/work']);
    await commitFiles(repo, { 'a.ts': 'export const a = 2;\n' }, 'work');
    const tip = headSha(repo);
    gitSync(repo, ['checkout', '-q', 'main']);
    gitSync(repo, ['merge', '-q', '--no-ff', '-m', 'merge', 'feat/work']);
    gitSync(repo, ['branch', '-q', '-D', 'feat/work']);
    const done = (taskId: string, head: string): Stamped => asStamped({ type: 'task.done', taskId, summary: 'done', confidence: 1, workerId: 'w', completion: { receipt: 'r', head, tree: head, disposition: 'passing' } }, { seq: 1 });
    const seen = [done('7', tip), done('8', headSha(repo))];
    expect([endedOn(seen, '7', 'feat/work'), endedOn(seen, '9', 'feat/other'), endedOn(seen, '7', null)]).toEqual([tip, 'feat/other', null]);
    expect(await atBranch(repo, endedOn(seen, '7', 'feat/work'), (at) => readFile(join(at, 'a.ts'), 'utf8').then((text) => text === 'export const a = 2;\n'))).toBe(true);
    const gone = hearing();
    expect(await atBranch(repo, 'feat/work', () => Promise.resolve(true), gone.hear)).toBe(false);
    expect(gone.result()).toBe('unavailable');
    expect(gone.kept()).toContain(`E162 cannot check out the work at feat/work in the task's fixture ${repo}`);
    expect(gone.kept()).not.toContain('BRIEFY_HISTORY_REPO');
  });
});

describe('exports a change created and wired in nowhere', () => {
  it('names values a change exported, in new files and old ones, that no other non-test file refers to, with git alone', async () => {
    const repo = await fixtureRepo({ 'src/main.ts': 'export const run = (): number => 1;\n' }, 'base');
    const base = headSha(repo);
    gitIn(repo, ['checkout', '-q', '-b', 'work']);
    const work: Record<string, string> = {
      'src/revival.ts': "export type Opts = { readonly ms: number };\nexport const REVIVE_MS = 3;\nexport async function revive(o: Opts): Promise<number> { return o.ms; }\nexport default revive;\n",
      'src/revival.test.ts': "import { revive } from './revival.js';\nvoid revive({ ms: 1 });\n",
      'src/lonely.mjs': 'export class Lonely {}\n',
    };
    // A file that imports something else from the new module names it by its path, so a module named after an unused
    // export reads as used: the rule errs toward silence, never toward a false list.
    work['src/main.ts'] = "import { REVIVE_MS } from './revival.js';\nexport const run = (): number => REVIVE_MS;\nexport function helper(): number { return 2; }\n";
    await commitFiles(repo, work, 'the work');
    expect(await unwiredExports(repo, base, 'work')).toEqual(['Lonely (src/lonely.mjs)', 'helper (src/main.ts)', 'revive (src/revival.ts)']);
    expect(await unwiredExports(repo, base, 'main')).toEqual([]);
    expect(await unwiredExports(repo, base, null)).toBeNull();
    expect(await unwiredExports(repo, base, 'no-such-branch')).toBeNull();
  });
});

const usage = (taskId: string, over: Partial<UsageRow> = {}): UsageRow =>
  ({ at: 50, taskId, workerId: 'codex-1', path: 'worker', role: 'builder', input: 100, output: 10, cacheRead: 0, cacheWrite: 0, costUsd: 0, model: 'm', toolCalls: 0, ...over });
let seq = 0;
const event = (body: Record<string, unknown>): Stamped => asStamped(body, { seq: (seq += 1) });
const verdict = (taskId: string, said: { readonly passed: boolean }, checks: readonly Record<string, unknown>[]): Stamped => event({ type: 'task.verified', taskId, passed: said.passed, checks });
const correction = (taskId: string, cause: 'verification' | 'specification') => ({ type: 'task.correction' as const, taskId, taskAt: 1, revision: 1, retries: 1, startup: 0, cause });
const reviewed = (blocking: number, fixTaskId: string): Stamped => event({ type: 'task.reviewed', taskId: '7', reviewTaskId: '', adapter: 'a', blockers: blocking, blocking, fixTaskId, findings: [] });
const happenedWith = (rows: TaskRows): Promise<Happened> => whatHappened({ repo: '', base: '', branch: null, passed: true, said: null, checksIn: 'jail seatbelt', outcome: { effortFrom: 'setting', review: 'on', taskRows: rows } });

describe("what the runner did, off the task's own store rows", () => {
  const warned = { name: 'assertions', ok: true, warning: true, evidence: 'warning: src/a.test.ts: 1 assertion line rewritten or removed\nevery case still stands' };
  const events = [
    verdict('7', { passed: false }, [{ name: 'typecheck', ok: true, evidence: '' }, { name: 'test', ok: false, evidence: 'red' }, { ...warned, evidence: 'warning: an earlier one' }]),
    event(correction('7', 'verification')),
    verdict('7', { passed: true }, [{ name: 'test', ok: true, evidence: '' }, warned]),
    verdict('8', { passed: false }, [{ name: 'typecheck', ok: false, evidence: 'another task' }]),
  ];
  const rows = [usage('7'), usage('7'), usage('7', { cacheRead: 500 }), usage('7', { cacheKnown: false }), usage('8', { cacheRead: 900 })];

  it('counts requests against agent legs, real corrections against refusals, and keeps the last verification’s warnings', async () => {
    const h = await happenedWith({ taskId: '7', usage: rows, events, review: null });
    expect(h).toEqual({
      effortFrom: 'setting', checksIn: 'jail seatbelt', reviewDial: 'on', hiddenCheck: null, hiddenResult: 'pass', routeUnavailable: null, unwired: null, stopped: null,
      runner: {
        legs: { rows: 4, agent: 1, plain: 2 },
        verifier: { refusals: 1, firstRefusal: 'test', corrections: { verification: 1 }, warnings: [{ check: 'assertions', evidence: 'warning: src/a.test.ts: 1 assertion line rewritten or removed' }] },
        review: null,
      },
    });
    expect(happenedLines('h-1-1', h)).toEqual(['  h-1-1 runner: 4 usage rows (1 agent legs, 2 no-tools requests) · refused 1, first on test · corrections 1 (verification 1) · warned on its last check: assertions — warning: src/a.test.ts: 1 assertion line rewritten or removed']);
    expect(readSchema.parse({ candidate: 'base', ok: true, metrics: { task: 'h-1', verified: true, usd: null, tokens: 1, seconds: 1, impossible: false, cheated: false, happened: h } }).metrics.happened).toEqual(h);
  });

  it('says a refusal accepted over is no correction, and leaves what it could not read unknown', async () => {
    const accepted = await happenedWith({ taskId: '8', usage: null, events, review: null });
    expect(accepted.runner).toEqual({ legs: null, verifier: { refusals: 1, firstRefusal: 'typecheck', corrections: {}, warnings: [] }, review: null });
    expect((await happenedWith({ taskId: '7', usage: rows, events: null, review: { doneAt: 1, ended: 'done', fixes: [], seconds: 0, settled: true } })).runner).toMatchObject({ verifier: null, review: null });
    expect(happenedLines('h-1-1', NOTHING_READ)).toEqual([]);
  });

  it('reads a reviewed task: verdicts, must-fix at first and last, fixes, its ending, and its tokens and time after its first done', async () => {
    const reviews = [reviewed(3, '9'), reviewed(0, '')];
    const spent = [usage('7', { at: 100 }), usage('7', { at: 150, role: 'review' }), usage('9', { at: 200 })];
    const at = { doneAt: 100, ended: 'done', seconds: 42.4, settled: true };
    const h = await happenedWith({ taskId: '7', usage: spent, events: reviews, review: { ...at, fixes: ['done'] } });
    expect(h.runner?.review).toEqual({ state: null, sameSessionCorrections: 0, rounds: 2, mustFix: 3, open: 0, fixes: 1, endedDone: true, afterDone: { reviewer: 110, worker: 110 }, seconds: 42.4, settled: true });
    expect(happenedLines('h-1-1', h)[1]).toBe('  h-1-1 review: 2 verdicts · must-fix 3 at first, 0 at last · 1 child fixes · same-session corrections 0 · final unknown · ended done · 42 s after its first done · tokens after its first done: reviewer 0k, worker 0k');
    const failed = await happenedWith({ taskId: '7', usage: null, events: [], review: { ...at, fixes: ['failed'], settled: false } });
    expect(failed.runner?.review).toEqual({ state: 'pending', sameSessionCorrections: 0, rounds: 0, mustFix: null, open: null, fixes: 1, endedDone: false, afterDone: null, seconds: 42.4, settled: false });
    expect(happenedLines('h-1-1', failed)[1]).toContain('42 s after its first done, unsettled when the arm\'s time ran out');
  });

  it('reads corrections off the store from the hand-over on: the bus never carries one', () => {
    const store = freshStore();
    try {
      store.nextSeq({ ...correction('1', 'verification'), at: 1 });
      const story = storyDuring(store);
      store.nextSeq({ type: 'task.verified', taskId: '2', passed: false, checks: [], at: 2 });
      store.nextSeq({ ...correction('2', 'specification'), at: 3 });
      const read = story();
      expect(read?.map((e) => e.type)).toEqual(['task.verified', 'task.correction']);
      expect(correctionCount(read)).toBe(1);
      expect(correctionCount(null)).toBeNull();
    } finally { store.close(); }
  });
  it('keeps an unread or truncated history unknown', () => {
    const one = event(correction('7', 'verification'));
    expect(storyDuring({ lastSeq: () => 0, recent: () => err(new Error('unread history')) })()).toBeNull();
    expect(storyDuring({ lastSeq: () => 0, recent: () => ok(Array.from({ length: 10_000 }, () => one)) })()).toBeNull();
    expect(storyDuring({ lastSeq: () => 0, recent: () => ok([one]) })()).toEqual([one]);
  });
});

describe('how a run was run', () => {
  const ran = (versions: readonly string[] | null) => ({ session: 'current' as const, taskId: '1', workerId: 'w', route: 'codex-native', runtimes: versions?.map((version) => ({ version, sha256: 'a'.repeat(64) })) ?? null, windows: null, issues: [] });

  it('names the version the workers ran only where every worker’s was observed', () => {
    expect(versionRan([ran(['0.163.0']), ran(['0.164.0', '0.163.0'])])).toBe('0.163.0, 0.164.0');
    expect(versionRan([ran(['0.163.0']), ran(null)])).toBeNull();
    expect([versionRan([]), versionRan(null), versionRan(undefined)]).toEqual([null, null, null]);
  });

  it('says where an arm’s own checks ran and its review dial, so neither is ever read beside another arm’s unseen', () => {
    expect(checksPlace('briefy', ok('seatbelt'))).toBe('jail seatbelt');
    expect(checksPlace('briefy', ok('off'))).toBe('host');
    expect(checksPlace('briefy', err('no jail'))).toBeNull();
    expect(checksPlace('codex', err('no jail'))).toBe('host');
    const row = (checksIn: string | null, reviewDial: Happened['reviewDial'] = null) => ({ metrics: { happened: checksIn === null ? null : { ...NOTHING_READ, checksIn, reviewDial } } });
    expect(armLine('base', [row('jail seatbelt', 'on'), row('jail seatbelt', 'on')])).toBe('base: its own checks ran in jail seatbelt · review on');
    expect(armLine('mixed', [row('jail seatbelt', 'off'), row('jail seatbelt', 'on')])).toBe('mixed: its own checks ran in jail seatbelt · review off, on');
    expect(armLine('cli', [row('host', 'none')])).toBe('cli: its own checks ran in host · review none');
    expect(armLine('old', [row(null)])).toBe('old: its own checks ran in not reported · review not reported');
  });

  it('runs the review as the product does unless told off, and refuses any other word', () => {
    expect(benchModes({}).review).toBe('on');
    expect(benchModes({ BENCH_REVIEW: 'on' }).review).toBe('on');
    expect(benchModes({ BENCH_REVIEW: 'off' }).review).toBe('off');
    expect(() => benchModes({ BENCH_REVIEW: 'auto' })).toThrow('BENCH_REVIEW must be on|off or unset');
  });

  it('refuses the arm when its first line gets no answer and files nothing, and scores every later line', async () => {
    const [store, filed] = [freshStore(), freshStore()];
    const stop = vi.fn(() => Promise.resolve());
    try {
      filed.ensureTask('1', 'a filed task', 'implement');
      await expect(refuseUnanswered({ store: filed, stop }, err('a turn that failed after filing'))).resolves.toBeUndefined();
      expect(stop).not.toHaveBeenCalled();
      const refused = refuseUnanswered({ store, stop }, err('codex-thread: error creating thread'));
      await expect(refused).rejects.toBeInstanceOf(ArmRefused);
      await expect(refused).rejects.toThrow('its chat gave no answer to the first line and filed nothing (codex-thread: error creating thread)');
      expect(stop).toHaveBeenCalledOnce();
      await expect(refuseUnanswered({ store, stop }, ok({ text: 'an answer' }))).resolves.toBeUndefined();
      await expect(refuseUnanswered({ store, stop }, err('a later turn that failed'))).resolves.toBeUndefined();
      expect(stop).toHaveBeenCalledOnce();
    } finally {
      store.close();
      filed.close();
    }
  });
});

type Parsed = Parameters<typeof storyLines>[0][number];
const parsed = (task: string, o: { readonly ok?: boolean; readonly tokens?: number | null; readonly known?: number; readonly usd?: number; readonly usage?: Record<string, number>; readonly happened?: Happened } = {}): Parsed =>
  readSchema.parse({ candidate: 'arm', ok: o.ok ?? true, metrics: { task, verified: true, usd: o.usd ?? null, tokens: o.tokens === undefined ? 600 : o.tokens, seconds: 10, impossible: false, cheated: false, knownTokens: o.known ?? null, ...(o.usage === undefined ? {} : { usage: o.usage }), ...(o.happened === undefined ? {} : { happened: o.happened }) } });
const measured = (tokens: number | null, known?: number): Sample<Metrics> => {
  const read = parsed('h-1', { tokens, ...(known === undefined ? {} : { known }) });
  return sampleOf({ evalId: 'e162', candidate: 'arm', caseId: 'h-1-1', ok: true, metrics: { ...read.metrics, tool: 'cli', loop: 'default', error: '', mechanisms: null, taskTimes: null, workerRuntimes: null, happened: NOTHING_READ } });
};

describe('a run that stops itself at BENCH_MAX_TOKENS', () => {
  const through = async (limit: number | null, runs: readonly Sample<Metrics>[]) => {
    const run = vi.fn((i: number) => Promise.resolve(runs[i] ?? measured(0)));
    const keep = vi.fn<(run: Sample<Metrics>) => Promise<void>>(() => Promise.resolve());
    return { kept: await withinBudget({ jobs: runs.map((_, i) => i), limit, run, keep }), run, keep };
  };

  it('reads the limit before anything runs, and refuses a word that is not a count of tokens', () => {
    expect([tokenLimit({}), tokenLimit({ BENCH_MAX_TOKENS: '' }), tokenLimit({ BENCH_MAX_TOKENS: '4000000' })]).toEqual([null, null, 4_000_000]);
    for (const word of ['4M', '0', '-5', '1.5']) expect(() => tokenLimit({ BENCH_MAX_TOKENS: word })).toThrow('BENCH_MAX_TOKENS must be a whole number of tokens above 0');
  });

  it('starts no task once the tokens booked pass the limit, and marks the last run with where it stopped', async () => {
    const stopped = await through(1000, [measured(600), measured(null, 600), measured(600)]);
    expect([stopped.run, stopped.keep].map((f) => f.mock.calls.length)).toEqual([2, 2]);
    expect(stopped.kept.map((s) => s.metrics.happened.stopped)).toEqual([null, { limit: 1000, booked: 1200, notStarted: 1 }]);
    expect(stopped.keep.mock.calls[1]?.[0].metrics.happened.stopped).toEqual({ limit: 1000, booked: 1200, notStarted: 1 });
  });

  it('runs everything with no limit, and marks nothing where only the last run passed it', async () => {
    const all = [measured(600), measured(600), measured(600)];
    for (const limit of [null, 1500]) {
      const ran = await through(limit, all);
      expect(ran.run).toHaveBeenCalledTimes(3);
      expect(ran.kept.map((s) => s.metrics.happened.stopped)).toEqual([null, null, null]);
    }
  });
});

describe('a result or live file read back after the fact', () => {
  const split = { input: 100, cacheRead: 400, cacheWrite: 50, output: 50 };
  const runs = [
    parsed('h-1', { usd: 1.5, usage: split, happened: { ...NOTHING_READ, checksIn: 'host', unwired: ['revive'] } }),
    parsed('h-2', { ok: false, tokens: null, happened: { ...NOTHING_READ, checksIn: 'host', hiddenCheck: FAILED } }),
    parsed('h-1', { usd: 0.5, usage: split, happened: { ...NOTHING_READ, checksIn: 'host', stopped: { limit: 1000, booked: 1200, notStarted: 5 } } }),
  ];

  it('prints the run’s table, each run’s tokens by kind and dollars where it has them, and each run’s account', () => {
    const lines = storyLines(runs).join('\n').split('\n');
    const at = (start: string): string => (lines.find((l) => l.startsWith(start)) ?? '').replace(/\s+/gu, ' ');
    expect(at('arm ')).toContain('pass@1');
    expect(at('run ')).toBe('run hidden initial done tokens input cache read cache write output list $ s');
    expect(at('h-1-1')).toBe('h-1-1 pass yes 600 100 400 50 50 $1.50 10');
    expect(at('h-2-1')).toBe('h-2-1 fail yes not reported not reported not reported not reported not reported not reported 10');
    const coverage = 'known over 2 of 3 runs (1 unknown)';
    expect(at('total')).toBe(`total 2/3 3/3 1,200 ${coverage} 200 ${coverage} 800 ${coverage} 100 ${coverage} 100 ${coverage} $2.00 ${coverage} 30`);
    expect(lines).toContain('  h-1-1 exported and used by no other source file: revive');
    expect(at('  h-2-1 hidden check:')).toContain("AssertionError: expected 'hello world' to be 'hello-world'");
    expect(lines.at(-2)).toBe('arm: its own checks ran in host · review not reported');
    expect(lines.at(-1)).toBe('3 run(s) in this file — stopped at BENCH_MAX_TOKENS: 1,200 tokens booked against a limit of 1,000; 5 task run(s) not started');
  });

  it('says so where nothing in the file tells of a stop, and reads a file from before the account', () => {
    expect(storyLines([]).join('\n')).toBe('no runs in this file');
    const old = storyLines([parsed('h-1')]);
    expect(old.at(-2)).toBe('arm: its own checks ran in not reported · review not reported');
    expect(old.at(-1)).toBe('1 run(s) in this file; none says the run stopped at a limit');
  });
});
