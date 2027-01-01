// The phone live proof, 2026-10-01: a room's row reached the phone as "failed to resume: exit 1 — ^A a tries again",
// a key only the terminal has. What leaves through the relay says what a phone can do instead.
import { describe, expect, it } from 'vitest';
import { answerOf } from '../harness/relay-fixture.js';
import { CARD_AT_COMPUTER } from './card-words.js';
import { phoneLine, phoneWords } from './phone-words.js';
import { ok } from './result.js';
import { createBus } from './events.js';
import { heldInShadow } from '../harness/shadow.js';

const KEY = /\^A [a-z]\b(?! at your Mac)|\^Q\b(?! at your Mac)/u;

describe('a line a phone reads', () => {
  it('says the undo key is the Mac’s, where a take names it', () => {
    expect(phoneLine('task #1 merged by Briefy · ^Z takes the merge back while it is the newest thing done')).toBe('task #1 merged by Briefy · ^Z at your Mac takes the merge back while it is the newest thing done');
  });

  it('says what a phone can do where the desk names a key', () => {
    expect(phoneLine('closed · failed to resume: exit 1 — ^A a tries again')).toBe('closed · failed to resume: exit 1 — your words from here try again');
    expect(phoneLine('closed · its CLI was closed — ^A a opens it again on its session')).toBe('closed · its CLI was closed — your words from here open it again on its session');
    expect(phoneLine("#4's room is not open — ^A a opens it again")).toBe("#4's room is not open — your words from here open it again");
    expect(phoneLine("a draft is in #4's prompt — ^A a, read it, Enter sends it")).toBe("a draft is in #4's prompt — read it at your Mac; Enter sends it");
    expect(phoneLine('room #6 is open — ^A a on its row takes you in, ^Q leaves it running')).toBe('room #6 is open — it runs at your Mac; its row there takes you in');
  });

  it('keeps a key no hint names, and says it is the Mac’s', () => {
    expect(phoneLine('^A s opens settings')).toBe('^A s at your Mac opens settings');
    expect(KEY.test(phoneLine('press ^A a, then ^Q'))).toBe(false);
  });

  // The phone, 2026-11-25: a room's ready line, a card's answer and a full-auto hold named desk commands.
  it('says a card’s act where the desk names its command', () => {
    expect(phoneLine('ready — nothing blocks · /merge 3 lands it on main, /pr 3 opens a PR')).toBe('ready — nothing blocks · its card takes it into main or opens a PR');
    expect(phoneLine('ready — nothing blocks · /merge 3 lands it on main')).toBe('ready — nothing blocks · its card takes it into main');
    expect(phoneLine('nothing is merged; /review 3 again buys another, and task #3 stays ready')).toBe('nothing is merged; another review is yours to ask for, and task #3 stays ready');
    expect(phoneLine('nothing is merged; /review 3 reads them, and task #3 stays ready')).toBe('nothing is merged; its review lists them, and task #3 stays ready');
    expect(phoneWords(heldInShadow('12'))).toBe('full-auto not switched on: finished work waits for you to take it · it is switched on at your Mac');
    expect(phoneLine('the dial still reads full-auto and nobody is asked, but every finished task waits for your /merge')).toBe('the dial still reads full-auto and nobody is asked, but every finished task waits for you to take it');
    expect(phoneWords('task #5 done · /merge 5 lands it, /drop 5 discards it')).toBe('task #5 done · /merge 5 lands it, /drop 5 discards it');
  });

  it('reaches every string of an answer and leaves the rest alone', () => {
    const rows = [{ id: '5', lastAction: 'closed · failed to resume: exit 1 — ^A a tries again', costUsd: 0.1, room: null }];
    expect(phoneWords(rows)).toEqual([{ id: '5', lastAction: 'closed · failed to resume: exit 1 — your words from here try again', costUsd: 0.1, room: null }]);
    // Data stands as the computer shows it: what a card's call was given, a typed line, the line a command was judged in.
    // A card is shown as it is answered, its words and its answers, in an event and in a list; what each answer does is Briefy's.
    const card = { type: 'question.asked', questionId: 'q1', text: 'run: tmux send-keys ^A a', options: ['allow', 'deny'], input: { command: 'tmux send-keys ^A a' }, outcomes: { allow: 'it runs — ^A a tries again' } };
    expect(phoneWords(card)).toEqual({ ...card, outcomes: { allow: 'it runs — your words from here try again' } });
    expect(phoneWords({ pending: [{ questionId: 'q2', text: 'stop with ^Q?', options: ['^Q now', 'later'] }] })).toEqual({ pending: [{ questionId: 'q2', text: 'stop with ^Q?', options: ['^Q now', 'later'] }] });
    // Someone's own words in an event stand as they came: the chat model's, an agent's, a command's output, a report.
    const said = 'press ^Q, then ^A x · /merge 3 lands it on main';
    const own = [
      { type: 'turn.delta', turnId: 't1', text: said }, { type: 'worker.text', taskId: '3', workerId: 'w', text: said }, { type: 'worker.delta', taskId: '3', workerId: 'w', text: said },
      { type: 'turn.unmodeled', turnId: 't1', kind: 'x', text: said }, { type: 'worker.unmodeled', taskId: '3', workerId: 'w', kind: 'x', text: said },
      { type: 'worker.result', taskId: '3', workerId: 'w', id: 'c', tail: said, ok: true, lines: [said] }, { type: 'worker.progress', taskId: '3', workerId: 'w', id: 'p', lines: [said] },
      { type: 'task.done', taskId: '3', summary: said }, { type: 'task.edited', taskId: '3', sha: 'a', files: [], subject: said }, { type: 'task.answered', taskId: '3', question: said, answer: said, from: 'user' },
      ...['memory.written', 'memory.duplicate', 'memory.expired', 'memory.disputed', 'memory.forgotten', 'memory.why'].map((type) => ({ type, id: 1, text: said })),
    ];
    expect(phoneWords(own)).toEqual(own);
    // Briefy's own line in the same kind of event is still said as a phone reads it.
    expect(phoneWords({ type: 'task.failed', taskId: '3', message: 'failed to resume: exit 1 — ^A a tries again' })).toEqual({ type: 'task.failed', taskId: '3', message: 'failed to resume: exit 1 — your words from here try again' });
    // A type that names a member every object has is no event of the list: its lines are still said for a phone.
    expect(['constructor', '__proto__', 'toString'].map((type) => phoneWords({ type, text: 'closed — ^A a tries again' }))).toEqual(
      ['constructor', '__proto__', 'toString'].map((type) => ({ type, text: 'closed — your words from here try again' })));
    const typed = { type: 'turn.started', turnId: 't1', kind: 'line', input: 'stop it with ^Q' };
    expect(phoneWords(typed)).toEqual(typed);
    const judged = { type: 'chat.judged', turnId: 't1', line: 'echo "x · /merge 3 lands it on main"', command: 'echo "x · /merge 3 lands it on main"' };
    expect(phoneWords(judged)).toEqual(judged);
  });

  it('says under a card only the terminal answers where that is, in an event and in a list, and under no other', () => {
    const card = { questionId: 'q1', text: 'run: ls', options: ['allow', 'deny'] };
    expect(phoneWords({ pending: [{ ...card, here: true }, card] })).toEqual({ pending: [{ ...card, here: true, text: `run: ls\n${CARD_AT_COMPUTER}` }, card] });
  });

  it('is what the relay answers a phone, error or result', async () => {
    const dial = { url: '', id: 'phone-words', token: '', phoneToken: '', sealKey: '', bus: createBus(), log: () => undefined };
    const said = await answerOf({ ...dial, route: () => () => Promise.resolve(ok([{ lastAction: 'closed · its CLI was closed — ^A a opens it again on its session' }])) }, { id: '1', method: 'board.list', params: {} });
    expect(JSON.stringify(said.result)).not.toMatch(KEY);
    const diff = "+  [' — ^A a tries again', ' — your words from here try again'],";
    const shown = await answerOf({ ...dial, route: () => () => Promise.resolve(ok(diff)) }, { id: '3', method: 'task.diff', params: { taskId: '5' } });
    expect(shown.result).toBe(diff);
    const refused = await answerOf({ ...dial, route: () => () => Promise.resolve({ ok: false as const, error: "#5's room is not open — ^A a opens it again" }) }, { id: '2', method: 'turn.run', params: { input: '/done 5' } });
    expect(refused.error).toBe("#5's room is not open — your words from here open it again");
  });
});
