// A browser goal's conversation on the real CLI that ships with its SDK, against a stand-in model on this machine: no
// sign-in, no account. What the CLI itself allows, asks and passes on is what a scripted CLI cannot show.
import { expect, onTestFinished, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { z } from 'zod';
import { err, ok } from '../core/result.js';
import { goalTalk, openingOf } from '../drive/talk.js';
import { onHost } from '../workers/jail-fixture.js';
import { claudeWorkerTransport, installedWith } from './claude-binary.js';
import { claudeChatProvider } from './claude-chat.js';
import { claudeExecutable } from './cli-bins.js';
import type { StreamEvent } from './types.js';

const TOOL = { shape: z.object({ go: z.string() }), description: 'Where to go next.', prompt: 'You drive a page.' };
/** An entry the CLI lists for itself, which no model may call. */
const RESERVED = 'DeferredToolPlaceholder';
const request = z.object({ stream: z.boolean().optional(), tools: z.array(z.object({ name: z.string() }).loose()).default([]), messages: z.array(z.unknown()) });
type Asked = z.infer<typeof request>;

/** An answer that is one call of the goal's tool, as the vendor streams it. */
const calling = (nth: number): string => [
  { type: 'message_start', message: { id: `msg_${String(nth)}`, type: 'message', role: 'assistant', model: 'stand-in', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${String(nth)}`, name: 'mcp__briefy__next', input: {} } },
  { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ message: nth, answer: { go: `step ${String(nth)}` } }) } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 3 } },
  { type: 'message_stop' },
].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

onHost('reaches the goal’s one tool on the real CLI, call after call, with nobody asked', async () => {
  const asked: Asked[] = [];
  const server = createServer((req, res) => {
    void text(req).then((body) => {
      const read = request.safeParse(body === '' ? null : JSON.parse(body));
      if (!read.success || read.data.stream !== true) { res.writeHead(404).end(); return; }
      asked.push(read.data);
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(calling(asked.length));
    });
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const at = z.object({ port: z.number() }).parse(server.address()), home = mkdtempSync(join(tmpdir(), 'goal-talk-')), booked: (StreamEvent | null)[] = [];
  const env = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(at.port)}`, ANTHROPIC_API_KEY: 'stand-in', CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  // The one that ships with the SDK, whatever the PATH holds.
  const binary = claudeExecutable().pathToClaudeCodeExecutable ?? 'missing', transport = { ...installedWith(() => env), installed: () => Promise.resolve(binary) };
  const talk = goalTalk({ tool: TOOL, model: 'claude-sonnet-5-6', book: (end) => { booked.push(end); }, open: (o) => claudeChatProvider({ ...o, cwd: home, model: 'claude-sonnet-5-6', effort: 'low', planChat: () => true, binary, waits: true }, transport) });
  try {
    expect(await talk.say({ text: 'the page' })).toEqual(ok({ move: { go: 'step 1' } }));
    expect(await talk.say({ text: 'it changed' })).toEqual(ok({ move: { go: 'step 2' } }));
    // Its own tool is all the model is offered, and the second message reached it as that tool's result.
    expect(asked[0]?.tools.map((t) => t.name).filter((name) => name !== RESERVED)).toEqual(['mcp__briefy__next']);
    expect(JSON.stringify(asked[1]?.messages)).toContain('Message 2.\\nit changed');
  } finally {
    await talk.close();
    server.close();
  }
  expect(asked).toHaveLength(2);
  expect(booked).toHaveLength(1);
}, 60_000);

onHost('a session that waits ends by itself once whoever started it is gone', async () => {
  const home = mkdtempSync(join(tmpdir(), 'goal-waits-')), binary = claudeExecutable().pathToClaudeCodeExecutable ?? 'missing';
  const env = { ...process.env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_API_KEY: 'stand-in', CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const started: { readonly command: string; readonly args: readonly string[] }[] = [];
  const start = (command: string, args: readonly string[]) => spawn(command, [...args], { cwd: home, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const transport = { ...claudeWorkerTransport({ env, spawnClaudeCodeProcess: ({ command, args }) => { started.push({ command, args }); return start(command, args); } }), installed: () => Promise.resolve(binary) };
  const waiting = claudeChatProvider({ ...openingOf(TOOL), dispatch: () => Promise.resolve(err('no goal')), cwd: home, model: 'claude-sonnet-5-6', effort: 'low', planChat: () => true, binary, waits: true }, transport);
  await vi.waitFor(() => { expect(started).toHaveLength(1); }, 20_000);
  await waiting.close();
  // The same program with nobody of Briefy's beside it, so nothing but the closed pipes can end it: what a killed daemon leaves.
  const alone = start(started[0]?.command ?? '', started[0]?.args ?? []), ended = once(alone, 'exit');
  onTestFinished(() => { alone.kill('SIGKILL'); });
  alone.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'initialize' } })}\n`);
  await once(alone.stdout, 'data');
  expect(alone.exitCode).toBeNull();
  for (const pipe of [alone.stdin, alone.stdout, alone.stderr]) pipe.destroy();
  expect((await ended)[1]).toBeNull();
}, 60_000);
