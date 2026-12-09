// The stall detector: silent while the client keeps its rhythm, one `Stall` the moment it does not.
import { describe, expect, it } from 'vitest';
import { UI } from '../core/budgets.js';
import { stallLine, type Stall } from '../core/stalls.js';
import { createStallWatch, LAG_SAMPLE_MS, timedClient } from './stalls.js';
import { fakeClient } from '../evals/frame-fixture.js';

const FRAME = { plan: 2, paint: 1, write: 0.5 };
const BLOCK_MS = 200;

const stand = (): { readonly said: Stall[]; readonly at: (ms: number) => void; readonly watch: ReturnType<typeof createStallWatch> } => {
  const said: Stall[] = [];
  let clock = 1_000;
  const watch = createStallWatch({ say: (s) => said.push(s), now: () => clock });
  return { said, at: (ms) => { clock = 1_000 + ms; }, watch };
};

describe('the lag sampler', () => {
  it('stays silent while every tick lands on time', () => {
    const { said, at, watch } = stand();
    for (let i = 0; i < 10; i += 1) {
      at(i * LAG_SAMPLE_MS);
      watch.tick();
    }
    expect(said).toEqual([]);
  });

  // The owner, 2026-10-23: 106 of 122 lags that day were no frame's time, and nothing said whose they were.
  it("names the code that held the loop, read on the lag's own tick", () => {
    const said: Stall[] = [];
    let clock = 1_000;
    let reads = 0;
    const watch = createStallWatch({ say: (s) => said.push(s), now: () => clock, held: { tick: () => { reads += 1; }, named: () => [`parse ← apply engine/loop.ts:90 ${String(reads)}%`] } });
    watch.tick();
    clock += LAG_SAMPLE_MS + BLOCK_MS;
    watch.tick();
    expect(said.map((s) => s.by)).toEqual([['parse ← apply engine/loop.ts:90 2%']]);
    expect(stallLine(0, said[0] ?? { kind: '', ms: 0, input: '', pending: [], frame: FRAME })).toMatch(/ · held by parse ← apply engine\/loop\.ts:90 2%$/u);
  });

  it('fires once on a synthetic 200 ms block, naming the drift and the last input', () => {
    const { said, at, watch } = stand();
    watch.tick();
    watch.input('key "x"');
    at(LAG_SAMPLE_MS + BLOCK_MS);
    watch.tick();
    expect(said.map((s) => [s.kind, s.ms])).toEqual([['lag', BLOCK_MS]]);
    expect(said[0]?.input).toBe(`key "x" ${String(LAG_SAMPLE_MS + BLOCK_MS)}ms ago`);
    at(2 * LAG_SAMPLE_MS + BLOCK_MS);
    watch.tick();
    expect(said).toHaveLength(1);
  });

  it('lets a drift inside the budget pass: the loop is allowed to be busy for a moment', () => {
    const { said, at, watch } = stand();
    watch.tick();
    at(LAG_SAMPLE_MS + UI.lagMs);
    watch.tick();
    expect(said).toEqual([]);
  });
});

describe('input → paint', () => {
  it('says nothing for a frame that follows its input inside the budget, and carries the frame times', () => {
    const { said, at, watch } = stand();
    watch.input('key "a"');
    at(UI.inputPaintMs);
    watch.painted(FRAME);
    expect(said).toEqual([]);
  });

  it('fires when the frame for an input comes late, measured from the oldest input still waiting', () => {
    const { said, at, watch } = stand();
    watch.input('key "a"');
    at(20);
    watch.input('key "b"');
    at(UI.inputPaintMs + 50);
    watch.painted(FRAME);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ kind: 'input→paint', ms: UI.inputPaintMs + 50, frame: FRAME });
    expect(said[0]?.input).toBe(`key "b" ${String(UI.inputPaintMs + 30)}ms ago`);
    // The paint closed what was waiting: the next frame owes nothing to those inputs.
    at(UI.inputPaintMs * 5);
    watch.painted(FRAME);
    expect(said).toHaveLength(1);
  });

  it('closes an input on a paint that had nothing to write, so the next unrelated frame owes it nothing (task row 62)', () => {
    const { said, at, watch } = stand();
    watch.input('mouse');
    at(3);
    watch.answered();
    at(UI.inputPaintMs * 2);
    watch.painted(FRAME);
    expect(said).toEqual([]);
  });

  it('measures a frame nobody asked for against no input at all', () => {
    const { said, at, watch } = stand();
    at(UI.inputPaintMs * 3);
    watch.painted(FRAME);
    expect(said).toEqual([]);
  });
});

describe('rpc', () => {
  it('says nothing for a call answered inside the budget', () => {
    const { said, at, watch } = stand();
    const end = watch.rpc('board.list');
    at(UI.rpcMs);
    end();
    expect(said).toEqual([]);
  });

  it('fires for a call awaited past the budget, and lists the other calls still pending by method', () => {
    const { said, at, watch } = stand();
    const slow = watch.rpc('task.hunks');
    at(10);
    watch.rpc('repo.state');
    at(UI.rpcMs + 1);
    slow();
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ kind: 'rpc task.hunks', ms: UI.rpcMs + 1, pending: [`repo.state ${String(UI.rpcMs + 1 - 10)}ms`] });
  });

  it('carries the pending calls into a lag line, so a stall names what the client was waiting on', () => {
    const { said, at, watch } = stand();
    watch.tick();
    watch.rpc('task.screen');
    at(LAG_SAMPLE_MS + BLOCK_MS);
    watch.tick();
    expect(said[0]?.pending).toEqual([`task.screen ${String(LAG_SAMPLE_MS + BLOCK_MS)}ms`]);
  });
});

describe('timedClient', () => {
  it('times every call through the watch and answers exactly what the socket answered', async () => {
    const { said, watch } = stand();
    const begun: string[] = [];
    const { client } = fakeClient((method) => (method === 'board.list' ? ['row'] : null));
    const timed = timedClient(client, { ...watch, rpc: (method) => { begun.push(method); return watch.rpc(method); } });
    const answer = await timed.call('board.list');
    expect(answer).toEqual({ ok: true, value: ['row'] });
    expect(begun).toEqual(['board.list']);
    expect(said).toEqual([]);
  });
});

describe('a streamed call', () => {
  it('is never a stall, however long the model took: its length is the reply\'s, and turn.done carries it', () => {
    const { said, at, watch } = stand();
    const end = watch.rpc('turn.run');
    at(UI.rpcMs * 4);
    end();
    expect(said).toEqual([]);
  });
});
