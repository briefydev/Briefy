import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ThreadEvent, Usage } from '@openai/codex-sdk';
import { costUsd } from '../providers/models.js';
import { tempDir } from './fixture.js';
import { elsewhereSaid } from './codex-elsewhere.js';
import { codexTurnUsage, pricedOnKey } from './codex-usage.js';
import type { Relayed } from './codex-events.js';
import { workerEvents } from './codex-events.js';

const first: Usage = { input_tokens: 100, output_tokens: 7, cached_input_tokens: 30, cache_write_input_tokens: 2, reasoning_output_tokens: 0 };
const second: Usage = { input_tokens: 260, output_tokens: 11, cached_input_tokens: 70, cache_write_input_tokens: 3, reasoning_output_tokens: 0 };
const total: Usage = { input_tokens: 360, output_tokens: 18, cached_input_tokens: 100, cache_write_input_tokens: 5, reasoning_output_tokens: 0 };
const session = 'test-session';
const folder = (home: string): string => join(home, 'sessions', '2026', '11', '18');
const file = (home: string, id = session): string => join(folder(home), `rollout-${id}.jsonl`);
const saved = (home: string, turn: string, usage: unknown, { asked, id = session }: { readonly asked?: string; readonly id?: string } = {}): void => {
  mkdirSync(folder(home), { recursive: true });
  writeFileSync(file(home, id), [
    { type: 'event_msg', payload: { type: 'task_started', turn_id: turn } },
    ...(asked === undefined ? [] : [{ type: 'turn_context', payload: { turn_id: turn, model: asked } }]),
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage } } },
  ].map((line) => JSON.stringify(line)).join('\n'));
};
/** The first event of every turn here. */
const started = (): Promise<ThreadEvent> => Promise.resolve({ type: 'thread.started', thread_id: session });
/** A replacement worker's home: the session file as the first home left it. */
const recoverInto = (home: string, recovered: string): void => {
  mkdirSync(folder(recovered), { recursive: true });
  copyFileSync(file(home), file(recovered));
};
const run = async (metered: ReturnType<typeof codexTurnUsage>, persist: () => void, reported: Usage): Promise<Relayed[]> => {
  async function* events(): AsyncGenerator<ThreadEvent> {
    yield await started();
    persist();
    yield { type: 'turn.completed', usage: reported };
  }
  const output: Relayed[] = [];
  for await (const event of (await metered)(events())) if (event.type === 'relayed') output.push(event);
  return output;
};
const metered = (home: string, id: string | null = session) => codexTurnUsage({ home, session: id });

describe('Codex exec usage across turns and recovery', () => {
  it.each(['session', 'turn'])('finds long-turn identity and baseline after recovery with %s counters', async (shape) => {
    const home = await tempDir(), recovered = await tempDir();
    const long = (at: string, turn: string, usage: Usage): void => {
      saved(at, turn, usage);
      // Both one large UTF-8 record and many small records exceed the former fixed tail.
      appendFileSync(file(at), '\n' + JSON.stringify({ payload: { type: 'message', text: '🙂'.repeat(80_000) } }));
      appendFileSync(file(at), ('\n' + JSON.stringify({ payload: { type: 'message', text: 'tool output' } })).repeat(5_000));
    };
    const one = await run(metered(home, null), () => { long(home, 'long-1', first); }, first);
    recoverInto(home, recovered);
    const two = await run(metered(recovered), () => { long(recovered, 'long-2', total); }, shape === 'session' ? total : second);
    expect([...one, ...two].flatMap((event) => event.events)).toMatchObject([
      { type: 'usage', usage: { input: 100, output: 7, cacheRead: 30, cacheWrite: 2 }, sourceKey: JSON.stringify(['codex-exec-turn', session, 'long-1']) },
      { type: 'usage', usage: { input: 260, output: 11, cacheRead: 70, cacheWrite: 3 }, sourceKey: JSON.stringify(['codex-exec-turn', session, 'long-2']) },
    ]);
  });

  it.each(['failed', 'throw', 'failed then SDK exit'].flatMap((failure) => ['The model is at capacity. Try again later.', 'You have hit your usage limit. Try again later.', 'connect EADDRNOTAVAIL api.example.test:443'].map((reason) => ({ failure, reason }))))('keeps the vendor failure last beside unknown usage ($failure: $reason)', async ({ failure, reason }) => {
    async function* events(): AsyncGenerator<ThreadEvent> {
      yield await started();
      if (failure !== 'throw') yield { type: 'turn.failed', error: { message: reason } };
      if (failure !== 'failed') throw new Error(failure === 'throw' ? reason : 'Codex exec exited with code 1: Reading prompt from stdin');
    }
    const seen = [];
    for await (const event of workerEvents((await metered(await tempDir(), null))(events()))) seen.push(event);
    expect(seen).toEqual([
      { type: 'error', message: 'Codex usage is unknown for this turn; its spend must not be treated as zero.' },
      { type: 'error', message: reason },
    ]);
    expect(seen.filter((event) => event.type === 'usage')).toHaveLength(0);
  });

  // The log is written as the CLI 0.177.1 leaves it: the class only once the turn's stream has ended.
  it('reads what ended a failed turn off its session log, never off its words', async () => {
    const end = (info: unknown, used = 100) => [
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 't' } },
      { type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: { primary: { used_percent: used, window_minutes: 300, resets_at: 1_800_000_000 }, secondary: null } } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', error: { message: 'x', codex_error_info: info } } },
    ].map((line) => JSON.stringify(line)).join('\n');
    const failedWith = async (info: unknown, tried = false) => {
      const home = await tempDir();
      async function* events(): AsyncGenerator<ThreadEvent> {
        yield await started();
        if (tried) yield { type: 'error', message: 'Reconnecting... 1/5 (stream disconnected before completion)' };
        yield { type: 'turn.failed', error: { message: 'model at capacity, usage limit, 401' } };
        mkdirSync(folder(home), { recursive: true });
        writeFileSync(file(home), end(info));
      }
      const seen = [];
      for await (const event of workerEvents((await metered(home, null))(events()))) seen.push(event);
      const last = seen.at(-1);
      return last?.type === 'error' ? last.cause : 'no error came last';
    };
    expect(await failedWith('usage_limit_exceeded')).toEqual({ kind: 'limit', resetsAt: 1_800_000_000_000 });
    expect(await failedWith('server_overloaded')).toEqual({ kind: 'capacity' });
    expect(await failedWith('other')).toBeUndefined();
    expect(await failedWith('other', true)).toEqual({ kind: 'offline' });
    // A turn that failed before its log began says nothing: the last line there is the turn before it.
    const home = await tempDir();
    mkdirSync(folder(home), { recursive: true });
    writeFileSync(file(home), end('usage_limit_exceeded'));
    async function* early(): AsyncGenerator<ThreadEvent> { yield await started(); throw new Error('no such model'); }
    const seen = [];
    for await (const event of workerEvents((await metered(home))(early()))) seen.push(event);
    expect(seen.at(-1)).toEqual({ type: 'error', message: 'no such model' });
  });

  it('says after a failed turn that the sign-in to the provider the session ran on is not in the sandbox, where that is not Briefy’s', async () => {
    const TOKEN = 'experimental_bearer_token = "secret-a"\n';
    const failedOn = async (provider: string, { table = '', thrown = false, info = { http_connection_failed: { http_status_code: 401 } }, managed = '' }: { readonly table?: string; readonly thrown?: boolean; readonly info?: unknown; readonly managed?: string } = {}) => {
      const home = await tempDir(), system = await tempDir(), left = `[model_providers.acme]\nname = "Acme"\n${table}`;
      async function* events(): AsyncGenerator<ThreadEvent> {
        yield await started();
        mkdirSync(folder(home), { recursive: true });
        writeFileSync(join(home, 'config.toml'), left);
        writeFileSync(join(system, 'requirements.toml'), managed);
        writeFileSync(file(home), [
          { type: 'session_meta', payload: { id: session, model_provider: provider } },
          { type: 'event_msg', payload: { type: 'task_started', turn_id: 't' } },
          { type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', error: { message: 'x', codex_error_info: info } } },
        ].map((line) => JSON.stringify(line)).join('\n'));
        if (thrown) throw new Error('refused');
        yield { type: 'turn.failed', error: { message: 'refused' } };
      }
      const seen = [], turn = await codexTurnUsage({ home, session: null, elsewhere: (id) => elsewhereSaid({ home, session: id, startedOn: 'briefy_openai', system }) });
      for await (const event of workerEvents(turn(events()))) seen.push(event);
      return seen.at(-1);
    };
    const said = { type: 'error', message: 'refused\nThis computer’s Codex settings put it on the model provider `acme`, and your sign-in to that provider is not carried into Briefy’s sandbox.' };
    const plain = { type: 'error', message: 'refused', cause: { kind: 'login' } };
    for (const thrown of [false, true]) expect([await failedOn('acme', { thrown }), await failedOn('briefy_openai', { thrown })]).toEqual([said, plain]);
    // Its settings came along whole; with a variable for its key, that is still missing.
    expect([await failedOn('acme', { table: TOKEN }), await failedOn('acme', { table: `env_key = "ACME_KEY"\n${TOKEN}` })]).toEqual([plain, said]);
    // The same where an administrator's own file holds the provider.
    const theirs = `[model_providers.acme]\nname = "Acme"\n${TOKEN}`;
    expect([await failedOn('acme', { managed: theirs }), await failedOn('acme', { managed: `${theirs}env_key = "ACME_KEY"\n` })]).toEqual([plain, said]);
    // A cause that is no sign-in stands alone; one Codex does not name leaves the sign-in possible.
    const ended = [];
    for (const info of ['server_overloaded', 'usage_limit_exceeded', 'context_window_exceeded', 'other']) ended.push(await failedOn('acme', { info }));
    expect(ended).toEqual([{ ...plain, cause: { kind: 'capacity' } }, { ...plain, cause: { kind: 'limit', resetsAt: null } }, { type: 'error', message: 'refused' }, said]);
  });

  it.each(['session', 'turn'])('books distinct turns once when completion reports %s totals, including a new home', async (shape) => {
    const home = await tempDir(), recovered = await tempDir();
    const one = await run(metered(home, null), () => { saved(home, 'turn-1', first); }, first);
    recoverInto(home, recovered);
    // Another thread's larger total cannot become the resumed thread's baseline.
    writeFileSync(join(folder(recovered), 'rollout-other.jsonl'), JSON.stringify({ payload: { type: 'token_count', info: { total_token_usage: total } } }));
    const two = await run(metered(recovered), () => { saved(recovered, 'turn-2', total); }, shape === 'session' ? total : second);
    const events = [...one, ...two].flatMap((event) => event.events);
    expect(events).toMatchObject([
      { type: 'usage', usage: { input: 100, output: 7, cacheRead: 30, cacheWrite: 2 }, sourceKey: JSON.stringify(['codex-exec-turn', session, 'turn-1']) },
      { type: 'usage', usage: { input: 260, output: 11, cacheRead: 70, cacheWrite: 3 }, sourceKey: JSON.stringify(['codex-exec-turn', session, 'turn-2']) },
    ]);
    expect(events).toHaveLength(2);
  });

  it('books each sub-agent’s own log under its parent’s turn, once, and says one still at work unknown', async () => {
    const home = await tempDir();
    const child = (id: string, parent: string, usage: Usage, o: { readonly ended: boolean }): void => {
      writeFileSync(join(folder(home), `rollout-${id}.jsonl`), [
        { type: 'session_meta', payload: { id, source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1 } } } } },
        { type: 'event_msg', payload: { type: 'task_started', turn_id: `${id}-turn` } },
        { type: 'turn_context', payload: { turn_id: `${id}-turn`, model: 'child-model' } },
        { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage } } },
        ...(o.ended ? [{ type: 'event_msg', payload: { type: 'task_complete', turn_id: `${id}-turn` } }] : []),
      ].map((line) => JSON.stringify(line)).join('\n'));
    };
    const one = await run(metered(home, null), () => {
      saved(home, 'turn-1', first);
      child('kid', session, second, { ended: true });
      child('grandkid', 'kid', first, { ended: false });
      child('stranger', 'other-session', total, { ended: true });
    }, first);
    expect(one.flatMap((event) => event.events)).toMatchObject([
      { type: 'usage', sourceKey: JSON.stringify(['codex-exec-turn', session, 'turn-1']) },
      { type: 'usage', usage: { input: 260, output: 11, cacheRead: 70, cacheWrite: 3 }, sourceKey: JSON.stringify(['codex-exec-subagent', 'kid', 'turn-1']), model: null, asked: 'child-model' },
      { type: 'usage', usage: { input: 100, output: 7, cacheRead: 30, cacheWrite: 2 }, sourceKey: JSON.stringify(['codex-exec-subagent', 'grandkid', 'turn-1']) },
      { type: 'error' },
    ]);
    expect(one.flatMap((event) => event.events)).toHaveLength(4);
    // The next turn: neither sub-agent spent more, so nothing of theirs is booked or said again.
    const two = await run(metered(home), () => { saved(home, 'turn-2', total); }, total);
    expect(two.flatMap((event) => event.events)).toMatchObject([{ type: 'usage', sourceKey: JSON.stringify(['codex-exec-turn', session, 'turn-2']) }]);
    expect(two.flatMap((event) => event.events)).toHaveLength(1);
  });

  it('says the model its log was set to as the one asked for, never as the one that served, and nothing where it holds none', async () => {
    const home = await tempDir();
    const one = await run(metered(home, null), () => { saved(home, 'turn-1', first, { asked: 'set-model' }); }, first);
    const two = await run(metered(home, session), () => { saved(home, 'turn-2', total); }, total);
    // The second log holds no model for its turn, and the earlier turn's is not said for it.
    const usages = (r: typeof one) => r.flatMap((event) => event.events);
    expect(usages(one)).toMatchObject([{ type: 'usage', model: null, asked: 'set-model' }]);
    expect(usages(two)).toMatchObject([{ type: 'usage', model: null }]);
    expect(usages(two)[0]).not.toHaveProperty('asked');
  });

  // another: only a session whose id ends with this one's left a log.
  it.each(['baseline', 'counter', 'reset', 'mismatch', 'stale', 'another'])('keeps %s usage unknown instead of emitting a zero row', async (missing) => {
    const home = await tempDir();
    const id = missing === 'another' ? `grand${session}` : session;
    if (missing !== 'baseline') saved(home, 'before', first, { id });
    const after = missing === 'reset' ? { ...first, input_tokens: 1 } : total;
    const reported = ['mismatch', 'stale'].includes(missing) ? first : after;
    const result = await run(metered(home), () => {
      // A new turn without a counter must not reuse the previous turn as measured zero consumption.
      if (missing === 'stale') appendFileSync(file(home), '\n' + JSON.stringify({ payload: { type: 'task_started', turn_id: 'missing-counter' } }));
      else saved(home, 'after', missing === 'counter' ? { input_tokens: 360 } : after, { id });
    }, reported);
    expect(result.flatMap((event) => event.events)).toEqual([{ type: 'error', message: 'Codex usage is unknown for this turn; its spend must not be treated as zero.' }]);
  });

  it('keeps a stable receipt when a finished turn is recovered again', async () => {
    const home = await tempDir();
    const before = (): void => { saved(home, 'before', first); };
    before();
    const one = await run(metered(home), () => { saved(home, 'same-turn', total); }, total);
    before();
    const replay = await run(metered(home), () => { saved(home, 'same-turn', total); }, total);
    expect(replay).toEqual(one);
  });

  it('keeps the interruption error and marks an unfinished turn as unknown', async () => {
    const home = await tempDir();
    async function* events(): AsyncGenerator<ThreadEvent> { yield await started(); throw new Error('interrupted'); }
    const result = [];
    for await (const event of (await metered(home, null))(events())) if (event.type === 'relayed') result.push(...event.events);
    expect(result).toEqual([{ type: 'error', message: 'Codex usage is unknown for this turn; its spend must not be treated as zero.' }, { type: 'error', message: 'interrupted' }]);
  });

  it('meters the next turn after an interruption saved no counter, using its own first response', async () => {
    const home = await tempDir();
    const result = await run(metered(home), () => {
      mkdirSync(folder(home), { recursive: true });
      writeFileSync(file(home), [
        { payload: { type: 'task_started', turn_id: 'resumed' } },
        { type: 'response_item', payload: { type: 'message', role: 'assistant' } },
        { payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: second } } },
      ].map((line) => JSON.stringify(line)).join('\n'));
    }, total);
    expect(result.flatMap((event) => event.events)).toEqual([expect.objectContaining({ type: 'usage', usage: { input: 260, output: 11, cacheRead: 70, cacheWrite: 3 } })]);
  });
});

describe('what a turn on a key cost', () => {
  const used = { type: 'usage', usage: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, costUsd: 0, window: null, model: null } as const;
  it('is priced by its model where a key paid as it began or ended, and is nothing on a plan', () => {
    const asked = { ...used, asked: 'gpt-5.6-luna' }, price = costUsd('gpt-5.6-luna', used.usage) ?? 0;
    expect(price).toBeGreaterThan(0);
    for (const paid of [['api', 'api'], ['api', 'plan'], ['plan', 'api']] as const) expect(pricedOnKey(asked, paid)).toEqual({ ...asked, costUsd: price });
    for (const paid of [['plan', 'plan'], [undefined, undefined]] as const) expect(pricedOnKey(asked, paid)).toBe(asked);
  });
  it('stays unpriced on a model with no price, for the day to count by its tokens', () => {
    expect(pricedOnKey({ ...used, asked: 'a-model-nobody-prices' }, ['api', 'api'])).toMatchObject({ costUsd: 0 });
    expect(pricedOnKey(used, ['api', 'api'])).toMatchObject({ costUsd: 0 });
  });
});
