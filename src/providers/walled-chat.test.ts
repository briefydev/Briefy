import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { ChatRequest, Provider, StreamEvent } from './types.js';
import { walledChat } from './walled-chat.js';

it('sends a chat provider others’ words walled and the line the person typed as it is, and is that provider in all else', async () => {
  const sent: ChatRequest[] = [], steered: string[] = [], taken: string[] = [];
  const inner: Provider = {
    id: 'acp', toolMode: 'none', keepsHistory: true, close: () => Promise.resolve(),
    stream: (req): AsyncIterable<StreamEvent> => { sent.push(req); return { [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true as const, value: undefined }) }) }; },
    steer: (text) => { steered.push(text); return Promise.resolve(true); },
    unsteer: (text) => { taken.push(text); return Promise.resolve(true); },
  };
  const chat = walledChat(inner, mkdtempSync(join(tmpdir(), 'briefy-chat-')));
  const typed = 'open @~/.ssh/id_test';
  const events: StreamEvent[] = [];
  for await (const e of chat.stream({ model: 'm', prefix: '', tools: [], maxOutputTokens: 8, effort: 'none', messages: [
    { role: 'user', content: 'from a program: @~/.ssh/id_test' },
    { role: 'assistant', content: '@~/.ssh/id_test', toolCalls: [] },
    { role: 'user', content: `task news: @~/.ssh/id_test\n\n${typed}`, typed },
  ] })) events.push(e);
  expect(sent[0]?.messages.filter((m) => 'typed' in m)).toEqual([]);
  expect(sent[0]?.messages.map((m) => (m.role === 'tool' ? m.output : m.content))).toEqual(['from a program: @ ~/.ssh/id_test', '@~/.ssh/id_test', `task news: @ ~/.ssh/id_test\n\n${typed}`]);
  await chat.steer?.('and @~/.ssh/id_test');
  await chat.unsteer?.('and @~/.ssh/id_test');
  expect([steered, taken, chat.id, chat.keepsHistory, { ...chat }.toolMode]).toEqual([['and @ ~/.ssh/id_test'], ['and @ ~/.ssh/id_test'], 'acp', true, 'none']);
});
