import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sizeAgreement } from '../../scripts/size-agreement.mjs';
import { KILL } from '../core/budgets.js';
import { parsed } from '../core/json.js';
import { ok } from '../core/result.js';
import { estimateLine, estimatePlan, fitMark, outcomeFor, repoFilesIn, sizeFor, sizeOf, sizeReasonOf, taskSize } from './estimate.js';
import type { TaskRow } from '../memory/store.js';
import { tempDir } from '../workers/fixture.js';

const MINUTE = 60_000;
const row = (over: Partial<TaskRow>): TaskRow => ({
  id: '1',
  at: 0,
  updatedAt: MINUTE,
  brief: 'b',
  name: '',
  landsOn: null,
  landed: null,
  gated: null,
  reviewFindings: null,
  mode: 'implement',
  state: 'done',
  taskHash: '',
  tested: null,
  workerId: null,
  adapter: 'raw-openai',
  model: null,
  contextTokens: 1000,
  costUsd: 0,
  lastAction: '', checks: '',
  checkpoint: null,
  rulesHash: '',
  cardHash: '',
  summary: '',
  worktree: null,
  branch: null,
  report: null,
  goalId: null,
  dependsOn: null,
  base: null,
  reviewOf: null,
  dismissedAt: 0,
  room: '',
  repo: null,
  ...over,
});

const history: readonly TaskRow[] = [
  row({ id: '1', at: 0, updatedAt: 2 * MINUTE, costUsd: 0.2 }),
  row({ id: '2', at: 0, updatedAt: 4 * MINUTE, costUsd: 0.4 }),
  row({ id: '3', at: 0, updatedAt: 6 * MINUTE, costUsd: 0.6 }),
  row({ id: '4', at: 0, updatedAt: 10 * MINUTE, mode: 'review', costUsd: 1 }),
  row({ id: '5', at: 0, updatedAt: MINUTE, state: 'running' }),
];

describe('the estimate', () => {
  it('is the median of what this repo has actually finished, not a guess', () => {
    // Three implement tasks of 2, 4 and 6 minutes: the median is four, and the one still running is ignored.
    expect(outcomeFor(history, { mode: 'implement', adapter: null }).ms).toBe(4 * MINUTE);
    // One review is not enough of its own kind, so the repo's overall median stands in.
    expect(outcomeFor(history, { mode: 'review', adapter: null }).ms).toBe(5 * MINUTE);
  });

  it('measures the longest chain, because tasks that wait on nothing run together', () => {
    const parallel = { tasks: [{ line: 'a', mode: 'implement' as const, depends_on: [] }, { line: 'b', mode: 'implement' as const, depends_on: [] }] };
    const chained = { tasks: [{ line: 'a', mode: 'implement' as const, depends_on: [] }, { line: 'b', mode: 'implement' as const, depends_on: [0] }] };
    expect(estimatePlan(parallel, history).ms).toBe(4 * MINUTE);
    expect(estimatePlan(chained, history).ms).toBe(8 * MINUTE);
    // Parallelism buys time, never money: both cost the same.
    expect(estimatePlan(parallel, history).costUsd).toBeCloseTo(estimatePlan(chained, history).costUsd);
  });

  it('says what it is worth: dollars where this repo was charged, window share where it was not, and admits a guess', () => {
    const priced = estimatePlan({ tasks: [{ line: 'a', mode: 'implement', depends_on: [] }] }, history);
    expect(estimateLine(priced, 200_000)).toContain('~$0.40');
    expect(estimateLine(priced, 200_000)).toContain('from 4 finished tasks in this repo');
    const blind = estimatePlan({ tasks: [{ line: 'a', mode: 'implement', depends_on: [] }] }, []);
    expect(estimateLine(blind, 200_000)).toContain('no finished tasks here yet, so this is a guess');
    expect(estimateLine(blind, 200_000)).toContain('% of your window');
  });
});

// The owner, 2026-10-15: #250 put three changes in one brief, and it, #316 and #321 each ran 13 legs against the 12-leg
// cap and waited on a person. A brief is sized against the cap before it starts.
describe('a brief sized to the leg cap', () => {
  const THREE = [
    'Size the ceiling alert in src/harness/ceiling.ts and src/harness/ceiling-line.ts',
    'Add a fourth pane to src/ui/panes.ts, src/ui/layout.ts and src/ui/dock.ts',
    'Move the goal card into src/harness/goals.ts, src/harness/plan-card.ts and src/harness/goal-pane.ts',
  ].join('\n');
  const ONE = 'fix the typo in src/a.ts';

  it('marks two thirds of whatever cap it runs under, never a number of its own', () => {
    expect(fitMark(KILL.maxLegs)).toBe(8);
    expect(fitMark(6)).toBe(4);
  });

  it('keeps a one-file, one-change brief as one task, and says so with what it read and that the rate is assumed', () => {
    const s = sizeOf(ONE, { cap: KILL.maxLegs, rows: [] });
    expect(s.over).toBe(false);
    expect(s.line).toContain('one task fits');
    expect(s.line).toContain('1 change, 1 file (src/a.ts)');
    expect(s.line).toContain('assumed');
    // A call site it names is read as one, on the file it is in.
    expect(sizeOf('fix the off-by-one at src/a.ts:12', { cap: KILL.maxLegs, rows: [] }).line).toContain('1 file (src/a.ts), 1 call site;');
  });

  it('puts three separate changes over many files past the mark', () => {
    const s = sizeOf(THREE, { cap: KILL.maxLegs, rows: [] });
    expect(s.over).toBe(true);
    expect(s.line).toContain('3 changes, 8 files');
    expect(s.line).not.toContain('one task fits');
  });

  it('reads the mark off the cap: the same brief fits under a larger one', () => {
    expect(sizeOf(THREE, { cap: KILL.maxLegs, rows: [] }).over).toBe(true);
    expect(sizeOf(THREE, { cap: 18, rows: [] }).over).toBe(false);
    expect(sizeOf('fix src/a.ts and src/b.ts', { cap: 3, rows: [] }).over).toBe(true);
  });

  it('waives tests only for the existing text ceiling, and keeps ordinary one-change code small', () => {
    for (const [text, expected] of [['add an MIT LICENSE', 'trivial'], ['add a test file in test/a.test.ts', 'small'], [ONE, 'small']] as const) {
      expect(taskSize(text, 'implement')).toBe(expected);
    }
  });

  it('sizes other code by the brief it was given: 350 words or more is large, and the leg history sizes nothing', () => {
    const long = `Rework the board's rows. ${'Keep each existing reader of the row as it reads today. '.repeat(35)}`;
    expect(taskSize(long, 'implement')).toBe('large');
    expect(taskSize(THREE, 'implement')).toBe('small');
    // A one-file brief the cap once stopped on is still sized by its own words; whether to split it is sizeOf's.
    expect(taskSize('tidy the rows in src/ui/panes.ts', 'implement')).toBe('small');
  });

  it('measures from a task here the cap stopped on a file the brief names, and names it', () => {
    const stopped = row({ id: '250', repo: '/r', brief: 'Rework src/ui/panes.ts', summary: `13 legs: over the ${String(KILL.maxLegs)}-leg cap`, state: 'stopped' });
    const s = sizeOf('tidy the rows in src/ui/panes.ts and src/ui/dock.ts', { cap: KILL.maxLegs, rows: [stopped] });
    expect(s.over).toBe(true);
    expect(s.line).toContain('#250');
    expect(s.line).toContain('measured');
    // A stop on a file it does not name is not its evidence.
    expect(sizeOf(ONE, { cap: KILL.maxLegs, rows: [stopped] }).line).toContain('assumed');
  });

  // The review of #348: one past stop on its file sent a one-file, one-change brief to the planner, with nothing
  // smaller to split it into.
  it('keeps one change in one file as one task even past the mark, and says why with the stop it measured', () => {
    const stopped = row({ id: '316', repo: '/r', brief: 'Rework src/ui/panes.ts', summary: `13 legs: over the ${String(KILL.maxLegs)}-leg cap`, state: 'stopped' });
    const s = sizeOf('tidy the rows in src/ui/panes.ts', { cap: KILL.maxLegs, rows: [stopped] });
    expect(s.over).toBe(false);
    expect(s.line).toContain('past the 8-leg two-thirds mark, but one change in one file is the smallest task there is, so one task fits');
    expect(s.line).toContain('#316');
    expect(sizeOf(ONE, { cap: 3, rows: [] }).over).toBe(false);
  });

  // The store, 2026-11-01..03: #3162, #3204, #3294 and #3387 were killed at the 3M
  // weighted-token budget at 8 to 12 legs, under the leg cap, so the sizer read none of them as a stop and a brief the
  // size of #3387 started as "~4 of 12 legs, inside": it ran 11 legs and 3,195,047 weighted tokens.
  it('measures from a task here the token budget stopped on a file the brief names: flags one change, splits two', () => {
    const killed = row({ id: '3387', repo: '/r', brief: 'Add selectable role defaults in src/ui/screens/picker-rows.ts', summary: 'killed: 3195047 weighted tokens spent: over the task budget — cache reads at 5%', state: 'failed', legs: 11 });
    const one = sizeOf('Add the Default row to src/ui/screens/picker-rows.ts', { cap: KILL.maxLegs, rows: [killed] });
    expect([one.legs, one.over]).toEqual([11, false]);
    expect(one.line).toContain('past the 8-leg two-thirds mark, but one change in one file is the smallest task there is');
    expect(one.line).toContain('#3387 stopped at its cap on a file it names — at least 11 legs a change measured');
    const two = sizeOf('Add the Default row to src/ui/screens/picker-rows.ts\nAdd the effort line to src/ui/screens/picker-rows.ts', { cap: KILL.maxLegs, rows: [killed] });
    expect([two.legs, two.over]).toEqual([22, true]);
  });

  // The same store: finished tasks spent 210,735 weighted tokens a leg at the 90th percentile, so 3M affords 14 legs and
  // the 12-leg cap binds; the four killed spent 250,369 to 386,386 a leg, where the budget ends a task first.
  it('sizes against the legs the token budget affords at the 90th-percentile spend a leg of the tasks finished here', () => {
    const heavy = ['a', 'b', 'c'].map((id) => row({ id, repo: '/r', state: 'done', legs: 4, tokensSpent: 1_600_000 }));
    const TWO = 'Add the Default row to src/ui/screens/picker-rows.ts\nAdd the effort line to src/ui/screens/picker-rows.ts';
    const s = sizeOf(TWO, { cap: KILL.maxLegs, rows: heavy });
    expect([s.cap, s.mark, s.over]).toEqual([7, 4, true]);
    expect(s.line).toContain('the 3000000-token task budget affords 7 legs at 400000 weighted tokens a leg, the 90th percentile of 3 finished tasks here');
    const light = heavy.map((r) => ({ ...r, tokensSpent: 800_000 }));
    expect(sizeOf(TWO, { cap: KILL.maxLegs, rows: light })).toMatchObject({ cap: KILL.maxLegs, mark: 8, over: false });
  });

  // The review of #348: a review citing nine files was charged a leg a file it only reads, and diverted to the planner.
  it('charges files only to a brief whose mode edits them, and splits no brief that edits nothing', () => {
    const NINE = `Review ${Array.from({ length: 9 }, (_, i) => `src/harness/f${String(i)}.ts`).join(', ')}`;
    expect(sizeOf(NINE, { cap: KILL.maxLegs, rows: [] }).over).toBe(true);
    const read = sizeOf(NINE, { cap: KILL.maxLegs, rows: [], mode: 'review' });
    expect(read.over).toBe(false);
    expect(taskSize(NINE, 'review')).toBe('large');
    expect(read.line).toContain('inside the 8-leg two-thirds mark, so one task fits');
    const many = sizeOf(THREE, { cap: KILL.maxLegs, rows: [], mode: 'investigate' });
    expect(many.over).toBe(false);
    expect(taskSize(THREE, 'investigate')).toBe('large');
    expect(many.line).toContain('investigate work edits no file, so it is not split by size, so one task fits');
  });

  // 2026-10-27: all 15 one-change briefs that opened "One task." were planned as goals, sized at four legs a sentence,
  // and #2060 was charged for every path it cited — a branch, a URL, a ratio, the owner's pictures outside the repo.
  it('sizes a brief that says it is one task as one change, on only the repo files it asks to change', async () => {
    const repo = await tempDir();
    await mkdir(join(repo, 'src/harness'), { recursive: true });
    for (const file of ['src/harness/estimate.ts', 'src/harness/delegated.ts']) await writeFile(join(repo, file), '');
    const brief = [
      'delegate: One task. Root fix, speed: the sizer counts every path a brief cites as a file to change.',
      'src/harness/estimate.ts:142 reads them all; src/harness/delegated.ts:204 then plans it as a goal.',
      '#2060 was sized from /Users/you/notes/board-redesign/p1/p1-06-confirm.png, branch fix/goals-left-awaiting,',
      'docs.example.com/guide/overview, 14/44 checks, the folder src/harness and paths.home.',
      'Fix: count only the repo files in src/harness/estimate.ts. Tests in src/harness/estimate.test.ts.',
    ].join(' ');
    const s = sizeOf(brief, { cap: KILL.maxLegs, rows: [], inRepo: await repoFilesIn(repo, brief) });
    expect(s.over).toBe(false);
    expect(s.line).toContain('1 change, 3 files (src/harness/estimate.ts, src/harness/delegated.ts, src/harness/estimate.test.ts), 2 call sites;');
    // A how-you-work rule typed as a constraint names a file the work is not charged for.
    expect(sizeOf('fix src/a.ts\nConstraint: then run only src/a.test.ts', { cap: KILL.maxLegs, rows: [] }).line).toContain('1 file (src/a.ts)');
  });
});

describe('the Size line says why (step 3b)', () => {
  it('names the brief’s words, the object ceiling, or the mode that keeps work whole', () => {
    const long = `Rework the board's rows. ${'Keep each existing reader of the row as it reads today. '.repeat(35)}`;
    expect(sizeReasonOf(long, 'implement')).toMatch(/^\d+ words in the brief; a longer brief carries more to build and prove$/u);
    expect(sizeReasonOf('add an MIT LICENSE', 'implement')).toBe('the existing trivial object ceiling');
    expect(sizeReasonOf(long, 'review')).toBe('review work stays whole');
  });

  it('hands the Size line its reason through the sizing the compiler calls, with no size call', () => {
    const sized = sizeFor({ config: () => ({ ownCalls: { '/r': 'on' } }), store: { tasks: () => ok([]) }, repo: '/r' }, { line: 'fix src/a.ts', card: '', checks: [] }, 'implement');
    expect(sized.size).toEqual({ size: 'small', nothing: '', sizeReason: '2 words in the brief; a longer brief carries more to build and prove' });
  });
});

describe('the offline sizing yardstick', () => {
  const fixture = (): unknown => parsed(readFileSync(new URL('../../scripts/fixtures/size-agreement.json', import.meta.url), 'utf8'));

  it('uses the latest compile by sequence for outcomes, explains disagreements and counts unusable rows', () => {
    const report = sizeAgreement(fixture());
    expect(report.observedEvents).toBe(14);
    expect(report.compared).toBe(7);
    expect(report.excluded).toEqual({ missingTask: 1, missingRepo: 1, missingSize: 1, unsupportedMode: 2, unusable: 2 });
    expect(report.unsupportedModes).toEqual([{ mode: 'builder', tasks: 2 }]);
    expect(report.agreement).toEqual({ count: 2, population: 7 });
    expect(report.table).toEqual([
      { rule: 'trivial', trivial: 1, small: 0, large: 0 },
      { rule: 'small', trivial: 0, small: 1, large: 4 },
      { rule: 'large', trivial: 0, small: 1, large: 0 },
    ]);
    expect(report.disagreements.flatMap((cell) => cell.examples).find((example) => example.seq === 14)).toMatchObject({
      taskId: 'c', call: 'small', rule: 'large',
      reason: '356 words in the brief; a longer brief carries more to build and prove',
    });
    expect(report.actual).toEqual({ tasks: 6, tokenSamples: 6, missingUsage: 0, missingOrUnusableReport: 0, totalTokens: 3000, bigCutoffTokens: 800, bigTasks: 2 });
    for (const [side, amounts, counts, bigTasks] of [
      ['call', [[100, 1], [600, 4.5], [700, 2]], [1, 2, 3], { caught: 1, wronglyLarge: 2, missed: 1 }],
      ['rule', [[100, 1], [500, 2.5], [900, 4]], [1, 4, 1], { caught: 1, wronglyLarge: 0, missed: 1 }],
    ] as const) {
      expect(report[side].medians).toEqual(amounts.map(([tokens, files], i) => ({
        size: ['trivial', 'small', 'large'][i], tasks: counts[i], tokenSamples: counts[i], fileSamples: counts[i], tokens, files,
      })));
      expect(report[side].bigTasks).toEqual(bigTasks);
    }
  });

  it('reports empty and missing measurements without inventing zero-token or zero-file outcomes, and refuses invalid exports', () => {
    const empty = sizeAgreement({ events: [], tasks: [], usage: [] });
    expect(empty.actual).toEqual({ tasks: 0, tokenSamples: 0, missingUsage: 0, missingOrUnusableReport: 0, totalTokens: 0, bigCutoffTokens: null, bigTasks: 0 });
    expect(empty.call.medians).toEqual(['trivial', 'small', 'large'].map((size) => ({ size, tasks: 0, tokenSamples: 0, fileSamples: 0, tokens: null, files: null })));
    const missing = sizeAgreement({
      events: [{ seq: 1, at: 10, body: { taskId: 'a', size: 'small' } }],
      tasks: [{ id: 'a', mode: 'implement', repo: '/r', brief: 'Fix src/a.ts', summary: '', updatedAt: 1, report: 'not JSON' }],
      usage: [],
    });
    expect(missing.actual).toMatchObject({ tasks: 1, tokenSamples: 0, missingUsage: 1, missingOrUnusableReport: 1 });
    expect(missing.call.medians[1]).toEqual({ size: 'small', tasks: 1, tokenSamples: 0, fileSamples: 0, tokens: null, files: null });
    expect(() => sizeAgreement({ events: [], tasks: [] })).toThrow();
    expect(() => sizeAgreement({ events: [], tasks: [], usage: [{ task_id: 'a', worker_id: 'w', input: -1, output: 0, cache_read: 0, cache_write: 0 }] })).toThrow();
  });
});
