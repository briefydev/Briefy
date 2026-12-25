// A round ends on silence, never at a fixed time: a managed one (the vendor's whole tool loop) and one model call alike
// (`turn.ts roundClock`; E162 L3, 2026-10-15: 5 of 8 hard tasks cut at 601 s). The clock is shortened here
// (`vi.hoisted`): the mechanism is the product's, the milliseconds the test's.
import { describe, expect, it, vi } from 'vitest';
import { EMPTY_USAGE, type ChatRequest, type Provider, type StreamEvent } from '../providers/types.js';
import { toolCtx } from '../tools/fixture.js';
import { tools } from '../tools/index.js';
import { askingPermits, createDispatcher } from './dispatch.js';
import { runTurn } from './turn.js';

const { ROUND_MS } = vi.hoisted(() => ({ ROUND_MS: 150 }));
vi.mock('../core/budgets.js', async (importOriginal) => (await import('../core/budgets-fixture.js')).managedRoundAt(await importOriginal(), ROUND_MS));
const STEP_MS = 50;
/** 400 ms of work, one word every 50: well past one clock, and never quiet for one. */
const STEPS = 8;
const SILENT_MS = 2000;

/** How many of the loop's waits ran to their end, never cut by the round's signal. */
let ranOut = 0;

/** `ms` gone (true), or the round's signal first (false). */
const waited = (ms: number, signal?: AbortSignal): Promise<boolean> =>
  new Promise((done) => {
    const timer = setTimeout(() => {
      ranOut += 1;
      done(true);
    }, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      done(false);
    }, { once: true });
  });

/** The chat's own loop: says what it does `steps` times, a word every STEP_MS, then answers; `steps` 0 says nothing
 *  for SILENT_MS. Stopped by the round's signal, it fails as the session does, in the signal's words. */
const ANSWER: readonly StreamEvent[] = [{ type: 'delta', text: 'changed' }, { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: null }];
const managed = (steps: number, word: StreamEvent = { type: 'doing', text: 'editing a file' }): Provider => ({
  id: 'codex-thread',
  toolMode: 'managed',
  keepsHistory: true,
  close: () => Promise.resolve(),
  async *stream(_req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
    for (let i = 0; i < Math.max(steps, 1); i += 1) {
      if (!(await waited(steps === 0 ? SILENT_MS : STEP_MS, signal))) {
        yield { type: 'error', message: `session: ${signal?.reason instanceof Error ? signal.reason.message : 'stopped'}` };
        return;
      }
      if (steps > 0) yield word;
    }
    yield* ANSWER;
  },
});

const asked = (provider: Provider): ReturnType<typeof runTurn> => {
  const base = toolCtx();
  const dispatcher = createDispatcher({ registry: tools(), bus: base.bus, permits: askingPermits, context: () => base });
  return runTurn({ turnId: 't1', kind: 'chat', input: 'fix the typo', provider, request: { model: 'm', prefix: '', tools: [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus: base.bus });
};

describe("a managed round's clock", () => {
  it('runs past its clock while the loop works: each event starts it again', async () => {
    const r = await asked(managed(STEPS));
    expect(r.ok && r.value.text).toBe('changed');
  });

  it('runs past it on a tool’s heartbeat alone, and none of it reaches the answer or the bus', async () => {
    const r = await asked(managed(STEPS, { type: 'alive' }));
    expect(r.ok && r.value.text).toBe('changed');
  });

  it('still ends a loop that says nothing for the whole clock, in the timeout’s own words', async () => {
    ranOut = 0;
    const r = await asked(managed(0));
    expect(r.ok ? '' : r.error).toContain('The operation timed out.');
    // The round's clock ended the silence before the loop's own SILENT_MS wait ran out.
    expect(ranOut).toBe(0);
  });

  it('waits past its clock for the first word of a server that may load the model first', async () => {
    ranOut = 0;
    const r = await asked({ ...managed(0), slowToStart: true });
    expect([r.ok && r.value.text, ranOut]).toEqual(['changed', 1]);
  });

  it('starts at that first word: a server silent after it is still ended', async () => {
    const r = await asked({ ...managed(0), slowToStart: true, async *stream(req, signal) { yield { type: 'delta', text: 'one word' }; yield* managed(0).stream(req, signal); } });
    expect(r.ok ? '' : r.error).toContain('The operation timed out.');
  });
});
