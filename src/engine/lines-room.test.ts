// A room you are in hears only its own keys, and a room stays with its project (the review of 2026-10-01).
import { describe, expect, it, onTestFinished } from 'vitest';
import { fakeClient } from '../evals/frame-fixture.js';
import { tabOf } from '../ui/cockpit-tree.js';
import { createLines, type LineDeps } from './lines.js';
import { sessionOn, taskStarted, until } from './loop-fixture.js';
import type { Session } from './session.js';
import { askedFor, mount, sent, type Stand } from './drive-fixture.js';

const ROOM = '110';

describe('the commands of the chat’s own CLI in the `/` menu', () => {
  it('are asked for as the line starts with `/`, drawn, and sent as typed, a `?` in them too', async () => {
    const m = mount({ answer: (method) => method === 'command.options' ? [{ value: '/hello', label: '/hello <name>', description: '(Your CLI) say hello to somebody by a name that is far longer than a row — once' }] : null });
    onTestFinished(() => { m.app.quit(); });
    m.term.feed('hi');
    m.term.feed('\u0015/');
    m.term.feed('hell');
    await until(() => m.frame().join('\n').includes('(Your CLI) say hello to'));
    expect(m.frame().join('\n')).toContain('/hello <name>');
    expect(askedFor(m, 'command.options')).toEqual([{ source: 'command' }]);
    m.term.feed('\r');
    m.term.feed('sam?');
    m.term.feed('\r');
    await until(() => askedFor(m, 'turn.run').length > 0);
    expect(askedFor(m, 'turn.run')).toEqual([{ input: '/hello sam?' }]);
  });

  it('are second under a name both have, and `?` on the row asks for that one’s help', async () => {
    const m = mount({ answer: (method) => method === 'command.options' ? [{ value: '/cli init', label: '/cli init', description: '(Your CLI) write the notes' }] : null });
    onTestFinished(() => { m.app.quit(); });
    m.term.feed('/init');
    await until(() => m.frame().join('\n').includes('(Your CLI) write the notes'));
    m.term.feed('\u0015/cli in');
    m.term.feed('?');
    await until(() => askedFor(m, 'turn.run').length > 0);
    expect(askedFor(m, 'turn.run')).toEqual([{ input: '/help /cli init' }]);
  });

  it('leave the menu as it was where the daemon has no list', async () => {
    const m = mount({ answer: () => null });
    onTestFinished(() => { m.app.quit(); });
    m.term.feed('/diff');
    await until(() => askedFor(m, 'command.options').length > 0);
    expect(m.frame().join('\n')).toContain('Show what a task changed');
  });
});

describe('reading a saved review from the composer', () => {
  const stand = (answer: NonNullable<Stand['answer']> = (method) => method === 'task.hunks' ? { checkout: '/w/7', hunks: [{ index: 0, file: 'result.txt', added: 1, removed: 0, at: 1, lines: ['+saved review content'] }], findings: [], reviewer: 'fixture-reviewer' } : { text: 'fresh review queued' }) => {
    const m = mount({ answer });
    onTestFinished(() => { m.app.quit(); });
    return m;
  };
  const submitted = async (line: string, shown: string) => {
    const m = stand();
    m.term.feed(`${line}\r`);
    await until(() => m.frame().join('\n').includes(shown));
    return m;
  };

  it.each(['/review 7', '/review #7'])('%s opens saved work without sending a command that can start a review', async (line) => {
    const m = await submitted(line, 'saved review content');
    expect(askedFor(m, 'task.hunks')).toEqual([{ taskId: '7', all: true }]);
    expect(askedFor(m, 'turn.run')).toEqual([]);
    m.term.resize({ cols: 60, rows: 18 });
    expect(m.frame().join('\n')).toContain('0 must-fix · fixture-reviewer');
    expect(m.frame().join('\n')).toContain('m merge   esc back');
    m.term.feed('\u001b');
    await until(() => !m.frame().join('\n').includes('saved review content'));
    expect(m.frame().join('\n')).not.toContain('saved review content');
  });

  it.each(['/review 7 again', '/review pr 8'])('%s still runs the explicitly requested review', async (line) => {
    const m = await submitted(line, 'fresh review queued');
    expect(askedFor(m, 'turn.run')).toEqual([{ input: line }]);
    expect(askedFor(m, 'task.hunks')).toEqual([]);
  });

  it('paints a late saved review without another key or a forced frame', async () => {
    let finish: (value: unknown) => void = () => undefined;
    const reply = new Promise<unknown>((resolve) => { finish = resolve; });
    const m = stand((method) => method === 'task.hunks' ? reply : null);
    m.term.feed('/review 7\r');
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    m.app.flush();
    const writes = m.term.written.length;
    finish({ checkout: '/w/7', hunks: [{ index: 0, file: 'late.txt', added: 1, removed: 0, at: 1, lines: ['+late saved review'] }], findings: [], reviewer: 'fixture-reviewer' });
    await until(() => m.app.frame().join('\n').includes('late saved review'));
    expect(m.term.written.length).toBeGreaterThan(writes);
    expect(sent(m).join('\n')).toContain('late saved review');
    expect(askedFor(m, 'turn.run')).toEqual([]);
  });

  it('pages through every line of a long review with its controls kept visible', async () => {
    const long = Array.from({ length: 60 }, (_, at) => `+Review line ${String(at + 1).padStart(2, '0')}`);
    const m = stand((method) => method === 'task.hunks' ? { checkout: '/w/7', hunks: [
      { index: 0, file: 'long.txt', added: long.length, removed: 0, at: 1, lines: long },
      { index: 1, file: 'next.txt', added: 1, removed: 0, at: 1, lines: ['+Next hunk starts here'] },
    ], findings: [], reviewer: 'fixture-reviewer' } : null);
    m.term.resize({ cols: 60, rows: 18 });
    m.term.feed('/review 7\r');
    await until(() => m.frame().join('\n').includes('Review line 01'));
    const cockpit = m.app.state().ui.cockpit;
    const press = (bytes: string): string => { m.term.feed(bytes); return m.frame().join('\n'); };
    const seen = new Set<string>();
    for (let page = 0; page < 10; page += 1) {
      const shown = m.frame().join('\n');
      for (const line of shown.matchAll(/Review line (\d+)/gu)) seen.add(line[1] ?? '');
      expect(shown).toContain('PgUp/PgDn scroll');
      expect(shown).toContain('esc back');
      press('\u001b[6~');
    }
    expect([...seen].sort()).toEqual(Array.from({ length: 60 }, (_, at) => String(at + 1).padStart(2, '0')));
    expect(press('\u001b[5~')).not.toContain('Review line 60');
    expect(press('\u001b[F')).toContain('Review line 60');
    m.term.resize({ cols: 72, rows: 24 });
    expect(m.frame().join('\n')).toContain('Review line 60');
    expect(press('\u001b[H')).toContain('Review line 01');
    press('\u001b[F');
    expect(press('\u0007')).toContain('Next hunk starts here');
    expect(m.app.state().review).toMatchObject({ at: 1, top: 0 });
    expect(press('k')).toContain('Review line 01');
    expect(press('\u001b[B')).toContain('Next hunk starts here');
    expect(m.app.state().ui.cockpit).toEqual(cockpit);
    expect(askedFor(m, 'turn.run')).toHaveLength(0);
  });
});

/** A session on the demo repo with room #110 running, the line runner over it, and every call it made. */
const lines = (answer: (method: string, s: Session) => unknown = () => null) => {
  const box: { s: Session | null } = { s: null };
  const fake = fakeClient((method) => (box.s === null ? null : answer(method, box.s)));
  const s = sessionOn(fake.client, { repo: '/demo' });
  box.s = s;
  for (const e of taskStarted({ taskId: ROOM, workerId: 'w110', repo: '/demo', brief: 'room · your own CLI' })) s.event(e);
  const calls: { readonly method: string; readonly params?: unknown }[] = [];
  const quiet = (): void => undefined;
  const answered: { readonly id: string; readonly text: string }[] = [];
  const echoed: string[] = [];
  // `park`: the keeper a composer line once went to (piece 10 of the cards step), here only to count that nothing calls it.
  const parked = { n: 0 };
  const sentLines: string[] = [];
  const d: LineDeps & { readonly park: () => void } = { call: (method, params) => calls.push({ method, params }), quit: quiet, answerCard: (id, text) => answered.push({ id, text }), switchRepo: () => Promise.resolve(), takes: () => false, say: quiet, echo: (line) => echoed.push(line), changed: quiet, settle: quiet, addRepo: quiet, sent: (line) => { sentLines.push(line); }, dismiss: quiet, park: () => { parked.n += 1; } };
  return { s, fake, calls, answered, echoed, parked, sentLines, run: createLines(s, d).runLine };
};

// Piece 10 of the cards step: the daemon files every line in its own call, and a card it raises is answered there, so the
// window keeps no line to send again or put back: the line goes out once, and nothing is parked.
describe('a composer line', () => {
  it('goes out as one turn and is parked nowhere', () => {
    const { calls, parked, sentLines, run } = lines();
    run('add a contact form to the site');
    expect({ runs: calls.filter((c) => c.method === 'turn.run').length, parks: parked.n, sent: sentLines }).toEqual({ runs: 1, parks: 0, sent: ['add a contact form to the site'] });
  });
});

// Task row 104, on the same line runner: `/clear` is a new conversation — the room empties at once, and the daemon is
// asked to start the front on a new thread and mark the start, so a reopen opens on the empty room too.
describe('/clear', () => {
  it('empties the room at once and asks the daemon for the new conversation', () => {
    const { s, calls, run } = lines();
    s.dispatch({ type: 'local.note', text: 'from before' });
    run('/clear');
    expect(s.state().screen.lines).toEqual([]);
    expect(calls.map((c) => c.method)).toEqual(['chat.clear']);
  });
});

describe('a line that goes out while you hold a room’s keys', () => {
  it('is Briefy’s, never the room’s: it is not taken as the room’s next prompt', () => {
    const { s, calls, run } = lines();
    s.patch({ attached: ROOM, focus: 'pty' });
    run('what did the last worker change?');
    expect(calls.map((c) => c.method)).toEqual(['turn.run']);
  });
});

// Task row 107: `/done 4` typed on Briefy's line over a room gave the keys back to the CLI, and its ready card waited
// behind `ctrl+q answer` unseen. A command keeps Briefy's line; a plain line still shuts it, the keys back on the CLI.
describe('a line typed on Briefy’s line over a room', () => {
  it('keeps the line open when it is a command — its card is coming — and shuts it when it is words', () => {
    const { s, run } = lines();
    s.patch({ attached: ROOM, prompting: true, focus: 'input' });
    run('/done 110');
    expect(s.state().ui.prompting).toBe(true);
    run('what changed?');
    expect(s.state().ui.prompting).toBe(false);
  });
});

describe('/chatgpt sign in', () => {
  it('is the client’s own line — the sign-in takes the terminal — never a turn of the chat', () => {
    const { calls, echoed, run } = lines();
    run('/chatgpt sign in');
    expect([calls, echoed]).toEqual([[], ['/chatgpt sign in']]);
  });
});

describe('a room that answers', () => {
  it('after you moved to another project takes no keys here — it waits in its own project', async () => {
    const { s, fake, calls, run } = lines((method, at) => {
      // The project switch lands while the daemon is still opening the room.
      if (method === 'task.room') at.set({ attached_seq: at.state().attached_seq + 1 });
      return method === 'task.room' ? { taskId: '111', signIn: '' } : null;
    });
    run('/room codex');
    await until(() => fake.calls.includes('task.room'));
    await Promise.resolve();
    expect(s.state().ui.attached).toBeNull();
    expect(calls.some((c) => c.method === 'task.attach')).toBe(false);
  });

  it('/drive and /room, its old name, each open the CLI on a tab of its own wearing its mark (task row 64)', async () => {
    for (const line of ['/drive codex', '/room codex']) {
      const { s, fake, calls, run } = lines((method) => (method === 'task.room' ? { taskId: '111', signIn: '', mark: '⬢' } : null));
      run(line);
      await until(() => calls.some((c) => c.method === 'task.attach'));
      expect(fake.asked.find((a) => a.method === 'task.room')?.params).toEqual({ cli: 'codex' });
      expect([tabOf(s.state().ui.cockpit).label, s.state().ui.attached, s.state().ui.cockpit.front]).toEqual(['⬢ #111', '111', false]);
    }
  });

  it('/drive <cli> resume lists your conversations with it, and opens the CLI on the one you pick', async () => {
    const CHATS = [{ value: 'c-1', label: 'fix the login page', description: 'Dec 1, 2026' }, { value: 'c-2', label: 'the older one' }];
    const m = mount({ answer: (method) => (method === 'command.options' ? CHATS : method === 'room.bring' ? { taskId: '111', signIn: '', mark: '⬢' } : null) });
    onTestFinished(() => { m.app.quit(); });
    m.term.feed('/drive codex resume\r');
    await until(() => m.frame().join('\n').includes('the older one'));
    expect(askedFor(m, 'command.options')).toEqual([expect.objectContaining({ source: 'chat', cli: 'codex' })]);
    m.term.feed('\r');
    await until(() => !m.frame().join('\n').includes('the older one'));
    m.term.feed('\r');
    await until(() => askedFor(m, 'room.bring').length > 0);
    expect(askedFor(m, 'room.bring')).toEqual([expect.objectContaining({ cli: 'codex', chat: 'c-1' })]);
    expect([askedFor(m, 'task.room'), askedFor(m, 'turn.run')]).toEqual([[], []]);
  });

  it('leaves the room you were in the ^Q way, then takes the keys', async () => {
    const { s, calls, run } = lines((method) => (method === 'task.room' ? { taskId: '111', signIn: '' } : null));
    s.patch({ attached: ROOM, focus: 'pty' });
    run('/room codex');
    await until(() => calls.some((c) => c.method === 'task.attach'));
    expect(calls.map((c) => c.method)).toEqual(['task.detach', 'task.attach']);
    expect(calls[0]?.params).toEqual({ taskId: ROOM });
    expect(s.state().ui.attached).toBe('111');
  });
});

// Task row 85: a `!` line runs as a shell command and a `/` line is a command, so a password typed into a secret card
// that began with either ran in a shell or went out as a command — in the clear, on the screen and in the record.
describe('a secret card', () => {
  it('has the line you type whatever it starts with: never a shell line, a command, or a turn', () => {
    const { s, calls, answered, run } = lines();
    s.event({ type: 'question.asked', questionId: 's1', text: 'the token for the room', options: [], secret: true, seq: 9, at: 9 });
    s.patch({ selected: ROOM });
    for (const secret of ['!pa55', '/drive', 'tell #110 pa55', 'pa55']) run(secret);
    expect(answered).toEqual(['!pa55', '/drive', 'tell #110 pa55', 'pa55'].map((text) => ({ id: 's1', text })));
    expect(calls).toEqual([]);
  });
});

// The owner, 2026-10-07: "when i am running something with "!" my shell command is vanished with no response". A
// selected task sent the line to its worktree for the floor's own pane, which the cockpit never drew (5558be01).
describe('a `!` line', () => {
  it('runs in the conversation whatever is selected: echoed, a turn, never the retired floor pane', () => {
    const { s, fake, calls, echoed, run } = lines();
    s.patch({ selected: ROOM });
    run('!ls -la');
    run('!pwd');
    expect(echoed).toEqual(['!ls -la', '!pwd']);
    expect(calls).toEqual([{ method: 'turn.run', params: { input: '!ls -la' } }, { method: 'turn.run', params: { input: '!pwd' } }]);
    expect(fake.calls).not.toContain('task.shell');
  });
});
