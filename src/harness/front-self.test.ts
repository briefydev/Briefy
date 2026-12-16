// What Briefy says of its own state (`front-self.ts`), and that a question about it is the model's to answer.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { route } from '../core/router.js';
import { voiceOf } from '../core/voice-fixture.js';
import { openEvalFront } from '../evals/front-fixture.js';
import { parseJsonl } from '../evals/runner.js';
import { NO_AUTH } from '../evals/scripted.js';
import { tempRepo } from '../workers/fixture.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { answeredHere } from './front-local.js';
import { finishedSaid, fleetText } from './front-self.js';

// 2026-12-15: 130 lines of patterns answered these from a fixed line; the model is handed the same state at every turn
// (`front-state.ts`) and answers what was asked.
const ABOUT_BRIEFY = ['what model are you running on?', 'how much have we spent', 'what mode are you in', "what's running", 'status', "what's going on?"];
// Walk 8 (2026-12-09): seven plain-speech rows the router kept raw as memory (e1-013, 086, 147, 155, 157, 182, 203)
// are no longer the router's to keep: the model reads them, or the front's re-read holds the one that compiles.
// The five mashed-keyboard rows (e1-261 to 265) are the model's too: no letter test answers them first.
const OWN_IDS = ['e1-080', 'e1-084', 'e1-111', 'e1-116', 'e1-225'];

it('leaves every question about Briefy itself to the model', () => {
  expect(ABOUT_BRIEFY.map((line) => [route(line).kind, answeredHere({ asker: { pending: () => [] } }, line)])).toEqual(ABOUT_BRIEFY.map(() => ['chat', null]));
});

it('E78 says what the router answers itself in a voice that holds to 95%', async () => {
  const corpus = await parseJsonl('src/evals/sets/e1.jsonl', z.object({ id: z.string(), input: z.string(), label: z.string() }));
  const own = corpus.filter((c) => route(c.input).kind !== 'chat');
  expect(own.map((c) => c.id)).toEqual(OWN_IDS);
  const b = await openEvalFront(await tempRepo(), { ...NO_AUTH, codexLogin: false });
  try {
    const samples = [];
    for (const c of own) {
      const r = await b.front.run(c.input);
      samples.push({ ...c, ...voiceOf(c.input, r.ok ? r.value.text : '') });
    }
    const failed = samples.filter((s) => !s.ok);
    expect((samples.length - failed.length) / samples.length, JSON.stringify(failed)).toBeGreaterThanOrEqual(0.95);
  } finally {
    await b.stop();
  }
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
  const fleet = (slowed: string) => () => ({ wip: { taken: 0, waiting: 0, limit: 1 }, view: { limits: DEFAULT_LIMITS, asked: 6, holds: 8, note: '', rules: {} }, quota: '', slowed });
  it('says what presses it, beside the number', () => {
    expect(fleetText({ fleet: fleet('plan 96% used') }).split('\n')[0]).toBe('fleet · 0/1 running · 0 queued · slowed: plan 96% used');
    expect(fleetText({ fleet: fleet('') }).split('\n')[0]).toBe('fleet · 0/1 running · 0 queued');
  });
});
