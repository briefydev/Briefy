import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { misfit, route } from './router.js';

describe('E1 routing corpus', () => {
  const row = z.object({ id: z.string(), input: z.string() });
  const corpus = readFileSync(new URL('../evals/sets/e1.jsonl', import.meta.url), 'utf8')
    .split('\n').filter((line) => line.trim() !== '').map((line) => row.parse(JSON.parse(line)));

  it('keeps all 265 rows and sends every one to the chat model', () => {
    expect(corpus).toHaveLength(265);
    expect(corpus.filter((c) => route(c.input).kind !== 'chat').map((c) => c.id)).toEqual([]);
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

  // Each of these ran its command: `/publish the release notes on the public site` made a public repository named
  // `the`, `/tell me why the build fails` told a task called `me`, `/budget is too tight` set nothing and said so.
  it('hands the chat a sentence that starts with a command’s name, whatever the command', () => {
    toChat([
      '/export endpoint returns 500, fix it', '/publish endpoint returns 500, fix it', '/publish the release notes on the public site', '/publish the release',
      '/tell me why the build fails', '/budget is too tight for this sprint', '/kill 3 processes still hang', '/resume the work on auth', '/model is wrong here',
      '/role of the reviewer is unclear', '/pr description is too long', '/merge conflict in pool.ts', '/every test fails on main', '/model what is sonnet doing',
      '/status page is broken', '/help me fix the login page', '/drop table users', '/review the PR for auth', '/login page is down', '/update the readme',
      '/use strict mode in all files', '/audit log is empty', '/checks are failing on main', '/agents are slow', '/import path is wrong', '/done with this, next fix auth',
      '/first fix the test', '/key is missing from env', '/context menu does not open', '/record button is stuck', '/replay attack on the token', '/mode switch fails',
      '/effort estimate is off for this', '/theme colors are wrong', '/pin the dependency', '/trace shows nothing', '/diff is empty', '/learn from this mistake',
      '/eye of the tiger', '/slack is down', '/linear issue 5 is wrong', '/browser tab crashes', '/github actions are red', '/relay is down', '/study this file',
      '/room for improvement', '/drive me crazy', '/dismiss the dialog on load', '/decisions are in the doc', '/models are slow', '/marks are wrong', '/chatgpt is better',
      '/switch statement is wrong', '/into the void', '/rename the function foo to bar', '/again and again it fails', '/turns out it is broken', '/undo the last change please',
      '/failures in CI today', '/suggest a fix for this', '/remove the old file', '/recheck all of them', '/pause for a second', '/report on the outage',
      '/codex-login fails every time', '/memory leak in the worker', '/init script fails', '/kill everything',
    ]);
  });

  it('still reads a command’s own line, free words where it takes them, and a worker by the name it goes by', () => {
    const crew = { workers: () => ['limiter'] };
    for (const line of ['/tell 3 use the staging db', '/tell limiter use the staging db', '/kill limiter', '/publish demo', '/publish demo public', '/race condition in the pool', '/every night run the audit', '/settings fast mode', '/why never push to main', '/show My Notes/plan.md', '/repo My Project']) {
      expect(route(line, crew), line).toEqual({ kind: 'command', rule: 'slash' });
    }
    // The same name with no worker going by it is a word like any other.
    toChat(['/tell limiter use the staging db', '/kill limiter']);
  });

  it('reads a model’s shown name with a space in it as the command’s, and any other rest of the line as a sentence', () => {
    const known = { workers: () => [], models: (said: string) => ['Some CLI', 'm-1 @ box'].includes(said) };
    for (const line of ['/use Some CLI', '/use  Some   CLI', '/use m-1 @ box', '/role worker Some CLI', '/role front Some CLI', '/pin repo Some CLI', '/pin 4 Some CLI']) {
      expect(route(line, known), line).toEqual({ kind: 'command', rule: 'slash' });
      expect(route(line), line).toEqual({ kind: 'chat', rule: 'default' });
    }
    for (const line of ['/use Some CLI for this', '/use Some CLIs', '/use some cli', '/use strict mode in all files', '/role of Some CLI', '/role worker Some CLI please', '/pin the Some CLI']) {
      expect([route(line, known).kind, misfit(line, known)], line).toEqual(['chat', true]);
    }
  });

  it('says which lines name a command and read as something else, for the clients that open screens on commands', () => {
    expect(['/settings', '/merge 3', '/health is down', '/hlep', 'tell #3 go on', '/board', ''].filter((line) => misfit(line))).toEqual([]);
    expect(['/report on the outage', '/memory leak in the worker', '/trace shows nothing', '/status page is broken'].filter((line) => !misfit(line))).toEqual([]);
  });

  it('files the composer\'s `+` typed out, with no model on the path', () => {
    expect(route('delegate: add a health endpoint')).toEqual({ kind: 'task', rule: 'delegate-prefix' });
    expect(route('delegate:').kind).toBe('chat');
  });

  it('leaves a line in any script to the model', () => {
    for (const line of ['почему сборка падает', '添加一个测试', 'なぜテストが失敗するのですか', 'tsc npm ssh sql']) expect(route(line).kind).toBe('chat');
  });
});
