// What taints a task while the chat model is still being asked which variables hold secrets.
import { describe, expect, it } from 'vitest';
import { inQuestion, namesAnswered } from '../workers/kept-out.js';
import { namesBeingAsked, SETTING, TOKEN } from '../workers/kept-out-fixture.js';
import { createTaint } from './taint.js';

const command = (line: string): { readonly input: unknown; readonly what: string } => ({ input: { command: line }, what: 'Bash' });
const there = (): boolean => true;

describe('a task’s taint', () => {
  it('is known at once where no variable in question was read, whatever is being asked', async () => {
    await namesBeingAsked('openai-api:plain');
    const taint = createTaint();
    taint.read('1', command('cat .env'), there);
    expect([taint.of('1'), taint.of('2')]).toEqual(['.env', null]);
  });

  it('is settled once the answer comes though nobody asks for it, and holds no call after', async () => {
    const { answer } = await namesBeingAsked('openai-api:unasked'), taint = createTaint();
    taint.read('1', command(`echo $${SETTING}`), there);
    taint.read('2', command(`echo $${TOKEN}`), there);
    expect(taint.of('1')).toBeInstanceOf(Promise);
    answer();
    await namesAnswered();
    // Told at once, so no call is left waiting.
    expect([taint.of('1'), taint.of('2')]).toEqual([null, TOKEN]);
  });

  it('counts what a call named where the wait is cut short, and keeps none of it', async () => {
    const { answer } = await namesBeingAsked('openai-api:cut'), taint = createTaint(), stop = new AbortController();
    taint.read('1', command(`echo $${SETTING}`), there);
    const cut = taint.of('1', stop.signal);
    stop.abort();
    expect([await cut, inQuestion(SETTING)]).toEqual([SETTING, true]);
    answer();
    expect(await taint.of('1')).toBeNull();
  });
});
