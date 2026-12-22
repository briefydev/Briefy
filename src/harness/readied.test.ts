// A summary is a headline (`readied.ts`): a story, or one too long, is cut here and never sent back.
import { describe, expect, it } from 'vitest';
import { commitFiles, fixtureRepo } from '../workers/fixture.js';
import { adapterOf, observe, readIn, reportWith, runOne } from '../evals/kit.js';
import { unattended } from '../evals/scripted.js';
import { HEADLINE_CHARS, headlineOf } from '../workers/report.js';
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
