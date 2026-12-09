import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { describe, expect } from 'vitest';
import { onHost } from '../workers/jail-fixture.js';
import { z } from 'zod';
import { paths } from '../core/paths.js';
import { isObject } from '../core/schema.js';
import { err, ok, type Result } from '../core/result.js';
import { serveTools, type McpHttp } from './mcp-http.js';
import type { ManagedTool } from './types.js';

const board: ManagedTool = { name: 'board', description: 'the board', inputSchema: { type: 'object', properties: { limit: { type: 'number' } } }, shape: { limit: z.number().optional() } };

/** The headers the client is told to send, got the way codex gets them: its helper command, run by a shell. */
const helperHeaders = (served: McpHttp): Record<string, string> => {
  const said: unknown = JSON.parse(execFileSync('/bin/sh', ['-c', served.headersHelper], { encoding: 'utf8' }));
  return Object.fromEntries(Object.entries(isObject(said) ? said : {}).filter((e): e is [string, string] => typeof e[1] === 'string'));
};

const post = async (url: string, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<{ readonly status: number; readonly json: unknown }> => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body), ...(signal === undefined ? {} : { signal }) });
  const text = await res.text();
  return { status: res.status, json: text === '' ? null : JSON.parse(text) };
};

/** A server whose tool stays active until its own request is stopped. */
const heldTools = (entered: (signal: AbortSignal) => void, calls: AbortSignal[] = []): Promise<McpHttp> => serveTools([board], (_name, _input, signal) => {
  if (signal === undefined) throw new Error('missing request cancellation');
  calls.push(signal);
  entered(signal);
  return new Promise<Result<unknown, string>>((resolve) => { signal.addEventListener('abort', () => { resolve(err('cancelled')); }, { once: true }); });
});

describe('the front\'s tools over MCP HTTP (2026-09-24)', () => {
  onHost('answers the handshake, lists the tools and runs a call through the front\'s own dispatch', async () => {
    // A codex front had no tools at all: "no browser tool is available".
    const calls: unknown[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    const served = await serveTools([board], (name, input, signal) => {
      calls.push({ name, input });
      signals.push(signal);
      return Promise.resolve(name === 'board' ? ok({ running: 0, done: ['#1'] }) : err('no'));
    });
    try {
      expect(served.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]{32}$/u);
      const headers = helperHeaders(served);
      const init = await post(served.url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'codex', version: '0' } } }, headers);
      expect(init).toEqual({ status: 200, json: { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'briefy', version: '1' } } } });
      expect(await post(served.url, { jsonrpc: '2.0', method: 'notifications/initialized' }, headers)).toEqual({ status: 202, json: null });
      const listed = await post(served.url, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, headers);
      expect(listed.json).toEqual({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'board', description: 'the board', inputSchema: board.inputSchema }] } });
      const call = await post(served.url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'board', arguments: { limit: 5 } } }, headers);
      expect(call.json).toEqual({ jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: '{"running":0,"done":["#1"]}' }], isError: false } });
      expect(calls).toEqual([{ name: 'board', input: { limit: 5 } }]);
      const unknown = await post(served.url, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'rm', arguments: {} } }, headers);
      expect(unknown.json).toMatchObject({ result: { isError: true } });
      expect(calls).toHaveLength(1);
      expect(signals.map((signal) => signal?.aborted)).toEqual([false]);
    } finally {
      await served.close();
    }
  });

  onHost('accepts cancellation on a separate POST and keeps the server available', async () => {
    const entered = Promise.withResolvers<AbortSignal>();
    const served = await heldTools(entered.resolve);
    try {
      const headers = helperHeaders(served);
      const pending = post(served.url, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'board' } }, headers);
      const signal = await entered.promise;
      expect(await post(served.url, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }, headers)).toEqual({ status: 202, json: null });
      expect(await pending).toEqual({ status: 202, json: null });
      expect(signal.aborted).toBe(true);
      expect((await post(served.url, { jsonrpc: '2.0', id: 2, method: 'ping' }, headers)).json).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
    } finally { await served.close(); }
  });

  onHost('aborts disconnected calls and outstanding calls when the server closes', async () => {
    let entered = Promise.withResolvers<AbortSignal>();
    const calls: AbortSignal[] = [];
    const served = await heldTools((signal) => { entered.resolve(signal); }, calls);
    const headers = helperHeaders(served);
    const stop = new AbortController();
    try {
      const first = post(served.url, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'board' } }, headers, stop.signal).then(() => false, () => true);
      const signal = await entered.promise;
      const aborted = new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve(); }, { once: true }); });
      stop.abort();
      expect(await first).toBe(true);
      await aborted;
      entered = Promise.withResolvers<AbortSignal>();
      const second = post(served.url, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'board' } }, headers).catch(() => null);
      expect((await entered.promise).aborted).toBe(false);
      await served.close();
      await second;
      expect(calls.map((call) => call.aborted)).toEqual([true, true]);
      expect(calls).toHaveLength(2);
    } finally { stop.abort(); await served.close(); }
  });

  onHost('is reached only at its own path, by POST', async () => {
    const served = await serveTools([board], () => Promise.resolve(ok(null)));
    try {
      const root = served.url.replace(/\/mcp\/.*$/u, '/mcp');
      expect((await post(root, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, helperHeaders(served))).status).toBe(404);
      expect((await fetch(served.url, { headers: helperHeaders(served) })).status).toBe(405);
    } finally {
      await served.close();
    }
  });

  onHost('answers only a caller that carries its token, which travels in a file of the daemon’s and never on a command line (security pass, 2026-09-25)', async () => {
    // The URL goes on the codex process's command line, and any process of the user's reads that — a jailed worker
    // included, through the kernel's own process table (measured on macOS), and on Linux any account. Loopback is
    // open to a worker, so the address alone called the front's tools: the board, the tasks, the browser.
    const served = await serveTools([board], () => Promise.resolve(ok({ running: 0 })));
    const file = /'([^']+)'$/u.exec(served.headersHelper)?.[1] ?? '';
    try {
      expect((await post(served.url, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(404);
      expect((await post(served.url, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'x-briefy-token': 'guess' })).status).toBe(404);
      const token = helperHeaders(served)['x-briefy-token'] ?? '';
      expect(token).toMatch(/^[0-9a-f]{64}$/u);
      expect(`${served.url} ${served.headersHelper}`).not.toContain(token);
      // Under Briefy's home, which no jail lets a worker read, and the owner's alone.
      expect(file.startsWith(paths.home)).toBe(true);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      await served.close();
    }
    expect(existsSync(file)).toBe(false);
  });
});
