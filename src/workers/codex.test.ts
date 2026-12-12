// The one line that made a whole vendor unusable: the outcome was read off the relay, and the relay suppresses
// a structured report on purpose. Every properly finished run therefore looked like a run that produced nothing.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ThreadEvent, ThreadOptions } from '@openai/codex-sdk';
import type { SpawnOptions, Worker, WorkerEvent } from './adapter.js';
import { codexAdapterFor, finalTextOf, workerEvents } from './codex.js';
import { fireHook, rawSpawn, tempDir } from './fixture.js';
import { NO_REPORT_ERROR, parseWorkerOutput, type ReportContext } from './report.js';
import { VITEST_PASS } from '../harness/test-run-fixture.js';
import { unjailed } from './jail.js';
import { fromMessage, type Marks } from './claude-stream.js';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { HEADLESS_TURN } from './transcripts/headless-turn.js';
import { nativeWorkerEvents } from './native-heard.js';
import type { Notice } from '../providers/codex-app.js';
import { DEFAULT_CONFIG, ownCallsKept } from '../core/config.js';
import { ok } from '../core/result.js';
import { bootHarness } from '../harness/fixture.js';
import { arbiterOn } from '../harness/arbiter.js';
import { createCompiler } from '../harness/spec-expand.js';
import { createBeside } from '../harness/spec-beside.js';
import { tellRunning } from '../harness/tell-card.js';
import { parseSpec, splitSpec } from '../harness/spec.js';
import * as checks from '../harness/checks.js';
import * as paths from '../harness/spec-paths.js';
import * as childProcess from 'node:child_process';
import * as files from 'node:fs/promises';
import { promisify } from 'node:util';
import { codexPrintRun, codexRunUsage } from './print-run-codex.js';
import { cliSession } from '../evals/e162/arm-cli.js';
import { roomArgs } from './codex-room.js';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { CALLS_DIR, hookHash, hooksFileIn, UNHELD, UNMETERED } from './codex-hooks.js';
import { z } from 'zod';
import { HEAD_REFUSAL, keepingHead } from './head-guard.js';
import { taskConstraints } from './task-constraints.js';
import { isObject } from '../core/schema.js';
import * as catalogs from './codex-room-catalog.js';
import { codexTurn } from './codex-turn.js';
import { packsOf } from './packs.js';

vi.mock('node:child_process', async (real) => {
  const actual = await real<typeof import('node:child_process')>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});
vi.mock('node:fs/promises', async (real) => {
  const actual = await real<typeof import('node:fs/promises')>();
  return { ...actual, mkdtemp: vi.fn(actual.mkdtemp), readFile: vi.fn(actual.readFile), rm: vi.fn(actual.rm) };
});

// A JSONL run: two completed turns, a cached read included in input, and reasoning included in output.
const EXEC_JSON = [
  '{"type":"thread.started","thread_id":"019-run"}',
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"working"}}',
  '{"type":"turn.completed","usage":{"input_tokens":1000,"cached_input_tokens":800,"output_tokens":50,"reasoning_output_tokens":20}}',
  '{"type":"turn.started"}',
  '{"type":"turn.completed","usage":{"input_tokens":1400,"cached_input_tokens":1100,"cache_write_input_tokens":2,"output_tokens":60,"reasoning_output_tokens":30}}',
].join('\n');

describe('a plain writing run for E162', () => {
  it('sums every completed JSON turn once, without counting cached input or reasoning twice', () => {
    const onUsage = vi.fn();
    expect(codexRunUsage(EXEC_JSON, onUsage)).toBe(2512);
    expect(onUsage.mock.calls).toEqual([[[{ input: 1000, output: 50, cacheRead: 800, cacheWrite: 0 }, { input: 1400, output: 60, cacheRead: 1100, cacheWrite: 2 }]]]);
    expect(codexRunUsage('{"type":"turn.started"}\n')).toBeNull();
  });

  it('runs the writing flags and private environment on the CLI default effort, preserves partial usage, and leaves read-only alone', async () => {
    const child = new childProcess.ChildProcess();
    Object.defineProperty(child, 'stdin', { value: null });
    type Printed = Promise<{ stdout: string; stderr: string }> & { child: childProcess.ChildProcess };
    const launch = vi.fn<(bin: string, args: readonly string[], options: unknown) => Printed>(() => Object.assign(Promise.resolve({ stdout: EXEC_JSON, stderr: 'model: gpt-6.1-sol\nreasoning effort: high\n' }), { child }));
    const exec = vi.mocked(childProcess.execFile);
    Object.defineProperty(exec, promisify.custom, { configurable: true, value: launch });
    vi.mocked(files.mkdtemp).mockResolvedValue('/fixture/last');
    vi.mocked(files.readFile).mockResolvedValue('done');
    vi.mocked(files.rm).mockResolvedValue(undefined);
    const options = { cwd: '/fixture', line: 'make the change', model: 'gpt-6.1-sol', timeoutMs: 9000 };
    try {
      expect(await cliSession({ ...options, home: '/eval/private' }, 'codex')).toEqual({ done: true, text: 'done', error: '', tokens: 2512, legacyTokens: 2512, usd: null, touches: 0, models: ['gpt-6.1-sol'], effort: 'high', effortFrom: 'banner', usage: { input: 500, output: 110, cacheRead: 1900, cacheWrite: 2 } });
      expect(launch.mock.calls[0]?.slice(0, 2)).toEqual([
        '/opt/codex/bin/codex',
        ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'workspace-write', '--json', '-m', 'gpt-6.1-sol', '-o', '/fixture/last/last.txt', 'make the change'],
      ]);
      expect(launch.mock.calls[0]?.[2]).toMatchObject({ cwd: '/fixture', timeout: 9000, env: { BRIEFY_HOME: '/eval/private', PATH: process.env['PATH'] } });
      launch.mockImplementationOnce(() => Object.assign(Promise.reject(Object.assign(new Error('timed out'), { stdout: EXEC_JSON, stderr: '' })), { child }));
      expect(await cliSession(options, 'codex')).toMatchObject({ done: false, tokens: 2512, legacyTokens: 2512, error: 'timed out', effort: 'CLI default (not reported)' });
      expect(await codexPrintRun(options)).toEqual({ done: true, text: 'done', error: '' });
      expect(launch.mock.calls.at(-1)?.[1]).toEqual(['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '-m', 'gpt-6.1-sol', '-o', '/fixture/last/last.txt', 'make the change']);
      // A pinned effort is passed the way a room passes it, and the row says it was pinned, whatever the banner says.
      expect(await cliSession({ ...options, effort: 'max' }, 'codex')).toMatchObject({ effort: 'max', effortFrom: 'pinned' });
      expect(launch.mock.calls.at(-1)?.[1]).toContain('model_reasoning_effort="max"');
    } finally {
      Reflect.deleteProperty(exec, promisify.custom);
      exec.mockReset();
      vi.mocked(files.mkdtemp).mockReset();
      vi.mocked(files.readFile).mockReset();
      vi.mocked(files.rm).mockReset();
      vi.restoreAllMocks();
    }
  });
});

/** Each client the SDK was asked for, by what it was given. */
const made = vi.hoisted((): unknown[] => []);
const threads = vi.hoisted((): ThreadOptions[] => []);
const resumedThreads = vi.hoisted((): string[] => []);
/** Turns the fake thread has run, and what the next one waits on before it streams: a test holds a turn open with it. */
const holding = vi.hoisted((): { runs: number; until: Promise<void> | null } => ({ runs: 0, until: null }));
vi.mock('@openai/codex-sdk', () => ({
  Codex: class {
    constructor(o: unknown) {
      made.push(o);
    }
    startThread(options: ThreadOptions) {
      threads.push(options);
      const thread: { id: string | null; runStreamed(): Promise<{ events: AsyncIterable<ThreadEvent> }> } = {
        id: null,
        runStreamed() {
          this.id ??= 'saved-cli-thread';
          holding.runs += 1;
          const until = holding.until;
          return Promise.resolve({ events: (async function* () { await until; yield* streamed([message(REPORT)]); })() });
        },
      };
      return thread;
    }
    resumeThread(id: string, options: ThreadOptions) {
      resumedThreads.push(id);
      return { ...this.startThread(options), id };
    }
  },
}));
vi.mock('../providers/cli-bins.js', async (real) => ({ ...(await real<typeof import('../providers/cli-bins.js')>()), codexBinary: () => ({ ok: true, value: '/opt/codex/bin/codex' }) }));
vi.mock('./codex-room-catalog.js', async (real) => ({
  ...(await real<typeof import('./codex-room-catalog.js')>()),
  readRoomCatalog: vi.fn(() => Promise.resolve(ok('{"models":[{"slug":"gpt-6.1-sol","supports_reasoning_effort_updates":false}]}'))),
}));

/** Wider than any tail the pane draws, and narrower than the log one was cut from. */
const WIDE = 100;

it('reports failed process cleanup on the stream and rejects an awaited stop', async () => {
  const reason = 'Codex launcher did not confirm that its owned processes ended.';
  const turn = codexTurn(async function* () { yield await Promise.resolve<WorkerEvent>({ type: 'text', text: 'running' }); }, undefined, () => Promise.reject(new Error(reason)));
  const stopped = expect(turn.interrupt()).rejects.toThrow(reason);
  const seen = [];
  for await (const event of turn.events) seen.push(event);
  await stopped;
  expect(seen.flatMap((event) => event.type === 'error' ? [event.message] : [])).toEqual([reason]);
});

it('awaits SDK shutdown when interrupt is called from the event consumer', async () => {
  let ended = false;
  const turn = codexTurn(async function* (signal) {
    const stopped = new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve(); }, { once: true }); });
    yield { type: 'text', text: 'running' };
    await stopped;
    ended = true;
  });
  const seen: WorkerEvent[] = [];
  for await (const event of turn.events) {
    seen.push(event);
    await turn.interrupt();
    expect(ended).toBe(true);
  }
  expect(seen).toHaveLength(1);
});

const REPORT = JSON.stringify({
  kind: 'report',
  summary: 'Added the test and committed it on the task branch.',
  confidence: 0.9,
  files_touched: ['test.js'],
  done_when: [{ criterion: 'committed on the task branch', met: true, evidence: 'df32dc9' }],
  decisions: [],
  lessons: [],
  next: [],
  blockers: [],
});

const message = (text: string): ThreadEvent => ({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text } });

/** This SDK fixture supplies a report but no completion counter: keep the report and explicitly retain unknown spend. */
const unmeteredReport = async (worker: Worker, prompt: string): Promise<void> => {
  const events: WorkerEvent[] = [];
  for await (const event of worker.send(prompt)) events.push(event);
  expect(events).toEqual([{ type: 'error', message: 'Codex usage is unknown for this turn; its spend must not be treated as zero.' }, { type: 'output', output: parseWorkerOutput(REPORT) }]);
};

/** Everything one run produces, from the events the vendor would have streamed. */
const drain = async (events: readonly ThreadEvent[]): Promise<readonly WorkerEvent[]> => {
  const stream = async function* (): AsyncGenerator<ThreadEvent> {
    await Promise.resolve();
    yield* events;
  };
  const out: WorkerEvent[] = [];
  for await (const e of workerEvents(stream())) out.push(e);
  return out;
};

async function* streamed<T>(items: readonly T[]): AsyncGenerator<T> {
  await Promise.resolve();
  yield* items;
}

type Reply = { readonly result: string; readonly failure?: string | undefined; readonly warning?: string | undefined };

const sdkReply = (text: string | null, { result, failure, warning }: Reply): readonly ThreadEvent[] => [
  ...(warning === undefined ? [] : [{ type: 'item.completed' as const, item: { id: 'warning', type: 'error' as const, message: warning } }]),
  ...(text === null ? [] : [message(text)]), message(result),
  failure === undefined
    ? { type: 'turn.completed', usage: { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 } }
    : { type: 'turn.failed', error: { message: failure } },
];

const nativeReply = (text: string | null, { result, failure }: Reply): readonly Notice[] => [
  ...(text === null ? [] : [
    { method: 'item/started', params: { item: { type: 'agentMessage', id: 'spec', phase: 'commentary', text: '' } } },
    ...text.split('\n').map((line): Notice => ({ method: 'item/agentMessage/delta', params: { itemId: 'spec', delta: `${line}\n` } })),
    { method: 'item/completed', params: { item: { type: 'agentMessage', id: 'spec', phase: 'commentary', text: `${text}\n` } } },
  ]),
  ...(failure === undefined ? [] : [
    { method: 'item/started', params: { item: { type: 'agentMessage', id: 'report', phase: 'commentary', text: '' } } },
    { method: 'item/agentMessage/delta', params: { itemId: 'report', delta: result } },
  ]),
  { method: 'item/completed', params: { item: { type: 'agentMessage', id: 'report', phase: failure === undefined ? 'final_answer' : 'commentary', text: result } } },
  { method: 'turn/completed', params: { turn: { id: 'turn', status: failure === undefined ? 'completed' : failure === 'interrupted' ? 'interrupted' : 'failed', error: { message: failure } } } },
];

/** The same plain spec followed by a report, through each task adapter's ordinary event parser. */
async function* specReply(source: string, text: string | null, report?: ReportContext, reply: Reply = { result: REPORT }): AsyncGenerator<WorkerEvent> {
  const { result, failure } = reply;
  if (source === 'claude-code') {
    const marks: Marks = { costSoFar: 0, sessionId: '', context: null };
    const end = HEADLESS_TURN.find((m) => m.type === 'result' && m.subtype === 'success');
    if (end === undefined) throw new Error('no recorded result');
    const prose: SDKMessage[] = text === null ? [] : [{
      type: 'stream_event', uuid: '00000000-0000-0000-0000-000000000000', session_id: 'spec',
      parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    }];
    for (const m of [...prose, { ...end, structured_output: undefined, is_error: failure !== undefined, result: failure ?? result }]) yield* fromMessage(m, marks, report);
  } else if (source === 'codex-native') {
    yield* nativeWorkerEvents(streamed(nativeReply(text, reply)), { turnId: 'turn', model: null, before: null, report }, () => undefined);
  } else {
    yield* workerEvents(streamed(sdkReply(text, reply)), null, report);
  }
}

// The owner, 2026-10-23 (a call showed only once it had ended): the SDK's own `item.started` draws the call from its
// start, `item.updated` its last lines as they grow, and its end only the answer — as the app-server path does.
describe('a codex call on the SDK path, as it runs', () => {
  const running = (output: string): ThreadEvent => ({ type: 'item.updated', item: { id: 'c1', type: 'command_execution', command: 'npm test', aggregated_output: output, status: 'in_progress' } });
  it('is drawn from its start, its last lines while it runs, and its answer once at its end', async () => {
    const out = await drain([
      { type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'npm test', aggregated_output: '', status: 'in_progress' } },
      running('one\ntwo\n'),
      { type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'npm test', aggregated_output: 'one\ntwo\nok\n', exit_code: 0, status: 'completed' } },
      message(REPORT),
    ]);
    expect(out.map((e) => e.type)).toEqual(['tool', 'progress', 'result', 'output']);
    expect(out[1]).toEqual({ type: 'progress', id: 'c1', lines: ['one', 'two'] });
  });
});

describe('what codex finished with', () => {
  it.each(['claude-code', 'codex', 'codex-native'])('%s applies a report context at its final message', async (source) => {
    const context: ReportContext = { brief: 'current.signed' };
    const cases = [
      { result: 'Added retry handling.', report: context, expected: { type: 'output', source: 'final-message', output: { kind: 'report', brief: context.brief, summary: 'Added retry handling.' } } },
      { result: 'Added retry handling.', report: context, warning: 'Recovered tool error', expected: { type: 'output', source: 'final-message', output: { kind: 'report', brief: context.brief, summary: 'Added retry handling.' } } },
      { result: '{"summary":"Added retry handling"}', report: context, expected: { type: 'output', source: 'final-message', output: { kind: 'report', brief: context.brief } } },
      { result: REPORT, report: context, expected: { type: 'output', output: { kind: 'report', brief: context.brief, confidence: 0.9 } } },
      { result: 'I will now run the tests.', report: context, failure: 'interrupted', expected: { type: 'error', message: 'interrupted' } },
      { result: 'I will now run the tests.', report: context, failure: 'quota exhausted', expected: { type: 'error', message: 'quota exhausted' } },
      { result: '{"kind":"report","summary":"done","brief":"wrong.signed"}', report: context, expected: { type: 'output', output: { kind: 'report', brief: 'wrong.signed' } } },
      { result: REPORT, report: { ...context, checkpoint: true }, expected: { type: 'output', output: { kind: 'report' } } },
      { result: '{"kind":"report","summary":"done","brief":"wrong.signed"}', report: { ...context, checkpoint: true }, expected: { type: 'output', output: { kind: 'report', brief: 'wrong.signed' } } },
      { result: '{"summary":', report: context, expected: NO_REPORT_ERROR },
      { result: '', report: context, expected: NO_REPORT_ERROR },
      { result: 'Stopped with checks remaining.', report: { ...context, checkpoint: true }, expected: NO_REPORT_ERROR },
      { result: 'Here is the handoff:\n{"kind":"checkpoint","goal":"finish retries","remaining":["check uploads"]}', report: { ...context, checkpoint: true }, expected: { type: 'output', source: 'final-message', output: { kind: 'checkpoint', remaining: ['check uploads'] } } },
      { result: 'Added retry handling.', report: undefined, expected: NO_REPORT_ERROR },
    ];
    for (const { result, report, expected, failure, warning } of cases) {
      const events: WorkerEvent[] = [];
      for await (const event of specReply(source, null, report, { result, failure, warning })) events.push(event);
      expect(events.at(-1), result).toMatchObject(expected);
      if (warning !== undefined && source === 'codex') expect(events).toContainEqual({ type: 'error', message: warning });
      if (failure !== undefined) expect(events.filter((event) => event.type === 'output'), failure).toEqual([]);
      if (result === REPORT) expect(events.at(-1)).not.toHaveProperty('source');
    }
  });

  // 2026-12-08: no route's worker is asked for a spec of its own. A reply that still looks like one is prose.
  it.each(['claude-code', 'codex', 'codex-native'])('%s is asked for no spec: the floor is kept, a spec-shaped reply tells nothing, its report goes on', async (source) => {
    const repo = '/task';
    const line = 'Edit src/a.ts\nConstraint: only touch src/a.ts\nDone when: keep the public API';
    const ask = { taskId: '1', line, mode: 'implement' as const, cwd: repo, base: 'fork' };
    const h = bootHarness();
    h.store.ensureTask('1', line, 'implement');
    const listed = vi.spyOn(paths, 'pathsAt').mockResolvedValue(new Set(['src/a.ts']));
    vi.spyOn(checks, 'declaredChecks').mockResolvedValue({ checks: [], source: 'none', note: '' });
    const rungs = vi.fn(() => []);
    const size = vi.fn(() => Promise.resolve(ok('{"size":"small","nothing":""}')));
    const interrupt = vi.fn(() => ok('queued'));
    const told = new Map<string, string[]>();
    const beside = createBeside({
      told, killed: () => false, stop: () => undefined,
      tell: (id, text) => { tellRunning({ ...h, told, interrupt, between: () => true, steer: () => false }, id, text, 'briefy'); },
    });
    try {
      const compile = createCompiler({ ...h, repo, config: () => ownCallsKept(DEFAULT_CONFIG, repo, 'on'), rungs, nobodyAsked: () => false, judge: arbiterOn(size) });
      const kept = (await beside.compile(compile, ask)).brief;
      let output = null;
      for await (const event of specReply(source, 'Files: src/missing.ts\nAccept: WHEN asked, THE SYSTEM SHALL work\nInterface: none')) if (event.type === 'output') output = event.output;
      expect(output?.kind).toBe('report');
      expect(await beside.owed({ ...ask, line: kept }, { output, error: null })).toBeNull();
      expect(splitSpec(kept).spec).not.toContain('write your own short spec');
      expect([parseSpec(kept)?.files, parseSpec(kept)?.acceptance.map((a) => a.shall)]).toEqual([[], ['keep the public API']]);
      expect(h.store.task('1')).toMatchObject({ ok: true, value: { brief: kept } });
      expect(h.seen.filter((e) => e.type === 'task.compiled')).toEqual([
        expect.objectContaining({ taskId: '1', brief: kept, size: 'small', lessons: [] }),
      ]);
      expect([h.seen.filter((e) => e.type === 'task.told').length, told.size]).toEqual([0, 0]);
      expect([interrupt.mock.calls.length, listed.mock.calls.length, rungs.mock.calls.length, size.mock.calls.length]).toEqual([0, 0, 0, 0]);
    } finally {
      vi.restoreAllMocks();
      h.store.close();
    }
  });

  it('is read from the event, so a report survives being kept out of the conversation', () => {
    const said = finalTextOf(message(REPORT));
    expect(said).toBe(REPORT);
    expect(parseWorkerOutput(said ?? '')).not.toBeNull();
  });

  it('is whole, however long — the relay truncates, the outcome must not', () => {
    const long = JSON.stringify({ ...JSON.parse(REPORT), summary: 'x'.repeat(4000) });
    expect(finalTextOf(message(long))).toHaveLength(long.length);
  });

  it('is nothing at all for an event that is not a final message', () => {
    expect(finalTextOf({ type: 'turn.started' })).toBeNull();
    expect(finalTextOf({ type: 'item.completed', item: { id: 'i2', type: 'reasoning', text: 'thinking' } })).toBeNull();
  });

  it('ends a finished run with its report, not with "produced nothing"', async () => {
    const out = await drain([{ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'npm test', aggregated_output: '', exit_code: 0, status: 'completed' } }, message(REPORT)]);

    expect(out.at(-1)?.type).toBe('output');
    expect(out.filter((e) => e.type === 'error')).toHaveLength(0);
    // …and the JSON still never reaches the conversation as prose (§13, complaint 7).
    expect(out.filter((e) => e.type === 'text')).toHaveLength(0);
  });

  it('still says so when a run really produced nothing', async () => {
    const out = await drain([{ type: 'turn.started' }]);
    expect(out).toEqual([NO_REPORT_ERROR]);
    expect(NO_REPORT_ERROR.fault).toEqual({ what: 'The agent stopped without a report', why: 'It never said what it did, so its work could not be checked.', next: 'Send it again', fix: { again: true } });
  });

  // The plan's wave 6: the SDK's own words when `codex exec` quits are read where they are caught, into what failed,
  // why and what to do now — the words themselves kept whole for the store.
  it('says why its program quit, from its own last words, beside the SDK’s whole message', async () => {
    const quit = async (said: string): Promise<readonly WorkerEvent[]> => {
      const out: WorkerEvent[] = [];
      const thrown = async function* (): AsyncGenerator<ThreadEvent> { await Promise.resolve(); yield* []; throw new Error(said); };
      for await (const e of workerEvents(thrown())) out.push(e);
      return out;
    };
    const logged = 'Codex Exec exited with code 1: Reading prompt from stdin...\n2026-08-27T14:18:30.965025Z ERROR codex_models_manager::manager: failed to refresh available models: timeout waiting for child process to exit\n';
    expect(await quit(logged)).toEqual([{ type: 'error', message: logged, fault: { what: 'Codex stopped', why: 'Failed to refresh available models: timeout waiting for child process to exit.', next: 'Send it again', fix: { again: true } } }]);
    const ways = await Promise.all(['Codex Exec exited with code 1: Reading prompt from stdin...\n', 'Codex Exec exited with code 1: Reading prompt from stdin...\nline a\nline b'].map(quit));
    expect(ways.map((out) => (out[0]?.type === 'error' ? out[0].fault?.why : null))).toEqual(['Its program quit with code 1 before it answered.', 'Its program quit with code 1:\nline a\nline b']);
    // Anything else it threw is said as it came, with no fault to guess at.
    expect(await quit('spawn codex ENOENT')).toEqual([{ type: 'error', message: 'spawn codex ENOENT' }]);
  });
});

// Every call this adapter made reached the pane, and nothing any of them gave back did: the item carries the
// command *and* its output, and only the call half was ever read. A pane of calls with nothing under any of
// them cannot say what happened, only what was tried (P1, W1).
describe('what a call gave back', () => {
  const ran = (o: { readonly output: string; readonly exit: number; readonly status: 'completed' | 'failed' }): ThreadEvent => ({
    type: 'item.completed',
    item: { id: 'c1', type: 'command_execution', command: 'npm test', aggregated_output: o.output, exit_code: o.exit, status: o.status },
  });

  /** Just the result halves of a run: what each call gave back, in order. */
  const gaveOf = async (events: readonly ThreadEvent[]): Promise<readonly Extract<WorkerEvent, { type: 'result' }>[]> =>
    (await drain(events)).flatMap((e) => (e.type === 'result' ? [e] : []));

  it('is one line under the call it belongs to, by that call\'s own id', async () => {
    const out = await drain([ran({ output: '\n  874 tests / 160 files passed\nand more\n', exit: 0, status: 'completed' })]);
    // The tail is the first line that says anything; the lines are the last ones, as printed (T18 row 2).
    expect(out.flatMap((e) => (e.type === 'result' ? [e] : []))).toEqual([{ type: 'result', id: 'c1', tail: '874 tests / 160 files passed', ok: true, lines: ['  874 tests / 160 files passed', 'and more'] }]);
    // After its call, never before: a result whose call the pane has not drawn yet is dropped (`live-worker.ts`).
    expect(out.findIndex((e) => e.type === 'tool')).toBeLessThan(out.findIndex((e) => e.type === 'result'));
  });

  it('is capped, so a build log never becomes the pane', async () => {
    const [gave] = await gaveOf([ran({ output: 'x'.repeat(500), exit: 0, status: 'completed' })]);
    expect(gave?.tail.length).toBeLessThan(WIDE);
    expect(gave?.tail.endsWith('\u2026')).toBe(true);
  });

  it('says a command failed, off the item\'s own exit', async () => {
    expect(await gaveOf([ran({ output: 'error: 2 tests failed', exit: 1, status: 'failed' })])).toEqual([{ type: 'result', id: 'c1', tail: 'error: 2 tests failed', ok: false, lines: ['error: 2 tests failed'] }]);
  });

  it('carries the test run its whole output was, with the totals its first lines never reach (design #286 slice 9)', async () => {
    const [gave] = await gaveOf([ran({ output: VITEST_PASS, exit: 0, status: 'completed' })]);
    expect(gave?.tests).toEqual({ passed: 20, failed: 0, ms: 105, failures: [] });
    expect(gave?.lines.join('\n')).not.toContain('Tests  20 passed');
  });

  it('counts what a patch touched, and says nothing for a search that answers nothing', async () => {
    const patch: ThreadEvent = { type: 'item.completed', item: { id: 'f1', type: 'file_change', changes: [{ path: 'src/a.ts', kind: 'update' }, { path: 'src/b.ts', kind: 'add' }], status: 'completed' } };
    const search: ThreadEvent = { type: 'item.completed', item: { id: 'w1', type: 'web_search', query: 'a discriminated union' } };
    expect(await gaveOf([patch, search])).toEqual([{ type: 'result', id: 'f1', tail: '2 files', ok: true, lines: [] }]);
    // Both calls still reach the pane: the search simply has no answer of its own to put under it.
    expect((await drain([patch, search])).filter((e) => e.type === 'tool')).toHaveLength(2);
  });
});

describe('a codex worker (task row 83)', () => {
  it('keeps its thread and carries only that transcript into the next worker home before resuming', async () => {
    const cwd = await tempDir(), home = await tempDir(), nextHome = await tempDir(), linked = await tempDir();
    const options = { ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), vendorHome: home };
    const first = codexAdapterFor(null).spawn(options);
    expect(first.kept?.()).toBeNull();
    await unmeteredReport(first, 'inspect');
    const kept = first.kept?.();
    expect(kept).toEqual({ session: 'saved-cli-thread', cwd, home });
    if (kept === null || kept === undefined) throw new Error('thread was not kept');
    await first.close();
    const folder = join('sessions', '2026', '11', '09');
    const file = `rollout-2026-11-09-${kept.session}.jsonl`;
    mkdirSync(join(home, folder), { recursive: true });
    writeFileSync(join(home, folder, file), '{"type":"session_meta","payload":{"id":"saved-cli-thread"}}\n');
    writeFileSync(join(home, folder, 'another-thread.jsonl'), 'unrelated session\n');
    writeFileSync(join(linked, file), 'planted transcript\n');
    symlinkSync(linked, join(home, 'sessions', '000-linked'));
    const next = codexAdapterFor(null).spawn({ ...options, workerId: 'next-worker', vendorHome: nextHome, kept });
    try {
      expect(next.resumed).toBe(kept.session);
      await unmeteredReport(next, 'continue');
      expect(resumedThreads.at(-1)).toBe(kept.session);
      expect(next.kept?.()).toEqual({ ...kept, home: nextHome });
      expect(readFileSync(join(nextHome, folder, file), 'utf8')).toBe('{"type":"session_meta","payload":{"id":"saved-cli-thread"}}\n');
      expect(existsSync(join(nextHome, folder, 'another-thread.jsonl'))).toBe(false);
      expect(existsSync(join(nextHome, 'sessions', '000-linked'))).toBe(false);
    } finally { await next.close(); }
  });

  it.each([
    ['off', 'implement', 'workspace-write'], ['off', 'review', 'read-only'],
    ['seatbelt', 'implement', 'danger-full-access'], ['seatbelt', 'review', 'danger-full-access'],
    ['bwrap', 'implement', 'danger-full-access'], ['bwrap', 'review', 'danger-full-access'],
  ] as const)('starts %s/%s with sandbox %s, plugins/apps off and the vendor\'s own web search on', async (backend, mode, sandboxMode) => {
    const cwd = await tempDir();
    // Only the SDK configuration here; the pool/jail regressions exercise the real boundary.
    const jail = { ...unjailed(), backend };
    const worker = codexAdapterFor(null).spawn({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), mode, jail });
    await worker.close();
    expect(made.at(-1)).toMatchObject({ config: { allow_login_shell: false, features: { plugins: false, apps: false } } });
    expect(threads.at(-1)).toMatchObject({ sandboxMode, approvalPolicy: 'never', webSearchMode: 'live' });
    for (const resume of [false, true]) {
      expect(roomArgs({ projects: {}, trust: {}, version: '0.160.0', session: 'worker-shell', resume, approval: null })).toContain('allow_login_shell=false');
    }
  });
});

describe('a Codex worker’s plan-compatible model catalog', () => {
  it.each([false, true])('prepares the selected CLI before inference and keeps model, effort and resume=%s', async (resume) => {
    const cwd = await tempDir(), home = await tempDir();
    const read = vi.mocked(catalogs.readRoomCatalog).mockClear();
    const worker = codexAdapterFor(null).spawn({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), vendorHome: home, bin: '/selected/codex', model: 'gpt-6.1-sol', mode: 'review', ...(resume ? { resume: 'kept-thread' } : {}) });
    try {
      await worker.tune?.({ effort: 'high' });
      for (const prompt of ['inspect', 'continue']) {
        await unmeteredReport(worker, prompt);
      }
      expect(read).toHaveBeenCalledExactlyOnceWith('/selected/codex');
      expect(made.at(-1)).toMatchObject({ config: { model_catalog_json: catalogs.roomCatalogFile(home) } });
      expect(JSON.parse(readFileSync(catalogs.roomCatalogFile(home), 'utf8'))).toEqual({ models: [{ slug: 'gpt-6.1-sol', supports_reasoning_effort_updates: false }] });
      expect(threads.at(-1)).toMatchObject({ model: 'gpt-6.1-sol', modelReasoningEffort: 'high', sandboxMode: 'read-only' });
      if (resume) expect(worker.resumed).toBe('kept-thread');
    } finally { await worker.close(); }
  });

  // The packs reached Claude Code's workers alone (`--plugin-dir`); Codex reads `$CODEX_HOME/skills` as yours.
  it('finds the repo’s packs as skills of its home before its first turn', async () => {
    const home = await tempDir(), to = await tempDir();
    const { dirs } = await packsOf(['video'], { to });
    const worker = codexAdapterFor(null).spawn({ ...rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') }), vendorHome: home, packs: dirs });
    try {
      expect(existsSync(join(home, 'skills', 'briefy-video'))).toBe(false);
      await unmeteredReport(worker, 'cut the reel');
      expect(readFileSync(join(home, 'skills', 'briefy-video', 'make-reel', 'SKILL.md'), 'utf8')).toBe(readFileSync(join(to, 'video', 'skills', 'make-reel', 'SKILL.md'), 'utf8'));
    } finally { await worker.close(); }
  });

  it('does not start inference if the selected CLI cannot supply its catalog', async () => {
    vi.mocked(catalogs.readRoomCatalog).mockResolvedValueOnce({ ok: false, error: 'Could not check Codex’s model settings. Reopen the agent tab to retry.\nCatalog unreadable.' });
    const worker = codexAdapterFor(null).spawn({ ...rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') }), vendorHome: await tempDir() });
    onTestFinished(() => worker.close());
    const seen: WorkerEvent[] = [];
    for await (const event of worker.send('inspect')) seen.push(event);
    expect(seen).toEqual([{ type: 'error', message: 'Could not check Codex’s model settings. Resume the task to retry.\nCatalog unreadable.' }]);
    expect(worker.kept?.()).toBeNull();
  });
});

// The audit at 2e70869c (2026-11-16): this worker ran with approvals off and nothing asked the never-rules — only the jail
// stood in. Its calls now reach Codex's own PreToolUse hook, in the shapes CLI 0.166.0 sent a stand-in on 2026-11-16.
const PATCH = '*** Begin Patch\n*** Add File: note.txt\n+hi\n*** Update File: src/kept.ts\n@@\n-a\n+b\n*** End Patch\n';
const KEPT = 'Never touch src/kept.ts';
/** A worker spawned in its own home, its `forbid` composed as the pool composes a task worker's: the task's Constraint
 *  lines, then the HEAD guard. */
const heldWorker = async (o: { readonly forbid?: SpawnOptions['forbid'] } = {}): Promise<{ readonly home: string; readonly cwd: string; readonly ended: readonly string[]; readonly worker: ReturnType<ReturnType<typeof codexAdapterFor>['spawn']> }> => {
  const cwd = await tempDir(), home = await tempDir(), ended: string[] = [];
  const constraints = taskConstraints((brief) => Promise.resolve(brief.includes(KEPT) ? (file: string) => (file === 'src/kept.ts' ? KEPT : undefined) : null));
  await constraints.read('1', `Fix it\nConstraint: ${KEPT}`, 'HEAD');
  const forbid: SpawnOptions['forbid'] = o.forbid ?? keepingHead(cwd, constraints.holding(cwd, () => '1', () => null));
  return { home, cwd, ended, worker: codexAdapterFor(null).spawn({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow'), forbid }), vendorHome: home, ended: (id) => { ended.push(id); } }) };
};
/** A hooks file as Codex reads one: each event's groups, each group's handlers. */
const HOOKS_FILE = z.object({ hooks: z.record(z.string(), z.array(z.object({ hooks: z.array(z.record(z.string(), z.unknown())) }))) });
/** The handler the worker's hooks file declares for PreToolUse, and the events it declares at all. */
const callHook = (home: string): { readonly events: readonly string[]; readonly handler: Readonly<Record<string, unknown>> } => {
  const { hooks } = HOOKS_FILE.parse(JSON.parse(readFileSync(hooksFileIn(home), 'utf8')));
  return { events: Object.keys(hooks), handler: hooks['PreToolUse']?.[0]?.hooks[0] ?? {} };
};
const codexCall = (cwd: string, tool: string, input: unknown): Record<string, unknown> => ({ session_id: 's1', turn_id: 't1', transcript_path: join(cwd, 'rollout.jsonl'), cwd, hook_event_name: 'PreToolUse', model: 'gpt-6-astra', permission_mode: 'bypassPermissions', tool_name: tool, tool_input: input, tool_use_id: 'exec-1' });
const refusedWith = (reason: string): unknown => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
/** The launcher the last worker's SDK client was given: every Codex process of that worker runs through it. */
const lastScript = (): string => {
  const made0 = made.at(-1);
  return readFileSync(isObject(made0) && typeof made0['codexPathOverride'] === 'string' ? made0['codexPathOverride'] : '', 'utf8');
};

describe('a codex worker asks Briefy before every call', () => {
  it('writes its call hook into its own home, trusted by hash on the line every codex process of it runs', async () => {
    const { home, worker } = await heldWorker();
    try {
      const { events, handler } = callHook(home);
      expect(events).toEqual(['PreToolUse']);
      expect(String(handler['command'])).toContain(join(home, CALLS_DIR));
      const script = lastScript();
      expect(script).toContain('features.hooks=true');
      expect(script).toContain('features.unified_exec_tty=false');
      expect(script).toContain(`${realpathSync(join(home, 'hooks.json'))}:pre_tool_use:0:0`);
      expect(script).toContain(hookHash('PreToolUse', handler));
      expect(script).not.toContain('bypass-hook-trust');
      expect(codexAdapterFor(null).held?.(home)).toEqual([{ file: join(home, 'hooks.json') }]);
    } finally { await worker.close(); }
  });

  // 2026-11-16, CLI 0.166.0 on a stand-in: a trusted checkout's own `.codex/config.toml` set the worker's model, its
  // developer instructions and an MCP server it started; untrusted, Codex skipped the repo's AGENTS.md too.
  it('names its checkout untrusted, and carries the checkout’s instructions into its home before every turn', async () => {
    const { home, cwd, worker } = await heldWorker();
    try {
      const script = lastScript();
      expect(script).toContain(`projects={${JSON.stringify(cwd)} = {trust_level = "untrusted"}`);
      expect(script).toContain(`${JSON.stringify(realpathSync(cwd))} = {trust_level = "untrusted"}`);
      for (const words of ['Use tabs.', 'Use spaces.']) {
        writeFileSync(join(cwd, 'AGENTS.md'), `${words}\n`);
        await unmeteredReport(worker, 'go');
        expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toContain(words);
      }
    } finally { await worker.close(); }
  });

  it('is refused a switch of HEAD and a patch of a Constraint file, in the rule’s words, and lets the rest run', async () => {
    const { home, cwd, worker } = await heldWorker();
    try {
      const command = String(callHook(home).handler['command']);
      const answer = async (tool: string, input: unknown): Promise<unknown> => { const said = await fireHook(command, codexCall(cwd, tool, input)); return said === '' ? null : JSON.parse(said); };
      expect(await answer('Bash', { command: 'git checkout -b x' })).toEqual(refusedWith(`forbidden by rule: ${HEAD_REFUSAL}`));
      expect(await answer('apply_patch', { command: PATCH })).toEqual(refusedWith(`forbidden by rule: src/kept.ts is disallowed by the task’s Constraint: ${KEPT}`));
      expect(await answer('apply_patch', { command: 'no patch' })).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
      expect(await answer('Bash', { command: 'git status' })).toBeNull();
      expect(await answer('apply_patch', { command: PATCH.replace('src/kept.ts', 'src/free.ts') })).toBeNull();
    } finally { await worker.close(); }
  });

  // 2026-12-12, CLI 0.177.1 signed in: a write its Constraint forbade was refused, and its stream said nothing of it.
  it('tells the running turn of a call it refused, which Codex’s own stream never carries', async () => {
    const { home, cwd, worker } = await heldWorker();
    let open = (): void => undefined;
    holding.until = new Promise((done) => { open = done; });
    onTestFinished(() => { holding.until = null; open(); return worker.close(); });
    const runs = holding.runs, events: WorkerEvent[] = [];
    const sent = (async () => { for await (const e of worker.send('go')) events.push(e); })();
    await vi.waitFor(() => { expect(holding.runs).toBe(runs + 1); });
    const why = `forbidden by rule: src/kept.ts is disallowed by the task’s Constraint: ${KEPT}`;
    expect(JSON.parse(await fireHook(String(callHook(home).handler['command']), codexCall(cwd, 'apply_patch', { command: PATCH })))).toEqual(refusedWith(why));
    open();
    await sent;
    const [call, result] = events;
    expect(call).toEqual({ type: 'tool', id: 'exec-1', name: 'file_change', input: [{ path: join(cwd, 'note.txt') }, { path: join(cwd, 'src/kept.ts') }], parent: null });
    expect(result?.type === 'result' && result.id === 'exec-1' && !result.ok && [result.tail, ...result.lines].join('\n').includes(why)).toBe(true);
  });

  // 2026-11-18: signed-in CLI 0.166.0 calls live search `webrun`; the jailed replay receives the same payload.
  it.each([null, 'live search is disallowed'])('answers live search once with its rule’s decision: %s', async (reason) => {
    const forbid = vi.fn<SpawnOptions['forbid']>().mockReturnValue(reason);
    const { home, cwd, worker } = await heldWorker({ forbid });
    onTestFinished(() => worker.close());
    const input = { search_query: [{ q: 'site:iana.org "Example Domains"' }] };
    const said = await fireHook(String(callHook(home).handler['command']), codexCall(cwd, 'webrun', input));
    expect(forbid).toHaveBeenCalledExactlyOnceWith('webrun', input, 'exec-1');
    expect(said === '' ? null : JSON.parse(said)).toEqual(reason === null ? null : refusedWith(`forbidden by rule: ${reason}`));
  });

  // 2026-11-16, CLI 0.166.0 on a stand-in: a parent and its sub-agent made 5 requests, and the turn's totals said 3.
  it('refuses its own sub-agent the budget let through, since its spend would go unread, and gives its unit back', async () => {
    const { home, cwd, ended, worker } = await heldWorker();
    try {
      const said = await fireHook(String(callHook(home).handler['command']), codexCall(cwd, 'collaborationspawn_agent', { message: 'look around', task_name: 'probe' }));
      expect(JSON.parse(said)).toEqual(refusedWith(UNMETERED));
      expect(ended).toEqual(['exec-1']);
    } finally { await worker.close(); }
  });

  it('reads an item kind its SDK does not name as no call, and still ends the turn with its report', async () => {
    // Typed as an item the SDK names, holding at run time the kind CLI 0.166.0 streams.
    const collab = Object.assign({ id: 'c1', type: 'agent_message' as const, text: '' }, { type: 'collab_tool_call' });
    const events = await drain([{ type: 'item.started', item: collab }, { type: 'item.completed', item: collab }, message(REPORT)]);
    expect(events.map((e) => e.type)).toEqual(['output']);
  });

  it('refuses its turns, before any card, where it has no private home to hold its hook in', async () => {
    const onPermission = vi.fn(() => Promise.resolve('allow' as const));
    const worker = codexAdapterFor(null).spawn(rawSpawn({ cwd: await tempDir(), onPermission }));
    const said: WorkerEvent[] = [];
    for await (const event of worker.send('go')) said.push(event);
    await worker.close();
    expect(said.map((event) => event.type)).toEqual(['error']);
    expect(said[0]?.type === 'error' ? said[0].message : '').toContain(UNHELD);
    expect(onPermission).not.toHaveBeenCalled();
  });
});
