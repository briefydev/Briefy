// A raw worker's leg has no round cap, as a plain agent's turn has none (the owner, 2026-12-13): 0.1.9 stopped it at forty
// rounds and told it "This is your last round here". Each request is still held to its task's money room before it is
// sent. A round that calls nothing and hands nothing back is told once to carry on; a second in a row ends the leg, its
// words in prose taken as the report, so its work is kept and checked.
import { expect, it } from 'vitest';
import { standInProvider } from '../harness/request-fixture.js';
import type { ChatRequest, StreamEvent, ToolCall } from '../providers/types.js';
import type { WorkerEvent } from './adapter.js';
import { commitAll, headSha, rawSpawn, tempDir, tempRepo, writeTree } from './fixture.js';
import { rawAdapter } from './raw.js';
import { emptyCheckpoint, NO_REPORT_ERROR, reportingEvents } from './report.js';

const USAGE = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
const LISTS: ToolCall = { id: 'c1', name: 'list_files', input: {} };
const PAST_FORTY = 45;

/** A leg of a model whose round `n` (from 1) does `said(n)`: what the leg ended on, and every request it was sent. */
const legOf = async (said: (n: number) => ToolCall | string, tree?: { readonly path: string; readonly base: string }): Promise<{ readonly end: WorkerEvent | undefined; readonly sent: readonly ChatRequest[] }> => {
  const sent: ChatRequest[] = [];
  const provider = standInProvider(async function* (request): AsyncGenerator<StreamEvent> {
    const now = said(sent.push(request));
    yield await Promise.resolve<StreamEvent>(typeof now === 'string' ? { type: 'delta', text: now } : { type: 'tool_call', call: now });
    yield { type: 'done', usage: USAGE, finish: typeof now === 'string' ? 'stop' : 'tool', providerTtftMs: null };
  });
  const worker = rawAdapter({ id: 'raw-ollama', model: 'stand-in', window: 100_000, quota: 'plan', open: () => provider })
    .spawn(rawSpawn({ cwd: tree?.path ?? await tempDir(), onPermission: () => Promise.resolve('allow') }));
  let end: WorkerEvent | undefined;
  const events = tree === undefined ? worker.send('do a thing') : reportingEvents(worker, 'do a thing', { signal: new AbortController().signal, tree });
  for await (const e of events) end = e;
  return { end, sent };
};

/** A report's notes, one paragraph each. */
const notesOf = (end: WorkerEvent | undefined): readonly string[] => (end?.type === 'output' && end.output.kind === 'report' ? end.output.notes ?? '' : '').split('\n\n');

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
  expect(bare.sent.length).toBe(1);
  // The JSON the schema refused is no report; the words said after it are, and the JSON is kept in their notes.
  expect(loose.end).toMatchObject({ type: 'output', output: { summary: 'done' } });
  expect(notesOf(loose.end).slice(0, 2)).toEqual(['{"summary":"did it"}', 'done']);
});

it('is told once to carry on when a round hands back nothing, and a second such round in a row ends it', async () => {
  const leg = await legOf((n) => (n === 2 ? LISTS : 'I will look at the files.'));
  const silent = await legOf(() => '');
  expect([leg.sent.length, silent.sent.length, silent.end]).toEqual([4, 2, NO_REPORT_ERROR]);
  expect(leg.end).toMatchObject({ type: 'output', source: 'prose', output: { kind: 'report', summary: 'I will look at the files.' } });
});

// A local model finished in prose, never in the schema, and its work was judged as unreported, its words lost.
it('takes an answer in prose as the report only on work left to judge: its words kept whole, its files read from git', async () => {
  const repo = await tempRepo();
  const tree = { path: repo, base: headSha(repo) };
  const said = (n: number): string => (n === 1 ? 'Added retry handling. Three tries.' : 'It is done.');
  // Nothing on disk: the leg ends unreported, as it did before.
  expect((await legOf(said, tree)).end).toEqual(NO_REPORT_ERROR);
  await writeTree(repo, { 'src/retry.ts': 'export const tries = 3;\n' });
  expect((await legOf(said, tree)).end).toMatchObject({ type: 'output', output: { summary: 'Added retry handling.' } });
  commitAll(repo, 'retry');
  const leg = await legOf(said, tree);
  expect(leg.sent).toHaveLength(2);
  expect(leg.end).toMatchObject({ type: 'output', source: 'prose', output: { kind: 'report', summary: 'Added retry handling.', confidence: 0, changes: [{ path: 'src/retry.ts', kind: 'added', added: 1, removed: 0 }] } });
  expect(notesOf(leg.end).slice(0, 2)).toEqual(['Added retry handling. Three tries.', 'It is done.']);
});

// An API's 429 is the status on its own answer. A failure that only says the digits is a failure like any other.
it('says its route refused more usage when its API answered 429, and nothing of the kind for the same words with no status', async () => {
  const failing = async (error: StreamEvent): Promise<readonly WorkerEvent[]> => {
    const provider = standInProvider(async function* (): AsyncGenerator<StreamEvent> { yield await Promise.resolve(error); });
    const worker = rawAdapter({ id: 'raw-openai', model: 'stand-in', window: 100_000, quota: 'api', open: () => provider }).spawn(rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') }));
    const events: WorkerEvent[] = [];
    for await (const e of worker.send('do a thing')) events.push(e);
    return events;
  };
  const refused = { type: 'quota', status: 'rejected', utilization: null, resetsAt: null, window: 'rate limit' };
  expect(await failing({ type: 'error', message: '429 Too Many Requests', status: 429 })).toEqual([refused, { type: 'error', message: '429 Too Many Requests' }]);
  for (const error of [{ type: 'error', message: 'expected status 429 but received 200' }, { type: 'error', message: '500 rate limit service is down', status: 500 }] as const) {
    expect(await failing(error)).toEqual([{ type: 'error', message: error.message }]);
  }
});
