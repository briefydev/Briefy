// T68 row 1: a worker's notes about its own task are not project memory. The developer drive (2026-09-21) kept
// three lines from #1's builder (seq 281–283) and every later brief in the repo carried them as `Note:` lines.
import { describe, expect, it } from 'vitest';
import { bootHarness } from '../harness/fixture.js';
import { emptyReport } from '../workers/report.js';
import { measured, taskLocal } from './kinds.js';
import { listMemories } from './view.js';

/** #1's three lines, as its report gave them. */
const DRIVE = {
  lessons: [
    'Did not edit, rename, or delete test/slug.test.js (the pre-committed acceptance test file) — per instruction, added my own coverage in a new file, test/slugify.test.js',
    'Did not change the package.json test script (still `node --test`, unmodified)',
  ],
  decisions: [
    "Assumed: the task's 'Out of scope: slugify implementation changes' line refers to not changing slugify's transliteration/collapsing behavior for valid string inputs — not to the type-validation requirement, because the acceptance tests pin a TypeError on non-string input",
  ],
};

/** A fact about the repo, in the one shape a lesson is kept in (row 52, `lesson.ts`). */
const NODE_24 = 'when: the tests run; cause: the runner needs node 24; fix: put node 24 on PATH; check: node --version prints v24';

describe("a worker's notes on its own task", () => {
  it('keeps none of the drive’s three lines as memory', () => {
    const h = bootHarness();
    const kept = h.curator.ingest('1', emptyReport({ ...DRIVE, confidence: 0.9 }));
    expect(kept).toEqual({ facts: 0, decisions: 0 });
    expect(listMemories(h.store, {})).toEqual([]);
  });

  it('still keeps a fact about the repo, and a decision whose because has numbers', () => {
    const h = bootHarness();
    const kept = h.curator.ingest('1', emptyReport({
      lessons: [...DRIVE.lessons, NODE_24],
      decisions: [...DRIVE.decisions, 'node:test over vitest because it starts in 40 ms against 900 ms, 5 runs'],
      confidence: 0.9,
    }));
    expect(kept).toEqual({ facts: 1, decisions: 1 });
    expect(listMemories(h.store, { kind: 'project' }).map((m) => m.text)).toEqual([NODE_24]);
    expect(listMemories(h.store, { kind: 'decision' }).map((m) => m.text)).toEqual(['node:test over vitest']);
  });

  it('reads a report line by what it says, not by where it sits', () => {
    expect(taskLocal('Did not touch the lockfile')).toBe(true);
    expect(taskLocal("didn't rename the export")).toBe(true);
    expect(taskLocal('Kept the old API, as instructed')).toBe(true);
    expect(taskLocal('Per the brief, only src/a.ts changed')).toBe(true);
    expect(taskLocal('the router did not exist before v2')).toBe(false);
    expect(taskLocal('builds need node 24')).toBe(false);
    // A guess, and what one checkout lacked, are this task's (play-test, 2026-09-30).
    expect(taskLocal('Assumed (no coupons.json format exists in the repo): codes parse by pattern')).toBe(true);
    expect(taskLocal('src/cli.js does not exist yet, so the README says so')).toBe(true);
    expect(taskLocal('Neither the CLI nor coupons.json exists in src')).toBe(true);
    expect(taskLocal('money is integer cents because 0.1 + 0.2 drifts in 3 of 5 totals')).toBe(false);
    expect(measured('it is simpler')).toBe(false);
    expect(measured('40 ms against 900 ms, 5 runs')).toBe(true);
  });
});
