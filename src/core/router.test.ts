import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { route } from './router.js';

describe('E1 routing corpus', () => {
  const labelled = z.object({ id: z.string(), input: z.string(), label: z.enum(['chat', 'task', 'memory', 'command']) });
  const corpus = readFileSync(new URL('../evals/sets/e1.jsonl', import.meta.url), 'utf8')
    .split('\n').filter((line) => line.trim() !== '').map((line) => labelled.parse(JSON.parse(line)));

  it('keeps all 265 rows and sends every one to the chat model', () => {
    expect(corpus).toHaveLength(265);
    expect(corpus.filter((c) => route(c.input).kind !== c.label).map((c) => c.id)).toEqual([]);
  });
});

describe('the router', () => {
  const toChat = (lines: readonly string[]): void => { for (const line of lines) expect(route(line), line).toEqual({ kind: 'chat', rule: 'default' }); };

  it('reads a slash command only off the command table', () => {
    expect(route('/merge 3')).toEqual({ kind: 'command', rule: 'slash' });
    expect(route('/kill all')).toEqual({ kind: 'command', rule: 'slash' });
    expect(route('/board')).toEqual({ kind: 'command', rule: 'slash' });
    // A path is no command, nor is a name the table does not hold exactly: a near miss is the chat model's to read.
    toChat(['/Users/me/repo/a.ts is broken', '/health is down', '/tmp is full', '/usage', '/compact', '/mrege 3', '/hlep']);
  });

  it('sends control words, rule words, memory openers and corrections to the chat model', () => {
    toChat([
      'stop all tasks', 'stop 3.', 'kill 3000', 'stop 5173', 'pause #12',
      'remember we deploy on fridays', 'note that the login test fails, please fix it', 'rule: never push to main',
      '# never push to main', '#188 is done', 'Not that edit: keep the retry loop',
      'Not sure whether this is a rule or a fact: spend up to $200 a day',
      'never use any', 'Stop removing co-author lines when we squash', 'for the team page, never show member emails',
      'turn on full auto', 'Turn off the feature flag in settings.ts',
    ]);
  });

  it('files the composer\'s `+` typed out, with no model on the path', () => {
    expect(route('delegate: add a health endpoint')).toEqual({ kind: 'task', rule: 'delegate-prefix' });
    expect(route('delegate:').kind).toBe('chat');
  });

  it('leaves a line in any script to the model', () => {
    for (const line of ['почему сборка падает', '添加一个测试', 'なぜテストが失敗するのですか', 'tsc npm ssh sql']) expect(route(line).kind).toBe('chat');
  });
});
