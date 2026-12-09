// The guess's own parts (task row 96): your past folded from the turn rows, the spots like this one, your phrases and
// how often you answer in a word; the prompt built from them; the reply read back; the lines no guess may be.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { foldPast, likeSpots, NO_PAST, phrasesOf, plain, shortShare } from './suggest-past.js';
import { fitLine, guessPrompt, readGuess } from './suggest-prompt.js';
import { asSuggestMode, suggestLine, suggestModeOf } from './suggest-mode.js';

const USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const rows = (...turns: readonly (readonly [string, string, 'chat' | 'event' | 'command'])[]): Stamped[] =>
  turns.flatMap(([input, said, kind], i): Stamped[] => {
    const turnId = `t${String(i)}`;
    const at = { seq: i, at: i, repo: '' };
    return [
      { type: 'turn.started', turnId, kind, input, ...at },
      { type: 'turn.delta', turnId, text: said, ...at },
      { type: 'turn.done', turnId, usage: USAGE, ttftMs: null, totalMs: 1, ...at },
    ];
  });

describe('your past, read for the guess', () => {
  it('pairs each line of yours with the answer before it; news is an answer, a command is a line', () => {
    const past = rows(['fix the upload', 'Fixed. Push it?', 'chat'], ['go ahead', 'Pushed.', 'chat'], ['event: #2 done', 'Task #2 is done. Merge it?', 'event'], ['/merge 2', 'merged', 'command']).reduce(foldPast, NO_PAST);
    expect(past.lines).toEqual(['fix the upload', 'go ahead', '/merge 2']);
    expect(past.spots).toEqual([{ said: 'Fixed. Push it?', next: 'go ahead' }, { said: 'Task #2 is done. Merge it?', next: '/merge 2' }]);
    expect(past.said).toBe('');
  });

  it('finds what you typed after answers like this one, the closest first', () => {
    const spots = [{ said: 'The PR is up. Want me to merge it to main?', next: 'merge it to main' }, { said: 'Here is the plan for the cache layer', next: 'build it' }];
    expect(likeSpots(spots, 'Checks are green. Merge it to main?', 2).map((s) => s.next)).toEqual(['merge it to main']);
  });

  it('your short phrases, most used first, and how often you answer in a word', () => {
    const lines = ['go ahead', 'Go ahead!', 'push it', 'go ahead', 'push it', 'rewrite the whole upload flow so it retries with backoff'];
    expect(phrasesOf(lines, 5)).toEqual([{ line: 'go ahead', times: 3 }, { line: 'push it', times: 2 }]);
    expect(shortShare(lines)).toBeCloseTo(5 / 6);
    expect(plain('  Go  ahead! ')).toBe('go ahead');
  });
});

describe('the prompt and the reply', () => {
  it('puts your history, the board and the answer’s end in front of the rule', () => {
    const past = rows(['fix the upload flow now', 'Fixed. Push it?', 'chat'], ['go ahead', 'Pushed. Want me to open the PR?', 'chat']).reduce(foldPast, NO_PAST);
    const prompt = guessPrompt({ past, said: past.said, board: '#3 done · fix the upload' });
    expect(prompt).toContain('Their latest lines, oldest first:\n- fix the upload flow now\n- go ahead');
    expect(prompt).toContain('50% of their lines are a reply of three words or fewer');
    expect(prompt).toContain('#3 done · fix the upload');
    expect(prompt).toContain('Want me to open the PR?\n>>>');
  });

  it('reads the object out of a fenced reply, and nothing out of anything else', () => {
    expect(readGuess('```json\n{"line": " push it ", "sure": 72}\n```')).toEqual({ line: 'push it', sure: 72 });
    expect(readGuess('{"line": "", "sure": 0}')).toEqual({ line: '', sure: 0 });
    expect(readGuess('no object here')).toEqual({ line: '', sure: 0 });
    expect(readGuess('{not json}')).toEqual({ line: '', sure: 0 });
    expect(readGuess('{"line": 4}')).toEqual({ line: '', sure: 0 });
  });

  it('a guess is a line you would type: a few words, your voice, one sentence', () => {
    const fits = ['go ahead', 'merge it to main', 'continue', '/merge 3', 'replied'].map((l) => fitLine(l, ['replied']));
    const refused = ['', 'Let me run the tests', 'looks good', 'what about the tests?', 'Push it. Then merge.', 'Tests', 'note: push', 'a b c d e f g h i j k l m'].map((l) => fitLine(l, []));
    expect(fits).toEqual([true, true, true, true, true]);
    expect(refused.every((f) => !f)).toBe(true);
  });

  it('the setting reads a word it knows, the default for one it does not', () => {
    expect([asSuggestMode('Every'), asSuggestMode('sometimes'), suggestModeOf(undefined), suggestModeOf('off')]).toEqual(['every', null, 'sure', 'off']);
    expect(suggestLine('sure')).toContain('Tab takes a guess into the line, Enter then sends it');
  });
});
