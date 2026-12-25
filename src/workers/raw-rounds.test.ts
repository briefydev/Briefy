// A raw worker's leg has no round cap, as a plain agent's turn has none (the owner, 2026-12-13): 0.1.9 stopped it at forty
// rounds and told it "This is your last round here". Each request is still held to its task's money room before it is
// sent. A round that calls nothing and hands nothing back is told once to carry on; a second in a row ends the leg, its
// words in prose taken as the report, so its work is kept and checked.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { RAW } from '../core/budgets.js';
import { HAS_THE_MODEL, LOADS_FIRST, saidUntilFirst, WAITS_FOR_MODEL } from '../providers/model-turns.js';
import { CAPPED } from '../providers/models.js';
import { commandsThenReport, standInProvider } from '../harness/request-fixture.js';
import type { ChatRequest, Provider, StreamEvent, ToolCall } from '../providers/types.js';
import type { AdapterId, Worker, WorkerEvent } from './adapter.js';
import { commitAll, headSha, rawSpawn, tempDir, tempRepo, writeTree } from './fixture.js';
import { rawAdapter, STOPPED_WAITING } from './raw.js';
import { emptyCheckpoint, emptyReport, NO_REPORT_ERROR, reportingEvents } from './report.js';

const USAGE = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
const LISTS: ToolCall = { id: 'c1', name: 'list_files', input: {} };
const PAST_FORTY = 45;

/** A raw worker on a stand-in model, every card allowed. */
const workerOn = async (provider: Provider, o: { readonly id?: AdapterId; readonly model?: string; readonly quota?: 'plan' | 'api'; readonly cwd?: string | undefined } = {}): Promise<Worker> =>
  rawAdapter({ id: o.id ?? 'raw-ollama', model: o.model ?? 'stand-in', window: 100_000, quota: o.quota ?? 'plan', open: () => provider })
    .spawn(rawSpawn({ cwd: o.cwd ?? await tempDir(), onPermission: () => Promise.resolve('allow') }));

/** Words the round's output cap cut. */
type Cut = { readonly cut: string };
/** A leg of a model whose round `n` (from 1) does `said(n)`: what the leg ended on, every request it was sent, and each call and result by its id. */
const legOf = async (said: (n: number) => ToolCall | string | Cut, tree?: { readonly path: string; readonly base: string }): Promise<{ readonly end: WorkerEvent | undefined; readonly sent: readonly ChatRequest[]; readonly calls: readonly (readonly string[])[] }> => {
  const sent: ChatRequest[] = [];
  const provider = standInProvider(async function* (request): AsyncGenerator<StreamEvent> {
    const now = said(sent.push(request)), words = typeof now === 'string' ? now : 'cut' in now ? now.cut : null;
    yield await Promise.resolve<StreamEvent>(typeof now === 'string' || 'cut' in now ? { type: 'delta', text: words ?? '' } : { type: 'tool_call', call: now });
    yield { type: 'done', usage: USAGE, finish: typeof now === 'string' ? 'stop' : 'cut' in now ? 'length' : 'tool', providerTtftMs: null };
  });
  const worker = await workerOn(provider, { cwd: tree?.path });
  let end: WorkerEvent | undefined;
  const calls: string[][] = [];
  const events = tree === undefined ? worker.send('do a thing') : reportingEvents(worker, 'do a thing', { signal: new AbortController().signal, tree });
  for await (const e of events) {
    end = e;
    if (e.type === 'tool' || e.type === 'result') calls.push([e.type, e.id]);
  }
  return { end, sent, calls };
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

// A call with no id and no end could not hold the turn's silence clock, so a long build was ended with its worker.
it('says each call by its id and its end, so a command still running is seen to run', async () => {
  const leg = await legOf((n) => (n === 1 ? LISTS : { id: 'c2', name: 'report', input: emptyReport({ summary: 'did it' }) }));
  expect(leg.calls).toEqual([['tool', 'c1'], ['result', 'c1'], ['tool', 'c2'], ['result', 'c2']]);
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

// A long answer cut twice in a row ended the leg halfway, its half taken as the report.
it('lets a model go on past every answer its output cap cut, and ends on two in a row that say nothing', async () => {
  const long = await legOf((n) => (n < 6 ? { cut: `part ${String(n)} ` } : { id: 'c2', name: 'report', input: emptyReport({ summary: 'wrote all six' }) }));
  expect([long.sent.length, long.sent.at(-1)?.messages.filter((m) => m.role === 'user' && m.content === CAPPED.told).length]).toEqual([6, 5]);
  expect(long.end).toMatchObject({ type: 'output', output: { summary: 'wrote all six' } });
  // After a cut answer the nudge is still there to give, once.
  expect((await legOf((n) => (n === 1 ? { cut: 'part 1' } : 'and so on'))).sent).toHaveLength(3);
  expect((await legOf(() => ({ cut: '' }))).sent).toHaveLength(2);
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
    const worker = await workerOn(provider, { id: 'raw-openai', quota: 'api' });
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

// Every round was sent at medium, and a level chosen for the task or the repo never reached this worker.
it('asks the effort chosen for it from its next request, and none where nothing was chosen', async () => {
  const sent: ChatRequest[] = [];
  const provider = standInProvider(async function* (request): AsyncGenerator<StreamEvent> {
    sent.push(request);
    yield await Promise.resolve<StreamEvent>({ type: 'tool_call', call: { id: 'r1', name: 'report', input: emptyReport({ summary: 'did it' }) } });
    yield { type: 'done', usage: USAGE, finish: 'tool', providerTtftMs: null };
  });
  const worker = await workerOn(provider, { id: 'raw-openai' });
  const leg = async (): Promise<void> => { for await (const e of worker.send('do a thing')) expect(e.type).not.toBe('error'); };
  await leg();
  await worker.tune?.({ effort: 'high' });
  await leg();
  await worker.tune?.({ effort: null });
  await leg();
  expect(sent.map((r) => ('effort' in r ? r.effort : 'its own'))).toEqual(['its own', 'high', 'its own']);
});

it('starts what an open worker’s commands run with at the first of them, again only where that failed, and ends it at the close', async () => {
  const outputs: string[] = [], ECHO = 'echo "$MARK"';
  const done = vi.fn(), start = vi.fn(() => Promise.resolve({ env: { MARK: 'open' }, done })).mockRejectedValueOnce(new Error('no folder for its asks'));
  const worker = rawAdapter({ id: 'raw-ollama', model: 'stand-in', window: 100_000, quota: 'plan', open: () => commandsThenReport([ECHO, ECHO, ECHO], outputs) })
    .spawn({ ...rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') }), asYou: { start, first: () => Promise.resolve(false), asked: (_call, req) => Promise.resolve(req), ended: () => undefined } });
  expect(start).not.toHaveBeenCalled();
  for await (const e of worker.send('do a thing')) expect(e.type).not.toBe('error');
  expect(outputs).toEqual(['not run: no folder for its asks', 'open', 'open']);
  expect([start.mock.calls.length, done.mock.calls.length]).toEqual([2, 0]);
  await worker.close();
  expect(done).toHaveBeenCalledTimes(1);
});

const LOCAL = 'http://127.0.0.1:11434/v1';
const REPORTS: ToolCall = { id: 'r1', name: 'report', input: emptyReport({ summary: 'wrote it' }) };

// A local model had 4,000 tokens a round whatever its server said, so a long file never fit one call, and the cut was silent.
it('asks the window its local server says, and says a cap a round stopped at, then lets the model go on', async () => {
  const sent: ChatRequest[] = [];
  let window: number | null = null;
  const provider = { ...standInProvider(async function* (request): AsyncGenerator<StreamEvent> {
    const n = sent.push({ ...request, messages: [...request.messages] });
    // The server says its window once an answer is in (`auth.ts ollamaWindow`).
    window = 32_768;
    yield await Promise.resolve<StreamEvent>(n === 1 ? { type: 'delta', text: 'Writing src/big.ts: ' } : { type: 'tool_call', call: REPORTS });
    yield { type: 'done', usage: USAGE, finish: n === 1 ? 'length' : 'tool', providerTtftMs: null };
  }), windowSaid: () => window, local: { server: LOCAL, named: (model: string) => model } };
  const worker = await workerOn(provider);
  const events: WorkerEvent[] = [];
  for await (const e of worker.send('write a long file')) events.push(e);
  expect(sent.map((r) => r.maxOutputTokens)).toEqual([RAW.maxOutputTokens, 32_768]);
  expect(events.filter((e) => e.type === 'unmodeled')).toEqual([{ type: 'unmodeled', kind: 'output cap', text: CAPPED.said(RAW.maxOutputTokens) }]);
  expect(sent[1]?.messages.at(-1)).toEqual({ role: 'user', content: CAPPED.told });
  expect(events.at(-1)).toMatchObject({ type: 'output', output: { summary: 'wrote it' } });
});

/** A worker on a local server whose model answers once `heard` settles, saying `who` as its request goes. */
const localWorker = async (o: { readonly who: string; readonly model: string; readonly order: string[]; readonly heard?: Promise<void> }) => {
  const provider = { ...standInProvider(async function* (): AsyncGenerator<StreamEvent> {
    o.order.push(o.who);
    await o.heard;
    yield { type: 'tool_call', call: REPORTS };
    yield { type: 'done', usage: USAGE, finish: 'tool', providerTtftMs: null };
  }), local: { server: LOCAL, said: () => null, named: (model: string) => model.includes(':') ? model : `${model}:latest` } };
  return workerOn(provider, { model: o.model });
};
const legEvents = async (worker: Awaited<ReturnType<typeof localWorker>>, signal?: AbortSignal): Promise<WorkerEvent[]> => {
  const events: WorkerEvent[] = [];
  for await (const e of worker.send('do a thing', signal)) events.push(e);
  return events;
};

/** Three workers on one local server, the first holding its model until `answer` — the legs started after it ask next. */
const holding = async (models: readonly [string, string, string]) => {
  const turn = Promise.withResolvers<undefined>();
  const order: string[] = [];
  const [a, b, c] = await Promise.all([localWorker({ who: 'a', model: models[0], order, heard: turn.promise }), localWorker({ who: 'b', model: models[1], order }), localWorker({ who: 'c', model: models[2], order })]);
  const first = legEvents(a);
  await vi.waitFor(() => { expect(order).toEqual(['a']); });
  return { b, c, order, first, answer: () => { turn.resolve(undefined); } };
};

// Two conversations on one local model took it in turns request by request, each pushing the other's prompt out of the cache.
it('runs one leg at a time on a local model by the name its server reads, the waiting one saying so, another model at once', async () => {
  const { b, c, order, first, answer } = await holding(['qwen3:latest', 'qwen3', 'llama3:8b']);
  const [second, third] = [legEvents(b), legEvents(c)];
  expect((await third).at(-1)).toMatchObject({ type: 'output' });
  expect([order, b.waitsTurn?.()]).toEqual([['a', 'c'], true]);
  answer();
  const [one, two] = await Promise.all([first, second]);
  expect([order, b.waitsTurn?.()]).toEqual([['a', 'c', 'b'], false]);
  expect(two.slice(0, 2)).toEqual([{ type: 'retry', attempt: null, of: null, inMs: null, reason: WAITS_FOR_MODEL }, { type: 'unmodeled', kind: 'model turn', text: HAS_THE_MODEL }]);
  expect([one, two].map((events) => [events.filter((e) => e.type === 'retry').length, events.at(-1)?.type])).toEqual([[0, 'output'], [1, 'output']]);
});

// A raw worker's interrupt did nothing, so a stop never reached a leg waiting for the model.
it.each(['its signal', 'an interrupt'])('ends a leg stopped by %s while it waits for the model without sending it, and the model goes on to the next', async (by) => {
  const { b, c, order, first, answer } = await holding(['qwen3:8b', 'qwen3:8b', 'qwen3:8b']);
  const stop = new AbortController();
  const [stopped, next] = [legEvents(b, stop.signal), legEvents(c)];
  await vi.waitFor(() => { expect(b.waitsTurn?.()).toBe(true); });
  if (by === 'its signal') stop.abort();
  else await b.interrupt();
  expect(await stopped).toEqual([{ type: 'retry', attempt: null, of: null, inMs: null, reason: WAITS_FOR_MODEL }, { type: 'error', message: STOPPED_WAITING }]);
  answer();
  await Promise.all([first, next]);
  expect(order).toEqual(['a', 'c']);
});

it('gives the model back when a leg waiting for it is closed, so the next leg still runs', async () => {
  const { b, c, order, first, answer } = await holding(['qwen3:8b', 'qwen3:8b', 'qwen3:8b']);
  const waiting = b.send('do a thing')[Symbol.asyncIterator]();
  expect((await waiting.next()).value).toEqual({ type: 'retry', attempt: null, of: null, inMs: null, reason: WAITS_FOR_MODEL });
  await waiting.return?.(undefined);
  const next = legEvents(c);
  answer();
  expect((await next).at(-1)).toMatchObject({ type: 'output' });
  await first;
  expect(order).toEqual(['a', 'c']);
});

describe('a model server that says nothing while it loads', () => {
  /** A leg on a server whose model says its first word once `answer` is called, and every event it said so far. */
  const loading = async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const word = Promise.withResolvers<undefined>();
    let requests = 0;
    const worker = await workerOn({ ...standInProvider(async function* (_request, signal): AsyncGenerator<StreamEvent> {
      requests += 1;
      const cut = new Promise<true>((resolve) => { signal?.addEventListener('abort', () => { resolve(true); }, { once: true }); });
      if (await Promise.race([word.promise, cut]) === true) { yield { type: 'error', message: 'Request was aborted.', dropped: true, cause: { kind: 'offline' } }; return; }
      yield { type: 'tool_call', call: REPORTS };
      yield { type: 'done', usage: USAGE, finish: 'tool', providerTtftMs: null };
    }), slowToStart: true, local: { server: LOCAL, named: (model) => model, loaded: () => Promise.resolve(false) } });
    const events: WorkerEvent[] = [];
    const over = (async (): Promise<void> => { for await (const e of worker.send('do a thing')) events.push(e); })();
    await vi.advanceTimersByTimeAsync(0);
    return { worker, events, over, requests: () => requests, answer: () => { word.resolve(undefined); }, said: () => events.flatMap((e) => (e.type === 'retry' ? [e.reason] : [])) };
  };

  it('holds the leg on its one request however long it takes, saying what it waits on and for how long', async () => {
    const l = await loading();
    expect([l.worker.waitsTurn?.(), l.said()]).toEqual([true, []]);
    await vi.advanceTimersByTimeAsync(RAW.wordWaitFirstMs);
    expect(l.said()).toEqual([`${LOADS_FIRST} · 10 s so far`]);
    await vi.advanceTimersByTimeAsync(RAW.wordWaitEveryMs * 20);
    expect([l.said().length, l.said().at(-1)]).toEqual([21, `${LOADS_FIRST} · 20 min so far`]);
    expect([l.worker.waitsTurn?.(), l.requests()]).toEqual([true, 1]);
    l.answer();
    await l.over;
    expect([l.said().at(-1), l.events.filter((e) => e.type === 'retry' && e.again !== true).length, l.events.at(-1)?.type, l.worker.waitsTurn?.(), l.requests()]).toEqual([`${LOADS_FIRST} · its first word came after 20 min`, 1, 'output', false, 1]);
  });

  it('says nothing of a first word that comes at once', async () => {
    const l = await loading();
    l.answer();
    await l.over;
    expect([l.said(), l.events.at(-1)?.type]).toEqual([[], 'output']);
  });

  it('closes the request’s stream where the leg is left before its answer ends', async () => {
    let closed = 0;
    const stream = saidUntilFirst((async function* (): AsyncGenerator<StreamEvent> {
      await Promise.resolve();
      try { yield { type: 'delta', text: 'a' }; yield { type: 'delta', text: 'b' }; } finally { closed += 1; }
    })(), Promise.resolve(null));
    for await (const e of stream) { expect(e).toEqual({ type: 'delta', text: 'a' }); break; }
    expect(closed).toBe(1);
  });

  it('ends at once on an interrupt, in its own words and not as a network that dropped', async () => {
    const l = await loading();
    await l.worker.interrupt();
    await l.over;
    expect([l.events, l.worker.waitsTurn?.()]).toEqual([[{ type: 'error', message: 'stopped while it waited for the model’s first word' }], false]);
  });
});
