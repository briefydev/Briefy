// A raw worker's leg has no round cap, as a plain agent's turn has none (the owner, 2026-12-13): 0.1.9 stopped it at forty
// rounds and told it "This is your last round here". Each request is still held to its task's money room before it is
// sent. A round that calls nothing and hands nothing back is told once to carry on; a second in a row ends the leg as
// every route's does, so its work is kept and checked.
import { expect, it } from 'vitest';
import { standInProvider } from '../harness/request-fixture.js';
import type { ChatRequest, StreamEvent, ToolCall } from '../providers/types.js';
import type { WorkerEvent } from './adapter.js';
import { rawSpawn, tempDir } from './fixture.js';
import { rawAdapter } from './raw.js';
import { emptyCheckpoint, NO_REPORT_ERROR } from './report.js';

const USAGE = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
const LISTS: ToolCall = { id: 'c1', name: 'list_files', input: {} };
const PAST_FORTY = 45;

/** A leg of a model whose round `n` (from 1) does `said(n)`: what the leg ended on, and every request it was sent. */
const legOf = async (said: (n: number) => ToolCall | string): Promise<{ readonly end: WorkerEvent | undefined; readonly sent: readonly ChatRequest[] }> => {
  const sent: ChatRequest[] = [];
  const provider = standInProvider(async function* (request): AsyncGenerator<StreamEvent> {
    const now = said(sent.push(request));
    yield await Promise.resolve<StreamEvent>(typeof now === 'string' ? { type: 'delta', text: now } : { type: 'tool_call', call: now });
    yield { type: 'done', usage: USAGE, finish: typeof now === 'string' ? 'stop' : 'tool', providerTtftMs: null };
  });
  const worker = rawAdapter({ id: 'raw-ollama', model: 'stand-in', window: 100_000, quota: 'plan', open: () => provider })
    .spawn(rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') }));
  let end: WorkerEvent | undefined;
  for await (const e of worker.send('do a thing')) end = e;
  return { end, sent };
};

it('runs past forty rounds, never told a last one, and what it hands back is its leg’s', async () => {
  const checkpoint = emptyCheckpoint({ goal: 'do a thing', done: ['all of it'], remaining: [] });
  const leg = await legOf((n) => (n < PAST_FORTY ? LISTS : { id: 'c2', name: 'report', input: checkpoint }));
  expect(leg.sent).toHaveLength(PAST_FORTY);
  expect(leg.sent.some((r) => JSON.stringify(r.messages).includes('last round'))).toBe(false);
  expect(leg.end).toMatchObject({ type: 'output', output: { kind: 'checkpoint', done: ['all of it'] } });
});

// A local model wrote its report as JSON in its answer, and the leg ended with no report.
it('takes a report written as JSON in the answer, bare or fenced, and holds it to the same schema', async () => {
  const report = { kind: 'report', summary: 'did it', changes: [], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] };
  const bare = await legOf(() => JSON.stringify(report));
  const fenced = await legOf(() => `\`\`\`json\n${JSON.stringify(report)}\n\`\`\``);
  const loose = await legOf((n) => (n === 1 ? JSON.stringify({ summary: 'did it' }) : 'done'));
  for (const leg of [bare, fenced]) expect(leg.end).toMatchObject({ type: 'output', output: { kind: 'report', summary: 'did it' } });
  expect([bare.sent.length, loose.end]).toEqual([1, NO_REPORT_ERROR]);
});

it('is told once to carry on when a round hands back nothing, and a second such round in a row ends it', async () => {
  const leg = await legOf((n) => (n === 2 ? LISTS : 'I will look at the files.'));
  expect(leg.sent).toHaveLength(4);
  expect(leg.end).toEqual(NO_REPORT_ERROR);
});
