// Words to Briefy about its own tasks are a command, never work for a worker (the owner, 2026-09-02: "stop all
// tasks" was delegated, cost $0.41, and was reviewed for $0.51).
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { controlCommand, correctionRest, route, saysNoWork, unsureKindRest } from './router.js';

// F-e1 preservation ledger — E1/R1 §3.1, fix 2 (2026-09-16), owner's #75.
// Every original id/input/label in sets/e1.jsonl maps unchanged to this file's
// "E1 routing corpus > $id keeps its original $label label"; the corpus stays for E78.
// Keep the original nonempty/95%-accuracy/zero-stolen-chat aggregate gate as a separate case.
// Removal reason: the standalone execution calls only route, the same seam exercised here.
// All existing exact-route, slash/control/memory/chat and special-negative cases below survive.
// Walk 8 (2026-12-09): seven rows first labelled memory are labelled chat — e1-013, 086, 147, 155, 157, 182, 203. Each
// is plain speech with no asking word ("from now on please dont reply like a story…", "make it a strict rule i cant
// dictate every time…"), which the router kept raw; the model reads them now and keeps what should be kept, in clean
// words (e1-086 alone compiles to a rule, which the front re-reads: `memory/own-words.ts asMemory`). The
// zero-stolen-chat gate below holds the router to that.
describe('E1 routing corpus', () => {
  const labelled = z.object({ id: z.string(), input: z.string(), label: z.enum(['chat', 'task', 'memory', 'command', 'unknown']) });
  const corpus = readFileSync(new URL('../evals/sets/e1.jsonl', import.meta.url), 'utf8')
    .split('\n').filter((line) => line.trim() !== '').map((line) => labelled.parse(JSON.parse(line)));

  it.each(corpus)('$id keeps its original $label label', ({ input, label }) => {
    expect(route(input).kind).toBe(label);
  });

  it('keeps all 265 rows, accuracy at least 95%, and zero stolen chat', () => {
    const samples = corpus.map((c) => ({ ...c, kind: route(c.input).kind }));
    expect(samples).toHaveLength(265);
    expect(samples.filter((c) => c.kind === c.label).length / samples.length).toBeGreaterThanOrEqual(0.95);
    expect(samples.filter((c) => c.label === 'chat' && c.kind !== 'chat').map((c) => c.id)).toEqual([]);
  });
});

describe('the task-control rule', () => {
  it('routes a control line to the command it means', () => {
    expect(route('stop all tasks')).toEqual({ kind: 'command', rule: 'task-control' });
    expect(route('please kill everything')).toEqual({ kind: 'command', rule: 'task-control' });
    expect(route('pause #12')).toEqual({ kind: 'command', rule: 'task-control' });
    expect(controlCommand('stop all tasks')).toBe('/kill all');
    expect(controlCommand('ok, cancel the workers')).toBe('/kill all');
    expect(controlCommand('pause #12')).toBe('/pause 12');
    expect(controlCommand('resume task 7')).toBe('/resume 7');
    expect(controlCommand('stop 3.')).toBe('/kill 3');
  });

  it('leaves work that merely starts with a control verb to the model, and app-talk to the chat', () => {
    expect(route('stop')).not.toEqual({ kind: 'command', rule: 'task-control' });
    expect(controlCommand('stop the server')).toBeNull();
    expect(controlCommand('kill the mutex bug')).toBeNull();
    // The developer's own job, session and agents are not Briefy's tasks (R20 review): none of these may kill anything.
    for (const line of ['kill the job', 'pause the session', 'cancel the agents', 'stop the worker', 'kill all']) {
      expect(controlCommand(line)).toBeNull();
      expect(route(line).rule).not.toBe('task-control');
    }
    expect(controlCommand('stop the workers')).toBe('/kill all');
    expect(controlCommand('stop everything')).toBe('/kill all');
  });

  it('never files a task for the brake, however it is typed (R27, 2026-09-04)', () => {
    // "stop all tasks now" filed a task called "stop all tasks now" and spawned a worker on it; so did "stop".
    for (const line of ['stop all tasks now', 'kill everything now', 'pause all workers please', 'stop', 'kill.']) {
      expect(route(line).kind).toBe('command');
      expect(controlCommand(line)).not.toBeNull();
    }
  });

  it('does not let a preference trailing behind work swallow the work (R27, 2026-09-04)', () => {
    // Filed as feedback, the fix never ran, and the whole sentence went into AGENTS.md for every worker to read.
    // Since fix 2 a trailing phrase decides nothing: the line is the model's, which files the fix and keeps the
    // rider with `remember` — and knows what "it" is in "write it somewhere", which the router never did.
    expect(route("fix sum.js and don't forget to update the README").kind).toBe('chat');
    expect(route('never mind, fix the bug in sum.js').kind).toBe('chat');
    expect(route('write it somewhere so that we dont forget').kind).toBe('chat');
  });

  // Walk 8 (2026-12-09): "from now on: buttons that delete or undo things must be red. remember that as a rule" was kept
  // raw, colon and asking words too, as feedback for every repo, and no model read it. An opener is no asking word.
  it('leaves a preference said in plain speech to the model, which keeps it in clean words (walk 8)', () => {
    for (const line of ['from now on: buttons that delete or undo things must be red. remember that as a rule', 'from now on use tabs', "don't forget to run lint", 'make it a strict rule that we squash', 'always run lint', 'i prefer tabs', 'my editor is neovim', 'be very careful with migrations', 'tell me in short', "please don't overexplain", 'your role is reviewer']) {
      expect(route(line), line).toEqual({ kind: 'chat', rule: 'default' });
    }
    // A rule an enforcer can hold is the front's to re-read, with no model (`memory/own-words.ts asMemory`): not here.
    expect(route('never push to main')).toEqual({ kind: 'chat', rule: 'default' });
  });

  // The word list is gone (fix 2, 2026-09-16): "check how much more time is needed" spawned a $0.88 worker to
  // answer a question, because `check` was a verb and "check how" a rule. No verb, path, URL, issue reference,
  // "do it" or length makes a line a task here any more — the model reads those, with `delegate` in hand.
  it('routes every line that is not a command, a control line, a rule or gibberish to the model', () => {
    for (const line of [
      'check how much more time is needed for #74',
      'check if he fixed it',
      'fix the bug in src/core/router.ts',
      'add a README',
      'deploy the edge functions to staging',
      'https://github.com/x/y/pull/12 have a look',
      'move ARI-78 to In Review',
      'do it',
      'go ahead',
      'tets it and give me green flag',
      'please make the changes to the login page so that the button is on the left and the logo is on the right and the footer has the links '.repeat(3),
      'stop the server on port 3000',
      'i think the limiter is wrong',
      'why does the build fail',
    ]) {
      expect([line.slice(0, 24), route(line)]).toEqual([line.slice(0, 24), { kind: 'chat', rule: 'default' }]);
    }
    // The composer's `+`, typed: no model on the path.
    expect(route('delegate: add a health endpoint')).toEqual({ kind: 'task', rule: 'delegate-prefix' });
    expect(route('delegate:').kind).toBe('chat');
  });

  // "Hey", sent from the phone's `New task` box, was filed as task #4808 (the owner, 2026-11-23).
  it('reads a greeting, a thank-you or bare filler as no work, and one word more as work again', () => {
    for (const line of ['Hey', 'hi', 'Hello!', 'hey there', 'Hi Briefy 👋', 'good morning', 'thanks', 'ok thank you!', 'How is it going', 'ok', 'yes please', '👋']) {
      expect([line, saysNoWork(line)]).toEqual([line, true]);
    }
    for (const line of ['hey, fix the login page', 'hi can you add a README', 'thanks, now deploy it', 'add a greeting that says hello', 'history', 'why does the limiter drop packets', 'do it']) {
      expect([line, saysNoWork(line)]).toEqual([line, false]);
    }
    // `delegate:` typed before a greeting files nothing either: the line is the conversation's.
    expect(route('delegate: hey').kind).toBe('chat');
    expect(route('delegate: hey, add a health endpoint')).toEqual({ kind: 'task', rule: 'delegate-prefix' });
  });

  it('does not turn a question or a complaint that names a file into work (R27, 2026-09-04)', () => {
    // Each of these spawned a worker, cut a worktree and was briefed "done when: the change is committed".
    for (const line of ['any idea why sum.test.js fails', 'i cannot open src/core/router.ts', 'no idea what src/a.ts does']) {
      expect(route(line).kind).toBe('chat');
    }
  });

  it('keeps a line written with the documented `rule: ` / `note: ` prefix (bugs.md, 2026-09-05)', () => {
    // The two openers that end on a colon shared the group's trailing `\b`, and a boundary after a colon
    // demands a word character — so the space everyone types dropped the line past every rule to the default
    // and it was answered as chat, the fact never kept.
    expect(route('rule: never push to main')).toEqual({ kind: 'memory', rule: 'memory-phrase' });
    expect(route('note: the staging db is read-only').kind).toBe('memory');
    expect(route('Rule: squash before merging').kind).toBe('memory');
    // The spelling that always worked, and every other asking word, still do.
    for (const line of ['rule:never push to main', 'remember we deploy on fridays', 'note that the db is read-only']) {
      expect(route(line).kind).toBe('memory');
    }
  });

  // S19 (2026-10-14): "#188 is done. Once its review is clean, merge it" was kept as standing rule #618, and two more
  // status lines like it as #621 and #626. A `#` right against a digit names a task; the sigil is any other `#`.
  it.each([
    ['#188 is done. Once its review is clean, merge it', { kind: 'chat', rule: 'default' }],
    ['#191 is done', { kind: 'chat', rule: 'default' }],
    ['#12', { kind: 'chat', rule: 'default' }],
    ['#12 looks stuck, can you check it', { kind: 'chat', rule: 'default' }],
    ['# never push to main', { kind: 'memory', rule: 'hash-sigil' }],
    ['#never push', { kind: 'memory', rule: 'hash-sigil' }],
    ['# 188 is the task to watch', { kind: 'memory', rule: 'hash-sigil' }],
  ])('reads %j by whether its `#` opens on a task number', (line, read) => {
    expect(route(line)).toEqual(read);
  });

  it('keeps a line that leads with where it holds, then asks to be kept (task row 91)', () => {
    // "In this project, …" opened on no memory phrase, so the line went to the model as chat and nothing was kept.
    for (const line of ['in this project, rule: never merge into master', 'for this repo: remember the api lives in api/', 'only in this project — note that the db is read-only']) {
      expect(route(line), line).toEqual({ kind: 'memory', rule: 'memory-phrase' });
    }
    // Work that merely says where it is done is still the model's to read.
    expect(route('in this project, fix the login bug').kind).toBe('chat');
  });

  // S47/S67/S108 memory kinds: a review line became a standing rule offer that would make a reversal permanent; a
  // correction "Not that edit: …" became rule "never that edit …"; "Remember this rule for this repo: spend up to $200
  // a day. Only that, one step." was kept as kind `project` with the prose inside, so liftsIn (floors.ts:38, `rule` rows
  // only) ignored it. Route by what the line asks (core/router.ts isMemory, ~line 60): a correction of the last edit is
  // not a rule; a money/limit line is a rule, stored without the surrounding prose; when unsure, ask once.
  it.each([
    ['Not that edit: keep the retry loop and drop the new flag', 'keep the retry loop and drop the new flag'],
    ['No, not that edit, never touch the lockfile', 'never touch the lockfile'],
    ['undo that change', ''],
    ['that edit was wrong — put the old timeout back', 'put the old timeout back'],
  ])('reads %j as a correction of the last edit for the model, never memory (S47/S67/S108)', (line, rest) => {
    expect(route(line)).toEqual({ kind: 'chat', rule: 'correction' });
    expect(correctionRest(line)).toBe(rest);
  });

  it('still keeps a rule about edits that corrects no last edit (S47/S67/S108)', () => {
    expect(correctionRest('never edit that file')).toBeNull();
    expect(route('rule: never edit that file').kind).toBe('memory');
    expect(route('Remember this rule for this repo: spend up to $200 a day. Only that, one step.')).toEqual({ kind: 'memory', rule: 'memory-phrase' });
  });

  // S47/S67/S108, "when unsure, ask once": "Not sure whether this is a rule or a fact: spend up to $200 a day" went to
  // the model as chat, so the memory path never saw it to ask.
  it.each([
    ['Not sure whether this is a rule or a fact: spend up to $200 a day', 'spend up to $200 a day'],
    ["I'm not sure if it should be a rule or a fact — the API lives in api/", 'the API lives in api/'],
    ['Remember, rule or fact? never touch the lockfile', 'never touch the lockfile'],
    ['is this a fact or a preference: answers stay short', 'answers stay short'],
  ])('reads %j as memory unsure of its kind, for the keeper to ask (S47/S67/S108)', (line, rest) => {
    expect(route(line)).toEqual({ kind: 'memory', rule: 'unsure-kind' });
    expect(unsureKindRest(line)).toBe(rest);
  });

  it('reads no doubt into a line that names its kind or only mentions two (S47/S67/S108)', () => {
    for (const line of ['remember this rule: spend up to $200 a day', 'Remember: the API lives in api/', 'a rule or a fact is kept in memory', 'rule or fact?']) {
      expect([line, unsureKindRest(line)]).toEqual([line, null]);
    }
  });

  it('reads a line in any script, and still catches a mashed keyboard (R27, 2026-09-04)', () => {
    // The vowel test is Latin-only, so every token of another script scored as unpronounceable and the whole
    // line was answered "I could not read that as anything" — the product unreachable in those languages.
    for (const line of ['почему сборка падает', '添加一个测试', 'なぜテストが失敗するのですか', 'เพิ่มการทดสอบ', '안녕하세요 테스트를 추가해 주세요']) {
      expect(route(line).kind).not.toBe('unknown');
    }
    // A question ends in `？` where it is written in those scripts — the model's, like every question.
    expect(route('为什么构建失败？').kind).toBe('chat');
    // What the rule is actually for.
    expect(route('xkcdjklsdf').kind).toBe('unknown');
    // And what it must never catch: this repo's own vocabulary.
    expect(route('tsc npm ssh sql').kind).not.toBe('unknown');
  });
});
