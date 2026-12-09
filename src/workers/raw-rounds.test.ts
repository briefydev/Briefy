// A raw worker at its last round (2026-11-24): at the cap of tool rounds it failed on words no salvage reads, so the work of
// an ordinary task — one call a round — was neither checkpointed, kept nor checked.
import { expect, it } from 'vitest';
import { RAW } from '../core/budgets.js';
import { standInProvider } from '../harness/request-fixture.js';
import type { StreamEvent, ToolCall } from '../providers/types.js';
import type { WorkerEvent } from './adapter.js';
import { rawSpawn, tempDir } from './fixture.js';
import { rawAdapter } from './raw.js';
import { emptyCheckpoint, NO_REPORT } from './report.js';

const USAGE = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
const LISTS: ToolCall = { id: 'c1', name: 'list_files', input: {} };

/** A leg of a model that lists the files every round, `last` its call once it was told the round is its last: what the leg
 *  ended on, and on which of its rounds it was told. */
const legOf = async (last: ToolCall): Promise<{ readonly end: WorkerEvent | undefined; readonly told: readonly number[]; readonly rounds: number }> => {
  const told: number[] = [];
  let rounds = 0;
  const provider = standInProvider(async function* (request): AsyncGenerator<StreamEvent> {
    rounds += 1;
    const lastSaid = JSON.stringify(request.messages).includes('This is your last round here');
    if (lastSaid) told.push(rounds);
    yield await Promise.resolve<StreamEvent>({ type: 'tool_call', call: lastSaid ? last : LISTS });
    yield { type: 'done', usage: USAGE, finish: 'tool', providerTtftMs: null };
  });
  const worker = rawAdapter({ id: 'raw-ollama', model: 'stand-in', window: 100_000, quota: 'plan', open: () => provider })
    .spawn(rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') }));
  let end: WorkerEvent | undefined;
  for await (const e of worker.send('do a thing')) end = e;
  return { end, told, rounds };
};

it('is told its last round, and what it hands back then is its leg’s', async () => {
  const checkpoint = emptyCheckpoint({ goal: 'do a thing', done: ['half of it'], remaining: ['the rest'] });
  const leg = await legOf({ id: 'c2', name: 'report', input: checkpoint });
  expect([leg.told, leg.rounds]).toEqual([[RAW.maxRounds], RAW.maxRounds]);
  expect(leg.end).toMatchObject({ type: 'output', output: { kind: 'checkpoint', remaining: ['the rest'] } });
});

it('ends as every route does where it hands back nothing, so its work is kept and checked', async () => {
  const leg = await legOf(LISTS);
  expect([leg.end, leg.rounds]).toEqual([{ type: 'error', message: NO_REPORT }, RAW.maxRounds]);
});
