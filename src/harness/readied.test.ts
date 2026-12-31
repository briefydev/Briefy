// A summary is a headline (`readied.ts`): a story, or one too long, is cut here and never sent back.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { commitFiles, fixtureRepo, gitIn } from '../workers/fixture.js';
import { adapterOf, observe, readIn, reportWith, runOne } from '../evals/kit.js';
import { unattended } from '../evals/scripted.js';
import type { WorkerEvent } from '../workers/adapter.js';
import { emptyReport, HEADLINE_CHARS, headlineOf, NO_REPORT_ERROR, parseWorkerOutput, type Report } from '../workers/report.js';
import { DECLARATION, declarationText } from './checks.js';

const BUILT = 'export const dbl = (x) => x * 2;\n';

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
  // A check that passes in any sandbox: the summary is what this reads.
  const { b } = await observe(worker, await fixtureRepo({ 'package.json': JSON.stringify({ name: 't', type: 'module' }), 'dbl.mjs': 'export const dbl = () => 0;\n', [DECLARATION]: declarationText([{ name: 'ran', run: 'true' }]) }, 'base'));
  await unattended(b);
  const r = await runOne(b, '1', 'make dbl double its number');
  await b.stop();
  return { asked: asked.slice(1), summary: r.ok ? r.value.summary : r.error, notes: r.ok ? (r.value.notes ?? '') : '' };
};

describe('a story for a summary', () => {
  it('is cut to its first sentence at once, never sent back, the story kept in notes', async () => {
    const r = await summarising([STORY]);
    expect(r.asked).toEqual([]);
    expect(r.summary).toBe(headlineOf(STORY));
    expect(r.notes).toContain(STORY);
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

/** What each leg of a worker answers in turn, the last one again for every leg after: the raw report as its reader takes
 *  it, or null where the leg ends with none. What it was sent past its brief, and how the task ended. */
const answering = async (legs: readonly (Readonly<Record<string, unknown>> | null)[], mode: 'implement' | 'review' = 'implement'): Promise<{ readonly asked: readonly string[]; readonly report: Report | string }> => {
  const sent: string[] = [];
  const worker = adapterOf((o) => async function* leg(input): AsyncGenerator<WorkerEvent> {
    sent.push(input);
    if (mode === 'implement' && readIn(o.cwd, 'dbl.mjs') !== BUILT) await commitFiles(o.cwd, { 'dbl.mjs': BUILT }, 'builder: dbl');
    const raw = legs[Math.min(sent.length, legs.length) - 1] ?? null, output = raw === null ? null : parseWorkerOutput({ kind: 'report', ...raw });
    yield output === null ? NO_REPORT_ERROR : { type: 'output', output };
  });
  const { b } = await observe(worker, await fixtureRepo({ 'dbl.mjs': 'export const dbl = () => 0;\n', [DECLARATION]: declarationText([{ name: 'ran', run: 'true' }]) }, 'base'));
  await unattended(b);
  const r = await b.runner?.run('1', 'make dbl double its number', mode);
  await b.stop();
  if (r === undefined) throw new Error('this boot has no runner');
  return { asked: sent.slice(1), report: r.ok ? r.value : r.error };
};

describe('a task sent back', () => {
  // The repo declares no check, and the first round brings a red check of its own: it goes back once, and the round that
  // answers it only mends that check.
  it('says what every round did, the work first, on its row, its report and its done line, and still after it is resumed', async () => {
    const said = [HEADLINE, 'Make the dbl check pass', 'Say in the readme what dbl does'];
    const files = [{ 'dbl.mjs': BUILT, [DECLARATION]: declarationText([{ name: 'dbl', run: 'false' }]) }, { [DECLARATION]: declarationText([{ name: 'dbl', run: 'true' }]) }, { 'readme.md': 'dbl doubles\n' }];
    let legs = 0;
    const worker = adapterOf((o) => async function* leg() {
      const at = legs;
      legs += 1;
      await commitFiles(o.cwd, files[at] ?? {}, `builder: ${String(at)}`);
      yield reportWith(said[at] ?? '', [...new Set(files.slice(0, at + 1).flatMap((f) => Object.keys(f)))]);
    });
    const { b, seen } = await observe(worker, await fixtureRepo({ 'dbl.mjs': 'export const dbl = () => 0;\n' }, 'base'));
    await unattended(b);
    const summaryOf = (): string | undefined => { const row = b.store.task('1'); return row.ok ? row.value?.summary : row.error.message; };
    const first = await runOne(b, '1', 'make dbl double its number');
    const whole = said.slice(0, 2).join('\n');
    expect([first.ok ? first.value.summary : first.error, summaryOf()]).toEqual([whole, whole]);
    const again = await b.runner?.resume('1');
    await b.stop();
    expect(again?.ok === true ? again.value.summary : again?.error).toBe(said.join('\n'));
    expect(seen.flatMap((e) => (e.type === 'task.done' ? [e.summary] : []))).toEqual([whole, said.join('\n')]);
  }, 60_000);
});

describe('a report with a field missing or wrong', () => {
  const FIRST = { confidence: 85, changes: [{ path: 'dbl.mjs', kind: 'modified', note: 'doubles' }], decisions: ['kept the export'], notes: 'read it first' };

  it('is asked for once more, each field named, and what the second leaves out is kept from the first', async () => {
    const r = await answering([FIRST, { summary: HEADLINE, confidence: 0.85 }]);
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]).toContain('summary: left out');
    expect(r.asked[0]).toContain('confidence: ');
    expect(r.report).toMatchObject({ summary: HEADLINE, confidence: 0.85, decisions: ['kept the export'], notes: 'read it first', changes: [{ path: 'dbl.mjs', note: 'doubles' }] });
  }, 60_000);

  it.each([
    ['the same again', FIRST],
    ['no report', null],
  ] as const)('is taken as it was, what was dropped still said, where the second leg gives %s', async (_what, second) => {
    const r = await answering([FIRST, second]);
    expect(r.asked).toHaveLength(1);
    expect(r.report).toMatchObject({ decisions: ['kept the export'], changes: [{ path: 'dbl.mjs', note: 'doubles' }] });
    expect(typeof r.report === 'string' ? '' : r.report.notes).toContain('summary: left out');
  }, 60_000);

  it('that lost a review finding is asked for its list again', async () => {
    const placed = { path: 'dbl.mjs', line: 1, severity: 'nit', claim: 'returns 0' }, lost = { claim: 'no place' };
    const r = await answering([{ summary: 'one', confidence: 0.9, findings: [placed, lost] }, { summary: 'two', findings: [placed, { ...lost, path: 'dbl.mjs', line: 1, severity: 'nit' }] }], 'review');
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]).toContain('findings: ');
    expect(r.report).toMatchObject({ confidence: 0.9, findings: [placed, { claim: 'no place' }] });
    expect(r.report).not.toHaveProperty('findingsSourceValid');
  }, 60_000);
});

describe('work Briefy commits in a repo that types its subjects', () => {
  /** A worker that leaves its work uncommitted and sends `commits` in turn: what it was asked past its brief, and the subjects on its branch. */
  const committing = async (commits: readonly string[]): Promise<{ readonly asked: readonly string[]; readonly subjects: readonly string[] }> => {
    const inputs: string[] = [];
    const worker = adapterOf((o) => async function* builder(input) {
      const commit = commits[inputs.push(input) - 1] ?? '';
      await writeFile(join(o.cwd, 'dbl.mjs'), BUILT);
      yield { type: 'output', output: emptyReport({ summary: HEADLINE, changes: [{ path: 'dbl.mjs', kind: 'modified', note: 'doubles' }], commit }) };
    });
    const repo = await fixtureRepo({ 'dbl.mjs': 'export const dbl = () => 0;\n', [DECLARATION]: declarationText([{ name: 'ran', run: 'true' }]) }, 'chore: base');
    const { b } = await observe(worker, repo);
    await unattended(b);
    await runOne(b, '1', 'make dbl double its number');
    const row = b.store.task('1');
    await b.stop();
    const branch = row.ok ? row.value?.branch ?? '' : '';
    if (branch === '') throw new Error('the task has no branch');
    return { asked: inputs.slice(1), subjects: gitIn(repo, ['log', '--format=%s', `HEAD..${branch}`]).split('\n') };
  };

  it('is asked once which kind of change it is, and its commit takes the worker’s words', async () => {
    const r = await committing(['', 'fix: double the number']);
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]).toContain('commit: this repo types its commit subjects');
    expect(r.subjects).toEqual(['fix: double the number']);
  }, 60_000);

  it('keeps the headline, with no type, where the worker still names none', async () => {
    const r = await committing(['', '']);
    expect(r).toMatchObject({ asked: { length: 1 }, subjects: [HEADLINE] });
  }, 60_000);

  it('is asked nothing where the worker’s commit message has a type', async () => {
    expect(await committing(['fix: double the number'])).toEqual({ asked: [], subjects: ['fix: double the number'] });
  }, 60_000);
});
