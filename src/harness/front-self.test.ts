// What Briefy says of its own state (`front-self.ts`), and that a question about it is the model's to answer.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { route } from '../core/router.js';
import { parseJsonl } from '../evals/runner.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { answeredHere } from './front-local.js';
import { finishedSaid, fleetText } from './front-self.js';

// 2026-12-15: 130 lines of patterns answered these from a fixed line; the model is handed the same state at every turn
// (`front-state.ts`) and answers what was asked.
const ABOUT_BRIEFY = ['what model are you running on?', 'how much have we spent', 'what mode are you in', "what's running", 'status', "what's going on?"];
it('leaves every question about Briefy itself to the model', () => {
  expect(ABOUT_BRIEFY.map((line) => [route(line).kind, answeredHere({ asker: { pending: () => [] } }, line)])).toEqual(ABOUT_BRIEFY.map(() => ['chat', null]));
});

it('answers no line of the E1 corpus without the model', async () => {
  const corpus = await parseJsonl('src/evals/sets/e1.jsonl', z.object({ id: z.string(), input: z.string(), label: z.string() }));
  expect(corpus.filter((c) => route(c.input).kind !== 'chat').map((c) => c.id)).toEqual([]);
});

// First-time walk, 2026-11-28: `/status` said "12 finished" for three things asked — every review, plan and fix row
// counted as one. What was asked counts once: a task of its own, or one piece of planned work.
describe('what has finished, counted as it was asked', () => {
  it('counts a lone task and a piece of planned work once each, and says the steps beside them', () => {
    const rows = [{ goalId: null, mode: 'implement' }, { goalId: null, mode: 'review' }, ...['investigate', 'implement', 'implement', 'review'].map((mode) => ({ goalId: 'g1', mode }))];
    expect(finishedSaid(rows)).toBe('2 finished (6 tasks, counting their reviews and plans)');
    expect(finishedSaid([{ goalId: null, mode: 'implement' }])).toBe('1 finished');
  });
});

// Developer drive, 2026-12-10: `/status details` said "fleet · 0/1 running" right over "limits · 6 workers at once",
// and nothing on screen, in the log or in the chat's state said why. The plan's pace had pressed it; the reason was read
// for queued rows and dropped everywhere else.
describe('a fleet pressed below its limit', () => {
  const fleet = (slowed: string) => () => ({ wip: { taken: 0, waiting: 0, limit: 1 }, view: { limits: DEFAULT_LIMITS, asked: 6, holds: 8, note: '', settings: {} }, quota: '', slowed });
  it('says what presses it, beside the number', () => {
    expect(fleetText({ fleet: fleet('plan 96% used') }).split('\n')[0]).toBe('fleet · 0/1 running · 0 queued · slowed: plan 96% used');
    expect(fleetText({ fleet: fleet('') }).split('\n')[0]).toBe('fleet · 0/1 running · 0 queued');
  });
});
