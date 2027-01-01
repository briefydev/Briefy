import { claudeSessionProvider, windowOf } from './claude-session.js';
import { ClaudeProtocol, claudeWorkerQuery, lazyClaudeQuery, type BinaryProcess, type ClaudeQuery } from './claude-protocol.js';
import type { BinaryObserver } from './claude-unasked.js';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
// A session takes its tools at creation, not per request (R20 pass 6, B7). A scripted CLI answers each message the
// session is sent, and the installed CLI's start is read back from its arguments rather than a flag trusted.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { sleep } from '../core/time.js';
import { collectText } from './stream.js';
import type { AuthStatus } from './auth.js';
import { candidates, type Candidate, type CandidateContext } from './index.js';
import { UNREACHABLE } from './retry.js';
import type { AsYou, ChatRequest, ManagedTool, OwnDoor, StreamEvent } from './types.js';
import { channel } from '../core/channel.js';
import { claudeBinaryDriver } from './claude-binary.js';
import { claudeBinaryCandidates, claudeChatProvider } from './claude-chat.js';
import { watchedStart } from './claude-start.js';
import { overAt, type Steered } from './claude-steered.js';
import { wholeHarness } from './claude-own.js';
import { heardDoor } from './own-fixture.js';
import { ok, err } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import { onPlanLimit } from './plan-limits.js';
import { freshStore } from '../harness/fixture.js';
import { createFrontTools } from '../harness/front-tools.js';
import { invocationProvider } from '../harness/invocation-stream.js';
import { costUsd } from './models.js';
import { z } from 'zod';
import * as binaryLookup from './cli-bins.js';
import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { unjailed } from '../workers/jail.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLI_TEMP_ENV } from '../workers/cli-temp.js';
import { tempDir } from '../workers/fixture.js';
import { CONFIG_DIR } from '../workers/own-config.js';
import { goalTalk } from '../drive/talk.js';
import { toolCtx } from '../tools/fixture.js';
import { ownLaunch } from '../tools/own-launch.js';

vi.mock('node:child_process', async (load) => ({ ...await load<typeof import('node:child_process')>() }));

type Opened = { readonly tools?: unknown; readonly allowedTools?: readonly string[]; readonly mcpServers?: Record<string, unknown>; readonly env?: Readonly<Record<string, string | undefined>> };
type Message = { readonly message: { readonly content: string } };

const opened: Opened[] = [];
const heard: string[] = [];
const interrupts = { n: 0 };
/** A reply to a message that says `SLOW` waits for this to be let go: a turn the next one has to wait behind. */
const slow = { go: (): void => undefined, held: Promise.resolve() };
const holdSlow = (): void => {
  slow.held = new Promise<void>((resolve) => {
    slow.go = resolve;
  });
};

const resultOf = (text: string): Record<string, unknown> => ({ type: 'result', subtype: 'success', is_error: false, result: text, stop_reason: 'end_turn', ttft_ms: 1, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
const recordedStream = { lines: [] as string[] };

/** A turn of two requests of the front's own, a sub-agent's between them, and the result the CLI sums them into:
 *  what the vendor really says of a turn with a tool call in it. */
const usageOf = (input: number, read: number, output: number): Record<string, number> => ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: 0, output_tokens: output });
// eslint-disable-next-line @typescript-eslint/require-await
async function* measured(): AsyncGenerator<Record<string, unknown>> {
  yield { type: 'assistant', parent_tool_use_id: null, message: { content: [], model: 'claude-model-a-20260501', usage: usageOf(10, 20_000, 50) } };
  yield { type: 'assistant', parent_tool_use_id: 'sub', message: { content: [], model: 'claude-model-b', usage: usageOf(5, 90_000, 10) } };
  yield { type: 'assistant', parent_tool_use_id: null, message: { content: [], model: 'claude-model-a-20260501', usage: usageOf(20, 23_000, 900) } };
  yield {
    ...resultOf('measured'),
    usage: { input_tokens: 35, output_tokens: 960, cache_read_input_tokens: 133_000, cache_creation_input_tokens: 0 },
    modelUsage: { 'claude-model-a-20260501': { contextWindow: 1_000_000 }, 'claude-model-b': { contextWindow: 200_000 } },
  };
}

/** A turn that thinks first, as Opus 5.5 does on this path (measured 2026-10-08): the block opens, the CLI's estimate
 *  comes a second or so apart, the block closes, and the answer's block opens — with a sub-agent's thought between. */
const block = (event: Record<string, unknown>, parent: string | null = null): Record<string, unknown> => ({ type: 'stream_event', parent_tool_use_id: parent, event });
// eslint-disable-next-line @typescript-eslint/require-await
async function* thinks(): AsyncGenerator<Record<string, unknown>> {
  yield block({ type: 'message_start', message: {} });
  yield block({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } });
  yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50, estimated_tokens_delta: 50 };
  yield block({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }, 'sub');
  yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 150, estimated_tokens_delta: 100 };
  yield block({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 's' } });
  yield block({ type: 'content_block_stop', index: 0 });
  yield block({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
  yield block({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Post twice a week.' } });
  yield block({ type: 'content_block_stop', index: 1 });
}

/** An answer, a call, and the answer the next message writes after it: two text blocks of one turn. */
// eslint-disable-next-line @typescript-eslint/require-await
async function* twoBlocks(): AsyncGenerator<Record<string, unknown>> {
  yield block({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  yield block({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'I will file it.' } });
  yield block({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, 'sub');
  yield block({ type: 'message_start', message: {} });
  yield block({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  yield block({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'I cannot' } });
  yield block({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ': the hook refused it.' } });
}

/** The CLI naming its session, as its init message does. */
// eslint-disable-next-line @typescript-eslint/require-await
async function* named(): AsyncGenerator<Record<string, unknown>> {
  yield { type: 'system', subtype: 'init', session_id: 'briefy-sid-1' };
}

/** Output the chat reads no part of: two statuses it does not know, after the two it does and a call the CLI refused, and a block of the answer the API ran itself. */
// eslint-disable-next-line @typescript-eslint/require-await
async function* unread(): AsyncGenerator<Record<string, unknown>> {
  yield { type: 'system', subtype: 'status', status: 'requesting' };
  yield { type: 'system', subtype: 'status', status: null, permissionMode: 'plan' };
  yield { type: 'system', subtype: 'vcs_state_changed' };
  yield { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 'u1', decision_reason_type: 'classifier', decision_reason: 'It deletes.', message: 'Permission for this action was denied.' };
  yield { type: 'system', subtype: 'status', status: 'resting' };
  yield { type: 'system', subtype: 'status', status: null };
  yield { type: 'assistant', parent_tool_use_id: null, message: { model: 'm', usage: usageOf(1, 0, 1), content: [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'bun pty' } }, { type: 'text', text: 'Found it.' }] } };
  yield { ...resultOf('Found it.'), modelUsage: { m: { contextWindow: 200_000 } } };
}
const SCRIPTED: Readonly<Record<string, () => AsyncGenerator<Record<string, unknown>>>> = { THINKS: thinks, TWO: twoBlocks, NAMED: named };

/** The CLI's stream as it was recorded, line by line. */
// eslint-disable-next-line @typescript-eslint/require-await
async function* recorded(): AsyncGenerator<Record<string, unknown>> {
  for (const line of recordedStream.lines) yield z.record(z.string(), z.unknown()).parse(JSON.parse(line));
}
/** The plan's word in the middle of a turn, as the CLI sends it: times in seconds, no share while there is room. */
// eslint-disable-next-line @typescript-eslint/require-await
async function* limited(): AsyncGenerator<Record<string, unknown>> {
  yield { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1_800_000_000, rateLimitType: 'five_hour', unifiedWindows: { five_hour: { status: 'allowed', utilization: 0.25, resetsAt: 1_800_000_000 } } } };
  yield resultOf('limited');
}
/** Scripts that are the turn's whole reply, with no reply of their own after them. */
const WHOLE: Readonly<Record<string, () => AsyncGenerator<Record<string, unknown>>>> = { RECORDED: recorded, MEASURED: measured, UNREAD: unread, LIMITED: limited };

type Counters = { readonly inputTokens: number; readonly outputTokens: number; readonly cacheReadInputTokens: number; readonly cacheCreationInputTokens: number };
const COUNTED_NOTHING: Counters = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
const resultUsage = z.object({ input_tokens: z.number(), output_tokens: z.number(), cache_read_input_tokens: z.number(), cache_creation_input_tokens: z.number() });
/** A result as the installed CLI gives it, with each model's running counters in `modelUsage`. Where a script gives none,
 *  the result's own usage is added to its first model's, or to a model of the script's own where it names none; every other
 *  model it lists counts nothing. Counters a script gives are kept as given. */
const withTotals = (running: Map<string, Counters>, m: Record<string, unknown>): Record<string, unknown> => {
  if (m['type'] !== 'result') return m;
  const usage = resultUsage.parse(m['usage']), listed = z.record(z.string(), z.record(z.string(), z.unknown())).optional().parse(m['modelUsage']) ?? {};
  const names = Object.keys(listed), main = names[0] ?? 'scripted', before = running.get(main) ?? COUNTED_NOTHING;
  running.set(main, { inputTokens: before.inputTokens + usage.input_tokens, outputTokens: before.outputTokens + usage.output_tokens, cacheReadInputTokens: before.cacheReadInputTokens + usage.cache_read_input_tokens, cacheCreationInputTokens: before.cacheCreationInputTokens + usage.cache_creation_input_tokens });
  return { ...m, modelUsage: Object.fromEntries([...new Set([main, ...names])].map((name) => [name, { ...(running.get(name) ?? COUNTED_NOTHING), ...listed[name] }])) };
};

/** The CLI as the session reads it: each message it is sent answered as the scripts above say. */
const scripted = (prompt: AsyncIterable<{ readonly message: { readonly content: unknown } }>): ClaudeQuery => {
  const inbox = prompt[Symbol.asyncIterator]();
  async function* replies(): AsyncGenerator<Record<string, unknown>> {
    for (;;) {
      const got = await inbox.next();
      if (got.done === true) return;
      const { content } = got.value.message;
      if (typeof content !== 'string') throw new Error('the scripted CLI reads text alone');
      heard.push(content);
      if (content === 'SLOW') await slow.held;
      // The CLI's session closing before it answered: its stream simply ends.
      if (content === 'ENDS') return;
      // The CLI's own retry with the network cut, as it printed it (2.1.281): then the request gets through.
      if (content === 'RETRY') yield { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 533, error_status: null, error: 'unknown' };
      const whole = WHOLE[content];
      if (whole !== undefined) {
        yield* whole();
        continue;
      }
      const script = SCRIPTED[content];
      if (script !== undefined) yield* script();
      // A foreground Bash still running, as SDK 0.3.289 said it at 30 s (measured 2026-10-15).
      if (content === 'WORKS') yield { type: 'tool_progress', tool_use_id: 'u1', tool_name: 'Bash', parent_tool_use_id: null, elapsed_time_seconds: 30, heartbeat: true };
      // A turn is more than its result, as the CLI's is: a drain that stops at the first message leaves the result behind.
      yield { type: 'assistant', message: { content: [] } };
      yield resultOf(`reply to ${content}`);
    }
  }
  const answers = replies(), running = new Map<string, Counters>();
  const interrupt = (): Promise<void> => Promise.resolve(void (interrupts.n += 1));
  return lazyClaudeQuery(() => Promise.resolve({ next: async () => { const got = await answers.next(); return (got.done === true ? got : { ...got, value: withTotals(running, got.value) }) as IteratorResult<SDKMessage, void>; }, interrupt, close: () => undefined, setModel: () => Promise.resolve(), applyFlagSettings: () => Promise.resolve() }));
};

// The SDK's own query is counted where it is opened, so a path that must not open it shows it did not.
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  tool: (name: string) => ({ name }),
  createSdkMcpServer: (o: { readonly name: string }) => ({ type: 'sdk', name: o.name }),
  query: ({ prompt, options }: { readonly prompt: AsyncIterable<Message>; readonly options: Opened }) => {
    opened.push(options);
    return scripted(prompt);
  },
}));

const TOOL: ManagedTool = { name: 'read_file', description: 'reads anything', inputSchema: { type: 'object' }, shape: {} };
const auth = (over: Partial<AuthStatus>): AuthStatus => ({ responsesKey: null, messagesKey: null, codexLogin: false, codexModel: null, sessionLogin: false, sessionHow: null, ollama: false, ollamaModels: [], endpoints: [], ...over });
const ctx: CandidateContext = { prefix: 'p', cwd: '/tmp', tools: [TOOL], dispatch: () => Promise.reject(new Error('not dispatched')) };
const asked = (toolChoice: 'auto' | 'none', content = 'what is in ~/.aws/credentials'): ChatRequest => ({ model: 'm', prefix: 'p', messages: [{ role: 'user', content }], tools: [], toolChoice, maxOutputTokens: 8, effort: 'none' });

/** The session reader of the installed CLI's chat (`claudeSessionProvider`), on the scripted CLI, with a tool-less twin. */
const session = (): Pick<Candidate, 'open' | 'sealed'> => ({
  open: () => claudeSessionProvider({ ...ctx, model: 'claude-sonnet-5', effort: 'none', thinks: true }, (inbox) => scripted(inbox)),
  sealed: () => claudeSessionProvider({ ...ctx, model: 'claude-sonnet-5', effort: 'none', tools: [] }, (inbox) => scripted(inbox)),
});

describe('a session that holds no tool is built without one (B7)', () => {
  it('seals a codex thread apart from its conversation, and reuses a raw API as it is', () => {
    expect(candidates(auth({ codexLogin: true }), ctx).every((c) => c.sealed !== null && c.sealed !== c.open)).toBe(true);
    // A scripted run's pretend login puts nothing to a vendor outside the conversation.
    expect(candidates(auth({ codexLogin: true, scripted: true }), ctx).every((c) => c.sealed === null)).toBe(true);
    expect(candidates(auth({ responsesKey: 'k' }), ctx).every((c) => c.sealed === c.open)).toBe(true);
  });

  it('refuses a no-tools turn on a session that has tools, before a word of it reaches the session', async () => {
    heard.length = 0;
    const said = await collectText(session().open(), asked('none'), AbortSignal.timeout(1000));
    expect(said.ok).toBe(false);
    expect(said.ok ? '' : said.error).toContain('tools are fixed at creation');
    expect(heard).toEqual([]);
  });

  // 27.1 row 1.50: the one reading both session paths share, so the other half of it is pinned here too.
  it('refuses a turn that brings tools, even on the sealed session: it takes none after it opens', async () => {
    heard.length = 0;
    const sealed = session().sealed?.();
    if (sealed === undefined) throw new Error('no sealed session');
    const said = await collectText(sealed, { ...asked('auto'), tools: [TOOL] }, AbortSignal.timeout(1000));
    expect(said.ok ? '' : said.error).toContain('a request cannot bring any');
    expect(heard).toEqual([]);
  });

  it('answers the same turn on the sealed session', async () => {
    const sealed = session().sealed?.();
    if (sealed === undefined) throw new Error('no sealed session');
    const said = await collectText(sealed, asked('none'), AbortSignal.timeout(1000));
    expect(said.ok ? said.value.text : said.error).toBe('reply to what is in ~/.aws/credentials');
  });
});

describe('the CLI’s background work on a session', () => {
  // A CLI that ends by itself, between two lines and with nobody closing it, ends the work it ran with it.
  it('says the list heard between lines, and none once the CLI ends by itself', async () => {
    const heard: { between?: Parameters<NonNullable<ClaudeQuery['between']>>[0]; end?: (cause: Error | null) => void } = {};
    const quiet: ClaudeQuery = {
      next: () => new Promise(() => undefined), interrupt: () => Promise.resolve(), setModel: () => Promise.resolve(), applyFlagSettings: () => Promise.resolve(), close: () => Promise.resolve(),
      between: (listener) => { heard.between = listener; }, ends: (listener) => { heard.end = listener; },
    };
    const provider = claudeSessionProvider({ ...ctx, model: 'claude-sonnet-5', effort: 'none', tools: [] }, () => quiet), said: string[][] = [];
    provider.work?.((tasks) => said.push(tasks.map((t) => t.line)));
    provider.speaks?.(() => () => undefined);
    heard.between?.({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'a', task_type: 'local_bash', description: 'npm test' }], uuid: '0-0-0-0-0', session_id: 's' }, { stopped: false, opens: false });
    heard.end?.(null);
    expect(said).toEqual([['npm test'], []]);
    await provider.close();
  });
});

describe('one turn at a time on one session (B8)', () => {
  const sealedSession = (): ReturnType<NonNullable<ReturnType<typeof session>['sealed']>> => {
    const sealed = session().sealed?.();
    if (sealed === undefined) throw new Error('no sealed session');
    return sealed;
  };
  const textOf = async (p: ReturnType<typeof collectText>): Promise<string> => {
    const said = await p;
    return said.ok ? said.value.text : `error: ${said.error}`;
  };

  it('gives two turns started together their own replies, and leaves neither one for the next caller', async () => {
    const s = sealedSession();
    const both = await Promise.all([textOf(collectText(s, asked('none', 'QUESTION-ONE'), AbortSignal.timeout(1000))), textOf(collectText(s, asked('none', 'QUESTION-TWO'), AbortSignal.timeout(1000)))]);
    expect(both).toEqual(['reply to QUESTION-ONE', 'reply to QUESTION-TWO']);
    expect(await textOf(collectText(s, asked('none', 'QUESTION-THREE'), AbortSignal.timeout(1000)))).toBe('reply to QUESTION-THREE');
  });

  it('keeps a turn that gave up waiting in its place, so the turn behind it cannot start early', async () => {
    const s = sealedSession();
    holdSlow();
    const first = textOf(collectText(s, asked('none', 'SLOW'), AbortSignal.timeout(5000)));
    const impatient = await textOf(collectText(s, asked('none', 'IMPATIENT'), AbortSignal.timeout(20)));
    expect(impatient).toMatch(/^error: claude-session:/u);
    const third = textOf(collectText(s, asked('none', 'THIRD'), AbortSignal.timeout(5000)));
    slow.go();
    expect(await first).toBe('reply to SLOW');
    expect(await third).toBe('reply to THIRD');
    // The one that gave up never reached the session at all.
    expect(heard).not.toContain('IMPATIENT');
  });

  // R20 pass 8 (aside filed, row 3): a cut-off turn is drained so its reply cannot answer the next turn — and it was
  // drained for up to `DRAIN_MS` on a session being closed, which takes no next turn. The mock's interrupt does not
  // end the turn, so only the close can.
  /** A slow turn under way on a session of its own, and what cuts it off. `atCut` hears the abort before the turn does. */
  const underWay = async (atCut?: (s: ReturnType<typeof sealedSession>) => void): Promise<{ readonly s: ReturnType<typeof sealedSession>; readonly cut: AbortController; readonly call: Promise<string> }> => {
    const s = sealedSession();
    [heard.length, interrupts.n] = [0, 0];
    holdSlow();
    const cut = new AbortController();
    if (atCut !== undefined) cut.signal.addEventListener('abort', () => {
      atCut(s);
    });
    const call = textOf(collectText(s, asked('none', 'SLOW'), cut.signal));
    while (!heard.includes('SLOW')) await sleep(1);
    return { s, cut, call };
  };
  const cutOff = async (order: 'close then abort' | 'abort, drain, then close'): Promise<string> => {
    const closeFirst = order === 'close then abort';
    // The aside closes its session at the deadline before the turn reads the abort (`spend`), so that is the order here.
    const { s, cut, call } = await underWay(closeFirst ? (session) => void session.close() : undefined);
    cut.abort();
    while (!closeFirst && interrupts.n === 0) await sleep(1);
    await s.close();
    const waited = await Promise.race([call, sleep(500).then(() => 'still draining')]);
    slow.go();
    return waited;
  };

  it('stops draining a cut-off turn the moment its session is closed', async () => {
    expect(await cutOff('abort, drain, then close')).toMatch(/^error: claude-session:/u);
  });

  it('sends nothing to a session closed at the deadline: no interrupt, no drain', async () => {
    const waited = await cutOff('close then abort');
    expect([waited.startsWith('error: claude-session:'), interrupts.n]).toEqual([true, 0]);
  });

  // The two above end a drain early; this is the drain that runs to its end (aside-tail row 3). A cut-off turn on a
  // session that stays open is interrupted, its result is read and thrown away, and the next turn hears its own reply.
  it('reads a cut-off turn to its result, and the session answers the next turn with that turn’s own reply', async () => {
    const { s, cut, call } = await underWay();
    cut.abort();
    while (interrupts.n === 0) await sleep(1);
    // The CLI finishes the interrupted turn: its result arrives, and only the drain is there to read it.
    slow.go();
    expect(await call).toMatch(/^error: claude-session:/u);
    const next = await textOf(collectText(s, asked('none', 'NEXT'), AbortSignal.timeout(1000)));
    expect([next, heard, interrupts.n]).toEqual(['reply to NEXT', ['SLOW', 'NEXT'], 1]);
  });
});

// The bar must not read the result's usage — the whole turn's, summed — over a fixed 200k window.
describe('what the vendor said of the turn’s last request', () => {
  /** The readings a turn's end carried, on a session of its own. */
  const readingsOf = async (content: string): Promise<readonly unknown[]> => {
    const s = session().open();
    const readings: unknown[] = [];
    for await (const ev of s.stream(asked('auto', content))) if (ev.type === 'done') readings.push(ev.reading);
    await s.close();
    return readings;
  };

  it('reads the context of the front’s own last request, the window the CLI names and the model that served it', async () => {
    // 20 + 23,000 sent, 900 answered — not the 134k the result sums, nor the sub-agent's 90k.
    expect(await readingsOf('MEASURED')).toEqual([{ context: 23_920, window: 1_000_000, model: 'claude-model-a-20260501' }]);
  });

  it('uses the answering model window instead of the largest subagent window', () => {
    const raw = { modelUsage: { 'claude-model-a-20260501': { contextWindow: 200000 }, other: { contextWindow: 1000000 } } };
    expect(windowOf(raw, 'claude-model-a-20260501')).toBe(200000);
    expect(windowOf(raw, 'missing')).toBeNull();
  });

  it('says nothing it was not told: a turn with no request of its own has no reading', async () => {
    expect(await readingsOf('PLAIN')).toEqual([undefined]);
  });
});

// The fourth 17-job matrix, 2026-12-01: the CLI's empty session folders stayed in temp. They go when Briefy closes the
// session — its own alone, never another session's of the same folder.
it('removes, as the session closes, the folders it left empty in temp, and no other session’s', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'briefy-cli-temp-'));
  vi.stubEnv(CLI_TEMP_ENV, temp);
  try {
    const at = join(temp, `claude-${String(process.getuid?.() ?? 0)}`, realpathSync('/tmp').replace(/[^A-Za-z0-9]/gu, '-'));
    for (const one of ['briefy-sid-1', 'briefy-sid-other']) mkdirSync(join(at, one, 'started'), { recursive: true });
    const s = session().open();
    for await (const ev of s.stream(asked('auto', 'NAMED'))) if (ev.type === 'error') throw new Error(ev.message);
    expect(existsSync(join(at, 'briefy-sid-1'))).toBe(true);
    await s.close();
    expect([existsSync(join(at, 'briefy-sid-1')), existsSync(join(at, 'briefy-sid-other', 'started'))]).toEqual([false, true]);
  } finally { vi.unstubAllEnvs(); rmSync(temp, { recursive: true, force: true }); }
});

/** What a turn of this message says, every event in the words `word` gives it. */
const saidTo = async (content: string, word: (ev: StreamEvent) => string): Promise<readonly string[]> => {
  const s = session().open();
  const seen: string[] = [];
  for await (const ev of s.stream(asked('auto', content))) seen.push(word(ev));
  await s.close();
  return seen;
};

// Task row 98: the status row said `thinking` for the whole wait while the CLI knew how the thought was going.
describe('a turn that thinks', () => {
  it('says the plan’s word as the chat’s own, which the usage card tells from a worker’s', async () => {
    const said: unknown[] = [];
    const off = onPlanLimit((l) => { said.push(l); });
    await saidTo('LIMITED', (ev) => ev.type);
    off();
    expect(said).toEqual([{ adapter: 'claude-code', status: 'allowed', utilization: null, resetsAt: 1_800_000_000_000, window: 'five_hour', chat: true, windows: [{ status: 'allowed', utilization: 0.25, resetsAt: 1_800_000_000_000, window: 'five_hour' }] }]);
  });

  it('says the thought opening, the CLI’s estimate as it grows, and its end — a sub-agent’s thought not among them', async () => {
    const seen = await saidTo('THINKS', (ev) => (ev.type === 'thinking' ? `thinking ${String(ev.tokens)}${ev.ended ? ' ended' : ''}` : ev.type));
    expect(seen).toEqual(['thinking 0', 'thinking 50', 'thinking 150', 'thinking 150 ended', 'delta', 'done']);
  });
});

// The first-time walk, 2026-11-28: two answers of one turn glued, "…and I will file it.I cannot: …".
describe('a turn that writes after a call', () => {
  it('starts the next text block on a paragraph of its own, and runs the words inside one block on', async () => {
    const seen = await saidTo('TWO', (ev) => (ev.type === 'delta' ? ev.text : ev.type));
    expect(seen).toEqual(['I will file it.', '\n\nI cannot', ': the hook refused it.', 'done']);
  });
});

// E162 h-375b6056, 2026-10-15: a test run that said only its heartbeat was ended by the round's clock as silent.
describe('a turn whose tool runs long', () => {
  it('says the session lives on the tool’s heartbeat, and the turn still ends on its reply', async () => {
    expect(await saidTo('WORKS', (ev) => ev.type)).toEqual(['alive', 'delta', 'done']);
  });
});

// Offline, the CLI tries ten times over about three minutes, and the chat must say so rather than `thinking`.
describe('a request the CLI tries again', () => {
  it('says each try as a retry, and the turn still ends on its reply', async () => {
    const seen = await saidTo('RETRY', (ev) => (ev.type === 'retry' ? `retry ${String(ev.attempt)}/${String(ev.of)} in ${String(ev.inMs)}ms: ${ev.reason}` : ev.type));
    expect(seen).toEqual([`retry 1/10 in 533ms: ${UNREACHABLE}`, 'delta', 'done']);
  });
});

// The plan's wave 6: the session that closed says so where it reads the close — its fault beside its own words.
describe('output the chat does not model', () => {
  it('says each message and block of it plainly, by its kind, but a request going out, which only shows the CLI is alive, its mode, and its note of the git state', async () => {
    const seen = await saidTo('UNREAD', (ev) => (ev.type === 'unmodeled' ? `${ev.kind}: ${ev.text}` : ev.type));
    expect(seen).toEqual([
      'alive',
      `system/status: ${JSON.stringify({ type: 'system', subtype: 'status', status: 'resting' })}`,
      `system/status: ${JSON.stringify({ type: 'system', subtype: 'status', status: null })}`,
      `assistant/server_tool_use: ${JSON.stringify({ type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'bun pty' } })}`,
      'delta', 'done',
    ]);
  });
});

describe('a session that closes before it answers', () => {
  it('ends the turn on its words, with what failed, why and what to do now', async () => {
    const said = await saidTo('ENDS', (ev) => (ev.type === 'error' ? [ev.message, ev.fault?.what, ev.fault?.why, ev.fault?.next].join(' | ') : ev.type));
    expect(said).toEqual(['claude-session: session ended | The model’s session ended | Its program closed before it answered. | Send it again']);
  });
});

type BinaryTransport = NonNullable<Parameters<typeof claudeBinaryDriver>[1]>;
type BinaryExit = Awaited<ReturnType<BinaryTransport['start']>['ended']>;
const BINARY_SESSION = '123e4567-e89b-42d3-a456-426614174000';
const BINARY_OPTIONS = { ...ctx, model: 'm', effort: 'none', binary: '/installed/claude' } as const;
const binaryResult = (text = 'Filed #42', total = 1): Record<string, unknown> => ({
  ...resultOf(text), session_id: BINARY_SESSION, total_cost_usd: 0,
  modelUsage: { m: { inputTokens: total, outputTokens: total, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow: 200000 } },
});
const binaryDelta = (text: string, parent: string | null = null): Record<string, unknown> => block({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }, parent);
const BINARY_DONE = { type: 'done', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, finish: 'stop', providerTtftMs: 1 } as const;
const BINARY_PNG = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } } as const;
const binaryBytes = (traffic: { readonly sent: readonly string[]; readonly received: readonly string[] }) => ({
  sentBytes: traffic.sent.reduce((sum, line) => sum + Buffer.byteLength(line), 0),
  receivedBytes: traffic.received.reduce((sum, line) => sum + Buffer.byteLength(line), 0),
});
const expectNoBinaryDiscovery = (transport: BinaryTransport): void => {
  expect(transport.installed).not.toHaveBeenCalled();
  expect(transport.start).not.toHaveBeenCalled();
};

/** No process or login: the test controls each line and the exit independently. */
const binaryFixture = (heldControls: readonly string[] = []) => {
  const traffic = { sent: [] as string[], received: [] as string[] };
  const openedRun = channel<{
    readonly args: readonly string[]; readonly bin: string; readonly cwd: string;
    readonly send: ReturnType<typeof vi.fn<(text: string) => void>>;
    readonly stop: ReturnType<typeof vi.fn<() => void>>;
    readonly emit: (value: unknown) => void; readonly finish: (exit?: BinaryExit) => void;
    readonly user: Promise<void>;
    readonly controls: AsyncIterable<{ readonly request_id: string; readonly request: { readonly subtype: string } }>;
    readonly written: AsyncIterable<string>;
  }>();
  const transport: BinaryTransport = {
    installed: vi.fn(() => Promise.resolve('/installed/claude')),
    version: vi.fn(() => Promise.resolve('2.1.310')),
    start: vi.fn<BinaryTransport['start']>((bin, args, cwd, signal) => {
      const lines = channel<string>();
      const exit = Promise.withResolvers<BinaryExit>();
      const finish = (value: BinaryExit = { code: 0, error: '' }): void => {
        signal.removeEventListener('abort', stop);
        lines.close();
        exit.resolve(value);
      };
      const stop = vi.fn(() => { finish({ code: null, error: 'stopped' }); });
      signal.addEventListener('abort', stop, { once: true });
      const user = Promise.withResolvers<undefined>();
      const controls = channel<{ readonly request_id: string; readonly request: { readonly subtype: string } }>();
      const written = channel<string>();
      const emit = (value: unknown): void => {
        const line = typeof value === 'string' ? value : JSON.stringify(value);
        traffic.received.push(`${line}\n`);
        lines.push(line);
      };
      const send = vi.fn<(text: string) => void>((text) => {
        traffic.sent.push(text);
        written.push(text);
        const m = z.object({ type: z.string(), request_id: z.string().optional(), request: z.object({ subtype: z.string(), mode: z.string().optional() }).optional() }).parse(JSON.parse(text));
        if (m.type === 'user') user.resolve(undefined);
        if (m.type === 'control_request' && m.request_id !== undefined && m.request !== undefined) {
          controls.push({ request_id: m.request_id, request: m.request });
          if (!heldControls.includes(m.request.subtype)) emit({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: m.request.mode === undefined ? {} : { mode: m.request.mode } } });
        }
      });
      openedRun.push({ args, bin, cwd, send, stop, emit, finish, user: user.promise, controls, written });
      return { lines, ended: exit.promise, send, stop };
    }),
  };
  const spawned = async () => {
    const next = await openedRun[Symbol.asyncIterator]().next();
    if (next.done === true) throw new Error('no binary turn');
    return next.value;
  };
  return {
    transport, traffic, spawned,
    next: async () => {
      const run = await spawned();
      await run.user;
      return run;
    },
  };
};

const binaryEvents = async (source: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> => {
  const gathered: StreamEvent[] = [];
  for await (const item of source) gathered.push(item);
  return gathered;
};
type BinaryRun = Awaited<ReturnType<ReturnType<typeof binaryFixture>['next']>>;
const binaryWrite = async (run: BinaryRun, type: string): Promise<Record<string, unknown>> => {
  const reader = run.written[Symbol.asyncIterator]();
  for (;;) {
    const next = await reader.next();
    if (next.done === true) throw new Error('no binary write');
    const m = z.object({ type: z.string() }).catchall(z.unknown()).parse(JSON.parse(next.value));
    if (m.type === type) return m;
  }
};
/** A start whose `initialize` waits on the test: its run, and `started`, which answers that request. */
const heldStart = async (fixture: ReturnType<typeof binaryFixture>) => {
  const run = await fixture.spawned();
  const initialize = z.object({ request_id: z.string() }).parse(await binaryWrite(run, 'control_request'));
  return { run, started: (response: Record<string, unknown>): void => { run.emit({ type: 'control_response', response: { subtype: 'success', request_id: initialize.request_id, response } }); } };
};
const binaryBarrier = async (run: BinaryRun): Promise<void> => {
  run.emit({ type: 'control_request', request_id: 'barrier', request: { subtype: 'unsupported' } });
  expect(await binaryWrite(run, 'control_response')).toMatchObject({ response: { request_id: 'barrier', subtype: 'error' } });
};
const expectQueuedUser = async (run: BinaryRun): Promise<void> => {
  await binaryBarrier(run);
  expect(run.send.mock.calls.filter(([line]) => line.includes('\"type\":\"user\"'))).toHaveLength(1);
};
const interruptBinary = async (run: BinaryRun, cancel: AbortController) => {
  cancel.abort(new Error('cancelled'));
  return z.object({ request_id: z.string(), request: z.object({ subtype: z.literal('interrupt') }) }).parse(await binaryWrite(run, 'control_request'));
};

const expectBinaryError = (events: readonly StreamEvent[], pattern: RegExp): void => {
  const failures = events.filter((event) => event.type === 'error');
  expect(failures).toHaveLength(1);
  expect(failures[0]?.message).toMatch(pattern);
  expect(events.some((event) => event.type === 'done')).toBe(false);
};

const openedBinaryTurn = async (options: Partial<Parameters<typeof claudeChatProvider>[0]> = {}, req = asked('auto')) => {
  const fixture = binaryFixture();
  const provider = claudeChatProvider({ ...BINARY_OPTIONS, ...options }, fixture.transport);
  const events = binaryEvents(provider.stream(req));
  return { fixture, provider, events, run: await fixture.next() };
};
const openedDriver = async (options: Partial<Parameters<typeof claudeBinaryDriver>[0]> = {}, held: readonly string[] = []) => {
  const fixture = binaryFixture(held);
  const driver = claudeBinaryDriver({ cwd: ctx.cwd, ...options }, fixture.transport);
  const opening = driver.open(() => ['--print']);
  const run = await fixture.spawned();
  return { fixture, driver, protocol: await opening, run };
};
const openedBinaryStream = async (held: readonly string[] = []) => {
  const fixture = binaryFixture(held);
  const provider = claudeChatProvider(BINARY_OPTIONS, fixture.transport);
  const cancel = new AbortController();
  const iterator = provider.stream(asked('auto', 'old turn'), cancel.signal)[Symbol.asyncIterator]();
  const first = iterator.next();
  return { fixture, provider, cancel, iterator, first, run: await fixture.next() };
};

describe('a conversation the CLI makes shorter', () => {
  const boundary = (trigger: 'manual' | 'auto') => ({ type: 'system', subtype: 'compact_boundary', session_id: BINARY_SESSION, compact_metadata: { trigger, pre_tokens: 41_009, post_tokens: 2_731 } });
  const SAID = 'The conversation was compacted: 41,009 tokens before, 2,731 now.';
  it.each([
    ['is the answer to the person who asked for it', 'manual', { type: 'delta', text: SAID }],
    ['is said beside the answer where the CLI did it by itself', 'auto', { type: 'unmodeled', kind: 'compacted', text: SAID }],
  ] as const)('%s, and no status of it is drawn', async (_, trigger, said) => {
    const { run, events } = await openedBinaryTurn();
    run.emit({ type: 'assistant', parent_tool_use_id: null, session_id: BINARY_SESSION, message: { id: 'm1', model: 'm', usage: usageOf(41_000, 0, 9), content: [] } });
    for (const status of [{ status: 'compacting' }, { status: null, compact_result: 'success' }]) run.emit({ type: 'system', subtype: 'status', session_id: BINARY_SESSION, ...status });
    run.emit(boundary(trigger));
    run.emit(chatResult(''));
    const heard = await events;
    expect(heard).toContainEqual(said);
    expect(heard.at(-1)).toMatchObject({ type: 'done', reading: { context: 2_731, model: 'm' } });
    expect(heard.filter((e) => e.type === 'unmodeled')).toHaveLength(trigger === 'auto' ? 1 : 0);
  });
});

describe('an answer the CLI writes itself, as its own /usage', () => {
  const tokens = (n: number) => ({ inputTokens: n, outputTokens: n, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow: 200_000 });
  const total = (n: number) => ({ usage: { ...usageOf(0, 0, 0) }, modelUsage: { opus: tokens(n) } });
  const said = (id: string, model: string, context: number) => ({ type: 'assistant', parent_tool_use_id: null, session_id: BINARY_SESSION, message: { id, model, usage: usageOf(context, 0, 0), content: [{ type: 'text', text: 'words' }] } });
  it('names no model and no context, made no request, and leaves what the CLI used in between with the model that used it', async () => {
    const { provider, events, run } = await openedBinaryTurn();
    run.emit(said('m1', 'opus', 41_000));
    run.emit({ ...binaryResult('Hello.'), ...total(10) });
    expect((await events).at(-1)).toMatchObject({ requests: 1, reading: { context: 41_000, model: 'opus' } });
    const own = binaryEvents(provider.stream(asked('auto', '/usage')));
    run.emit(said('m2', '<synthetic>', 0));
    run.emit({ ...binaryResult('Estimated cost: $0.35'), ...total(13) });
    const heard = await own, used = { input: 3, output: 3, cacheRead: 0, cacheWrite: 0 };
    expect(heard).toContainEqual({ type: 'delta', text: 'Estimated cost: $0.35' });
    expect(heard.at(-1)).toEqual({ type: 'done', usage: used, finish: 'stop', providerTtftMs: 1, requests: 0, usageObservation: { usage: used, completeness: 'complete', terminal: true, model: 'opus' } });
    const after = binaryEvents(provider.stream(asked('auto')));
    run.emit(said('m3', 'opus', 42_000));
    run.emit({ ...binaryResult('Back.'), ...total(14) });
    expect((await after).at(-1)).toMatchObject({ requests: 1, reading: { context: 42_000, model: 'opus' } });
    await provider.close();
  });
});

describe('deferred query construction', () => {
  it('closes an opening query once and carries construction failures to its reader', async () => {
    const opening = Promise.withResolvers<ClaudeQuery>();
    const close = vi.fn();
    const q = lazyClaudeQuery(() => opening.promise);
    const first = q.close();
    const second = q.close();
    opening.resolve({ next: vi.fn(), interrupt: vi.fn(), setModel: vi.fn(), applyFlagSettings: vi.fn(), close });
    await Promise.all([first, second]);
    expect(close).toHaveBeenCalledTimes(1);
    const failed = lazyClaudeQuery(() => Promise.reject(new Error('cannot open the session')));
    await expect(failed.next()).rejects.toThrow('cannot open the session');
    await expect(failed.close()).rejects.toThrow('cannot open the session');
  });

  // The drive of 2026-12-10: a line for the turn that is running reaches the opened session, and none before it opens.
  it('steers the opened query, and nothing before it opens', async () => {
    const opening = Promise.withResolvers<ClaudeQuery>();
    const steer = vi.fn(() => true);
    const q = lazyClaudeQuery(() => opening.promise);
    const early = q.steer?.('too soon', 'u1');
    opening.resolve({ next: vi.fn(), interrupt: vi.fn(), setModel: vi.fn(), applyFlagSettings: vi.fn(), close: vi.fn(), steer });
    await opening.promise;
    await Promise.resolve();
    expect([early, q.steer?.('and add a test', 'u2'), steer.mock.calls]).toEqual([false, true, [['and add a test', 'u2']]]);
  });

  // The review of 2026-12-10: a line is steered only into a turn whose own line has begun — its `started` frame, never
  // another turn's `init` — on a CLI that can cancel a waiting line; a stop with lines to cancel asks for that; and a
  // result the CLI named for the steered line, listing the turn's own, still ends the turn — a stop waits on it.
  it('steers only into a begun turn on a CLI that cancels waiting lines, and ends a turn it ran with one', async () => {
    const lines = channel<string>(), sent: Record<string, unknown>[] = [];
    const emit = (value: unknown): void => { lines.push(JSON.stringify(value)); };
    const proc: BinaryProcess = {
      lines, ended: new Promise<BinaryExit>(() => undefined), stop: () => undefined,
      send: (text) => {
        const m = z.object({ type: z.string(), request_id: z.string().optional() }).loose().parse(JSON.parse(text));
        sent.push(m);
        if (m.type === 'control_request') emit({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
      },
    };
    const inbox = channel<SDKUserMessage>(), LEG = '00000000-0000-4000-8000-000000000001';
    const protocol = (observer: BinaryObserver): ClaudeProtocol => new ClaudeProtocol(proc, {}, { spawns: 0, sentBytes: 0, receivedBytes: 0 }, { session: () => undefined, observer });
    const q = claudeWorkerQuery(inbox, (observer) => ({ ready: Promise.resolve(protocol(observer)), sessionId: () => null, close: () => Promise.resolve(), closed: () => Promise.resolve() }));
    inbox.push({ type: 'user', message: { role: 'user', content: 'a leg' }, parent_tool_use_id: null, session_id: '', uuid: LEG });
    await vi.waitFor(() => { expect(sent).toHaveLength(1); });
    const unbegun = q.steer?.('too soon', 's-0');
    const said = [unbegun];
    const can = ['interrupt_cancel_queued_v1', 'msg_lifecycle_v1'], begun = { type: 'command_lifecycle', state: 'started', command_uuid: LEG, uuid: '00000000-0000-4000-8000-000000000002' };
    for (const frame of [{ type: 'system', subtype: 'init', apiKeySource: 'none', capabilities: can }, begun, { type: 'system', subtype: 'init', apiKeySource: 'none', capabilities: ['interrupt_receipt_v1'] }]) {
      emit(frame);
      await q.next();
      said.push(q.steer?.('and add a test', `s-${String(said.length)}`));
    }
    const stopping = q.interrupt({ cancelQueued: true });
    emit({ ...binaryResult('stopped'), user_message_uuid: 's-2', user_message_uuids: [LEG, 's-2'] });
    await stopping;
    expect([said, sent.map((m) => [m['type'], m['uuid'] ?? m['request'], m['priority']])]).toEqual([[false, false, true, false], [
      ['user', LEG, undefined], ['user', 's-2', 'next'], ['control_request', { subtype: 'interrupt', cancel_queued: true }, undefined],
    ]]);
  });
});

const binarySession = (fixture: ReturnType<typeof binaryFixture>, heard: (message: unknown) => void = (): void => undefined, options: Partial<Parameters<typeof claudeChatProvider>[0]> = {}) => {
  const { door, h } = heardDoor();
  const harness = wholeHarness(door, ctx.prefix, ctx.cwd);
  return { h, provider: claudeChatProvider({ ...ctx, model: 'm', effort: 'none', binary: '/installed/claude', harness: { ...harness, heard: (m) => { harness.heard(m); heard(m); } }, ...options }, fixture.transport) };
};
const chatResult = binaryResult;
const binaryControl = async (run: BinaryRun, id: string, request: Readonly<Record<string, unknown>>) => {
  run.emit({ type: 'control_request', request_id: id, request });
  const reply = z.object({ response: z.object({ request_id: z.string(), subtype: z.string(), error: z.string().optional(), response: z.record(z.string(), z.unknown()).optional() }) }).parse(await binaryWrite(run, 'control_response'));
  expect(reply.response.request_id).toBe(id);
  return reply.response;
};
const chatMcp = (method: string, params: unknown = {}): Record<string, unknown> => ({
  subtype: 'mcp_message', server_name: 'briefy', message: { jsonrpc: '2.0', id: 1, method, params },
});

/** The installed CLI, spawned as a stand-in that answers every control request and each line with `reply`. */
const spawnedCli = (reply: string) => vi.spyOn(childProcess, 'spawn').mockImplementation(() => {
  const events = new EventEmitter(), stdin = new PassThrough(), stdout = new PassThrough();
  stdin.on('data', (raw: Buffer) => {
    const frame = z.object({ type: z.string(), request_id: z.string().optional() }).parse(JSON.parse(raw.toString()));
    if (frame.type === 'control_request') stdout.write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: {} } })}\n`);
    if (frame.type === 'user') stdout.write(`${JSON.stringify(binaryResult(reply))}\n`);
  });
  return Object.assign(events, { stdin, stdout, stderr: new PassThrough(), kill: () => { stdout.end(); events.emit('exit', 0, null); return true; } }) as unknown as childProcess.ChildProcessWithoutNullStreams;
});

describe('a start watched for its reason', () => {
  it('hands every line on as it came, one that is no JSON too, and still reads the reason after it', async () => {
    const lines = ['A new version is out', JSON.stringify({ type: 'result', is_error: true, startup_failure_reason: 'resume_target_not_found' })];
    const from = channel<string>();
    lines.forEach((line) => { from.push(line); });
    from.close();
    const watched = watchedStart({ lines: from, ended: Promise.resolve({ code: 1, error: '' }), send: () => undefined, stop: () => undefined });
    const read: string[] = [];
    for await (const line of watched.process.lines) read.push(line);
    expect(read).toEqual(lines);
    expect(watched.because(new Error('ended'))).toMatchObject({ message: 'ended', reason: 'resume_target_not_found' });
  });
});

// The installed CLI's own row, whose chat has a session for the person's own lines beside the sandboxed one.
describe('the installed CLI’s two sessions', () => {
  type Whose = 'mine' | 'theirs';
  const opened = (tools: ManagedTool[] = [], { cwd = ctx.cwd, start = () => Promise.resolve({ env: {}, done: () => undefined }) }: { readonly cwd?: string; readonly start?: AsYou['start'] } = {}) => {
    const fixture = binaryFixture(), { door } = heardDoor();
    let turn: { readonly id: string; readonly owner: string } = { id: 't0', owner: 'o0' }, n = 0;
    const nobodys: string[] = [], dispatched: string[] = [];
    const own: OwnDoor = {
      ...door, sandbox: () => Promise.resolve(ok({ jail: unjailed(), env: {}, shut: null, done: () => undefined })),
      asYou: { start, dial: () => 'full-auto', turn: () => turn.id, first: () => Promise.resolve(false) },
      apart: (mine) => ({ ...own, permit: (call) => { if (!mine()) nobodys.push(call.kind); return Promise.resolve('no'); } }),
    };
    const dispatch = (name: string): Promise<ReturnType<typeof ok<string>>> => { dispatched.push(name); return Promise.resolve(ok('ran')); };
    const frontTools = createFrontTools({ tools, dispatch, folder: ctx.cwd, turn: () => turn });
    const row = claudeBinaryCandidates({ ...ctx, cwd, tools, dispatch, frontTools, toolOwner: () => turn.owner, planBin: () => '/installed/claude', own }, fixture.transport)[0];
    const provider = row?.open({ resume: null });
    if (provider === undefined) throw new Error('no row for the installed CLI');
    /** A line begun: what its turn yields, once it has ended. */
    const begun = async (whose: Whose, stop?: AbortSignal): Promise<{ readonly events: Promise<StreamEvent[]> }> => {
      turn = { id: `t${String(n += 1)}`, owner: `o${String(n)}` };
      const sat = await provider.sits?.({ mine: whose === 'mine' }, new AbortController().signal);
      // As the front does before a line of the sandboxed session (`front-session.ts rejoined`).
      if (sat?.launch !== 'yours' && (await provider.saved?.kept?.()) === 'failed') await provider.saved?.anew?.({ blank: false });
      return { events: binaryEvents(provider.stream({ ...asked('auto'), ...sat }, stop)) };
    };
    return { fixture, provider, begun, nobodys, dispatched };
  };

  it('starts the person’s with the CLI’s own mode and Briefy’s tools past its check, and the other as before', async () => {
    const c = opened(), box = await c.fixture.spawned();
    const sat = c.provider.sits?.({ mine: true }, new AbortController().signal), yours = await c.fixture.spawned();
    expect(await sat).toEqual({ launch: 'yours', holds: false });
    const after = (args: readonly string[], flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
    expect([after(yours.args, '--permission-mode'), after(yours.args, '--allowedTools')]).toEqual(['auto', 'mcp__briefy']);
    expect([box.args.includes('--permission-mode'), box.args.includes('--allowedTools')]).toEqual([false, false]);
    expect([after(yours.args, '--tools'), yours.args.includes('--disallowedTools'), after(box.args, '--disallowedTools')]).toEqual(['default', false, 'EnterWorktree,ExitWorktree']);
    // Its commands go through no prefix: nothing of the sandbox is set on it.
    expect([yours.args.join(' ').includes('CLAUDE_CODE_SHELL_PREFIX'), box.args.join(' ').includes('CLAUDE_CODE_SHELL_PREFIX')]).toEqual([false, true]);
    await c.provider.close();
  });

  it('runs a typed line in the sandbox, saying why, where git asks from a hooks folder and the settings of a project the user trusts switch the CLI’s own sandbox on', async () => {
    const home = await tempDir(), project = await tempDir(), { start } = ownLaunch({ context: () => toolCtx(project), commands: { first: () => Promise.resolve(false), pushNamed: () => Promise.resolve(false) }, asks: () => Promise.resolve(ok('folder')) });
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    mkdirSync(join(project, CONFIG_DIR));
    writeFileSync(join(project, CONFIG_DIR, 'settings.json'), '{"sandbox":{"enabled":true}}');
    const typed = async ({ trusted }: { readonly trusted: boolean }): Promise<unknown> => {
      writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted: trusted } } }));
      const c = opened([], { cwd: project, start }), sat = await c.provider.sits?.({ mine: true }, new AbortController().signal);
      const first: unknown = sat?.launch === 'sandbox' ? (await c.provider.stream({ ...asked('auto'), ...sat })[Symbol.asyncIterator]().next()).value : null;
      await c.provider.close();
      return [sat?.launch, first];
    };
    expect(await typed({ trusted: false })).toEqual(['yours', null]);
    expect(await typed({ trusted: true })).toEqual(['sandbox', { type: 'unmodeled', kind: 'sandbox', text: expect.stringMatching(/^This turn runs in Briefy’s sandbox: .* the CLI’s own sandbox, on by the setting sandbox\.enabled, may keep git from reading/u) as string }]);
  });

  // Its CLI ended while it answered or between two lines, or a stop's drain ran out with it still up.
  it.each((['mine', 'theirs'] as const).flatMap((whose) => (['answering', 'idle', 'undrained'] as const).map((when) => ({ whose, when }))))('opens a spent session again on its saved conversation for the next line, once, the old one closed first ($whose, $when)', async ({ whose, when }) => {
    const limit = new AbortController(), timed = vi.spyOn(AbortSignal, 'timeout');
    onTestFinished(() => { timed.mockRestore(); });
    const c = opened(), box = await c.fixture.spawned(), stop = new AbortController();
    const starting = c.begun(whose, stop.signal), old = whose === 'mine' ? await c.fixture.spawned() : box, first = await starting;
    await old.user;
    old.emit({ ...binaryDelta('First'), session_id: BINARY_SESSION });
    if (when === 'idle') { old.emit(binaryResult()); await first.events; }
    if (when === 'undrained') {
      // Stopped once the conversation has its name, which its first message carries.
      await new Promise((settled) => { setImmediate(settled); });
      timed.mockReturnValue(limit.signal);
      stop.abort(new Error('stopped'));
      limit.abort(new Error('the drain ran out'));
    } else old.finish({ code: 1, error: 'the CLI ended' });
    expect((await first.events).at(-1)?.type).toBe(when === 'idle' ? 'done' : 'error');
    timed.mockRestore();
    // The end of a CLI between two lines is read before the next one is typed.
    await new Promise((settled) => { setImmediate(settled); });
    const start = vi.mocked(c.fixture.transport.start).mock, starts = start.calls.length, next = c.begun(whose), again = await c.fixture.next();
    expect(old.stop.mock.invocationCallOrder[0]).toBeLessThan(start.invocationCallOrder.at(-1) ?? 0);
    expect(again.args.slice(again.args.indexOf('--resume')).slice(0, 2)).toEqual(['--resume', BINARY_SESSION]);
    await binaryWrite(again, 'user');
    again.emit(binaryResult('Back'));
    expect((await (await next).events).at(-1)).toMatchObject({ type: 'done' });
    const after = await c.begun(whose);
    await binaryWrite(again, 'user');
    again.emit(binaryResult('Still here', 2));
    expect((await after.events).at(-1)).toMatchObject({ type: 'done' });
    expect(start.calls.length).toBe(starts + 1);
    await c.provider.close();
  });

  it('starts nothing and stops nothing for another sender’s line, and takes a call the person’s session still makes then as nobody’s, on both doors', async () => {
    const task: ManagedTool = { name: 'board', description: 'd', inputSchema: { type: 'object', properties: {} }, shape: {} };
    const c = opened([task]), box = await c.fixture.spawned();
    const starting = c.begun('mine'), yours = await c.fixture.spawned(), mine = await starting;
    await yours.user;
    yours.emit(binaryResult());
    await mine.events;
    const theirs = await c.begun('theirs');
    await box.user;
    // Work the person's line left running calls while the other's turn runs.
    expect(await binaryControl(yours, 'late-1', { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'touch a' }, tool_use_id: 'u9' })).toMatchObject({ response: { behavior: 'deny' } });
    expect(c.nobodys).toEqual(['shell']);
    expect(JSON.stringify(await binaryControl(yours, 'late-2', chatMcp('tools/call', { name: 'board', arguments: {} })))).toContain('"isError":true');
    expect(c.dispatched).toEqual([]);
    box.emit(binaryResult());
    expect((await theirs.events).at(-1)).toMatchObject({ type: 'done' });
    expect([vi.mocked(c.fixture.transport.start).mock.calls.length, yours.stop.mock.calls.length, box.stop.mock.calls.length]).toEqual([2, 0, 0]);
    await c.provider.close();
  });
});

describe('a chat its CLI saves', () => {
  it('is saved only for the chat, taken up by its id, and named by the turn that says it, with what is booked of it', async () => {
    const aside = await openedBinaryTurn(), fresh = await openedBinaryTurn({ on: { resume: null } }), again = await openedBinaryTurn({ on: { resume: BINARY_SESSION } });
    const heard: unknown[] = [];
    fresh.provider.saved?.named((...said) => heard.push(said));
    for (const at of [aside, fresh, again]) { at.run.emit(binaryResult()); await at.events; }
    expect(aside.run.args).toContain('--no-session-persistence');
    expect(aside.provider.saved).toBeUndefined();
    expect(fresh.run.args).not.toContain('--no-session-persistence');
    expect(fresh.run.args).not.toContain('--resume');
    expect(await fresh.provider.saved?.kept?.()).toBe('new');
    expect(heard).toEqual([[BINARY_SESSION, {}], [BINARY_SESSION, { m: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } }]]);
    expect(again.run.args.slice(again.run.args.indexOf('--resume')).slice(0, 2)).toEqual(['--resume', BINARY_SESSION]);
    expect(await again.provider.saved?.kept?.()).toBe('held');
    await Promise.all([aside, fresh, again].map((at) => at.provider.close()));
  });

  // Measured on 2.1.357: told to take up an id it has not, the CLI ends with 1 before it answers `initialize`, its result
  // naming the reason. The CLI the Agent SDK 0.3.325 ships names none (`claude-lost-session.test.ts`). A bad flag or
  // setting ends with 1 there too, and sends no result.
  const refusal = (reason?: string): Record<string, unknown> => ({ ...binaryResult(), subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: BINARY_SESSION, errors: ['said'], ...(reason === undefined ? {} : { startup_failure_reason: reason }) });
  /** What that CLI wrote, whole but for its usage. */
  const shipped = { type: 'result', subtype: 'error_during_execution', duration_ms: 0, duration_api_ms: 0, is_error: true, num_turns: 0, stop_reason: null, session_id: BINARY_SESSION, total_cost_usd: 0, usage: binaryResult()['usage'], modelUsage: {}, permission_denials: [], uuid: 'f840ce02-83ca-4f0c-95c6-646b490783ef', errors: [`No conversation found with session ID: ${BINARY_SESSION}`], result_index: 0 };
  it.each([
    { why: 'names the conversation as not found', frame: refusal('resume_target_not_found'), kept: 'gone' },
    { why: 'refuses it and names no reason, as the CLI the Agent SDK ships does', frame: shipped, kept: 'gone' },
    { why: 'names another reason', frame: refusal('config_file_invalid'), kept: 'failed' },
    { why: 'ends with no result', frame: null, kept: 'failed' },
    { why: 'opens on a line that is no JSON', frame: 'A new version is out', kept: 'failed' },
  ])('reads the conversation as $kept where its CLI $why', async ({ frame, kept }) => {
    const fixture = binaryFixture(['initialize']);
    const provider = claudeChatProvider({ ...BINARY_OPTIONS, on: { resume: BINARY_SESSION } }, fixture.transport);
    const run = await fixture.spawned();
    if (frame !== null) run.emit(frame);
    run.finish({ code: 1, error: 'said' });
    expect(await provider.saved?.kept?.()).toBe(kept);
    await provider.close().catch(() => undefined);
  });

  // Measured on 2.1.357: a sub-agent's tokens are in the CLI's totals for each model and not in the result's own usage.
  it('books a taken-up conversation’s first turn from the totals kept with it, its sub-agents’ tokens too', async () => {
    const tokens = (n: number) => ({ inputTokens: n, outputTokens: n, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 });
    const { provider, events, run } = await openedBinaryTurn({ on: { resume: BINARY_SESSION, totals: { m: tokens(30), helper: tokens(100) } } });
    const heard: unknown[] = [];
    provider.saved?.named((...said) => heard.push(said));
    run.emit({ ...binaryResult('one', 31), modelUsage: { m: { ...tokens(31), contextWindow: 1 }, helper: { ...tokens(150), contextWindow: 1 } } });
    expect((await events).at(-1)).toMatchObject({ usage: { input: 51, output: 51, cacheRead: 0, cacheWrite: 0 } });
    expect(heard.at(-1)).toEqual([BINARY_SESSION, { m: tokens(31), helper: tokens(150) }]);
    await provider.close();
  });

  // Measured on 2.1.357: its running total starts from the one saved, so the turns before were booked again.
  it('books a taken-up conversation’s first turn as its own where no total was kept with it, and each later one as the difference', async () => {
    const { provider, events, run } = await openedBinaryTurn({ on: { resume: BINARY_SESSION } });
    run.emit(binaryResult('one', 31));
    expect((await events).at(-1)).toEqual({ ...BINARY_DONE, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } });
    const second = binaryEvents(provider.stream(asked('auto')));
    run.emit(binaryResult('two', 35));
    expect((await second).at(-1)).toEqual({ ...BINARY_DONE, usage: { input: 4, output: 4, cacheRead: 0, cacheWrite: 0 } });
    await provider.close();
  });
});

describe('the installed-binary front (no plan login is exercised)', () => {
  // Anthropic's terms forbid the Agent SDK on a plan login unless approved: every plan row runs the installed CLI and
  // takes none of Briefy's own calls.
  it('excludes inherited key overrides from plan chat without opening an SDK fallback', async () => {
    const row = 'claude-binary:cli', model = 'default';
    vi.stubEnv('ANTHROPIC_API_KEY', 'stand-in-key');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'stand-in-token');
    const installed = vi.spyOn(binaryLookup, 'onPathAsync').mockResolvedValue('/installed/claude');
    const version = vi.spyOn(binaryLookup, 'cliVersion').mockResolvedValue(ok('2.1.311'));
    const spawn = spawnedCli('plan reply');
    const before = opened.length;
    let planChat = true;
    const rows = candidates(auth({ sessionLogin: true }), { ...ctx, planChat: () => planChat, planBin: () => '/installed/claude' });
    expect(rows.filter((c) => c.quota === 'plan').map((c) => c.sealed)).toEqual(rows.filter((c) => c.quota === 'plan').map(() => null));
    const candidate = rows.find((c) => c.id === row);
    if (candidate === undefined) throw new Error('no installed plan candidate');
    const provider = candidate.open();
    try {
      expect(candidate.quota).toBe('plan');
      const request = { ...asked('auto', 'hello'), model };
      expect(await collectText(provider, request, new AbortController().signal)).toMatchObject({ ok: true, value: { text: 'plan reply' } });
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(spawn.mock.calls[0]?.[2]?.env).toMatchObject({ ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', PATH: process.env['PATH'] });
      expect(opened.length).toBe(before);
      planChat = false;
      // The installed CLI's own row holds its login and needs no plan-chat switch: it stays offered and keeps
      // answering.
      const offered = candidates(auth({ sessionLogin: true }), { ...ctx, planChat: () => planChat, planBin: () => '/installed/claude' }).map((c) => c.id);
      expect(offered).toEqual(['claude-binary:cli']);
      const again = await collectText(provider, request, new AbortController().signal);
      expect(again).toMatchObject({ ok: true, value: { text: 'plan reply' } });
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      await provider.close();
      spawn.mockRestore(); installed.mockRestore(); version.mockRestore(); vi.unstubAllEnvs();
    }
  });

  it('reports a missing binary without opening an SDK fallback', async () => {
    const before = opened.length;
    const installed = vi.spyOn(binaryLookup, 'onPathAsync').mockResolvedValue(null);
    try {
      const provider = claudeChatProvider({ ...ctx, binary: '/installed/claude', model: 'm', effort: 'none' });
      const events = await binaryEvents(provider.stream(asked('auto', 'file a task')));
      expectBinaryError(events, /installed claude binary is unavailable/u);
      expect(installed).toHaveBeenCalledExactlyOnceWith('claude');
      expect(opened.length).toBe(before);
      await provider.close();
    } finally { installed.mockRestore(); }
  });

  it('keeps five production turns on one process and accounts cumulative model usage once', async () => {
    const fixture = binaryFixture();
    const provider = claudeChatProvider(BINARY_OPTIONS, fixture.transport);
    let events = binaryEvents(provider.stream(asked('auto', 'turn 0')));
    const run = await fixture.next();
    for (let n = 0; n < 5; n += 1) {
      if (n > 0) events = binaryEvents(provider.stream({
        ...asked('auto'),
        messages: [{ role: 'user', content: 'old input must not be replayed' }, { role: 'assistant', content: 'old reply', toolCalls: [] }, { role: 'user', content: `turn ${String(n)}` }],
      }));
      expect(await binaryWrite(run, 'user')).toEqual({
        type: 'user', uuid: expect.any(String) as unknown, session_id: n === 0 ? '' : BINARY_SESSION, parent_tool_use_id: null, origin: { kind: 'human' }, message: { role: 'user', content: `turn ${String(n)}` },
      });
      const k = n + 1;
      run.emit(binaryDelta(`word ${String(n)}`));
      run.emit({
        ...binaryResult(), result_index: n,
        modelUsage: {
          main: { inputTokens: 10 * k, outputTokens: 2 * k, cacheReadInputTokens: 50 * k, cacheCreationInputTokens: 7 * k, contextWindow: 200000 },
          subagent: { inputTokens: 4 * k, outputTokens: 3 * k, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow: 200000 },
        },
      });
      expect(await events).toEqual([{ type: 'delta', text: `word ${String(n)}` }, { ...BINARY_DONE, usage: { input: 14, output: 5, cacheRead: 50, cacheWrite: 7 } }]);
      expect(run.stop).not.toHaveBeenCalled();
    }
    expect(fixture.transport.start).toHaveBeenCalledOnce();
    expect(fixture.transport.installed).toHaveBeenCalledOnce();
    expect(fixture.transport.version).toHaveBeenCalledExactlyOnceWith('/installed/claude');
    expect(run.send).toHaveBeenCalledTimes(6); // initialize once, then one new user frame per turn
    expect(run.args).not.toContain('--bare');
    await provider.close();
    expect(run.stop).toHaveBeenCalledOnce();
  });

  it.each([true, false])('captures the session before a result and restarts after exit, persisting=%s', async (persist) => {
    const { fixture, driver, protocol, run } = await openedDriver({ persist });
    const first = protocol.begin('first', driver.sessionId());
    const word = first.messages[Symbol.asyncIterator]().next();
    run.emit({ type: 'system', subtype: 'init', session_id: BINARY_SESSION });
    run.emit(binaryDelta('before exit'));
    run.finish({ code: 7, error: 'process failed' });
    expect(await word).toEqual({ done: false, value: { type: 'system', subtype: 'init', session_id: BINARY_SESSION } });
    await first.done.promise;
    expect(first.failure?.message).toBe('process failed');
    expect(driver.sessionId()).toBe(BINARY_SESSION);
    const reopening = driver.open((session) => session === null ? ['--print', '--no-session-persistence'] : ['--print', '--resume', session]);
    const restarted = await fixture.spawned();
    expect(restarted.args.includes('--resume')).toBe(persist);
    if (persist) expect(restarted.args.slice(-2)).toEqual(['--resume', BINARY_SESSION]);
    else expect(restarted.args).toContain('--no-session-persistence');
    const next = (await reopening).begin('only this new turn', driver.sessionId());
    expect(await binaryWrite(restarted, 'user')).toMatchObject({ message: { content: 'only this new turn' } });
    restarted.emit(binaryResult('after restart'));
    await next.done.promise;
    expect(next.failure).toBeNull();
    expect(await next.messages[Symbol.asyncIterator]().next()).toEqual({ done: false, value: binaryResult('after restart') });
    expect(fixture.transport.start).toHaveBeenCalledTimes(2);
    await driver.close();
  });

  it.each(['result', 'ack'])('drains the old result and acknowledgement (%s first) before the next user; ignores late results', async (firstFrame) => {
    const { fixture, provider, cancel, iterator, first, run } = await openedBinaryStream(['interrupt']);
    await binaryWrite(run, 'user');
    run.emit(binaryDelta('first word'));
    expect(await first).toEqual({ done: false, value: { type: 'delta', text: 'first word' } });
    const drained = binaryEvents({ [Symbol.asyncIterator]: () => iterator });
    const second = binaryEvents(provider.stream(asked('auto', 'new turn')));
    const interrupt = await interruptBinary(run, cancel);
    run.emit(binaryDelta('late old word'));
    const oldResult = { ...binaryResult('old'), result_index: 0 };
    const acknowledged = { type: 'control_response', response: { subtype: 'success', request_id: interrupt.request_id, response: {} } };
    run.emit(firstFrame === 'result' ? oldResult : acknowledged);
    // Neither frame alone may release the queued turn.
    await expectQueuedUser(run);
    run.emit(firstFrame === 'result' ? acknowledged : oldResult);
    expect(await binaryWrite(run, 'user')).toMatchObject({ message: { content: 'new turn' } });
    run.emit({ ...binaryResult('duplicate old'), result_index: 0 });
    run.emit({ ...binaryResult('child result'), parent_tool_use_id: 'child', result_index: 1 });
    run.emit({ ...binaryResult('background result'), origin: { kind: 'peer', from: 'background' }, result_index: 1 });
    run.emit({ ...binaryDelta('background words'), origin: { kind: 'peer', from: 'background' } });
    run.emit(binaryDelta('new reply'));
    run.emit({ ...binaryResult('new reply'), result_index: 1 });
    expectBinaryError(await drained, /cancelled/u);
    expect(await second).toEqual([{ type: 'delta', text: 'new reply' }, BINARY_DONE]);
    expect(fixture.transport.start).toHaveBeenCalledOnce();
    await provider.close();
  });

  // The live walk, 2026-12-15: "also count the lines", typed while it read seven files, waited for the whole answer; the
  // CLI's own window takes it at the next step. Which line the CLI took, and when, is what its frames say.
  const typedMidAnswer = async (when: 'in turn' | 'late'): Promise<readonly string[]> => {
    const { provider, iterator, first, run } = await openedBinaryStream([]);
    const mine = z.object({ uuid: z.string() }).parse(await binaryWrite(run, 'user')).uuid;
    expect(await provider.steer?.('too soon')).toBe(false);
    const step = (id: string, state: string): void => { run.emit({ type: 'command_lifecycle', state, command_uuid: id, uuid: `${id}-${state}` }); };
    run.emit({ type: 'system', subtype: 'init', apiKeySource: 'none', session_id: BINARY_SESSION, capabilities: ['interrupt_cancel_queued_v1', 'msg_lifecycle_v1'] });
    step(mine, 'started');
    run.emit(binaryDelta('reading'));
    expect(await first).toEqual({ done: false, value: { type: 'delta', text: 'reading' } });
    const rest = binaryEvents({ [Symbol.asyncIterator]: () => iterator });
    expect(await provider.steer?.('and count the lines')).toBe(true);
    const said = z.object({ uuid: z.string(), priority: z.literal('next'), message: z.object({ content: z.literal('and count the lines') }) }).parse(await binaryWrite(run, 'user')).uuid;
    if (when === 'late') run.emit({ ...binaryResult('reading'), user_message_uuids: [mine], result_index: 0 });
    step(said, 'started');
    run.emit(binaryDelta(' 68 lines'));
    run.emit({ ...binaryResult('68 lines'), user_message_uuids: when === 'late' ? [said] : [mine, said], result_index: when === 'late' ? 1 : 0 });
    const heard = (await rest).map((e) => (e.type === 'steered' || e.type === 'delta' ? e.text : e.type));
    await provider.close();
    return heard;
  };
  it('a stopped turn is over once its result has come and no line is left to begin: cancelled, part of it, or answered after it', () => {
    const frame = (m: unknown): SDKMessage => m as SDKMessage, result = frame(binaryResult('x'));
    const step = (state: string): SDKMessage => frame({ type: 'command_lifecycle', state, command_uuid: 's' });
    const ends = (frames: readonly SDKMessage[], ended = false): readonly boolean[] => {
      const waiting: Steered = new Map([['s', { text: 'and that', begun: false }]]);
      const at = { ended };
      return frames.map((m) => overAt(waiting, m, at));
    };
    expect([ends([step('cancelled'), result]), ends([step('started'), result]), ends([result, step('started'), result]), ends([result, step('cancelled')]), ends([step('cancelled')], true)])
      .toEqual([[false, true], [false, true], [false, false, true], [false, true], [true]]);
  });

  it('takes a line typed while it answers, begun in the turn or as its last words came: said once, and one answer ends both', async () => {
    expect([await typedMidAnswer('in turn'), await typedMidAnswer('late')]).toEqual([['and count the lines', ' 68 lines', 'done'], ['and count the lines', ' 68 lines', 'done']]);
  });

  it('says a line the CLI began while the turn was being stopped, before the turn ends, and takes none after the stop', async () => {
    const { provider, cancel, iterator, first, run } = await openedBinaryStream(['interrupt']);
    const line = z.object({ uuid: z.string() });
    const mine = line.parse(await binaryWrite(run, 'user')).uuid;
    const started = (id: string): void => { run.emit({ type: 'command_lifecycle', state: 'started', command_uuid: id, uuid: `${id}-started` }); };
    run.emit({ type: 'system', subtype: 'init', apiKeySource: 'none', session_id: BINARY_SESSION, capabilities: ['interrupt_cancel_queued_v1', 'msg_lifecycle_v1'] });
    started(mine);
    run.emit(binaryDelta('reading'));
    await first;
    const rest = binaryEvents({ [Symbol.asyncIterator]: () => iterator });
    expect(await provider.steer?.('and count the lines', 'r1')).toBe(true);
    const said = line.parse(await binaryWrite(run, 'user')).uuid;
    const interrupt = await interruptBinary(run, cancel);
    expect(await provider.steer?.('after the stop', 'r2')).toBe(false);
    started(said);
    run.emit({ ...binaryResult('stopped'), user_message_uuids: [mine, said], result_index: 0 });
    run.emit({ type: 'control_response', response: { subtype: 'success', request_id: interrupt.request_id, response: {} } });
    const heard = (await rest).filter((e) => e.type === 'steered' || e.type === 'error');
    expect(heard).toMatchObject([{ type: 'steered', text: 'and count the lines', ref: 'r1' }, { type: 'error' }]);
    await provider.close();
  });

  it('correlates concurrent model/effort controls while permission and hook callbacks are pending', async () => {
    const permission = Promise.withResolvers<Readonly<Record<string, unknown>>>();
    const hook = Promise.withResolvers<Readonly<Record<string, unknown>>>();
    const canUseTool = vi.fn(() => permission.promise);
    const callback = vi.fn(() => hook.promise);
    const { driver, protocol, run } = await openedDriver({ controls: { canUseTool, hooks: { PreToolUse: [{ matcher: 'Read', callbacks: { beforeRead: callback } }] } } }, ['set_model', 'apply_flag_settings']);
    expect(await binaryWrite(run, 'control_request')).toMatchObject({ request: { subtype: 'initialize', hooks: { PreToolUse: [{ matcher: 'Read', hookCallbackIds: ['beforeRead'] }] } } });
    const first = protocol.begin('first', driver.sessionId());
    run.emit(binaryResult());
    await first.done.promise;
    const changing = Promise.all([protocol.control({ subtype: 'set_model', model: 'new-model' }), protocol.control({ subtype: 'apply_flag_settings', settings: { effortLevel: 'high' } })]);
    const model = z.object({ request_id: z.string() }).parse(await binaryWrite(run, 'control_request'));
    const effort = z.object({ request_id: z.string(), request: z.object({ subtype: z.literal('apply_flag_settings'), settings: z.object({ effortLevel: z.literal('high') }) }) }).parse(await binaryWrite(run, 'control_request'));
    run.emit({ type: 'control_request', request_id: 'permit', request: { subtype: 'can_use_tool', tool_name: 'Read', tool_use_id: 'r1', input: { file_path: 'a.ts' } } });
    run.emit({ type: 'control_request', request_id: 'hook', request: { subtype: 'hook_callback', callback_id: 'beforeRead', input: { hook_event_name: 'PreToolUse' } } });
    run.emit({ type: 'control_response', response: { subtype: 'success', request_id: effort.request_id, response: {} } });
    run.emit({ type: 'control_response', response: { subtype: 'success', request_id: model.request_id, response: {} } });
    // The stdout reader must keep handling replies even when callbacks have not returned.
    await changing;
    const second = protocol.begin('second', driver.sessionId());
    expect(await binaryWrite(run, 'user')).toMatchObject({ message: { content: 'second' } });
    expect(canUseTool).toHaveBeenCalledWith(expect.objectContaining({ tool_name: 'Read', input: { file_path: 'a.ts' } }), expect.any(AbortSignal));
    expect(callback).toHaveBeenCalledWith({ hook_event_name: 'PreToolUse' }, expect.any(AbortSignal));
    hook.resolve({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } });
    expect(await binaryWrite(run, 'control_response')).toMatchObject({ response: { subtype: 'success', request_id: 'hook', response: { hookSpecificOutput: { permissionDecision: 'allow' } } } });
    permission.resolve({ behavior: 'allow', updatedInput: { file_path: 'a.ts' } });
    expect(await binaryWrite(run, 'control_response')).toMatchObject({ response: { subtype: 'success', request_id: 'permit', response: { behavior: 'allow', updatedInput: { file_path: 'a.ts' } } } });
    run.emit(binaryDelta('second reply'));
    run.emit(binaryResult('second reply'));
    await second.done.promise;
    expect(await second.messages[Symbol.asyncIterator]().next()).toEqual({ done: false, value: binaryDelta('second reply') });
    expect(second.failure).toBeNull();
    await driver.close();
  });

  it('sends images and accompanying text in the existing user block format', async () => {
    const { provider, events, run } = await openedBinaryTurn({}, {
      ...asked('auto'),
      messages: [{ role: 'user', content: 'compare these', images: [{ mediaType: 'image/png', data: 'aGVsbG8=' }, { mediaType: 'image/jpeg', data: 'd29ybGQ=' }] }],
    });
    expect(await binaryWrite(run, 'user')).toMatchObject({ message: { content: [
      BINARY_PNG,
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'd29ybGQ=' } },
      { type: 'text', text: 'compare these' },
    ] } });
    run.emit(binaryResult('two images'));
    expect(await events).toEqual([{ type: 'delta', text: 'two images' }, BINARY_DONE]);
    await provider.close();
  });

  // A floor alone: 2.2.0 and 3.0.0 run, in the persistent-driver case below.
  it.each(['2.1.309', '2.1.311-beta.1', '2.1.0311', null])('refuses a CLI older than the driver speaks, or with no release version, saying how to update (%s)', async (version) => {
    const fixture = binaryFixture();
    const transport = { ...fixture.transport, version: () => Promise.resolve(version) };
    const chat = claudeChatProvider({ ...ctx, model: 'm', effort: 'none', binary: '/installed/claude' }, transport);
    expectBinaryError(await binaryEvents(chat.stream(asked('auto'))), /(?:older than Briefy needs to drive it \(2\.1\.310 or later\)|could not read a release version).*run `claude update`/u);
    const driver = claudeBinaryDriver({ cwd: ctx.cwd }, transport);
    await expect(driver.open(() => [])).rejects.toThrow(/(?:older than Briefy needs to drive it \(2\.1\.310 or later\)|could not read a release version).*run `claude update`/u);
    expect(fixture.transport.start).not.toHaveBeenCalled();
    await driver.close();
    await chat.close();
  });

  it('initializes the catalog binary even when PATH names a different installation', async () => {
    const fixture = binaryFixture();
    const driver = claudeBinaryDriver({ cwd: ctx.cwd, binary: '/sdk/claude', binarySource: 'catalog', persist: false }, fixture.transport);
    try {
      await driver.open(() => ['--print']);
      const run = await fixture.spawned();
      expect(run.bin).toBe('/sdk/claude');
      expect(fixture.transport.version).toHaveBeenCalledExactlyOnceWith('/sdk/claude');
      expect(fixture.transport.installed).not.toHaveBeenCalled();
      expect(run.send).toHaveBeenCalledTimes(1);
      expect(JSON.parse(run.send.mock.calls[0]?.[0] ?? '')).toMatchObject({ type: 'control_request', request: { subtype: 'initialize' } });
    } finally { await driver.close(); }
  });

  it.each(['2.1.310', '2.1.311', '2.1.999', '2.2.0', '3.0.0'])('shares the persistent driver and initialize catalog without losing idle usage or turn ownership on %s', async (version) => {
    const fixture = binaryFixture(['initialize']);
    vi.mocked(fixture.transport.version).mockResolvedValue(version);
    const messages: unknown[] = [];
    const ended = vi.fn();
    const args = vi.fn((session: string | null) => ['--print', ...(session === null ? [] : ['--resume', session])]);
    const driver = claudeBinaryDriver({ cwd: ctx.cwd, resume: BINARY_SESSION, observer: { message: (value) => { messages.push(value); }, ended } }, fixture.transport);
    const opening = driver.open(args);
    const { run, started } = await heldStart(fixture);
    started({ models: [{ value: 'opus', resolvedModel: 'claude-opus-5-5' }] });
    const protocol = await opening;
    expect(await protocol.initialize()).toEqual({ models: [{ value: 'opus', resolvedModel: 'claude-opus-5-5' }] });
    expect(await protocol.initialize()).toEqual({ models: [{ value: 'opus', resolvedModel: 'claude-opus-5-5' }] });
    expect(run.send).toHaveBeenCalledOnce();
    const uuid = '123e4567-e89b-42d3-a456-426614174001';
    const turn = protocol.begin('only the new input', driver.sessionId(), uuid);
    expect(await binaryWrite(run, 'user')).toMatchObject({ uuid, session_id: BINARY_SESSION, message: { content: 'only the new input' } });
    const stale = { ...binaryResult('old result'), user_message_uuid: 'another-turn', result_index: 0 };
    const background = { ...binaryResult('background result'), origin: 'task-notification', result_index: 0 };
    run.emit(stale);
    run.emit(background);
    await binaryBarrier(run);
    expect(() => protocol.begin('too early', driver.sessionId())).toThrow(/still draining/u);
    const delta = binaryDelta('first word');
    run.emit(delta);
    expect(await turn.messages[Symbol.asyncIterator]().next()).toEqual({ done: false, value: delta });
    const child = binaryDelta('worker child', 'child');
    run.emit(child);
    const result = { ...binaryResult(), user_message_uuid: uuid, result_index: 0 };
    run.emit(result);
    await turn.done.promise;
    const idle = { type: 'system', subtype: 'task_notification', session_id: BINARY_SESSION, tool_use_id: 'background-call' };
    run.emit(idle);
    await binaryBarrier(run);
    expect(messages).toEqual([stale, background, delta, child, result, idle]);
    const observed = protocol.begin('observer only', driver.sessionId(), uuid, 'observer');
    const nextResult = { ...result, result_index: 1 };
    run.emit(delta);
    run.emit(nextResult);
    await observed.done.promise;
    expect(await observed.messages[Symbol.asyncIterator]().next()).toEqual({ done: true, value: undefined });
    expect(messages).toEqual([stale, background, delta, child, result, idle, delta, nextResult]);
    expect(await driver.open(args)).toBe(protocol);
    expect(args).toHaveBeenCalledExactlyOnceWith(BINARY_SESSION);
    expect(run.args).toEqual(['--print', '--resume', BINARY_SESSION]);
    expect(fixture.transport.start).toHaveBeenCalledExactlyOnceWith('/installed/claude', run.args, ctx.cwd, driver.signal);
    expect(driver.protocolStats()).toEqual({ spawns: 1, ...binaryBytes(fixture.traffic) });
    await driver.close();
    await driver.close();
    expect(ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'The installed CLI chat is closed.' }));
    expect(run.stop).toHaveBeenCalledOnce();
    await expect(driver.open(args)).rejects.toThrow(/closed/u);
  });

  it.each([
    { options: { cwd: 'relative' }, error: /absolute folder/u },
    { options: { cwd: ctx.cwd, resume: '../not-a-session' }, error: /session UUID/u },
  ])('refuses invalid raw session options before discovery ($error)', async ({ options, error }) => {
    const fixture = binaryFixture();
    const driver = claudeBinaryDriver(options, fixture.transport);
    await expect(driver.open(() => [])).rejects.toThrow(error);
    expectNoBinaryDiscovery(fixture.transport);
    await driver.close();
  });

  it('closes refused and cancelled startups so the next turn starts fresh', async () => {
    for (const failure of ['refused', 'cancelled']) {
      const fixture = binaryFixture(['initialize']);
      const driver = claudeBinaryDriver({ cwd: ctx.cwd }, fixture.transport);
      const cancel = new AbortController();
      const opening = driver.open(() => ['--print'], cancel.signal);
      const run = await fixture.spawned();
      const initial = z.object({ request_id: z.string(), request: z.object({ subtype: z.literal('initialize') }) }).parse(await binaryWrite(run, 'control_request'));
      if (failure === 'cancelled') cancel.abort(new Error('startup cancelled'));
      else run.emit({ type: 'control_response', response: { subtype: 'error', request_id: initial.request_id, error: 'protocol refused' } });
      await expect(opening).rejects.toThrow(failure === 'cancelled' ? /startup cancelled/u : /protocol refused/u);
      expect(run.stop).toHaveBeenCalledOnce();
      expect(run.send).toHaveBeenCalledOnce(); // no user turn on a failed initialization
      const retry = driver.open(() => ['--print']);
      const next = await fixture.spawned();
      const initializing = z.object({ request_id: z.string() }).parse(await binaryWrite(next, 'control_request'));
      next.emit({ type: 'control_response', response: { subtype: 'success', request_id: initializing.request_id, response: {} } });
      const turn = (await retry).begin('retry', driver.sessionId());
      expect(await binaryWrite(next, 'user')).toMatchObject({ message: { content: 'retry' } });
      next.emit(binaryResult('fresh'));
      expect(fixture.transport.start).toHaveBeenCalledTimes(2);
      await turn.done.promise;
      expect(turn.failure).toBeNull();
      expect(await turn.messages[Symbol.asyncIterator]().next()).toEqual({ done: false, value: binaryResult('fresh') });
      await driver.close();
    }
  });

  it('cancels a pending permission callback without writing a late response', async () => {
    const permission = Promise.withResolvers<Readonly<Record<string, unknown>>>();
    const canUseTool = vi.fn<(request: Readonly<Record<string, unknown>>, signal: AbortSignal) => typeof permission.promise>(() => permission.promise);
    const { driver, protocol, run } = await openedDriver({ controls: { canUseTool } });
    const turn = protocol.begin('file a task', driver.sessionId());
    run.emit({ type: 'control_request', request_id: 'cancelled', request: { subtype: 'can_use_tool', tool_name: 'Read', tool_use_id: 'r1', input: {} } });
    run.emit({ type: 'control_cancel_request', request_id: 'cancelled' });
    await binaryBarrier(run);
    expect(canUseTool.mock.calls[0]?.[1].aborted).toBe(true);
    permission.resolve({ behavior: 'allow', updatedInput: {} });
    run.emit(binaryResult());
    await turn.done.promise;
    expect(turn.failure).toBeNull();
    expect(run.send.mock.calls.filter(([line]) => line.includes('\"request_id\":\"cancelled\"'))).toHaveLength(0);
    await driver.close();
  });

  it.each([true, false])('reads recorded text and cache bytes through the binary reader (whole harness: %s)', async (whole) => {
    recordedStream.lines = [
      JSON.stringify(block({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'First word → ' } })),
      JSON.stringify(block({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'edit a.ts' } })),
      JSON.stringify({ ...binaryResult('First word → edit a.ts'), total_cost_usd: 0, ttft_ms: undefined, usage: { input_tokens: 12, output_tokens: 7, cache_read_input_tokens: 24000, cache_creation_input_tokens: 900 }, modelUsage: { m: { inputTokens: 12, outputTokens: 7, cacheReadInputTokens: 24000, cacheCreationInputTokens: 900, contextWindow: 200000 } } }),
    ];
    const sharedFixture = binaryFixture();
    const heardFrames = vi.fn();
    const shared = whole ? binarySession(sharedFixture, heardFrames) : {
      provider: claudeChatProvider({ ...ctx, model: 'm', effort: 'high', binary: '/installed/claude' }, sharedFixture.transport),
    };
    const queries = opened.length;
    const sharedEvents = binaryEvents(shared.provider.stream(asked('auto', 'RECORDED')));
    const sharedRun = await sharedFixture.next();
    for (const line of recordedStream.lines) sharedRun.emit(line);
    expect(await sharedEvents).toEqual([
      { type: 'delta', text: 'First word → ' }, { type: 'delta', text: 'edit a.ts' },
      { ...BINARY_DONE, providerTtftMs: null, usage: { input: 12, output: 7, cacheRead: 24000, cacheWrite: 900 } },
    ]);
    expect(await binaryWrite(sharedRun, 'user')).toMatchObject({ message: { content: 'RECORDED' } });
    expect(heardFrames.mock.calls.map(([frame]) => JSON.stringify(frame))).toEqual(whole ? recordedStream.lines : []);
    expect(opened).toHaveLength(queries);
    expect(sharedRun.args[sharedRun.args.indexOf('--thinking') + 1]).toBe(whole ? 'disabled' : 'adaptive');
    if (whole) expect(sharedRun.args[sharedRun.args.indexOf('--append-system-prompt') + 1]).toMatch(/\n\np$/u);
    if (!whole) {
      expect(sharedRun.args[sharedRun.args.indexOf('--effort') + 1]).toBe('high');
      expect(sharedRun.args[sharedRun.args.indexOf('--system-prompt') + 1]).toBe(ctx.prefix);
      expect(sharedRun.args).toContain('--strict-mcp-config');
      expect(sharedRun.args[sharedRun.args.indexOf('--tools') + 1]).toBe('');
      expect(sharedRun.args[sharedRun.args.indexOf('--setting-sources') + 1]).toBe('');
    }
    await shared.provider.close();
  });

  // Its commands run in Briefy's sandbox through the CLI's own prefix, fixed as it starts: so the CLI starts with it, is
  // told where its commands run, and the sandbox's say on the proxy ends as the chat closes.
  it('starts the CLI with its commands’ sandbox, tells it so, and ends that sandbox as the chat closes', async () => {
    vi.spyOn(binaryLookup, 'onPathAsync').mockResolvedValue('/installed/claude');
    vi.spyOn(binaryLookup, 'cliVersion').mockResolvedValue(ok('2.1.311'));
    const spawn = spawnedCli('hello');
    const { door } = heardDoor();
    let ended = 0;
    const harness = wholeHarness({ ...door, sandbox: () => Promise.resolve(ok({ jail: unjailed(), env: { HTTPS_PROXY: 'http://chat:pw@127.0.0.1:1' }, shut: null, done: () => { ended += 1; } })) }, ctx.prefix, ctx.cwd);
    const provider = claudeChatProvider({ ...ctx, model: 'm', effort: 'none', binary: '/installed/claude', harness });
    try {
      expect(await collectText(provider, asked('auto', 'hi'), new AbortController().signal)).toMatchObject({ ok: true, value: { text: 'hello' } });
      const [, args, options] = spawn.mock.calls[0] ?? [];
      const prefix = options?.env?.['CLAUDE_CODE_SHELL_PREFIX'] ?? '';
      expect([prefix.endsWith('-commands.sh'), readFileSync(prefix, 'utf8').includes("HTTPS_PROXY='http://chat:pw@127.0.0.1:1'")]).toEqual([true, true]);
      expect(args?.[(args.indexOf('--append-system-prompt')) + 1]).toContain('Your Bash commands run in Briefy’s sandbox');
      // …and as flag settings, which say the same.
      expect(JSON.parse(args?.[args.indexOf('--settings') + 1] ?? '')).toEqual({ env: { CLAUDE_CODE_SHELL: options?.env?.['CLAUDE_CODE_SHELL'], CLAUDE_CODE_SHELL_PREFIX: prefix } });
      expect(ended).toBe(0);
    } finally { await provider.close(); vi.restoreAllMocks(); }
    expect(ended).toBe(1);
  });

  it('opens a session that holds no tool with none of the CLI’s own, none of the user’s servers, and Briefy’s server listing none', async () => {
    const fixture = binaryFixture(), provider = claudeChatProvider({ ...BINARY_OPTIONS, tools: [] }, fixture.transport);
    const events = binaryEvents(provider.stream(asked('none', 'hi'))), run = await fixture.next();
    expect(run.args.slice(run.args.indexOf('--tools'), run.args.indexOf('--tools') + 2)).toEqual(['--tools', '']);
    expect(run.args).toContain('--strict-mcp-config');
    expect(run.args).not.toContain('--allowedTools');
    expect(run.args).not.toContain('--prompt-suggestions');
    await binaryWrite(run, 'user');
    expect(await binaryControl(run, 'list', chatMcp('tools/list'))).toMatchObject({ response: { mcp_response: { result: { tools: [] } } } });
    run.emit(binaryResult('hello'));
    await events;
    await provider.close();
  });

  it('starts the chat on the context size set, and an aside on none', async () => {
    onTestFinished(() => { holdSettings({}); });
    holdSettings({ '': { contextSize: 200_000 } });
    /** The flag settings a session starts with, or null where it is given none. */
    const settings = async ({ whole }: { readonly whole: boolean }): Promise<unknown> => {
      const fixture = binaryFixture(), provider = whole ? binarySession(fixture).provider : claudeChatProvider({ ...ctx, model: 'm', effort: 'none', binary: '/installed/claude' }, fixture.transport);
      const events = binaryEvents(provider.stream(asked('auto', 'hi'))), run = await fixture.next();
      await binaryWrite(run, 'user');
      run.emit(binaryResult('hello'));
      await events;
      await provider.close();
      const at = run.args.indexOf('--settings');
      return at < 0 ? null : JSON.parse(run.args[at + 1] ?? '');
    };
    expect([await settings({ whole: true }), await settings({ whole: false })]).toEqual([{ autoCompactWindow: 200_000 }, null]);
  });

  it('differences each model across shared-reader turns, retains failed usage and never adds main-loop usage twice', async () => {
    const fixture = binaryFixture();
    const { provider } = binarySession(fixture);
    const first = binaryEvents(provider.stream(asked('auto', 'first')));
    const run = await fixture.next();
    await binaryWrite(run, 'user');
    const model = (inputTokens: number, outputTokens: number) => ({ inputTokens, outputTokens, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow: 200000 });
    run.emit({ ...binaryResult('first'), total_cost_usd: 0, modelUsage: { m: model(12, 7), subagent: model(4, 3) }, ttft_ms: 31 });
    expect((await first).at(-1)).toEqual({ ...BINARY_DONE, providerTtftMs: 31, usage: { input: 16, output: 10, cacheRead: 0, cacheWrite: 0 } });
    const failed = binaryEvents(provider.stream(asked('auto', 'fails')));
    await binaryWrite(run, 'user');
    run.emit({ ...binaryResult('failed'), is_error: true, total_cost_usd: 0, modelUsage: { m: model(16, 8), subagent: model(4, 3) } });
    expect(await failed).toEqual([{ type: 'error', message: 'failed', usageObservation: { usage: { input: 4, output: 1, cacheRead: 0, cacheWrite: 0 }, completeness: 'partial', terminal: true } }]);
    const second = binaryEvents(provider.stream(asked('auto', 'second')));
    await binaryWrite(run, 'user');
    run.emit({ ...binaryResult('second'), total_cost_usd: 0, modelUsage: { m: model(20, 9), subagent: model(4, 3), other: model(6, 5) } });
    expect((await second).at(-1)).toEqual({ ...BINARY_DONE, providerTtftMs: 1, usage: { input: 10, output: 6, cacheRead: 0, cacheWrite: 0 } });
    expect(fixture.transport.start).toHaveBeenCalledOnce();
    await provider.close();
  });

  const payers = [
    ['nothing on a plan', 'none', false, null],
    ['a plan’s paid extra usage', 'none', true, 'extra usage'],
    ['an API account', '/login managed key', false, 'an API account'],
  ] as const;
  it.each(payers)('books what the CLI bills for a turn, a cut one by its requests, and says so once: %s', async (_, apiKeySource, isUsingOverage, who) => {
    const store = freshStore(), taken = store.takeRequest(ctx.cwd, 'root', 'one');
    if (!taken.ok) throw taken.error;
    const fixture = binaryFixture(), { provider } = binarySession(fixture, undefined, { on: { resume: null } }), model = 'claude-sonnet-5', heard: StreamEvent[] = [], saved: unknown[] = [];
    provider.saved?.named((_id, totals) => saved.push(totals));
    const metered = invocationProvider(provider, { store, parent: { repo: ctx.cwd, ref: 'root', at: taken.value.request.at }, dispatchId: null, taskId: null, goalId: null, workerId: 'front', path: 'claude-binary:cli', role: 'front', model: 'default', cost: () => 0 });
    const turn = async (frames: (run: BinaryRun) => void): Promise<void> => {
      const events = binaryEvents(metered.stream(asked('auto', 'typed')));
      run ??= await fixture.next();
      await binaryWrite(run, 'user');
      run.emit({ type: 'system', subtype: 'init', apiKeySource, session_id: BINARY_SESSION });
      frames(run);
      heard.push(...await events);
    };
    let run: BinaryRun | undefined;
    await turn((on) => {
      on.emit({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', isUsingOverage } });
      on.emit({ ...binaryResult('one', 1), uuid: 'r1', total_cost_usd: 0.5 });
    });
    await turn((on) => { on.emit({ ...binaryResult('two', 2), uuid: 'r2', total_cost_usd: 0.75 }); });
    const request = { type: 'assistant', parent_tool_use_id: null, session_id: BINARY_SESSION, message: { id: 'm3', model, content: [], usage: usageOf(1000, 0, 100) } };
    await turn((on) => { on.emit(request); on.finish(); });
    const rows = store.usage({}), cut = costUsd(model, { input: 1000, output: 100, cacheRead: 0 }) ?? 0;
    expect(cut).toBeGreaterThan(0);
    expect(rows.ok && rows.value.map((r) => r.costUsd)).toEqual(who === null ? [0, 0] : [0.5, 0.25, cut]);
    expect(heard.flatMap((e) => (e.type === 'unmodeled' && e.text.includes('/budget day') ? [e.text.includes(who ?? '')] : []))).toEqual(who === null ? [] : [true]);
    // The conversation is taken up after a restart from what was saved last: a booked cut turn's tokens are in it.
    const tokens = (input: number, output: number) => ({ inputTokens: input, outputTokens: output, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 });
    expect(saved.at(-1)).toEqual(who === null ? { m: tokens(2, 2) } : { m: tokens(2, 2), [model]: tokens(1000, 100) });
    await provider.close();
    store.close();
  });

  it('opens the production whole harness, caches its MCP handshake and enforces owned permissions and turn tokens', async () => {
    const fixture = binaryFixture();
    const board: ManagedTool = { name: 'board', description: 'Read the board', inputSchema: { type: 'object' }, alwaysLoaded: true, shape: {} };
    const tools = [TOOL, board];
    let turn: { id: string; owner: string } | null = { id: 'one', owner: 'front-owner-one' };
    const over: unknown = expect.stringContaining('say in your report what you wanted from this tool');
    const dispatch = vi.fn(() => Promise.resolve(ok({ tasks: ['42'] })));
    const frontTools = createFrontTools({ tools, dispatch, folder: ctx.cwd, turn: () => turn });
    const { provider, h } = binarySession(fixture, () => undefined, { tools, dispatch, frontTools, toolOwner: () => turn?.owner, thinks: true });
    const events = binaryEvents(provider.stream(asked('auto', 'show the board')));
    const run = await fixture.next();
    const initialize = await binaryWrite(run, 'control_request');
    expect(initialize).toMatchObject({ request: {
      subtype: 'initialize', sdkMcpServers: ['briefy'],
      hooks: { PreToolUse: [{ hookCallbackIds: ['worker-0-0', 'worker-0-1', 'worker-0-2'] }] },
      sdkMcpServerManifests: { briefy: {
        initializeResult: { protocolVersion: '2025-11-25', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'briefy', version: '1' } },
        toolsListResult: { tools: [{ name: 'board', description: 'Read the board', inputSchema: { type: 'object' }, _meta: { 'anthropic/alwaysLoad': true } }] },
      } },
    } });
    expect(run.args[run.args.indexOf('--setting-sources') + 1]).toBe('user');
    expect(run.args[run.args.indexOf('--tools') + 1]).toBe('default');
    expect(run.args[run.args.indexOf('--disallowedTools') + 1]).toBe('EnterWorktree,ExitWorktree');
    expect(run.args[run.args.indexOf('--append-system-prompt') + 1]).toMatch(/\n\np$/u);
    expect(run.args).not.toContain('--settings');
    expect(run.args).toContain('--prompt-suggestions');
    expect(run.args).toContain('--no-session-persistence');
    expect(run.args).not.toContain('--bare');
    expect(run.args).not.toContain('--strict-mcp-config');
    expect(run.args).not.toContain('--allowedTools');
    expect(run.args).not.toContain('--thinking');
    expect(await binaryControl(run, 'init', chatMcp('initialize', { protocolVersion: '2025-11-25' }))).toMatchObject({ subtype: 'success', response: { mcp_response: { result: { serverInfo: { name: 'briefy', version: '1' } } } } });
    expect(await binaryControl(run, 'list', chatMcp('tools/list'))).toMatchObject({ response: { mcp_response: { result: { tools: [{ name: 'board' }] } } } });
    const permission = { subtype: 'can_use_tool', tool_name: 'mcp__briefy__board', tool_use_id: 'board', input: {} };
    expect(await binaryControl(run, 'owned', { ...permission, mcp_server: { name: 'briefy', source: 'sdk' } })).toMatchObject({ response: { behavior: 'allow', updatedInput: {} } });
    expect(h.permitted).toEqual([]);
    await binaryControl(run, 'configured', { ...permission, mcp_server: { name: 'briefy', source: 'user' } });
    expect(h.permitted).toEqual([{ kind: 'other', name: 'mcp__briefy__board', input: {} }]);
    expect(await binaryControl(run, 'shell', { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'bash', input: { command: 'touch made.txt' } })).toMatchObject({ response: { behavior: 'deny', message: 'denied by user: shell' } });
    const pre = { hook_event_name: 'PreToolUse', session_id: BINARY_SESSION, transcript_path: '', cwd: ctx.cwd, tool_use_id: 'edit', tool_name: 'Edit', tool_input: { file_path: '/tmp/.env', old_string: 'a', new_string: 'b' } };
    expect(await binaryControl(run, 'forbid', { subtype: 'hook_callback', callback_id: 'worker-0-0', input: pre })).toMatchObject({ response: { hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'refused by Briefy: never read .env' } } });
    await binaryControl(run, 'prepare', { subtype: 'hook_callback', callback_id: 'worker-0-2', input: { ...pre, tool_input: { file_path: '/tmp/a.ts', old_string: 'a', new_string: 'b' } } });
    expect(h.seen).toEqual(['edit edit edit {"path":"a.ts"}']);
    expect(await binaryControl(run, 'board-call', chatMcp('tools/call', { name: 'board', arguments: {} }))).toMatchObject({ response: { mcp_response: { result: { isError: false, content: [{ type: 'text', text: '{"tasks":["42"]}' }] } } } });
    turn = { id: 'two', owner: 'front-owner-two' };
    expect(await binaryControl(run, 'stale', chatMcp('tools/call', { name: 'board', arguments: {} }))).toMatchObject({ response: { mcp_response: { result: { isError: true, content: [{ text: over }] } } } });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('board', {}, expect.any(AbortSignal));
    expect(await binaryControl(run, 'unknown', { ...chatMcp('tools/list'), server_name: 'configured' })).toMatchObject({ subtype: 'error', error: 'Unknown installed CLI MCP server: configured' });
    run.emit(chatResult());
    expect((await events).at(-1)).toEqual({ ...BINARY_DONE, providerTtftMs: 1 });
    turn = null;
    expect(await binaryControl(run, 'between', chatMcp('tools/call', { name: 'board', arguments: {} }))).toMatchObject({ response: { mcp_response: { result: { isError: true, content: [{ text: over }] } } } });
    turn = { id: 'two', owner: 'front-owner-two' };
    const next = binaryEvents(provider.stream(asked('auto', 'new turn')));
    await binaryWrite(run, 'user');
    expect(await binaryControl(run, 'fresh', chatMcp('tools/call', { name: 'board', arguments: {} }))).toMatchObject({ response: { mcp_response: { result: { isError: false } } } });
    run.emit(chatResult('next', 2));
    await next;
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(fixture.transport.start).toHaveBeenCalledOnce();
    await provider.close();
  });

  const givenUp = [
    { how: 'its control request', packet: { type: 'control_cancel_request', request_id: 'held' } },
    { how: 'an MCP notification', packet: { type: 'control_request', request_id: 'gone', request: { subtype: 'mcp_message', server_name: 'briefy', message: { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } } } } },
  ];
  it.each(givenUp)('stops a tool call the CLI gives up on by $how', async ({ packet }) => {
    const fixture = binaryFixture(), signals: (AbortSignal | undefined)[] = [];
    const board: ManagedTool = { name: 'board', description: 'Read the board', inputSchema: { type: 'object' }, shape: {} };
    const answer = Promise.withResolvers<ReturnType<typeof ok<string>>>();
    const dispatch = (_name: string, _input: unknown, signal?: AbortSignal): typeof answer.promise => { signals.push(signal); return answer.promise; };
    const { provider } = binarySession(fixture, () => undefined, { tools: [board], dispatch });
    onTestFinished(() => provider.close());
    const events = binaryEvents(provider.stream(asked('auto', 'read it')));
    const run = await fixture.next();
    run.emit({ type: 'control_request', request_id: 'held', request: chatMcp('tools/call', { name: 'board', arguments: {} }) });
    await vi.waitFor(() => { expect(signals.map((s) => s?.aborted)).toEqual([false]); });
    run.emit(packet);
    await vi.waitFor(() => { expect(signals.map((s) => s?.aborted)).toEqual([true]); });
    answer.resolve(ok('late'));
    run.emit(chatResult());
    expect((await events).at(-1)).toMatchObject({ type: 'done' });
  });

  it('keeps the production first word immediate, serializes image turns, drains aborts and hears retries and suggestions', async () => {
    const fixture = binaryFixture(['interrupt']);
    vi.mocked(fixture.transport.version).mockResolvedValue('2.1.311');
    const { provider } = binarySession(fixture);
    const suggested = Promise.withResolvers<string>();
    provider.hears?.((line) => { suggested.resolve(line); });
    const cancel = new AbortController();
    const first = provider.stream(asked('auto', 'first'), cancel.signal)[Symbol.asyncIterator]();
    const word = first.next();
    const run = await fixture.next();
    await binaryWrite(run, 'user');
    run.emit(binaryDelta('first word'));
    expect(await word).toEqual({ done: false, value: { type: 'delta', text: 'first word' } });
    const interrupted = binaryEvents({ [Symbol.asyncIterator]: () => first });
    const next = binaryEvents(provider.stream({ ...asked('auto', ''), messages: [{ role: 'user', content: '', images: [{ mediaType: 'image/png', data: 'aGVsbG8=' }] }] }));
    const interrupt = await interruptBinary(run, cancel);
    run.emit({ ...chatResult('old'), result_index: 0 });
    await expectQueuedUser(run);
    run.emit({ type: 'control_response', response: { subtype: 'success', request_id: interrupt.request_id, response: {} } });
    expect(await binaryWrite(run, 'user')).toMatchObject({ message: { content: [BINARY_PNG, { type: 'text', text: '' }] } });
    run.emit({ ...chatResult('duplicate old'), result_index: 0 });
    run.emit({ ...chatResult('background'), parent_tool_use_id: 'child', result_index: 1 });
    run.emit({ ...chatResult('background'), origin: { kind: 'peer' }, result_index: 1 });
    run.emit({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 533, error_status: null, error: 'unknown' });
    run.emit({ ...chatResult(''), result_index: 1, modelUsage: { m: { inputTokens: 3, outputTokens: 4, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow: 200000 } }, ttft_ms: 31 });
    run.emit({ type: 'prompt_suggestion', suggestion: 'what next?' });
    expectBinaryError(await interrupted, /cancelled/u);
    expect(await next).toEqual([
      { type: 'retry', attempt: 1, of: 10, inMs: 533, reason: UNREACHABLE, cause: { kind: 'offline' } },
      { type: 'delta', text: 'The installed CLI returned no text.' },
      { ...BINARY_DONE, providerTtftMs: 31, usage: { input: 3, output: 4, cacheRead: 0, cacheWrite: 0 } },
    ]);
    expect(await suggested.promise).toBe('what next?');
    expect(fixture.transport.start).toHaveBeenCalledOnce();
    await provider.close();
  });

  /** A chat on a CLI that names each line as it begins, its first line sent, and the turns of its own heard: each one's
   *  stop as it opened (`stops`), and its words or failure as it ended (`spoken`), or `stopped`. */
  const namingChat = async (line: string, o: { readonly held?: readonly string[]; readonly signal?: AbortSignal } = {}) => {
    const fixture = binaryFixture(o.held);
    const { provider } = binarySession(fixture);
    const spoken: string[] = [], stops: (() => boolean)[] = [], owned: (string | null)[] = [];
    provider.owns?.((id) => { owned.push(id); });
    provider.speaks?.((stop) => {
      stops.push(stop);
      return (end) => { spoken.push('words' in end ? end.words : 'failed' in end ? end.failed : 'stopped'); };
    });
    const first = binaryEvents(provider.stream(asked('auto', line), o.signal));
    const run = await fixture.next();
    run.emit({ type: 'system', subtype: 'init', apiKeySource: 'none', session_id: BINARY_SESSION, capabilities: ['interrupt_cancel_queued_v1', 'msg_lifecycle_v1'] });
    return { provider, spoken, stops, owned, first, run, sent: z.object({ uuid: z.string() }).parse(await binaryWrite(run, 'user')).uuid };
  };
  const begins = (at: BinaryRun, id: string): void => { at.emit({ type: 'command_lifecycle', state: 'started', command_uuid: id }); };
  /** A timer the CLI set fires, as 2.1.358 sends it: a lifecycle under an id of its own, words, a result with no origin. */
  const timerFires = (at: BinaryRun, index: number): void => {
    begins(at, 'timer-fire');
    at.emit(binaryDelta('Reminder: check the post.'));
    at.emit({ ...chatResult('Reminder: check the post.'), result_index: index });
  };

  // 2026-12-15, live: a command left running ended, the model said so, and it came glued to the answer of the next line.
  it('hears what the model says between lines on its own, and never as the next line’s answer', async () => {
    const { provider, spoken, first, run, sent } = await namingChat('start it');
    begins(run, sent);
    run.emit({ ...chatResult('started'), result_index: 0 });
    await first;
    const next = binaryEvents(provider.stream(asked('auto', '2+2?')));
    const line = z.object({ uuid: z.string() }).parse(await binaryWrite(run, 'user')).uuid;
    run.emit(binaryDelta('It finished.'));
    run.emit({ ...chatResult('It finished.'), origin: { kind: 'task-notification' }, result_index: 1 });
    begins(run, line);
    run.emit(binaryDelta('4'));
    run.emit({ ...chatResult('4'), result_index: 2 });
    expect((await next).flatMap((e) => (e.type === 'delta' ? [e.text] : []))).toEqual(['4']);
    expect(spoken).toEqual(['It finished.']);
    await provider.close();
  });

  // A timer the chat set fired between two lines: the CLI's frames as 2.1.358 sends them — a lifecycle under an id of its
  // own, words, and a result with no origin. Its words were the next line's answer, and each answer after was a line late.
  it('says what a timer the CLI set says when it fires, and each line after it gets its own answer', async () => {
    const { provider, spoken, first, run, sent } = await namingChat('remind me at 9:55');
    const words = (events: readonly StreamEvent[]): readonly string[] => events.flatMap((e) => (e.type === 'delta' ? [e.text] : e.type === 'done' ? ['done'] : []));
    begins(run, sent);
    run.emit({ ...chatResult('I will remind you.'), result_index: 0 });
    await first;
    timerFires(run, 1);
    await vi.waitFor(() => { expect(spoken).toEqual(['Reminder: check the post.']); });
    const answers: (readonly string[])[] = [];
    for (const [i, line] of ['take the file out', 'and the folder'].entries()) {
      const turn = binaryEvents(provider.stream(asked('auto', line)));
      begins(run, z.object({ uuid: z.string() }).parse(await binaryWrite(run, 'user')).uuid);
      run.emit(binaryDelta(`Answer ${String(i + 1)}.`));
      run.emit({ ...chatResult(`Answer ${String(i + 1)}.`), result_index: i + 2 });
      answers.push(words(await turn));
    }
    expect([answers, spoken]).toEqual([[['Answer 1.', 'done'], ['Answer 2.', 'done']], ['Reminder: check the post.']]);
    await provider.close();
  });

  it('ends a line on its own result with no origin, though a timer that fired before it began ended first', async () => {
    const { provider, spoken, first: turn, run, sent: line } = await namingChat('what is due?');
    timerFires(run, 0);
    // Said again, it is neither said twice nor the line's end.
    run.emit({ ...chatResult('Reminder: check the post.'), result_index: 0 });
    begins(run, line);
    run.emit(binaryDelta('The rent.'));
    run.emit({ ...chatResult('The rent.'), result_index: 1 });
    expect([(await turn).flatMap((e) => (e.type === 'delta' ? [e.text] : [])), spoken]).toEqual([['The rent.'], ['Reminder: check the post.']]);
    await provider.close();
  });

  // Positive evidence only: with no command of the CLI's own heard begin, a result ends the open line as it always did.
  it('ends a line on a result that names nothing, where the CLI said no beginning at all', async () => {
    const { provider, spoken, first, run } = await namingChat('/cost');
    run.emit({ ...chatResult('Total: $0.'), result_index: 0 });
    expect([(await first).at(-1)?.type, spoken]).toEqual(['done', []]);
    await provider.close();
  });

  /** A chat whose first line set a timer, answered. */
  const reminded = async (): ReturnType<typeof namingChat> => {
    const chat = await namingChat('remind me at 9:55');
    begins(chat.run, chat.sent);
    chat.run.emit({ ...chatResult('I will remind you.'), result_index: 0 });
    await chat.first;
    return chat;
  };
  // A timer's turn that failed said nothing: the reminder never came, and no error either.
  it.each([
    { end: { is_error: true, result: 'API Error: 529 overloaded' }, said: 'API Error: 529 overloaded' },
    { end: { subtype: 'error_max_turns', is_error: true, result: undefined, errors: [] }, said: 'error_max_turns' },
  ])('says a turn the CLI started on its own that failed, in its own words ($said)', async ({ end, said }) => {
    const { provider, spoken, run } = await reminded();
    begins(run, 'timer-fire');
    run.emit({ ...chatResult(''), ...end, result_index: 1 });
    await vi.waitFor(() => { expect(spoken).toEqual([`a turn the chat's CLI started on its own failed: ${said}`]); });
    await provider.close();
  });

  /** The turn of the CLI's own that is open, stopped: a bare interrupt, which the stand-in answers, and the result it ends on. */
  const stopsOwn = async ({ run, stops }: Awaited<ReturnType<typeof namingChat>>): Promise<void> => {
    expect(stops[0]?.()).toBe(true);
    z.object({ request: z.object({ subtype: z.literal('interrupt') }).strict() }).parse(await binaryWrite(run, 'control_request'));
    run.emit({ ...chatResult(''), subtype: 'error_during_execution', is_error: true, errors: ['stopped'], result_index: 1 });
  };
  it('opens a turn the CLI started on its own on its first words, stops it while it is at work, and says no failure for it', async () => {
    const chat = await reminded(), { provider, spoken, stops, owned, run } = chat;
    const interrupts = (): number => run.send.mock.calls.filter(([line]) => line.includes('"subtype":"interrupt"')).length;
    begins(run, 'timer-fire');
    // A helper agent's words open nothing: the turn opens on its own.
    run.emit({ ...binaryDelta('child'), parent_tool_use_id: 'tool-1' });
    expect(stops).toHaveLength(0);
    run.emit(binaryDelta('Reminder'));
    run.emit(binaryDelta(': check'));
    await vi.waitFor(() => { expect(stops).toHaveLength(1); });
    await stopsOwn(chat);
    // The next fire is its own turn: the stopped one ended stopped, and its stop asks nothing of the CLI any more.
    timerFires(run, 2);
    await vi.waitFor(() => { expect(spoken).toEqual(['stopped', 'Reminder: check the post.']); });
    expect([stops.length, stops[0]?.(), interrupts(), owned]).toEqual([2, false, 1, ['timer-fire', null, 'timer-fire', null]]);
    await provider.close();
  });

  /** A timer fires under `id` and says its first word: the turn of the CLI's own opens. */
  const opensOwn = async ({ run, stops }: Awaited<ReturnType<typeof namingChat>>, id: string): Promise<void> => {
    begins(run, id);
    run.emit(binaryDelta('Reminder'));
    await vi.waitFor(() => { expect(stops).toHaveLength(1); });
  };
  /** A chat whose timer fired and whose turn of its own is open. */
  const ownOpen = async (): ReturnType<typeof namingChat> => {
    const chat = await reminded();
    await opensOwn(chat, 'timer-fire');
    return chat;
  };
  it('shows nothing of a turn of its own with no words, and ends one open as stopped when the chat closes', async () => {
    const chat = await reminded(), { provider, spoken, stops, run } = chat;
    begins(run, 'timer-fire');
    // Its start, its thinking and an empty text block show nothing.
    run.emit(block({ type: 'message_start', message: { id: 'm1' } }));
    run.emit(block({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }));
    run.emit(block({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'nothing to add' } }));
    run.emit(block({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }));
    run.emit({ ...chatResult(''), result_index: 1 });
    expect(stops).toHaveLength(0);
    await opensOwn(chat, 'timer-fire-2');
    await provider.close();
    expect(spoken).toEqual(['stopped']);
  });

  it('stops a turn of its own while a line sent has not begun, and the line then runs as its own turn', async () => {
    const chat = await ownOpen(), { provider, spoken, stops, run } = chat;
    const next = binaryEvents(provider.stream(asked('auto', 'and the folder')));
    const line = z.object({ uuid: z.string() }).parse(await binaryWrite(run, 'user')).uuid;
    // A stop with no cancel_queued: the CLI keeps the line queued.
    await stopsOwn(chat);
    begins(run, line);
    run.emit(binaryDelta('Done.'));
    run.emit({ ...chatResult('Done.'), result_index: 2 });
    expect([(await next).flatMap((e) => (e.type === 'delta' ? [e.text] : [])), spoken]).toEqual([['Done.'], ['stopped']]);
    // Its turn over, nothing of the CLI's own is at work: its stop asks nothing.
    expect(stops[0]?.()).toBe(false);
    await provider.close();
  });

  it('names the command of its own at work as it begins, and says none as it ends or the chat closes', async () => {
    const { provider, owned, run } = await ownOpen();
    run.emit({ ...chatResult('Reminder: check the post.'), result_index: 1 });
    begins(run, 'timer-fire-2');
    await vi.waitFor(() => { expect(owned).toEqual(['timer-fire', null, 'timer-fire-2']); });
    await provider.close();
    expect(owned).toEqual(['timer-fire', null, 'timer-fire-2', null]);
  });

  it('says the words of a turn of its own that finished before its stop reached it', async () => {
    const { provider, spoken, stops, run } = await ownOpen();
    expect(stops[0]?.()).toBe(true);
    run.emit({ ...chatResult('Reminder: check the post.'), result_index: 1 });
    await vi.waitFor(() => { expect(spoken).toEqual(['Reminder: check the post.']); });
    await provider.close();
  });

  it('ends a turn of its own open when its CLI fails, in the failure’s words', async () => {
    const { provider, spoken, run } = await ownOpen();
    run.finish({ code: 1, error: 'the CLI ended' });
    await vi.waitFor(() => { expect(spoken).toEqual([expect.stringMatching(/^a turn the chat's CLI started on its own failed: .*the CLI ended/u)]); });
    await provider.close();
  });

  it('stops a line typed while a timer runs: the line is cancelled, the stop ends, and the next line gets its own answer', async () => {
    const cancel = new AbortController();
    const { provider, spoken, first, run, sent } = await namingChat('what is due?', { held: ['interrupt'], signal: cancel.signal });
    begins(run, 'timer-fire');
    run.emit(binaryDelta('Reminder'));
    cancel.abort(new Error('cancelled'));
    const stop = z.object({ request_id: z.string(), request: z.object({ subtype: z.literal('interrupt'), cancel_queued: z.literal(true) }) }).parse(await binaryWrite(run, 'control_request'));
    run.emit({ type: 'control_response', response: { subtype: 'success', request_id: stop.request_id, response: {} } });
    run.emit({ ...chatResult(''), subtype: 'error_during_execution', is_error: true, errors: ['stopped'], result_index: 0 });
    run.emit({ type: 'command_lifecycle', state: 'cancelled', command_uuid: sent });
    expectBinaryError(await first, /cancelled/u);
    const next = binaryEvents(provider.stream(asked('auto', 'and now?')));
    begins(run, z.object({ uuid: z.string() }).parse(await binaryWrite(run, 'user')).uuid);
    run.emit(binaryDelta('Now.'));
    run.emit({ ...chatResult('Now.'), result_index: 1 });
    expect([(await next).flatMap((e) => (e.type === 'delta' ? [e.text] : [])), spoken]).toEqual([['Now.'], []]);
    await provider.close();
  });

  it('streams before completion, keeps stdin open and sends only the newest input on the same process', async () => {
    const fixture = binaryFixture();
    const provider = claudeChatProvider({ ...BINARY_OPTIONS, effort: 'low' }, fixture.transport);
    const text = 'file a task; $(do not execute)';
    const iterator = provider.stream({ ...asked('auto', text), effort: 'low' })[Symbol.asyncIterator]();
    const first = iterator.next();
    const run = await fixture.next();
    expect(run.bin).toBe('/installed/claude');
    expect(run.cwd).toBe(ctx.cwd);
    expect(JSON.parse(run.send.mock.calls[1]?.[0] ?? '')).toEqual({ type: 'user', uuid: expect.any(String) as unknown, session_id: '', parent_tool_use_id: null, origin: { kind: 'human' }, message: { role: 'user', content: text } });
    expect(run.args.slice(0, 9)).toEqual(['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--permission-prompt-tool', 'stdio']);
    expect(run.args[run.args.indexOf('--system-prompt') + 1]).toBe(ctx.prefix);
    expect(run.args).toContain('--strict-mcp-config');
    expect(run.args.slice(run.args.indexOf('--tools'), run.args.indexOf('--tools') + 2)).toEqual(['--tools', '']);
    expect(run.args).not.toContain('--allowedTools');
    expect(run.args[run.args.indexOf('--model') + 1]).toBe('m');
    expect(run.args[run.args.indexOf('--effort') + 1]).toBe('low');
    expect(run.args).not.toContain(text);
    expect(JSON.parse(run.args[run.args.indexOf('--mcp-config') + 1] ?? '')).toEqual({ mcpServers: { briefy: { type: 'sdk', name: 'briefy' } } });
    run.emit(binaryDelta('sub-agent', 'child'));
    run.emit(binaryDelta('Filed '));
    expect(await first).toEqual({ done: false, value: { type: 'delta', text: 'Filed ' } });
    run.emit(binaryDelta('#42'));
    run.emit({ type: 'assistant', parent_tool_use_id: null, message: { id: 'a', model: 'm', usage: usageOf(1, 0, 1), content: [{ type: 'text', text: 'Filed #42' }] } });
    run.emit(binaryResult());
    expect(await binaryEvents({ [Symbol.asyncIterator]: () => iterator })).toEqual([
      { type: 'delta', text: '#42' },
      // One message, one model request (2026-12-03).
      { ...BINARY_DONE, reading: { context: 2, window: 200000, model: 'm' }, requests: 1 },
    ]);
    expect(run.stop).not.toHaveBeenCalled();
    const again = binaryEvents(provider.stream({ ...asked('auto', 'next'), messages: [{ role: 'user', content: text }, { role: 'assistant', content: 'Filed #42', toolCalls: [] }, { role: 'user', content: 'next' }] }));
    // A streamed word proves the next reader is active without an exit or a second spawn.
    const nextWord = Promise.withResolvers<undefined>();
    const originalSend = run.send.getMockImplementation();
    run.send.mockImplementation((line) => {
      originalSend?.(line);
      if (z.object({ type: z.string() }).parse(JSON.parse(line)).type === 'user') nextWord.resolve(undefined);
    });
    await nextWord.promise;
    expect(JSON.parse(run.send.mock.calls.at(-1)?.[0] ?? '')).toMatchObject({ type: 'user', session_id: BINARY_SESSION, message: { content: 'next' } });
    run.emit(binaryResult('Noted'));
    expect((await again).filter((e) => e.type === 'delta')).toEqual([{ type: 'delta', text: 'Noted' }]);
    expect(fixture.transport.start).toHaveBeenCalledOnce();
    await provider.close();
  });

  it.each([
    { activity: 'tool heartbeat', packet: { type: 'tool_progress', tool_use_id: 'u1', tool_name: 'Bash', parent_tool_use_id: null, elapsed_time_seconds: 30, heartbeat: true } },
    { activity: 'task start', packet: { type: 'system', subtype: 'task_started', task_id: 'task' } },
    { activity: 'task update', packet: { type: 'system', subtype: 'task_updated', task_id: 'task', patch: { status: 'completed' } } },
    { activity: 'task list', packet: { type: 'system', subtype: 'background_tasks_changed', tasks: [] } },
    { activity: 'task progress', packet: { type: 'system', subtype: 'task_progress' } },
    { activity: 'task completion', packet: { type: 'system', subtype: 'task_notification', task_id: 'task', summary: 'done', status: 'completed' } },
    { activity: 'tool reply', packet: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'done' }] } } },
    { activity: 'sub-agent reply', packet: { type: 'assistant', parent_tool_use_id: 'child', message: { id: 'child', model: 'm', usage: usageOf(1, 0, 1), content: [{ type: 'text', text: 'child reply' }] } } },
  ])('forwards $activity as alive without adding text', async ({ packet }) => {
    const { provider, events, run } = await openedBinaryTurn();
    run.emit({ type: 'system', subtype: 'init', apiKeySource: 'none' });
    run.emit(binaryDelta('child stream', 'child'));
    run.emit(packet);
    run.emit(binaryDelta('Filed #42'));
    run.emit(binaryResult());
    run.finish();
    expect(await events).toEqual([
      { type: 'alive' },
      { type: 'delta', text: 'Filed #42' },
      BINARY_DONE,
    ]);
    await provider.close();
  });

  // Measured on 2.1.357: the whole list comes again moments after the start, with the commands loaded since.
  it('takes the command list its CLI pushes in place of the one its start listed, and says nothing of the push', async () => {
    const fixture = binaryFixture(['initialize']);
    const provider = claudeChatProvider(BINARY_OPTIONS, fixture.transport);
    const events = binaryEvents(provider.stream(asked('auto')));
    const { run, started } = await heldStart(fixture);
    const row = (name: string) => ({ name, description: `runs ${name}`, argumentHint: '' });
    started({ commands: [row('hello')] });
    const atStart = await provider.commands?.();
    await run.user;
    run.emit({ type: 'system', subtype: 'commands_changed', commands: [row('hello'), row('later')], session_id: BINARY_SESSION });
    // A push in another shape replaces nothing.
    run.emit({ type: 'system', subtype: 'commands_changed', commands: 'later', session_id: BINARY_SESSION });
    run.emit(binaryDelta('Filed #42'));
    run.emit(binaryResult());
    expect(await events).toEqual([{ type: 'delta', text: 'Filed #42' }, BINARY_DONE]);
    expect([atStart, await provider.commands?.()]).toEqual([[row('hello')], [row('hello'), row('later')]]);
    await provider.close();
  });

  it.each([
    { reason: 'max_tokens', finish: 'length' },
    { reason: 'end_turn', finish: 'stop' },
    { reason: null, finish: 'stop' },
    { reason: undefined, finish: 'stop' },
  ])('preserves the result stop reason ($reason → $finish)', async ({ reason, finish }) => {
    const { provider, events, run } = await openedBinaryTurn();
    run.emit({ ...binaryResult(), stop_reason: reason });
    run.finish();
    expect(await events).toEqual([
      { type: 'delta', text: 'Filed #42' },
      { ...BINARY_DONE, finish },
    ]);
    await provider.close();
  });

  it.each([
    { result: 'Whole reply', expected: 'Whole reply' },
    { result: '', expected: 'The installed CLI returned no text.' },
  ])('shows complete text or an explicit empty state: $expected', async ({ result, expected }) => {
    const { provider, events, run } = await openedBinaryTurn();
    run.emit(binaryResult(result));
    run.finish();
    expect((await events).filter((e) => e.type === 'delta')).toEqual([{ type: 'delta', text: expected }]);
    await provider.close();
  });

  it.each([
    { lines: ['not JSON'], exit: { code: 0, error: '' }, error: /JSON/u },
    { lines: [{ type: 7 }], exit: { code: 0, error: '' }, error: /string/u },
    { lines: [], exit: { code: 0, error: '' }, error: /without a result/u },
    { lines: [], exit: { code: 7, error: 'CLI diagnostic' }, error: /CLI diagnostic/u },
    { lines: [{ ...binaryResult(), subtype: 'error_during_execution', is_error: true, errors: ['permission refused'] }], exit: { code: 0, error: '' }, error: /permission refused/u },
    { lines: [{ ...binaryResult(), usage: undefined }], exit: { code: 0, error: '' }, error: /usage/u },
  ])('reports protocol/process failures to the caller ($error)', async ({ lines, exit, error }) => {
    const { provider, events, run } = await openedBinaryTurn();
    for (const line of lines) run.emit(line);
    run.finish(exit);
    expectBinaryError(await events, error);
    await provider.close();
  });

  it.each([
    { request: { ...asked('auto'), messages: [] }, error: /nonempty user/u },
    { request: { ...asked('auto'), messages: [{ role: 'user' as const, content: ' ' }] }, error: /nonempty user/u },
    { request: { ...asked('auto'), prefix: 'changed' }, error: /appended instructions|prefix is fixed/u },
    { request: { ...asked('auto'), model: '--bad' }, error: /model name/u },
    { request: asked('none'), error: /cannot be withheld/u },
    { request: { ...asked('auto'), tools: [TOOL] }, error: /cannot bring any/u },
    { request: { ...asked('auto'), messages: [{ role: 'user' as const, content: 'look', images: [{ mediaType: 'image/png' as const, data: 'invalid base64' }] }] }, error: /valid base64/u },
  ])('refuses unsupported input without sending a user frame ($error)', async ({ request, error }) => {
    const fixture = binaryFixture();
    const chat = claudeChatProvider({ ...ctx, model: 'm', effort: 'none', binary: '/installed/claude' }, fixture.transport);
    expectBinaryError(await binaryEvents(chat.stream(request)), error);
    expect(fixture.traffic.sent.filter((line) => line.includes('\"type\":\"user\"'))).toHaveLength(0);
    await chat.close();
  });

  it.each(['cancel', 'close', 'ended'] as const)('drains an aborted production turn, stops the process on close, and takes no line after its CLI ended (%s)', async (how) => {
    const { fixture, provider, cancel, iterator, first, run } = await openedBinaryStream();
    run.emit(binaryDelta('First'));
    expect(await first).toEqual({ done: false, value: { type: 'delta', text: 'First' } });
    const remaining = binaryEvents({ [Symbol.asyncIterator]: () => iterator });
    if (how === 'cancel') { cancel.abort(new Error('cancelled')); run.emit(binaryResult()); }
    else if (how === 'ended') run.finish({ code: 1, error: 'the CLI ended' });
    else await provider.close();
    expectBinaryError(await remaining, /cancelled|closed|ended/u);
    if (how === 'ended') expectBinaryError(await binaryEvents(provider.stream(asked('auto'))), /poisoned/u);
    expect(run.stop).toHaveBeenCalledTimes(how === 'close' ? 1 : 0);
    expect(fixture.transport.start).toHaveBeenCalledOnce();
    await provider.close();
    expectBinaryError(await binaryEvents(provider.stream(asked('auto'))), /closed|poisoned/u);
  });

  // Own calls off (a plan row, `index.ts sessionCandidates`): no turn door, so the call goes to the front's dispatcher.
  it.each([true, false])('reaches a task tool through the existing Briefy MCP server with the turn owner (test-only filing, turn door: %s)', async (owned) => {
    const owner = 'fixture-briefy-owner-capability-32';
    const task = { name: 'delegate', description: 'File a task', inputSchema: { type: 'object' }, shape: {} } satisfies ManagedTool;
    const dispatch = vi.fn((name: string, input: unknown) => {
      const parsed = z.object({ brief: z.literal('add a regression') }).safeParse(input);
      return Promise.resolve(name === 'delegate' && parsed.success ? ok({ task: '42', brief: parsed.data.brief }) : err('invalid task'));
    });
    const door = createFrontTools({ tools: [task], dispatch, folder: ctx.cwd, turn: () => ({ id: 't-binary', owner }) });
    const fixture = binaryFixture();
    const { provider } = binarySession(fixture, () => undefined, { tools: [task], dispatch, ...(owned ? { frontTools: door, toolOwner: () => owner } : {}) });
    const events = binaryEvents(provider.stream(asked('auto', 'add a regression')));
    const run = await fixture.next();
    const reply = await binaryControl(run, 'delegate', chatMcp('tools/call', { name: 'delegate', arguments: { brief: 'add a regression' } }));
    expect(reply).toMatchObject({ subtype: 'success', response: { mcp_response: { result: { content: [{ type: 'text', text: '{"task":"42","brief":"add a regression"}' }], isError: false } } } });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('delegate', { brief: 'add a regression' }, expect.any(AbortSignal));
    run.emit(binaryDelta('Filed #42'));
    run.emit(binaryResult());
    run.finish();
    expect((await events).filter((e) => e.type === 'delta')).toEqual([{ type: 'delta', text: 'Filed #42' }]);
    await provider.close();
  });
});

describe('a goal as one conversation on the installed CLI', () => {
  const MOVE = { prompt: 'Drive the page.', description: 'The next steps.', shape: z.object({ steps: z.array(z.string()) }) };
  const talking = () => {
    const fixture = binaryFixture(), booked: (StreamEvent | null)[] = [];
    const talk = goalTalk({ tool: MOVE, model: 'm', book: (end) => { booked.push(end); }, open: (o) => claudeChatProvider({ ...o, cwd: ctx.cwd, model: 'm', effort: 'low', binary: '/installed/claude', waits: true }, fixture.transport) });
    const moved = (run: BinaryRun, id: number, message: number, step: string): void => {
      run.emit({ type: 'control_request', request_id: `call-${String(id)}`, request: { subtype: 'mcp_message', server_name: 'briefy', message: { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'next', arguments: { message, answer: { steps: [step] } } } } } });
    };
    return { fixture, booked, talk, moved };
  };
  const answeredTo = async (run: BinaryRun) => z.object({ response: z.object({ request_id: z.string(), response: z.object({ mcp_response: z.object({ result: z.object({ content: z.array(z.record(z.string(), z.unknown())) }) }) }) }) }).parse(await binaryWrite(run, 'control_response')).response;
  const stoppedEnd = { ...binaryResult(), subtype: 'error_during_execution', is_error: true, errors: ['stopped'] };

  it('starts with its own prompt and tool alone, and says the next message, with its picture, as the call’s result', async () => {
    const { fixture, booked, talk, moved } = talking(), first = talk.say({ text: 'the page' }), run = await fixture.next();
    expect(run.args[run.args.indexOf('--tools') + 1]).toBe('');
    expect(run.args[run.args.indexOf('--setting-sources') + 1]).toBe('');
    expect(run.args[run.args.indexOf('--allowedTools') + 1]).toBe('mcp__briefy__next');
    expect(run.args).toContain('--strict-mcp-config');
    expect(run.args).not.toContain('--prompt-suggestions');
    expect(JSON.parse(run.args[run.args.indexOf('--settings') + 1] ?? '')).toMatchObject({ env: { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0', DISABLE_AUTO_COMPACT: '1' } });
    moved(run, 1, 1, 'click');
    expect(await first).toEqual(ok({ move: { steps: ['click'] } }));
    const second = talk.say({ text: 'it changed', pictures: [{ mediaType: 'image/png', data: 'aGVsbG8=' }] });
    expect(await answeredTo(run)).toMatchObject({ request_id: 'call-1', response: { mcp_response: { result: { content: [{ type: 'text', text: 'Message 2.\nit changed' }, { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }] } } } });
    moved(run, 2, 2, 'done');
    expect(await second).toEqual(ok({ move: { steps: ['done'] } }));
    // The last call is never answered: the model is stopped, and its turn still says what it used.
    const closed = talk.close();
    run.emit(stoppedEnd);
    await closed;
    expect(booked).toHaveLength(1);
    expect(booked).toMatchObject([{ type: 'error', usageObservation: { usage: { input: 1, output: 1 } } }]);
    expect(run.send.mock.calls.filter(([line]) => line.includes('"interrupt"'))).toHaveLength(1);
  });

  it('gives an answer that came after its message was given up on to nobody, and one move for the message said again', async () => {
    const { fixture, talk, moved } = talking(), first = talk.say({ text: 'the page' }, 1), run = await fixture.next();
    expect(await first).toMatchObject({ ok: false, error: { over: false } });
    const moves: unknown[] = [], again = talk.say({ text: 'the page' }).then((r) => { moves.push(r); });
    moved(run, 1, 1, 'late');
    expect(await answeredTo(run)).toMatchObject({ request_id: 'call-1', response: { mcp_response: { result: { content: [{ text: 'Message 2.\nthe page' }] } } } });
    expect(moves).toEqual([]);
    moved(run, 2, 2, 'click');
    await again;
    expect(moves).toEqual([ok({ move: { steps: ['click'] } })]);
    const closed = talk.close();
    run.emit(stoppedEnd);
    await closed;
  });
});
