// A goal writes its docs once (task row 37): one docs task, over the goal's own work that landed.
import { describe, expect, it } from 'vitest';
import { DOCS_MARKER, fileDocs, isDocsTask, isProductPath } from './goal-docs.js';
import { FIX_MARKER } from './integrate.js';

const BASE = '0123456789abcdef0123456789abcdef01234567';
const TIP = '89abcdef0123456789abcdef0123456789abcdef';

const task = (id: string, brief = `build page ${id}`, more: { readonly reviewOf?: string; readonly mode?: string } = {}): { readonly id: string; readonly brief: string; readonly reviewOf: string | null; readonly mode: string } => ({ id, brief, reviewOf: more.reviewOf ?? null, mode: more.mode ?? 'implement' });

const filed = (rows: Parameters<typeof fileDocs>[0], landed: readonly string[], changed: readonly string[] = ['src/harness/tasks.ts']): { readonly brief: string; readonly after: readonly string[] } | null => {
  const got: { readonly brief: string; readonly after: readonly string[] }[] = [];
  const did = fileDocs(rows, new Set(landed), { base: BASE, tip: TIP, changed }, (brief, after) => got.push({ brief, after }) > 0);
  expect(did).toBe(got.length === 1);
  return got[0] ?? null;
};

describe('the docs a goal writes once', () => {
  it('pins one docs task to the goal’s own landed range and reports, excluding other branches and merged main work', () => {
    const rows = [task('1'), task('2'), task('3'), task('4', `${FIX_MARKER}: git merge feat/x`), task('5', 'review it', { reviewOf: '1', mode: 'review' }), task('6', 'fix what the review found', { reviewOf: '1' })];
    const docs = filed(rows, ['1', '2', '4', '5', '6']);
    const brief = docs?.brief;
    expect(docs?.after).toEqual(['1', '2']);
    expect(docs !== null && isDocsTask(docs.brief)).toBe(true);
    expect(brief).toContain('README.md');
    expect(brief).toMatch(/change nothing and say so/u);
    expect(brief).toContain(`Goal base: ${BASE}\nFiling-time tip: ${TIP}\nGoal range: ${BASE}..${TIP}`);
    expect(brief).toContain('Describe only this goal’s work in that range and in the reports listed below.');
    expect(brief).toContain('Every other branch in this repo is other work not merged yet: never read or describe it.');
    expect(brief).toContain('Anything seen only outside that range is out of scope.');
    expect(brief).toContain('Commits brought in by merging main are not this goal’s work; do not describe them.');
    expect(brief).toContain('README.md is for people using Briefy: what it does, how to run it, and what each part is for.');
    expect(brief).toContain('Test, fixture and check internals belong nowhere in the docs; only update AGENTS.md if a rule there changed.');
    expect(brief).toContain('A task’s evidence stays in its report, never in docs/.');
  });

  it('is filed once, and not at all while nothing of the goal’s own work has landed', () => {
    expect(filed([task('1'), task('9', `${DOCS_MARKER}, in one pass`)], ['1'])).toBeNull();
    expect(filed([task('1'), task('2')], [])).toBeNull();
  });

  it('says it filed nothing where the store refused the task', () => {
    expect(fileDocs([task('1')], new Set(['1']), { base: BASE, tip: TIP, changed: ['src/a.ts'] }, () => false)).toBe(false);
  });

  it('files no docs task when the goal’s landed work changed no product file — an investigate-only goal, or one with no commit', () => {
    expect(filed([task('1', 'find why the cache misses', { mode: 'investigate' }), task('2', 'report the numbers', { mode: 'investigate' })], ['1', '2'], [])).toBeNull();
    expect(filed([task('1')], ['1'], ['README.md'])).toBeNull();
  });

  it('files no docs task for tests, fixtures, evals or checks alone, but does when a product file also changed', () => {
    const internal = [
      'src/harness/goal-docs.test.ts', 'extension/panel.test.tsx', 'src/core/cache.spec.ts',
      'fixtures/input.json', 'src/workers/__fixtures__/reply.json', 'src/harness/speed-fixture.ts',
      'src/evals/e171/measure.ts', 'src/evals/sets/memory.ts', 'eval-sets/memory.json',
      'scripts/evals.sh', 'scripts/evals/memory.ts', 'scripts/check-commits.sh',
      'scripts/gate.sh', 'scripts/gate-verdict.mts', 'scripts/pack-check.sh', 'scripts/tsc.sh',
    ];
    for (const path of internal) expect(filed([task('1')], ['1'], [path]), path).toBeNull();
    expect(filed([task('1')], ['1'], internal)).toBeNull();
    expect(filed([task('1')], ['1'], [...internal, 'src/harness/tasks.ts'])?.after).toEqual(['1']);
    expect(filed([task('1')], ['1'], ['scripts/install.sh'])?.after).toEqual(['1']);
    // Review of #1314: the product file spec.ts (and test.ts) is not a *.spec.ts / *.test.ts file.
    expect(filed([task('1')], ['1'], ['src/harness/spec.ts'])?.after).toEqual(['1']);
    expect(filed([task('1')], ['1'], ['src/harness/test.ts'])?.after).toEqual(['1']);
  });

  it('counts only the paths that are product: the shared docs are not', () => {
    expect(isProductPath('README.md')).toBe(false);
    expect(isProductPath('docs/guide.mdx')).toBe(false);
    expect(isProductPath('src/harness/tasks.ts')).toBe(true);
    expect(isProductPath('package.json')).toBe(true);
  });
});
