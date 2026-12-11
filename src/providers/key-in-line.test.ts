import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { keyHeld, keysIn } from './key-in-line.js';
import { specOf } from './keys.js';

const CLAUDE_KEY = 'sk-ant-api03-' + 'aB_9-'.repeat(20) + 'AA';
const OPENAI_KEY = 'sk-proj-' + 'xY_7-'.repeat(20);

describe('a key in a line', () => {
  it('finds each vendor’s key wherever it sits in the line, by the shapes /key checks', () => {
    expect(keysIn(OPENAI_KEY).map((h) => h.spec.vendor)).toEqual(['openai']);
    expect(keysIn(`export ANTHROPIC_API_KEY="${CLAUDE_KEY}" then run it`)).toEqual([{ spec: specOf('anthropic'), key: CLAUDE_KEY }]);
    expect(keysIn(`{"key":"${OPENAI_KEY}"} and again ${OPENAI_KEY}, plus ${CLAUDE_KEY}`).map((h) => h.spec.vendor)).toEqual(['openai', 'anthropic']);
    expect(keysIn('the sk-proj- prefix, sk-short and a task-list-for-the-tests-of-today')).toEqual([]);
  });

  it('asks nothing for a line without one', async () => {
    const ask = vi.fn(), keep = vi.fn();
    expect(await keyHeld('fix the failing test', { ask, keep })).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it('holds the line on the card, names the key in its place, and sends it only on your word', async () => {
    const keep = vi.fn();
    const dropped = await keyHeld(`use ${OPENAI_KEY} for the tests`, { ask: () => Promise.resolve('Don’t send it'), keep });
    expect(dropped?.input).toBe('use [OpenAI API key] for the tests');
    expect(dropped?.said).toContain('Not sent');
    expect(JSON.stringify(dropped)).not.toContain(OPENAI_KEY);
    expect(await keyHeld(`use ${OPENAI_KEY}`, { ask: () => Promise.resolve('Send the line anyway'), keep })).toBeNull();
    // Unanswered (no window to show the card), the line is not sent.
    expect((await keyHeld(OPENAI_KEY, { ask: () => Promise.resolve(''), keep }))?.said).toContain('Not sent');
    expect(keep).not.toHaveBeenCalled();
  });

  it('keeps the key through /key’s own door on your word, and never sends the line', async () => {
    const asked: string[][] = [];
    const keep = vi.fn().mockResolvedValueOnce(ok('OpenAI API key kept sealed on this machine')).mockResolvedValueOnce(err('Claude API key refused by its vendor'));
    const held = await keyHeld(`${OPENAI_KEY} ${CLAUDE_KEY}`, { ask: (_text, options) => { asked.push([...options]); return Promise.resolve(options[0] ?? ''); }, keep });
    expect(asked).toEqual([['Keep them as my API keys', 'Send the line anyway', 'Don’t send it']]);
    expect(keep.mock.calls).toEqual([[specOf('openai'), OPENAI_KEY], [specOf('anthropic'), CLAUDE_KEY]]);
    expect(held?.said).toBe('OpenAI API key kept sealed on this machine\nClaude API key refused by its vendor\nYour line was not sent.');
  });

  it('asks no card for a line from afar: a key is kept at the terminal', async () => {
    const keep = vi.fn();
    const held = await keyHeld(`here ${OPENAI_KEY}`, { keep });
    expect(held?.said).toContain('Keys are kept at the terminal: /key openai there');
    expect(keep).not.toHaveBeenCalled();
  });
});
