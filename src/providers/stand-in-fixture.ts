// A scripted model on this machine for the real CLI that ships with its SDK: no sign-in, no account.
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { z } from 'zod';
import { installedWith } from './claude-binary.js';
import type { claudeChatProvider } from './claude-chat.js';
import { claudeExecutable } from './cli-bins.js';

export const STAND_IN = 'claude-sonnet-5-6';
const request = z.object({ stream: z.boolean().optional(), tools: z.array(z.object({ name: z.string() }).loose()).default([]), messages: z.array(z.unknown()) });
type Asked = z.infer<typeof request>;
/** What the model says next: a call of one of Briefy's tools, or words that end the turn. */
type Says = { readonly tool: string; readonly input: Readonly<Record<string, unknown>> } | { readonly words: string };

/** One answer as the vendor streams it. */
const streamed = (nth: number, says: Says): string => {
  const called = 'tool' in says;
  return [
    { type: 'message_start', message: { id: `msg_${String(nth)}`, type: 'message', role: 'assistant', model: 'stand-in', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: called ? { type: 'tool_use', id: `toolu_${String(nth)}`, name: `mcp__briefy__${says.tool}`, input: {} } : { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: called ? { type: 'input_json_delta', partial_json: JSON.stringify(says.input) } : { type: 'text_delta', text: says.words } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: called ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } },
    { type: 'message_stop' },
  ].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
};

const OK = 200, NOT_FOUND = 404;
type StandIn = { /** Every request that wanted words, in order. */ readonly asked: readonly Asked[]; readonly home: string; readonly binary: string; readonly transport: NonNullable<Parameters<typeof claudeChatProvider>[1]>; readonly close: () => void };

/** The model, and what opens the CLI on it. */
export const standIn = async (says: (nth: number) => Says): Promise<StandIn> => {
  const asked: Asked[] = [];
  const server = createServer((req, res) => {
    void text(req).then((body) => {
      const read = request.safeParse(body === '' ? null : JSON.parse(body));
      if (!read.success || read.data.stream !== true) { res.writeHead(NOT_FOUND).end(); return; }
      asked.push(read.data);
      res.writeHead(OK, { 'content-type': 'text/event-stream' }).end(streamed(asked.length, says(asked.length)));
    });
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const at = z.object({ port: z.number() }).parse(server.address()), home = mkdtempSync(join(tmpdir(), 'stand-in-'));
  const env = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(at.port)}`, ANTHROPIC_API_KEY: 'stand-in', CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  // The one that ships with the SDK, whatever the PATH holds.
  const binary = claudeExecutable().pathToClaudeCodeExecutable ?? 'missing';
  return { asked, home, binary, transport: { ...installedWith(() => env), installed: () => Promise.resolve(binary) }, close: () => { server.close(); } };
};
