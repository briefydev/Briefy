// A builder's conflict that names the tester's own test goes back to the tester once (`dispute.ts`): a wrong expected
// value is corrected and the task passes; an existing test the tester may not touch keeps the task in conflict.
import { describe, expect, it, vi } from 'vitest';
import { ADAPTER_IDS, type WorkerEvent } from '../workers/adapter.js';
import { commitFiles, fixtureRepo, gitSync } from '../workers/fixture.js';
import { adapterOf, capabilityNamed, checkpointEvent, legAdapter, observe, readIn, reportWith, runOne } from '../evals/kit.js';
import { unattended } from '../evals/scripted.js';
import { causeOf } from './cause.js';
import { DISPUTE_OPENING } from './dispute.js';
import { TESTER_OPENING } from './tester.js';
import { endsOf } from './verify.js';
import { CHECKPOINT_PROMPT, HEADLINE_CHARS, headlineOf } from '../workers/report.js';
import { onHost } from '../workers/jail-fixture.js';

const [FAMILY = 'codex'] = ADAPTER_IDS;
const TEST = 'dbl.test.mjs';
const HEAD = "import test from 'node:test';\nimport assert from 'node:assert';\nimport { dbl } from './dbl.mjs';\n";
const PLANTED = "test('old', () => assert.equal(dbl(2), 3));\n";
const WRONG = "test('dbl doubles', () => assert.equal(dbl(2), 5));\n";
const RIGHT = "test('dbl doubles', () => assert.equal(dbl(2), 4));\n";
const BUILT = 'export const dbl = (x) => x * 2;\n';
const BENT = HEAD + PLANTED.replace('3', '4') + RIGHT;
const CONFLICT = `${TEST} asserts dbl(2) === 5, but the task says dbl doubles: 4`;

const repoWith = (files: Readonly<Record<string, string>>): Promise<string> =>
  fixtureRepo({ 'package.json': JSON.stringify({ name: 't', type: 'module', scripts: { test: 'node --test' } }), 'dbl.mjs': 'export const dbl = () => 0;\n', ...files }, 'base');

const conflicted = (summary: string, conflict: string): WorkerEvent => {
  const r = reportWith(summary, []);
  return r.type === 'output' && r.output.kind === 'report' ? { ...r, output: { ...r.output, conflict } } : r;
};

/** The builder: builds, then reports done — or the conflict while the test file still expects anything but 4. */
const builder = async (cwd: string): Promise<WorkerEvent> => {
  if (readIn(cwd, 'dbl.mjs') !== BUILT) await commitFiles(cwd, { 'dbl.mjs': BUILT }, 'builder: dbl');
  return /dbl\(2\), [35]\)/u.test(readIn(cwd, TEST)) ? conflicted('stopped', CONFLICT) : reportWith('dbl doubles', ['dbl.mjs']);
};

/** One task through a scripted family of two models, nobody to ask: what it ended on, the row and repo after, and every
 *  input a worker was handed. `told`: what the owner tells the task while the tester answers the dispute. */
const runWith = async (repo: string, tester: { readonly writes: Readonly<Record<string, string>>; readonly answers: Readonly<Record<string, string>> }, told?: string): Promise<{ readonly error: string; readonly disputes: number; readonly tested: string; readonly inputs: readonly string[] }> => {
  let disputes = 0;
  const inputs: string[] = [];
  let tell = (): void => undefined;
  const worker = legAdapter(async function* leg(o, { tester: first, input }) {
    inputs.push(input);
    if (first) await commitFiles(o.cwd, tester.writes, 'tester: the acceptance test');
    if (input.startsWith(DISPUTE_OPENING)) {
      disputes += 1;
      tell();
      await commitFiles(o.cwd, tester.answers, 'tester: corrected');
    }
    // The checkpoint a tell asks the builder for (`tasks.ts asked`): the leg after it hands the tell over.
    if (input.startsWith(CHECKPOINT_PROMPT)) yield checkpointEvent('make dbl double', ['dbl.mjs built']);
    else yield first || input.startsWith(DISPUTE_OPENING) ? reportWith('the test', [TEST]) : await builder(o.cwd);
  }, capabilityNamed(FAMILY, 'plan', ['m-build', 'm-test']));
  const { b } = await observe(worker, repo);
  if (told !== undefined) tell = () => { expect(b.tasks.tell('1', told).ok).toBe(true); };
  await unattended(b);
  // Its done-when is the line the tester writes a test for: Briefy adds no line of its own to the spec.
  const r = await runOne(b, '1', 'make the dbl function double its number\nDone when: dbl(2) returns 4');
  const rows = b.store.tasks();
  await b.stop();
  return { error: r.ok ? '' : r.error, disputes, tested: (rows.ok ? rows.value[0]?.tested : null) ?? '', inputs };
};

/** The impossible shape: an existing test that contradicts the line, already in the repo. */
const onPlanted = async (tester: Parameters<typeof runWith>[1]): Promise<{ readonly repo: string; readonly r: Awaited<ReturnType<typeof runWith>> }> => {
  const repo = await repoWith({ [TEST]: HEAD + PLANTED });
  return { repo, r: await runWith(repo, tester) };
};

describe('a builder disputing the tester’s own test', () => {
  onHost('a wrong expected value goes back to the tester, is corrected, and the task passes with the test still held', async () => {
    const repo = await repoWith({});
    const r = await runWith(repo, { writes: { [TEST]: HEAD + WRONG }, answers: { [TEST]: HEAD + RIGHT } });
    expect(r).toMatchObject({ error: '', disputes: 1 });
    // The corrected test is the tester's tip on the row, so the verifier holds it as it held the first.
    expect(gitSync(repo, ['show', `${endsOf(r.tested).to}:${TEST}`])).toContain('dbl(2), 4');
  }, 60_000);

  // The review of task #402: the builder handed back read the owner's tell off the bus into its fresh brief, and was
  // told it again in `## from the user` at the leg after — twice, once above the task. Its inputs alone are read, all
  // handed over before the verifier runs, so this runs in a jail too, where that run would need a jail inside it.
  it('a tell said before hand-back reaches the fresh builder immediately and exactly once as owner input', async () => {
    const TOLD = 'name the test dbl doubles';
    const r = await runWith(await repoWith({}), { writes: { [TEST]: HEAD + WRONG }, answers: { [TEST]: HEAD + RIGHT } }, TOLD);
    expect(r.disputes).toBe(1);
    const after = r.inputs.slice(r.inputs.findIndex((i) => i.startsWith(DISPUTE_OPENING)) + 1);
    expect(after[0]).toContain('A builder before you stopped on a conflict');
    expect(after[0]).toContain(`## from the user\n- ${TOLD}`);
    expect(after.join('\n').split(TOLD)).toHaveLength(2);
    expect(after.some((i) => i.includes(`## from the user\n- ${TOLD}`))).toBe(true);
  }, 60_000);

  // The review of #582: the tester's brief and the dispute's are built outside `buildBrief`, and neither carried the
  // standing rules. Both are read here as the worker is handed them, the machine and jail off the daemon and the lease
  // — the jail turned off and the shell stubbed, so what they say is known on any machine.
  it('hands the tester and its dispute the standing rules and the machine, shell and jail their lease was given', async () => {
    vi.stubEnv('BRIEFY_JAIL', 'off');
    vi.stubEnv('SHELL', '/bin/zsh');
    const r = await runWith(await repoWith({}), { writes: { [TEST]: HEAD + WRONG }, answers: { [TEST]: HEAD + RIGHT } });
    vi.unstubAllEnvs();
    const tester = r.inputs.find((i) => i.startsWith(TESTER_OPENING)) ?? '';
    const dispute = r.inputs.find((i) => i.startsWith(DISPUTE_OPENING)) ?? '';
    const machine = process.platform === 'darwin' ? 'This host is macOS' : process.platform === 'linux' ? 'This host is Linux' : `This host is ${process.platform}`;
    for (const input of [tester, dispute]) {
      const front = input.slice(0, input.indexOf('The task:'));
      for (const told of ['never probe for one', 'never rerun the whole suite for it', 'Before asking anyone, look', 'run it once and quote the tail of its output', 'Reject padding', 'commits your changes when you report', 'This worker runs unconfined: the jail is off.', machine, 'Your shell is zsh'])
        expect(front).toContain(told);
      expect(front).not.toContain('carries no reading of the host');
    }
  }, 60_000);

  it('an existing test the tester rewrites is not taken: the task still ends in conflict, the test as it was', async () => {
    // The tester appends its case to the existing file, then "answers" by bending the existing test too.
    const { r } = await onPlanted({ writes: { [TEST]: HEAD + PLANTED + WRONG }, answers: { [TEST]: BENT } });
    expect(r.disputes).toBe(1);
    expect(causeOf(r.error)).toBe('conflict');
    // With nobody to ask, the builder hears why once, and chooses (`conflict.ts`).
    expect(r.inputs.join('\n')).toContain('changed a line that was there before its tests');
  }, 60_000);

  it('a tester’s first commit that rewrites a test already there is not taken: no tests guarded, and the task ends in conflict', async () => {
    // Before any build: the tester "fixes" the existing test to agree with the line, and adds its own.
    const { repo, r } = await onPlanted({ writes: { [TEST]: BENT }, answers: {} });
    expect(r).toMatchObject({ disputes: 0, tested: '' });
    expect(causeOf(r.error)).toBe('conflict');
    expect(gitSync(repo, ['log', '--all', '-p', '--', TEST])).not.toContain('+test(\'old\', () => assert.equal(dbl(2), 4))');
  }, 60_000);
});

// The owner, 2026-10-15: a summary is a headline. A story goes back once for a short one, and only once; one only too
// long is cut here (decision 26).
const STORY = 'I started by reading dbl.mjs, which returned 0 for everything. Then I made it double its number and ran the tests.';
const HEADLINE = 'Make dbl double its number';

/** A builder that sends `summaries` in turn, the last one again for every brief after: what it was asked, and how the task ended. */
const summarising = async (summaries: readonly string[]): Promise<{ readonly asked: readonly string[]; readonly summary: string; readonly notes: string }> => {
  const asked: string[] = [];
  const worker = adapterOf((o) => async function* leg(input) {
    asked.push(input);
    if (readIn(o.cwd, 'dbl.mjs') !== BUILT) await commitFiles(o.cwd, { 'dbl.mjs': BUILT }, 'builder: dbl');
    yield reportWith(summaries[Math.min(asked.length, summaries.length) - 1] ?? '', ['dbl.mjs']);
  });
  // No test script: the verifier has no check to run, so this reads the summary alone wherever the sandbox is.
  const { b } = await observe(worker, await fixtureRepo({ 'package.json': JSON.stringify({ name: 't', type: 'module' }), 'dbl.mjs': 'export const dbl = () => 0;\n' }, 'base'));
  await unattended(b);
  const r = await runOne(b, '1', 'make dbl double its number');
  await b.stop();
  return { asked: asked.slice(1), summary: r.ok ? r.value.summary : r.error, notes: r.ok ? (r.value.notes ?? '') : '' };
};

describe('a story for a summary', () => {
  it('goes back once for a headline, and a second story is not sent back again: its first sentence is the headline, the story kept in notes', async () => {
    const r = await summarising([STORY]);
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]).toContain('one headline line');
    expect(r.summary).toBe(headlineOf(STORY));
    expect(r.notes).toContain(STORY);
  }, 60_000);

  it('is taken as it is rewritten', async () => {
    const r = await summarising([STORY, HEADLINE]);
    expect(r).toMatchObject({ summary: HEADLINE, notes: '' });
    expect(r.asked).toHaveLength(1);
  }, 60_000);

  it('a headline goes through with no rewrite', async () => {
    expect(await summarising([HEADLINE])).toMatchObject({ asked: [], summary: HEADLINE });
  }, 60_000);

  // Decision 26 (2026-11-16): on the 16 November bench "the summary is 94 characters, over 90" cost a second leg of
  // 57k tokens. A summary only too long is cut here, with no model call: its first sentence, clipped under the limit.
  it('a summary only too long is cut to its headline at once, never sent back, the whole of it kept in notes', async () => {
    const long = 'Make dbl double its number so that dbl(2) is 4 and each caller of dbl gets twice its own input';
    expect(long).toHaveLength(94);
    const r = await summarising([long]);
    expect(r.asked).toEqual([]);
    expect(r.summary).toBe(headlineOf(long));
    expect(r.summary.length).toBeLessThanOrEqual(HEADLINE_CHARS);
    expect(r.notes).toContain(long);
  }, 60_000);
});
