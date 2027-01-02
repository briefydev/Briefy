import { describe, expect, it } from 'vitest';
import { CARD_HERE, CARD_SENDS_ONE } from '../core/card-words.js';
import { err, ok, type Result } from '../core/result.js';
import { card, inboundAnswer, outbound, sendAnswer } from './outbound.js';
import { CLI_OWN_ASKS, NO_CHANGES } from '../core/words.js';

describe('relay mapping', () => {
  it('turns questions into keyboards and results into messages', () => {
    expect(outbound({ type: 'question.asked', questionId: 'q1', text: 'merge?', options: ['y', 'n'], seq: 1, at: 0, repo: '' })).toEqual({ text: 'merge?', options: ['y', 'n'], questionId: 'q1' });
    expect(outbound({ type: 'task.done', taskId: '3', summary: 'ok', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 2, at: 0, repo: '' })).toEqual({ text: 'task #3 done: ok' });
    expect(outbound({ type: 'question.asked', questionId: 'q1', text: 'merge?', options: ['y', 'n'], seq: 1, at: 0, repo: '/w/kanban' })?.text).toBe('kanban: merge?');
    expect(outbound({ type: 'question.asked', questionId: 'q1', text: 'merge?', options: ['y', 'n'], cliOwn: true, seq: 1, at: 0, repo: '/w/kanban' })?.text).toBe(`kanban: merge?\n${CLI_OWN_ASKS}`);
    expect(outbound({ type: 'turn.delta', turnId: 't', text: 'x', seq: 3, at: 0, repo: '' })).toBeNull();
  });

  // The review of task #331: the phone sent the stored summary whole (a 16,013-character story once, #286) and a
  // failure's raw text; it sends the headline and what needs you, and a failure as its card says it.
  it('sends a finish as its headline and each question that needs you, and a failure without the vendor’s pages', () => {
    const story = `Added the retry in 3f9a2c1d. ${'Then I read the route again. '.repeat(500)}`;
    const done = (needs?: string[], leftOpen?: string[]): unknown => outbound({ type: 'task.done', taskId: '4', summary: story, confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, ...(needs === undefined ? {} : { needs }), ...(leftOpen === undefined ? {} : { leftOpen }), seq: 2, at: 0, repo: '' });
    expect(done()).toEqual({ text: 'task #4 done: Added the retry.' });
    expect(done(['Keep the old route?', 'Retry a cancelled upload?'])).toEqual({ text: 'task #4 done: Added the retry.\nneeds you:\n• Keep the old route?\n• Retry a cancelled upload?' });
    expect(done([], ['Assumed port 3000.'])).toEqual({ text: 'task #4 done: Added the retry.\nleft open:\n• Assumed port 3000.' });
    const pages = `Codex Exec exited with code 1: Reading prompt from stdin...\n${Array.from({ length: 400 }, (_, i) => `stderr line ${String(i + 1)}`).join('\n')}`;
    const failed = outbound({ type: 'task.failed', taskId: '5', message: pages, seq: 3, at: 0, repo: '' });
    expect(failed?.text).toMatch(/^task #5 failed: /u);
    expect(failed?.text).not.toContain('stderr line 400');
    expect(failed?.text.split('\n')).toHaveLength(1);
    // A stop is said as one, never as a failure.
    expect(['killed by you: stopped with /kill', NO_CHANGES].map((message) => outbound({ type: 'task.failed', taskId: '5', message, seq: 4, at: 0, repo: '' })?.text)).toEqual(['task #5 stopped by you with /kill', 'task #5 stopped by Briefy — there was no change to review']);
  });

  // Row 41: a card with nothing to press went to every door with y and n under it, so a tap answered a question that
  // wanted words "y" — and a password "y". No door carries a typed reply back to a card (a line there is a new turn),
  // so such a card has no buttons and says where it is answered; a secret, that it is never typed into a chat.
  it('gives a card answered in words no buttons, and says where it is answered; a secret is answered from no door', () => {
    const asked = (o: { readonly secret?: true }): unknown => outbound({ type: 'question.asked', questionId: 'q1', text: 'which database?', options: [], kind: 'question', ...o, seq: 1, at: 0, repo: '' });
    expect(asked({})).toEqual({ text: 'which database?\nanswer it in Briefy, in words — a message here is not its answer', questionId: 'q1' });
    expect(asked({ secret: true })).toEqual({ text: 'which database?\na secret: answer it in Briefy, where it shows as dots — never type it here', questionId: 'q1' });
    // A secret is never answered from a door, whatever answers it offers; and its costs are still said.
    expect(card({ questionId: 'q2', text: 'the token?', options: ['skip'], consequences: { skip: 'nothing is kept' }, secret: true })).toEqual({ text: 'the token?\nskip — nothing is kept\na secret: answer it in Briefy, where it shows as dots — never type it here', questionId: 'q2' });
  });
  it('gives a card only this machine’s terminal answers no buttons, and says where that is', () => {
    // One press sends one answer: a card that takes several says so, and keeps its buttons.
    expect(card({ questionId: 'q3', text: 'which checks?', options: ['lint', 'types'], several: true })).toEqual({ text: `which checks?\n${CARD_SENDS_ONE}`, options: ['lint', 'types'], questionId: 'q3' });
    expect(card({ questionId: 'q1', text: 'run: ls', options: ['allow', 'deny'], here: true })).toEqual({ text: `run: ls\n${CARD_HERE}`, questionId: 'q1' });
  });

  // The order the terminal and a phone draw: the plain line first, the CLI's own words after the command.
  describe('a card that says what its call does', () => {
    const asked = { questionId: 'q4', text: 'run: rm *.log *.tmp', options: ['allow', 'deny'], consequences: { allow: 'the logs are gone' } };
    const words = { plain: 'Delete the logs', said: { by: 'the agent', text: 'clearing *old* <@U1> output' } };
    const costs = 'allow — the logs are gone', said = 'the agent says: “clearing *old* <@U1> output”';

    // An open card carries its call's reach, which the event does not: the card reads the same from either.
    it('reads the same from its event as from the open card a client reads after it reconnects', () => {
      const event = { type: 'question.asked' as const, seq: 1, at: 1, ...asked, cardWords: words };
      const open = { ...asked, cardWords: words, detail: { who: 'w1', run: asked.text, reach: 'files and shell OUTSIDE the worktree', reversible: false } };
      expect(outbound(event)).toEqual(card(open));
    });

    it('leads with the plain line and puts the CLI’s words after the command', () => {
      expect(card({ ...asked, cardWords: words }).text).toBe(`Delete the logs\nrun: rm *.log *.tmp\n${costs}\n${said}`);
      expect(card({ ...asked, cardWords: { said: words.said } }).text).toBe(`run: rm *.log *.tmp\n${costs}\n${said}`);
    });

    it('reads as before without those words, and adds nothing to a secret', () => {
      expect(card(asked).text).toBe(`run: rm *.log *.tmp\n${costs}`);
      expect(card({ ...asked, options: ['skip'], consequences: {}, secret: true, cardWords: words }).text).toBe('run: rm *.log *.tmp\na secret: answer it in Briefy, where it shows as dots — never type it here');
    });
  });

  it('parses callback data and ignores junk', () => {
    expect(inboundAnswer('q1|allow')).toEqual({ questionId: 'q1', answer: 'allow' });
    expect(inboundAnswer('|x')).toBeNull();
    expect(inboundAnswer(undefined)).toBeNull();
  });

  // Row 41: a button pressed for a card that had already come down was dropped — Telegram never read what the daemon
  // said back, and the person was told nothing. Then each door wrapped the daemon's words its own way; now the daemon
  // says why the card is closed in one sentence (`harness/ask.ts closedLine`), and the door says it as it is.
  it('sends a pressed answer, and has words for the person only when the card did not take it: the daemon’s own', async () => {
    const calls: unknown[] = [];
    /** A daemon that says `said` to every call, and keeps what it was asked. */
    const daemon = (said: Result<unknown, string>) => (method: string, params?: unknown): Promise<Result<unknown, string>> => {
      calls.push([method, params]);
      return Promise.resolve(said);
    };
    const closed = '#7\'s card is closed — it was already answered';
    expect(await sendAnswer(daemon(err(closed)), { questionId: 'q1', answer: 'allow' })).toBe(closed);
    expect(await sendAnswer(daemon(ok(true)), { questionId: 'q2', answer: 'deny' })).toBeNull();
    expect(calls).toEqual([['question.answer', { questionId: 'q1', answer: 'allow' }], ['question.answer', { questionId: 'q2', answer: 'deny' }]]);
  });
});
