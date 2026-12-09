import { describe, expect, it } from 'vitest';
import { BUG, faultOf, stepCommands, taskFailed } from './fault.js';
import { NOT_A_REPO } from './booted.js';
import { localDay } from '../core/time.js';
import { NO_REPORT } from '../workers/report.js';
import { spentHold, spentSaid } from '../providers/keys.js';
import { planOut, plansBack, SPENT_PLAN, SPENT_SPEC } from '../providers/openai-fixture.js';

describe('an error in one shape (task row 117)', () => {
  // The raw words the owner's store held on 2026-10-10, each said as what failed, why, and what to do.
  it('reads the shapes the store has shown', () => {
    expect(faultOf('codex-thread: The operation was aborted due to timeout')).toEqual({ what: 'The model took too long', why: 'No answer came in time, so Briefy stopped waiting.', next: 'Send it again', fix: { again: true } });
    expect(faultOf('The operation timed out.').what).toBe('The model took too long');
    expect(faultOf('codex-thread: The operation was aborted.').what).toBe('The answer stopped early');
    expect(faultOf('codex-thread: session ended').what).toBe('The model’s session ended');
    expect(faultOf(`worker threw: aborted`)).toEqual({ what: 'The agent’s program stopped', why: 'It quit in the middle of the task (aborted).', next: 'Send it again', fix: { again: true } });
    expect(faultOf(NO_REPORT).what).toBe('The agent stopped without a report');
  });

  it('says a refused API key in words, never as the API\'s JSON (the owner\'s 401, 2026-10-14)', () => {
    const refused = '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"req_011CfzdzkM6KfgE"}';
    expect(faultOf(refused)).toEqual({ what: 'The API key was refused', why: 'The model’s API answered 401: invalid x-api-key.', next: 'Paste a working key with /key', fix: { line: '/key' } });
  });

  it('finds why a vendor program quit in its own last words', () => {
    const quit = 'Codex Exec exited with code 1: Reading prompt from stdin...\n2026-08-27T14:18:30.965025Z ERROR codex_models_manager::manager: failed to refresh available models: timeout waiting for child process to exit\n';
    expect(faultOf(quit)).toEqual({ what: 'Codex stopped', why: 'Failed to refresh available models: timeout waiting for child process to exit.', next: 'Send it again, or pick another model with /model', fix: { again: true } });
    expect(faultOf('Codex Exec exited with code 1: Reading prompt from stdin...\n').why).toBe('Its program quit with code 1 before it answered.');
    // No ERROR line: its own first lines are why, one to a line, past what it prints on every start (design #286, slice 3).
    expect(faultOf('Codex Exec exited with code 1: Reading prompt from stdin...\nline a\nline b').why).toBe('Its program quit with code 1:\nline a\nline b');
  });

  it('says a task’s failure in one set of words, and one that said nothing still by its number', () => {
    expect(taskFailed('7', 'verifier: npm test failed')).toBe('#7 failed · verifier: npm test failed');
    expect(taskFailed('7', ' ')).toBe('#7 failed');
    expect(faultOf(taskFailed('7', ''))).toEqual({ what: '#7 failed', why: '', next: '', fix: null });
  });

  it('says what to do about git and GitHub', () => {
    expect(faultOf("push failed: 'origin' does not appear to be a git repository")).toEqual({ what: 'Couldn’t push the branch', why: 'This repo has no remote named origin.', next: '`git remote add origin <url>`, then try again', fix: null });
    expect(faultOf('gh pr create failed (is gh installed and logged in?): error connecting to api.github.com').next).toBe('It goes again by itself once you’re back online');
    expect(faultOf('gh pr create failed (is gh installed and logged in?): HTTP 422: Validation Failed').why).toBe('HTTP 422: Validation Failed.');
  });

  it('names a bug and the log its stack is in', () => {
    expect(faultOf(`${BUG.daemon}: boom`)).toMatchObject({ what: 'Briefy hit a bug', why: 'Boom.' });
    expect(faultOf(`${BUG.daemon}: boom`).next).toMatch(/^Details in `.*daemon\.log`$/u);
    expect(faultOf(`${BUG.client}: x is undefined`)).toMatchObject({ what: 'Briefy hit a bug and kept going', why: 'X is undefined.' });
    expect(faultOf(`${BUG.client}: x`).next).toMatch(/^Details in `.*client\.log`$/u);
  });

  it('says a network that never answered, and a task names its own step', () => {
    expect(faultOf("API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)")).toEqual({ what: 'Can’t reach the model', why: 'The internet or DNS isn’t answering.', next: 'It goes again by itself once you’re back online', fix: null });
    expect(faultOf("#7 failed · API Error: Can't reach the API server (ENOTFOUND)")).toEqual({ what: '#7 failed', why: 'Can’t reach the model. The internet or DNS isn’t answering.', next: '/resume 7 once you’re back online', fix: { line: '/resume 7' } });
    expect(faultOf('#12 failed · worker threw: aborted').next).toBe('/resume 12 takes it up again');
    // S206: a disconnect that carries a plan's usage limit is that limit, in one sentence — never a sign-in or a network.
    const spent = faultOf(SPENT_PLAN);
    expect(spent.what).toBe('ChatGPT plan: subscription sharing limit reached');
    expect(spent).toMatchObject(spentSaid(SPENT_SPEC));
    expect(spent.why).toContain('Your overall plan may still have usage left');
    expect(spent.next).toContain('https://chatgpt.com/settings/usage');
    expect(spent.next).not.toMatch(/API key|\/key|buy|upgrade/iu);
    expect(spent.fix).toBeNull();
    // Already stored cards with the old, overly broad wording still mean a held sharing limit.
    expect(faultOf('ChatGPT plan: weekly usage limit reached').what).toBe(spent.what);
    expect(`${spent.what} ${spent.next}`).not.toMatch(/sign in|login|online|internet/iu);
    expect(faultOf('stream disconnected before completion: failed to lookup address information').what).toBe('Can’t reach the model');
    expect(faultOf('#3 failed · verifier: checks failed')).toEqual({ what: '#3 failed', why: 'The work didn’t pass its checks. Checks failed.', next: '/report 3 says what failed', fix: { line: '/report 3' } });
  });

  // S206: a held turn's `turn.error` is Briefy's own sentence; read back on its card, it named no reset any more.
  it('keeps the reset a held turn’s sentence names', () => {
    const now = new Date();
    const resets = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 30).getTime();
    const when = `${localDay(resets)}, 9:30 am`;
    planOut(resets);
    try {
      const held = spentHold(`${SPENT_SPEC.plan.family}:m1`) ?? '';
      expect(faultOf(held)).toMatchObject(spentSaid(SPENT_SPEC, resets));
      expect(faultOf(held).what).toBe(`ChatGPT plan: subscription sharing limit reached — resets ${when}`);
      expect(faultOf(taskFailed('7', held)).why).toContain(`— resets ${when}.`);
    } finally {
      plansBack();
    }
    expect(faultOf(SPENT_PLAN).what).toBe('ChatGPT plan: subscription sharing limit reached');
  });

  // The reviewer's cases (row 117): other programs' words for a network or a clock are theirs, not the model's.
  it('leaves git, ssh and a daemon over --host their own words', () => {
    expect(faultOf('push failed: ssh: connect to host github.com port 22: Operation timed out').what).toBe('Push failed');
    expect(faultOf('the link to box is up and its daemon did not answer (connect ECONNREFUSED /tmp/b/s)').what).toBe('The link to box is up and its daemon did not answer (connect ECONNREFUSED /tmp/b/s)');
    expect(faultOf('push failed: fatal: unable to access: Could not resolve host: github.com').what).toBe('Push failed');
  });

  it('never reads a path as a step to take, nor a quoted word', () => {
    expect(faultOf('could not open #3’s checkout in Cursor: Command failed: open -a Cursor /Users/me/w')).toEqual({ what: 'Could not open #3’s checkout in Cursor', why: 'Command failed: open -a Cursor /Users/me/w.', next: '', fix: null });
    expect(faultOf('merge stopped; the branch `feat/x` has conflicts').next).toBe('');
    expect(faultOf('#4 failed · worker threw: spawn /usr/bin/vim ENOENT').next).toBe('/resume 4 takes it up again');
    expect(stepCommands('/resume 3, or /switch 3 to another model, not /Users/x or /usr/bin')).toEqual(['/resume 3', '/switch 3']);
    // A kept line is `m2` (walk 6): its command is read whole, and is the fix.
    expect(faultOf('your rule says merge into staging, and this repo has no branch staging — make it, or /forget m2').fix).toEqual({ line: '/forget m2' });
    // A vendor the command takes stays with it; a word that names no vendor does not.
    expect(stepCommands('move it with /key openai, or /key gpt. Not /key nope')).toEqual(['/key openai', '/key gpt', '/key']);
    // The keep-or-move answer is said in two words more (`settings-said.ts chatSaid`): a bare `/settings` opens the dialog.
    expect(stepCommands('/settings chat move chats on an installed CLI, /settings chat keep goes back, /settings chat later')).toEqual(['/settings chat move', '/settings chat keep', '/settings']);
    const gone = faultOf('The chat you kept has no model signed in now — /key adds an API key; /settings chat move chats on an installed CLI');
    expect([gone.what, gone.why, gone.next, gone.fix]).toEqual(['The chat you kept has no model signed in now', '/key adds an API key.', '/settings chat move chats on an installed CLI', { line: '/settings chat move' }]);
  });

  // Task row 118: what resolves a fault, exactly, is the composer's suggestion — and nothing where it is not exact.
  it('knows the exact fix where the step names one, and none where it cannot be sent as it stands', () => {
    expect(faultOf('#5 failed · worker threw: aborted').fix).toEqual({ line: '/resume 5' });
    expect(faultOf('#3 failed · Codex Exec exited with code 1: x').fix).toEqual({ line: '/resume 3' });
    expect(faultOf('gh pr create failed (is gh installed and logged in?): HTTP 401').fix).toEqual({ line: '!gh auth status' });
    expect(faultOf('You’ve hit your session limit · resets 2:50am').fix).toEqual({ line: '/model' });
    // A goal's command is read with its goal (the first-time walk, 2026-11-28: `/diff 12` was offered instead).
    expect(faultOf("task #12 belongs to goal g1; its branch carries that goal's other work too — /merge g1 (or /diff 12 to read this task alone)").fix).toEqual({ line: '/merge g1' });
    // A part to fill in, a program that wants your own terminal, a command short of what it takes: nothing offered.
    expect(faultOf("push failed: 'origin' does not appear to be a git repository").fix).toBeNull();
    expect(faultOf('no ChatGPT sign-in can run here — `briefy login chatgpt` in a terminal').fix).toBeNull();
    expect(faultOf('it stopped — /switch 3 to another model').fix).toBeNull();
    expect(faultOf(`${BUG.client}: x`).fix).toBeNull();
  });

  // Words nobody taught are said as they came: the head as the title, the step where the words name one.
  it('splits the words nobody taught into a title, a reason and a step', () => {
    // The pool's own sentence (`booted.ts NOT_A_REPO`) offers `/init`, Briefy's command, not a raw shell line.
    expect(faultOf(`rejected: ${NOT_A_REPO}`)).toEqual({ what: 'This folder is not a git repo', why: '', next: '/init offers to make it one, or start briefy inside one', fix: { line: '/init' } });
    expect(faultOf('paused by the leash — 3 judge blocks in a row: it is fighting a rule, not writing code; /resume to continue')).toEqual({ what: 'Paused by the leash', why: '3 judge blocks in a row: it is fighting a rule, not writing code.', next: '/resume to continue', fix: null });
    expect(faultOf('task #121 is already failed; nothing to stop')).toEqual({ what: 'Task #121 is already failed', why: 'Nothing to stop.', next: '', fix: null });
    expect(faultOf('could not open your editor: spawn vi ENOENT')).toEqual({ what: 'Could not open your editor', why: 'Spawn vi ENOENT.', next: '', fix: null });
    expect(faultOf('#1 is not an agent here')).toEqual({ what: '#1 is not an agent here', why: '', next: '', fix: null });
  });
});
