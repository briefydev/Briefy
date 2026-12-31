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
const request = z.object({ stream: z.boolean().optional(), model: z.string().optional(), system: z.unknown().optional(), tools: z.array(z.object({ name: z.string() }).loose()).default([]), messages: z.array(z.unknown()) });
type Asked = z.infer<typeof request>;
type Call = { readonly tool: string; readonly input: Readonly<Record<string, unknown>> };
/** What the model says next: a call of one of Briefy's tools, with a second one written only once `after` is over, or words
 *  that end the turn. */
type Says = (Call & { readonly then?: Call & { readonly after: Promise<unknown> } }) | { readonly words: string };
type Sent = { readonly type: string } & Readonly<Record<string, unknown>>;

const callBlock = (id: string, index: number, call: Call): readonly Sent[] => [
  { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name: `mcp__briefy__${call.tool}`, input: {} } },
  { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } },
  { type: 'content_block_stop', index },
];
const wordsBlock = (words: string): readonly Sent[] => [
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: words } },
  { type: 'content_block_stop', index: 0 },
];
/** One answer as the vendor streams it. */
const streamed = async function* (nth: number, says: Says): AsyncGenerator<Sent> {
  yield { type: 'message_start', message: { id: `msg_${String(nth)}`, type: 'message', role: 'assistant', model: 'stand-in', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } };
  yield* 'tool' in says ? callBlock(`toolu_${String(nth)}`, 0, says) : wordsBlock(says.words);
  if ('tool' in says && says.then !== undefined) {
    await says.then.after;
    yield* callBlock(`toolu_${String(nth)}_then`, 1, says.then);
  }
  yield { type: 'message_delta', delta: { stop_reason: 'tool' in says ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } };
  yield { type: 'message_stop' };
};

const OK = 200, REFUSED = 400, NOT_FOUND = 404;
type StandIn = { /** Every request that wanted words, in order, a refused one too. */ readonly asked: readonly Asked[]; readonly home: string; readonly binary: string; readonly env: Readonly<Record<string, string>>; readonly transport: NonNullable<Parameters<typeof claudeChatProvider>[1]>; readonly close: () => void };

/** How the model meets a request beside its words: `refuses` gives the words of a 400 `invalid_request_error` for one it
 *  refuses, or null; `holds` is what its answer waits on, where it waits. */
type Meets = { readonly refuses?: (asked: Asked) => string | null; readonly holds?: (nth: number) => Promise<unknown> | undefined };

/** The model, and what opens the CLI on it. */
export const standIn = async (says: (nth: number) => Says, meets: Meets = {}): Promise<StandIn> => {
  const asked: Asked[] = [];
  const server = createServer((req, res) => {
    void text(req).then(async (body) => {
      const read = request.safeParse(body === '' ? null : JSON.parse(body));
      if (!read.success || read.data.stream !== true) { res.writeHead(NOT_FOUND).end(); return; }
      asked.push(read.data);
      const nth = asked.length, refused = meets.refuses?.(read.data) ?? null;
      if (refused !== null) { res.writeHead(REFUSED, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: refused } })); return; }
      await meets.holds?.(nth);
      res.writeHead(OK, { 'content-type': 'text/event-stream' });
      for await (const e of streamed(nth, says(nth))) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const at = z.object({ port: z.number() }).parse(server.address()), home = mkdtempSync(join(tmpdir(), 'stand-in-'));
  const env = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(at.port)}`, ANTHROPIC_API_KEY: 'stand-in', CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  // The one that ships with the SDK, whatever the PATH holds.
  const binary = claudeExecutable().pathToClaudeCodeExecutable ?? 'missing';
  return { asked, home, binary, env, transport: { ...installedWith(() => env), installed: () => Promise.resolve(binary) }, close: () => { server.close(); } };
};
