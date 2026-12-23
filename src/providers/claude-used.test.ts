// What of a turn ran on models beside the chat's own, read off the CLI's running totals.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { expect, it } from 'vitest';
import { usedIn } from './claude-used.js';

const tokens = (n: number) => ({ inputTokens: n, outputTokens: n, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 });
const usage = (n: number) => ({ input: n, output: n, cacheRead: 0, cacheWrite: 0 });
const result = (models: Readonly<Record<string, number>>) =>
  ({ usage: { input_tokens: 7, output_tokens: 7, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, modelUsage: Object.fromEntries(Object.entries(models).map(([m, n]) => [m, tokens(n)])) }) as unknown as Extract<SDKMessage, { type: 'result' }>;

it('says each other model’s part of the turn, and the chat’s own under neither of its names', () => {
  const now = result({ 'big[1m]': 50, small: 130, idle: 20 });
  expect(usedIn(now, 'big', { 'big[1m]': tokens(30), small: tokens(100), idle: tokens(20) })).toEqual({ usage: usage(50), others: [{ model: 'small', usage: usage(30) }] });
  expect(usedIn(result({ big: 50 }), 'big', {})).toEqual({ usage: usage(50) });
});

it('says no parts where the chat’s own cannot be told from them, or where no total was kept', () => {
  const now = result({ big: 50, small: 30 });
  expect([usedIn(now, 'renamed', {}), usedIn(now, undefined, {})]).toEqual([{ usage: usage(80) }, { usage: usage(80) }]);
  expect(usedIn(now, 'big')).toEqual({ usage: usage(7) });
});
