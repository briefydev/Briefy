import { describe, expect, it } from 'vitest';
import { BUG, faultOf, stepCommands, taskFailed } from './fault.js';
import { NOT_A_REPO } from './booted.js';
import { localDay } from '../core/time.js';
import { NO_REPORT, NO_REPORT_ERROR } from '../workers/report.js';
import { heldFault, spentHold, spentSaid } from '../providers/keys.js';
import { planOut, plansBack, SPENT_SPEC } from '../providers/openai-fixture.js';
import { SESSION_ENDED, tryAgain, type Fault } from '../core/fault.js';

/** What the runner says of a worker whose program threw (`legs.ts oneLeg`), and of Codex's own quit (`codex.ts`). */
const threw = (said: string): Fault => tryAgain('The agent’s program stopped', `It quit in the middle of the task (${said}).`);
const CODEX_QUIT = tryAgain('Codex stopped', 'Its program quit with code 1 before it answered.');

describe('an error in one shape (task row 117)', () => {
  // The plan's wave 6: the code that made the error says what failed, why and what to do; a screen says it as it came.
  it('says a fault as its maker said it, and on a task’s card takes it up again with the task’s own /resume', () => {
    expect(faultOf('codex-thread: session ended', SESSION_ENDED)).toEqual({ what: 'The model’s session ended', why: 'Its program closed before it answered.', next: 'Send it again', fix: { again: true } });
    expect(faultOf('worker threw: aborted', threw('aborted'))).toEqual({ what: 'The agent’s program stopped', why: 'It quit in the middle of the task (aborted).', next: 'Send it again', fix: { again: true } });
    expect(faultOf(taskFailed('12', NO_REPORT), NO_REPORT_ERROR.fault)).toEqual({ what: '#12 failed', why: 'The agent stopped without a report. It never said what it did, so its work could not be checked.', next: '/resume 12 takes it up again', fix: { line: '/resume 12' } });
    // A step of its own stands on the task's card too, with what resolves it read off it.
    const own: Fault = { what: 'Can’t reach the model', why: 'The internet or DNS isn’t answering.', next: 'It goes again by itself once you’re back online', fix: null };
    expect(faultOf(taskFailed('7', "API Error: Can't reach the API server (ENOTFOUND)"), own)).toEqual({ what: '#7 failed', why: 'Can’t reach the model. The internet or DNS isn’t answering.', next: 'It goes again by itself once you’re back online', fix: null });
  });

  // …and words that came with no fault are said as they came — the head, then the rest — never guessed at.
  it('says the words that came with no fault as they came', () => {
    expect(faultOf('codex-thread: The operation was aborted.')).toEqual({ what: 'The operation was aborted.', why: '', next: '', fix: null });
    expect(faultOf('worker threw: aborted')).toEqual({ what: 'Worker threw', why: 'Aborted.', next: '', fix: null });
    expect(faultOf(NO_REPORT)).toEqual({ what: 'Worker returned no report or checkpoint', why: '', next: '', fix: null });
    expect(faultOf('Codex Exec exited with code 1: Reading prompt from stdin...')).toEqual({ what: 'Codex Exec exited with code 1', why: 'Reading prompt from stdin...', next: '', fix: null });
    expect(faultOf(taskFailed('4', 'worker threw: aborted'))).toEqual({ what: '#4 failed', why: 'Worker threw. Aborted.', next: '', fix: null });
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

  it('says a task’s own step out of the shapes still read here', () => {
    expect(faultOf('#3 failed · verifier: checks failed')).toEqual({ what: '#3 failed', why: 'The work didn’t pass its checks. Checks failed.', next: '/report 3 says what failed', fix: { line: '/report 3' } });
  });

  // S206: a held turn's `turn.error` carries the plan's hold as its fault, with the reset its sentence names.
  it('keeps the reset a held turn’s fault names', () => {
    const now = new Date();
    const resets = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 30).getTime();
    const when = `${localDay(resets)}, 9:30 am`;
    planOut(resets);
    try {
      const candidate = `${SPENT_SPEC.plan.family}:m1`;
      const held = spentHold(candidate) ?? '';
      const { fault } = heldFault(candidate);
      expect(fault).toEqual(spentSaid(SPENT_SPEC, resets));
      expect(faultOf(held, fault).what).toBe(`ChatGPT plan: subscription sharing limit reached — resets ${when}`);
      expect(faultOf(held, fault).fix).toBeNull();
      expect(faultOf(taskFailed('7', held), fault).why).toContain(`— resets ${when}.`);
    } finally {
      plansBack();
    }
    expect(heldFault(`${SPENT_SPEC.plan.family}:m1`)).toEqual({});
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
    expect(faultOf('#4 failed · worker threw: spawn /usr/bin/vim ENOENT', threw('spawn /usr/bin/vim ENOENT')).next).toBe('/resume 4 takes it up again');
    expect(faultOf('#4 failed · worker threw: spawn /usr/bin/vim ENOENT').next).toBe('');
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
    expect(faultOf('#5 failed · worker threw: aborted', threw('aborted')).fix).toEqual({ line: '/resume 5' });
    expect(faultOf('#3 failed · Codex Exec exited with code 1: x', CODEX_QUIT).fix).toEqual({ line: '/resume 3' });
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
