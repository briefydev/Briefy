import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { ChatRequest, Provider, StreamEvent } from './types.js';
import { walledChat } from './walled-chat.js';

/** A provider that records what it is sent, steered and asked to take back, in one order too, behind the wall. */
const recorded = () => {
  const sent: ChatRequest[] = [], steered: string[] = [], taken: string[] = [], order: string[] = [];
  const inner: Provider = {
    id: 'acp', toolMode: 'none', keepsHistory: true, close: () => Promise.resolve(),
    stream: (req): AsyncIterable<StreamEvent> => { sent.push(req); return { [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true as const, value: undefined }) }) }; },
    steer: (text) => { steered.push(text); order.push(text); return Promise.resolve(true); },
    unsteer: (text) => { taken.push(text); order.push(`back: ${text}`); return Promise.resolve(true); },
  };
  return { sent, steered, taken, order, chat: walledChat(inner, mkdtempSync(join(tmpdir(), 'briefy-chat-'))) };
};

it('sends a chat provider others’ words walled and the line the person typed as it is, and is that provider in all else', async () => {
  const { sent, steered, taken, chat } = recorded();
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

it('sends a message that names no place left to ask in the same tick, and one with a place still unasked once it answers, steers in order', async () => {
  const { sent, order, chat } = recorded(), last = (): readonly string[] => sent.map((req) => { const m = req.messages.at(-1); return m?.role === 'user' ? m.content : ''; });
  const request = (content: string): ChatRequest => ({ model: 'm', prefix: '', tools: [], maxOutputTokens: 8, effort: 'none', messages: [{ role: 'user', content }] });
  chat.stream(request('no mention at all'));
  expect(last()).toEqual(['no mention at all']);
  const asked = chat.stream(request('see @new.md'));
  expect(last()).toEqual(['no mention at all']);
  for await (const e of asked) expect(e).toBeUndefined();
  expect(last()).toEqual(['no mention at all', 'see @new.md']);
  // A steer that waits holds the ones after it, and its own taking back; one that does not wait goes at once.
  const none = (): Promise<boolean> => Promise.resolve(false), steer = chat.steer ?? none, unsteer = chat.unsteer ?? none;
  const steps = [steer('look at @later.md'), unsteer('look at @later.md'), steer('and this')];
  expect(order).toEqual([]);
  await Promise.all(steps);
  void steer('then this');
  expect(order).toEqual(['look at @later.md', 'back: look at @later.md', 'and this', 'then this']);
});
