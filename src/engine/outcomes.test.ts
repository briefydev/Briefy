// Pass 4 §3 step 2, driven: the outcome commands become toasts, a dirty tree becomes one card, and the review
// pane answers the two keys that let `/reject` and `/dismiss` be deleted.
//
// **Every claim here is driven through the real client loop on a real terminal**, not through the tables that
// decide it. Step 1 shipped a dead action — `/checks write` was read by the table as a request for the checks
// surface, so the dialog's one action re-opened the dialog — and it got through because the table said the
// right thing and nobody pressed the key. So each surface below is reached the way a person reaches it: a line
// typed into the composer, a key pressed on a pane, a click on a card.
//
// And the card is asserted **both ways**. The pointer reaches dialogs now (M1), so the same scenario is mounted
// twice — one driven by the keyboard, one by the pointer — and what is asserted is that the daemon received the
// same call. A card that answers a key and not a click is half a card.
import { describe, expect, it } from 'vitest';
import { agreed, askedFor, click, daemonAnswers, emitted, everyWorker, findText, mount, settle, typeLine, type Mounted } from './drive-fixture.js';
import { boardRow } from '../evals/board-fixture.js';
import type { Stamped } from '../core/events.js';
import { TAKEN } from '../core/words.js';

const stamp = { seq: 1, at: 1, repo: '' };

/** The daemon answering a command turn, and a line typed into the composer: the fixture's own, because E81
 *  drives the same two and one copy is what R7 asks for. */
const answered = daemonAnswers;
const type = typeLine;

// T18 row 5: a card landing on a worker, or the worker failing, is named in the corner — and only there.
describe('the corner names a card and a failure', () => {
  it('says which worker asks, without the card’s words, and which failed, with its message', () => {
    const m = mount();
    emitted(m, { type: 'question.asked', questionId: 'q1', text: 'may I run rm -rf dist?', options: ['y', 'n'], taskId: '12', kind: 'permission', ...stamp });
    // On the screen the card says it itself; put away, the corner names it.
    expect(m.frame().join('\n')).not.toContain('#12 asks a question');
    m.term.feed('\u001b[27u');
    const asked = m.frame().join('\n');
    expect(asked).toContain('#12 asks a question');
    emitted(m, { type: 'task.failed', taskId: '13', message: 'boom: the tests failed', seq: 2, at: 2, repo: '' });
    const failed = m.frame().join('\n');
    // On the failure's glass (task row 117): which task, then its words as a sentence.
    expect(failed).toContain('✕  #13 failed');
    expect(failed).toContain('Boom. The tests failed.');
    // Quiet: the corner's line is not also a line of the conversation — once, on screen, and in the corner.
    expect(asked.split('#12 asks a question')).toHaveLength(2);
  });

  it('takes the line away when its card is answered, and leaves another card’s', () => {
    const m = mount();
    const permission = (requestId: string, taskId: string): Stamped => ({ type: 'permission.request', requestId, taskId, workerId: `w-${taskId}`, tool: 'Write', what: 'Write a.txt', blastRadius: '', reversible: true, input: {}, ...stamp });
    emitted(m, permission('p1', '12'));
    emitted(m, permission('p2', '13'));
    // On the screen the card says it itself; put away, the corner names it.
    expect(m.frame().join('\n')).not.toContain('#12 asks for permission');
    m.term.feed('\u001b[27u');
    expect(m.frame().join('\n')).toContain('#12 asks for permission');
    emitted(m, { type: 'question.answered', questionId: 'p1', answer: 'allow', by: 'owner', ...stamp });
    m.term.feed('\u001b[27u');
    const after = m.frame().join('\n');
    expect(after).not.toContain('#12 asks for permission');
    expect(after).toContain('#13 asks for permission');
  });

  // Task row 113: a red `✕ #157 failed · killed by you: handed over…` sat over the switch's own answer — the owner's
  // "3 vertical ugly errors". A stop you made is no failure: what you did answers in its own words.
  it('says nothing in red of a stop you made', () => {
    const m = mount();
    emitted(m, { type: 'task.failed', taskId: '14', message: 'killed by you: removed from the crew', seq: 3, at: 3, repo: '' });
    expect(m.frame().join('\n')).not.toContain('#14 failed');
  });
});

// Row 90: a theme switch says which panes cannot follow it — said only when one cannot.
describe('a theme switch names the agents that keep their old colours', () => {
  it('says how many, and nothing when every pane follows', () => {
    const m = mount();
    emitted(m, { type: 'theme.changed', theme: 'paper', ...stamp });
    expect(m.frame().join('\n')).not.toContain('old colours');
    emitted(m, { type: 'theme.changed', theme: 'clay', kept: 2, seq: 2, at: 2, repo: '' });
    expect(m.frame().join('\n')).toContain('2 running agents keep their old colours until they restart');
  });
});

describe('an outcome is a toast, and stays in the conversation', () => {
  it('keeps /pause and its answer in the conversation', () => {
    const m = mount();
    type(m, '/pause 3');
    expect(m.fake.calls).toContain('turn.run');
    answered(m, { kind: 'command', input: '/pause 3', text: 'paused #3' });
    const frame = m.frame().join('\n');
    // Its line and its answer: said by the conversation, the corner has nothing to repeat (`dock-above.ts unsaid`).
    expect(frame).toContain('❯ /pause 3');
    expect(frame).toContain('paused #3');
  });

  it('carries what ^Z would take back, on the one command where it would', () => {
    const m = mount();
    type(m, '/merge 4');
    answered(m, { kind: 'command', input: '/merge 4', text: 'merged task #4 (briefy/task-4) into main' });
    const frame = m.frame().join('\n');
    expect(frame).toContain('merged task #4');
    // `^Z undoes the merge` is written by nothing but a toast (the welcome's own `^Z undoes them` is another line), so
    // its presence is what proves *where* this was said.
    expect(frame).toContain('^Z undoes the merge');
    expect(frame).toContain('❯ /merge 4');
    // …and never over a merge still running when it answered (front-door E1): nothing landed yet to take back.
    const taken = mount();
    type(taken, '/merge 5');
    answered(taken, { kind: 'command', input: '/merge 5', text: `/merge 5 ${TAKEN}` });
    expect(taken.frame().join('\n')).toContain('/merge 5 accepted');
    expect(taken.frame().join('\n')).not.toContain('^Z undoes the merge');
  });

  it.each([120, 80, 50])('draws the line and its answer once each at %i columns, and says a running merge was accepted', (cols) => {
    const m = mount({ size: { cols, rows: 40 } });
    answered(m, { kind: 'command', input: '/pause 3', text: 'paused #3' });
    const paused = m.frame();
    expect([paused.filter((r) => r.includes('❯ /pause 3')).length, paused.filter((r) => r.includes('paused #3')).length]).toEqual([1, 1]);
    answered(m, { kind: 'command', input: '/merge 4', text: `/merge 4 ${TAKEN}` });
    const taken = m.frame();
    process.stdout.write(`\n${taken.join('\n')}\n`);
    expect([taken.filter((r) => r.includes('❯ /merge 4')).length, taken.filter((r) => r.includes('/merge 4 accepted')).length]).toEqual([1, 1]);
  });

  it('says the answer once to a screen reader', () => {
    const m = mount({ caps: { reader: true } });
    answered(m, { kind: 'command', input: '/pause 3', text: 'paused #3' });
    m.frame();
    expect(m.term.written.join('').split('paused #3').length - 1).toBe(1);
  });

  it('says a refusal in the corner too, rather than nowhere at all', () => {
    const m = mount();
    type(m, '/kill 9');
    m.fake.emit({ type: 'turn.started', turnId: 't1', kind: 'command', input: '/kill 9', ...stamp });
    m.fake.emit({ type: 'turn.error', turnId: 't1', message: 'no task #9', ...stamp, seq: 2 });
    m.app.flush();
    expect(m.frame().join('\n')).toContain('✕  No task #9');
  });

  it('leaves a chat turn, and a read, exactly where they were', () => {
    const chat = mount();
    answered(chat, { kind: 'chat', input: 'why does it retry', text: 'Because the route calls handle().' });
    expect(chat.frame().join('\n')).toContain('❯ why does it retry');

    // `/status` is in the table as a toast and still answers with a read — the fleet and the six limits behind
    // it have no other surface (P14). A read in a card that expires after five seconds is worse than a read in
    // the conversation, so it stays until §3 step 5 cuts it to one line.
    const read = mount();
    answered(read, { kind: 'command', input: '/status', text: '1 running · #7 add auth' });
    expect(read.frame().join('\n')).toContain('❯ /status');
  });
});

/** The card `/merge` raises on a dirty checkout, exactly as the daemon raises it (`harness/merge-card.ts`):
 *  three answers, each with its consequence, and no `kind` — so nothing offers to take words it cannot use. */
const MERGE_CARD: Stamped = {
  type: 'question.asked',
  questionId: 'q7',
  text: 'src/auth.ts, README.md are uncommitted in your checkout, and merging task #4 would land on top of them — what should happen to your changes?',
  options: ['commit', 'stash', 'cancel'],
  consequences: {
    commit: 'commits 2 paths on main as "Your own changes, committed before merging task #4", then merges',
    stash: 'sets 2 paths aside — `git stash pop` brings them back — then merges',
    cancel: 'nothing is committed, stashed or merged; task #4 stays ready and your changes stay as they are',
  },
  ...stamp,
};

describe('the merge card', () => {
  const raise = (m: Mounted): Mounted => {
    m.fake.emit(MERGE_CARD);
    m.app.flush();
    return m;
  };

  it('offers three answers, each with what it costs, and never a key that does nothing', () => {
    const frame = raise(mount()).frame().join('\n');
    expect(frame).toContain('commit');
    expect(frame).toContain('stash');
    expect(frame).toContain('cancel');
    // The consequence of the row the bar is on, under it (§4a S5) — and the bar opens on the first. Its words wrap
    // to the dock's width, which the board beside the Briefy tab narrows, so the check is the part on one line.
    expect(frame).toContain('committed before merging');
    // `v` and `e` belong to a card that carries something to show; this one carries none, so neither is
    // offered. A key on a footer that does nothing is the dead end this step exists to stop repeating.
    expect(frame).not.toContain('e edit');
  });

  it('moves the consequence with the bar, one line under the row you are on', () => {
    const m = raise(mount());
    expect(m.frame().join('\n')).toContain('committed before merging');
    m.term.feed(String.fromCharCode(27) + '[B');
    m.app.flush();
    const frame = m.frame().join('\n');
    // One consequence at a time, under the row you are on — never a column beside every row (§4a S5).
    expect(frame).toContain('git stash pop');
    expect(frame).not.toContain('committed before merging');
  });

  /** The same answer taken twice: once with its digit, once by clicking the word. What comes back is what the
   *  daemon was asked — and `agreed` has already refused the pair if the two ways disagreed. */
  const bothWays = (key: string, word: string): readonly unknown[] => {
    const byKey = raise(mount());
    byKey.term.feed(key);
    byKey.app.flush();
    const byClick = raise(mount());
    const at = findText(byClick, word);
    click(byClick, at.col, at.row);
    return agreed(byClick, byKey, 'question.answer');
  };

  it('answers with the choice you clicked, exactly as pressing its key does', () => {
    expect(bothWays('2', 'stash')).toEqual([{ questionId: 'q7', answer: 'stash' }]);
  });

  it('cancels the same way, by key and by pointer', () => {
    expect(bothWays('3', 'cancel')).toEqual([{ questionId: 'q7', answer: 'cancel' }]);
  });

  it('sends a line typed at it to the chat, its Enter included, and stays open: words are not one of its three answers', () => {
    const m = raise(mount());
    type(m, 'not this one');
    // A card with no `kind` has no row for words (`card-model.ts takesWords`): it steps back for them, so they are the
    // line's and their Enter sends it. Then the card is back, waiting to be answered.
    expect(askedFor(m, 'question.answer')).toEqual([]);
    expect(askedFor(m, 'turn.run')).toEqual([expect.objectContaining({ input: 'not this one' })]);
    m.app.flush();
    expect(m.frame().join('\n')).toContain('committed before merging');
  });
});

/** What `task.hunks` answers with: one hunk in one file, and a finding the reviewer tied to it. */
const HUNKS = {
  checkout: '/w/task-4',
  hunks: [{ index: 0, file: 'src/limit.ts', added: 2, removed: 1, at: 30, lines: ['-const r = await handle(req)', '+const r = await rateLimit(ip, () => handle(req))'] }],
  findings: [{ path: 'src/limit.ts', line: 31, severity: 'must-fix', claim: 'ip comes from x-forwarded-for and is attacker-controlled' }],
};

/** A worker row to select, so `^G` has something to review: `boardRow` numbers from one, so the fourth is #4. */
const TASK = 3;
const BOARD = [boardRow(TASK, 'done')];
const ID = String(TASK + 1);

const CTRL_G = String.fromCharCode(7);

const ANSWERS: Readonly<Record<string, unknown>> = {
  'task.hunks': HUNKS,
  'task.dismiss': 'dismissed: ip comes from x-forwarded-for and is attacker-controlled — kept as feedback so it stops coming back',
  'task.reject': 'took back 1 hunk of src/limit.ts as a commit of yours',
};

describe('the review pane, and the two keys that replace three commands', () => {
  /** The way in a person takes: click the worker's row in the crew, then `^G` on it. */
  const reviewing = async (): Promise<Mounted> => {
    const m = mount({ board: BOARD, answer: (method) => ANSWERS[method] ?? null });
    await settle();
    // A finished task's worker is not among the working ones the crew lists first.
    await everyWorker(m);
    const at = m.frame().findIndex((line) => line.includes(`· ${ID}`));
    expect(at, `no row for #${ID}:\n${m.frame().join('\n')}`).toBeGreaterThan(0);
    click(m, 5, at);
    await settle();
    m.term.feed(CTRL_G);
    m.app.flush();
    await settle();
    return m;
  };

  it('advertises the keys it answers, and answers the ones it advertises', async () => {
    const m = await reviewing();
    const frame = m.frame().join('\n');
    expect(frame).toContain('src/limit.ts');
    // The footer is the contract: `r` takes a hunk back, `x` disagrees with the finding.
    expect(frame).toContain('r');
    expect(frame).toContain('x');
  });

  /** One press of a key on the pane, and the loop settled after it. */
  const press = async (m: Mounted, key: string): Promise<void> => {
    m.term.feed(key);
    m.app.flush();
    await settle();
  };

  // `m` and `r` cannot be taken back from the pane, so each asks for a second press (`review.ts confirmKey`): the first
  // only arms it, and nothing reaches the daemon until the same key again.
  it('leaves the pane before it merges, so the card it may raise is on a screen you can answer', async () => {
    const m = await reviewing();
    await press(m, 'm');
    expect(askedFor(m, 'task.merge')).toEqual([]);
    await press(m, 'm');
    expect(askedFor(m, 'task.merge')).toEqual([{ taskId: ID }]);
    // The review is a full screen over the cockpit, so a dialog raised while it is up is drawn behind it. The
    // cockpit is back before the merge is asked for.
    expect(m.frame().join('\n')).toContain('workers');
  });

  it('takes a hunk back with r, as a commit of yours', async () => {
    const m = await reviewing();
    await press(m, 'r');
    expect(askedFor(m, 'task.reject')).toEqual([]);
    await press(m, 'r');
    expect(askedFor(m, 'task.reject')).toEqual([{ taskId: ID, file: 'src/limit.ts', lines: HUNKS.hunks[0]?.lines }]);
  });

  it('asks why in the composer on x, and sends the next line as the reason', async () => {
    const m = await reviewing();
    m.term.feed('x');
    m.app.flush();
    await settle();
    // Nothing has been dismissed yet: a dismissal with no reason comes straight back on the next review.
    expect(askedFor(m, 'task.dismiss')).toEqual([]);
    // The composer says what it is waiting for, where the caret now is.
    expect(m.frame().join('\n')).toContain('Say why this finding is wrong');

    type(m, 'the ip is only used for logging here');
    await settle();
    expect(askedFor(m, 'task.dismiss')).toEqual([{ taskId: ID, at: 1, why: 'the ip is only used for logging here' }]);
    // …and the line went to the finding rather than being filed as new work.
    expect(m.fake.calls.filter((c) => c === 'turn.run')).toEqual([]);
  });
});
