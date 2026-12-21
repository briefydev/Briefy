import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ThreadEvent, Usage } from '@openai/codex-sdk';
import { tempDir } from './fixture.js';
import { codexTurnUsage } from './codex-usage.js';
import type { Relayed } from './codex.js';
import { workerEvents } from './codex.js';
import { modelCapacity } from '../providers/retry.js';
import { routeUnavailable } from '../evals/e162/outcomes.js';

const first: Usage = { input_tokens: 100, output_tokens: 7, cached_input_tokens: 30, cache_write_input_tokens: 2, reasoning_output_tokens: 0 };
const second: Usage = { input_tokens: 260, output_tokens: 11, cached_input_tokens: 70, cache_write_input_tokens: 3, reasoning_output_tokens: 0 };
const total: Usage = { input_tokens: 360, output_tokens: 18, cached_input_tokens: 100, cache_write_input_tokens: 5, reasoning_output_tokens: 0 };
const session = 'test-session';
const folder = (home: string): string => join(home, 'sessions', '2026', '11', '18');
const file = (home: string, id = session): string => join(folder(home), `rollout-${id}.jsonl`);
const saved = (home: string, turn: string, usage: unknown, served?: string, id = session): void => {
  mkdirSync(folder(home), { recursive: true });
  writeFileSync(file(home, id), [
    { type: 'event_msg', payload: { type: 'task_started', turn_id: turn } },
    ...(served === undefined ? [] : [{ type: 'turn_context', payload: { turn_id: turn, model: served } }]),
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
const metered = (home: string, id: string | null = session, model: string | null = 'chosen-model') => codexTurnUsage({ home, session: id, model });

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
    const last = seen.at(-1);
    expect(last?.type === 'error' && modelCapacity(last.message)).toBe(modelCapacity(reason));
    expect(last?.type === 'error' && routeUnavailable(last.message)).toBe(routeUnavailable(reason));
    expect(seen.filter((event) => event.type === 'usage')).toHaveLength(0);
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
      { type: 'usage', usage: { input: 260, output: 11, cacheRead: 70, cacheWrite: 3 }, sourceKey: JSON.stringify(['codex-exec-subagent', 'kid', 'turn-1']), model: 'child-model' },
      { type: 'usage', usage: { input: 100, output: 7, cacheRead: 30, cacheWrite: 2 }, sourceKey: JSON.stringify(['codex-exec-subagent', 'grandkid', 'turn-1']) },
      { type: 'error' },
    ]);
    expect(one.flatMap((event) => event.events)).toHaveLength(4);
    // The next turn: neither sub-agent spent more, so nothing of theirs is booked or said again.
    const two = await run(metered(home), () => { saved(home, 'turn-2', total); }, total);
    expect(two.flatMap((event) => event.events)).toMatchObject([{ type: 'usage', sourceKey: JSON.stringify(['codex-exec-turn', session, 'turn-2']) }]);
    expect(two.flatMap((event) => event.events)).toHaveLength(1);
  });

  it('names the model the CLI served when the spawn left the choice to it', async () => {
    const home = await tempDir();
    const one = await run(metered(home, null, null), () => { saved(home, 'turn-1', first, 'served-model'); }, first);
    const two = await run(metered(home, session, null), () => { saved(home, 'turn-2', total); }, total);
    // The second log names no model for its turn: the row says unknown rather than the earlier turn's model.
    expect([...one, ...two].flatMap((event) => event.events)).toMatchObject([{ type: 'usage', model: 'served-model' }, { type: 'usage', model: null }]);
  });

  it.each(['baseline', 'counter', 'reset', 'mismatch', 'stale'])('keeps %s usage unknown instead of emitting a zero row', async (missing) => {
    const home = await tempDir();
    if (missing !== 'baseline') saved(home, 'before', first);
    const after = missing === 'reset' ? { ...first, input_tokens: 1 } : total;
    const reported = ['mismatch', 'stale'].includes(missing) ? first : after;
    const result = await run(metered(home), () => {
      // A new turn without a counter must not reuse the previous turn as measured zero consumption.
      if (missing === 'stale') appendFileSync(file(home), '\n' + JSON.stringify({ payload: { type: 'task_started', turn_id: 'missing-counter' } }));
      else saved(home, 'after', missing === 'counter' ? { input_tokens: 360 } : after);
    }, reported);
    expect(result.flatMap((event) => event.events)).toEqual([{ type: 'error', message: 'Codex usage is unknown for this turn; its spend must not be treated as zero.' }]);
  });

  it('never reads another session whose id ends with this one', async () => {
    const home = await tempDir();
    const other = `grand${session}`;
    saved(home, 'before', first, undefined, other);
    const result = await run(metered(home), () => { saved(home, 'after', total, undefined, other); }, total);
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
