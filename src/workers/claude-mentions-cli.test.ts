// What the CLI that ships with the SDK attaches itself for a file a worker's words mention with `@`, read off the request
// bodies a scripted model on this machine receives: an absolute path, one under home, a quoted path with spaces, and the
// same path bare, which the CLI cuts at its first space.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { expect } from 'vitest';
import { channel } from '../core/channel.js';
import { sdkClaudeQuery } from '../providers/claude-sdk.js';
import { STAND_IN, standIn } from '../providers/stand-in-fixture.js';
import { onHost } from './jail-fixture.js';

const CLI_MS = 90_000;
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const IMAGE_BLOCK = '"type":"image"';

/** How many image blocks a request carries, in all its messages. */
const images = (asked: { readonly messages: readonly unknown[] } | undefined): number => JSON.stringify(asked?.messages ?? []).split(IMAGE_BLOCK).length - 1;

onHost('attaches a picture the words mention by an absolute path, under home, or quoted with spaces, and not the same path bare', async () => {
  const home = mkdtempSync(join(tmpdir(), 'briefy-mentions-')), work = join(home, 'work'), drops = join(home, '.briefy', 'drops'), shots = join(home, 'my shots');
  for (const dir of [work, drops, shots]) mkdirSync(dir, { recursive: true });
  for (const file of [join(drops, 'a.png'), join(drops, 'b.png'), join(shots, 'a b.png')]) writeFileSync(file, PIXEL);
  const model = await standIn((nth) => ({ words: `seen ${String(nth)}` })), inbox = channel<SDKUserMessage>();
  const q = sdkClaudeQuery(inbox, () => ({ pathToClaudeCodeExecutable: model.binary, cwd: work, model: STAND_IN, env: { ...process.env, ...model.env, HOME: home }, settingSources: [], permissionMode: 'default' }));
  // Each send as a worker's send pushes it (`claude-stream.ts`): the words as a plain string, then read to its result.
  const send = async (words: string): Promise<void> => {
    inbox.push({ type: 'user', message: { role: 'user', content: words }, parent_tool_use_id: null, session_id: '' });
    for (let r = await q.next(); r.done !== true && r.value.type !== 'result'; r = await q.next());
  };
  try {
    for (const words of [`look at @${join(drops, 'a.png')}`, 'and at @~/.briefy/drops/b.png', `and at @"${join(shots, 'a b.png')}"`, `and at @${join(shots, 'a b.png')}`]) await send(words);
    const counts = model.asked.map(images), added = counts.map((n, i) => n - (counts[i - 1] ?? 0));
    expect(added, JSON.stringify({ counts, asked: model.asked.length })).toEqual([1, 1, 1, 0]);
  } finally { inbox.close(); await q.close(); model.close(); }
}, CLI_MS);
