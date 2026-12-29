import { describe, expect, it } from 'vitest';
import { ok, type Result } from '../core/result.js';
import { mcpSession, RPC, type McpSession } from './mcp-rpc.js';

const request = (id: string | number, modern = false): unknown => ({
  jsonrpc: '2.0', id, method: 'tools/call', params: {
    name: 'board', arguments: {},
    ...(modern ? { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } } : {}),
  },
});
const cancel = (requestId: unknown): unknown => ({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } });
type Held = { readonly signal: AbortSignal | undefined; readonly finish: (value: Result<unknown, string>) => void };
/** Held dispatches deliberately ignore abort, proving that cancellation also discards their late replies. */
const serving = (): { readonly session: McpSession; readonly calls: Held[]; readonly call: (index: number) => Held } => {
  const calls: Held[] = [];
  const session = mcpSession({
    name: 'fixture', eras: 'both', tools: [{ name: 'board', description: 'the board', inputSchema: {} }],
    dispatch: (_name, _input, signal) => {
      const result = Promise.withResolvers<Result<unknown, string>>();
      calls.push({ signal, finish: result.resolve });
      return result.promise;
    },
  });
  const call = (index: number): Held => {
    const held = calls[index];
    if (held === undefined) throw new Error(`no dispatched call ${String(index)}`);
    return held;
  };
  return { session, calls, call };
};

it('marks the tools that stay loaded and those with long answers in a list', async () => {
  const tool = { description: '', inputSchema: {} };
  const session = mcpSession({ name: 'fixture', eras: 'both', tools: [{ name: 'browser', ...tool, alwaysLoaded: true }, { name: 'board', ...tool }, { name: 'move', ...tool, longAnswers: true }], dispatch: () => Promise.resolve(ok('')) });
  expect(await session.reply({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'browser', ...tool, _meta: { 'anthropic/alwaysLoad': true } }, { name: 'board', ...tool }, { name: 'move', ...tool, _meta: { 'anthropic/maxResultSizeChars': 500_000 } }] } });
});

describe('MCP request cancellation', () => {
  it.each([false, true])('cancels one request without affecting another request or server (modern: %s)', async (modern) => {
    const a = serving();
    const b = serving();
    const cancelled = a.session.reply(request(1, modern));
    const kept = a.session.reply(request(2, modern));
    const elsewhere = b.session.reply(request(1, modern));
    expect(await a.session.reply(cancel(1))).toBeNull();
    expect(await cancelled).toBeNull();
    expect([a.call(0).signal?.aborted, a.call(1).signal?.aborted, b.call(0).signal?.aborted]).toEqual([true, false, false]);
    a.call(0).finish(ok('late'));
    a.call(1).finish(ok('kept'));
    b.call(0).finish(ok('elsewhere'));
    expect(await kept).toMatchObject({ id: 2, result: { content: [{ type: 'text', text: '"kept"' }], isError: false, ...(modern ? { resultType: 'complete' } : {}) } });
    expect(await elsewhere).toMatchObject({ id: 1, result: { content: [{ type: 'text', text: '"elsewhere"' }] } });
    expect([a.calls.length, b.calls.length]).toEqual([2, 1]);
  });

  it('ignores unknown, malformed and completed cancellations and keeps request IDs reusable', async () => {
    const s = serving();
    await s.session.reply([cancel('reuse'), cancel({ id: 'reuse' })]);
    const first = s.session.reply(request('reuse'));
    expect(await s.session.reply(request('reuse'))).toMatchObject({ error: { code: RPC.params } });
    expect(s.calls).toHaveLength(1);
    s.call(0).finish(ok('first'));
    expect(await first).toMatchObject({ id: 'reuse', result: { isError: false } });
    await s.session.reply(cancel('reuse'));
    expect(s.call(0).signal?.aborted).toBe(false);
    const second = s.session.reply(request('reuse'));
    expect(s.call(1).signal?.aborted).toBe(false);
    s.call(1).finish(ok('second'));
    expect(await second).toMatchObject({ result: { content: [{ type: 'text', text: '"second"' }] } });
    expect(s.calls).toHaveLength(2);
  });

  it('stops only the disconnected request, and closes all remaining work without further dispatch', async () => {
    const s = serving();
    const stop = new AbortController();
    const first = s.session.reply(request(1), stop.signal);
    const second = s.session.reply(request(2));
    stop.abort();
    expect(await first).toBeNull();
    expect([s.call(0).signal?.aborted, s.call(1).signal?.aborted]).toEqual([true, false]);
    expect(await s.session.reply(request(3), stop.signal)).toBeNull();
    s.session.close();
    expect(await second).toBeNull();
    expect(s.call(1).signal?.aborted).toBe(true);
    expect(await s.session.reply(request(4))).toBeNull();
    expect(s.calls).toHaveLength(2);
    for (const call of s.calls) call.finish(ok('late'));
  });

  it('honors cancellation inside a batch while leaving initialization and unrelated replies intact', async () => {
    const s = serving();
    const reply = await s.session.reply([
      { jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-11-25' } },
      cancel('init'), request(1), cancel(1), { jsonrpc: '2.0', id: 'ping', method: 'ping' },
    ]);
    expect(reply).toMatchObject([{ id: 'init', result: { protocolVersion: '2025-11-25' } }, { id: 'ping', result: {} }]);
    expect(s.calls).toHaveLength(1);
    expect(s.call(0).signal?.aborted).toBe(true);
    s.call(0).finish(ok('late'));
  });
});
