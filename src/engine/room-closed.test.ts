// The owner, 2026-10-01: "when someone exited the room clicking ctrl c or anything, what should happen after that".
// The room is closed, the keys come back once, still aimed at it: your words open it again on them, ^A a opens it and
// takes the keys, Esc lets it go — and nothing more goes into a program that is gone.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { screenOf } from '../workers/fixture.js';
import { mount, send, until } from './loop-fixture.js';

const at = 1_788_080_273_000;
const roomEvents = (detail: string): readonly Stamped[] => [
  { type: 'task.created', taskId: '110', brief: 'room · cli', compiled: null, seq: 1, at, repo: 'demo' },
  { type: 'task.started', taskId: '110', workerId: 'w110', adapter: 'codex', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 2, at, repo: 'demo' },
  { type: 'task.alert', taskId: '110', kind: 'room', detail, seq: 3, at: at + 1, repo: 'demo' },
];

/** A client in room #110 of the demo repo, `/room` typed and the room's row saying `detail`. */
const inRoom = async (detail: string, screen: unknown = null): Promise<ReturnType<typeof mount>> => {
  const m = mount({}, (method) => (method === 'task.room' ? { taskId: '110', signIn: '' } : method === 'task.screen' ? screen : null));
  send(m.term, '/room codex');
  await until(() => m.fake.calls.includes('task.attach'));
  for (const e of roomEvents(detail)) m.fake.emit(e);
  return m;
};

/** In the room, the keys its CLI's: the bar says the way back, as it does while a terminal holds them. */
const shownIn = async (detail: string): Promise<ReturnType<typeof mount>> => {
  const m = await inRoom(detail);
  await until(() => m.frame().includes(WAY_BACK));
  return m;
};

/** The bar's head over a room at its own prompt (`status.ts ROOM_WORDS`): its fact. */
const YOUR_TURN = '#110 your turn';
/** The one key the bar says, while a terminal holds the keys (the owner, 2026-11-28, `status.ts leaveHint`): kept after
 *  the room's state as the bar narrows (`cockpit-bar.ts WAITING_LADDER`), so it stands alone at eighty columns. */
const WAY_BACK = 'ctrl+q to Briefy';

/** The next key typed goes into the room's CLI, not Briefy's composer. */
const takesTheKey = async (m: ReturnType<typeof mount>): Promise<void> => {
  m.term.feed('x');
  await until(() => m.fake.calls.includes('task.keys'));
  expect(m.fake.calls).toContain('task.keys');
};

describe('a room whose CLI closes under your keys', () => {
  it('gives them back once, still aimed at it, and says how to go on', async () => {
    const { fake, term, frame } = await inRoom('working · Bash npm test');
    expect(fake.calls).toContain('task.attach');
    fake.emit({ type: 'task.alert', taskId: '110', kind: 'room', detail: 'closed · its CLI was closed — ^A a opens it again on its session', seq: 4, at: at + 2, repo: 'demo' });
    await until(() => frame().includes('CLI is closed'));
    expect(frame()).toContain('CLI is closed');
    expect(frame()).toMatch(/Message #110/u);
    // Your words and Enter go to the room as its next prompt — never into a program that is gone.
    send(term, 'carry on');
    await until(() => fake.calls.includes('task.tell'));
    expect(fake.calls).toContain('task.tell');
    expect(fake.calls.filter((c) => c === 'task.keys')).toEqual([]);
  });
});

describe('a room whose CLI could not start', () => {
  const DIED = 'closed · failed to resume: exit 1 — ^A a tries again';
  const WHY = 'failed to resume: exit 1';

  it('says why where no screen came, and does not look at work', async () => {
    const { term, frame } = await inRoom(DIED);
    term.resize({ cols: 140, rows: 40 });
    await until(() => frame().includes(WHY));
    expect(frame()).toContain(WHY);
    expect(frame()).not.toContain('Thinking…');
  });

  it('keeps what the CLI said in sight over why, where its screen is taller than the pane', async () => {
    const { term, frame } = await inRoom(DIED, screenOf(['no license found', ...Array.from({ length: 59 }, () => '')]));
    term.resize({ cols: 140, rows: 40 });
    await until(() => frame().includes('no license found'));
    expect(frame()).toContain('no license found');
    expect(frame()).toContain(WHY);
  });
});

// The owner, 2026-10-01: "i see worker composer disabled? … then what is the point of showing the composer?"
describe('a room you are in', () => {
  it('has the dock as its state under it — no line to type on, no dial, no key but the way back — and takes your first key', async () => {
    const m = await shownIn('idle · your turn');
    const shown = m.frame();
    // No key prose but the way back, said once.
    expect(shown).toContain(WAY_BACK);
    expect(shown.split('ctrl+')).toHaveLength(2);
    expect(shown).not.toContain('Message #110');
    expect(shown).not.toContain('shift+tab');
    // With room for both, its state stands beside the way back.
    m.term.resize({ cols: 140, rows: 40 });
    await until(() => m.frame().includes(YOUR_TURN));
    expect(m.frame()).toContain(YOUR_TURN);
    expect(m.frame()).toContain(WAY_BACK);
    // Its keys are the room's from the first one, before its first screen has come.
    await takesTheKey(m);
  });

  // A room's tab is its CLI (the owner, 2026-10-05): signing in happens in it, so it has the keys there too.
  it('takes your keys when its CLI has no login to use too, and says how to sign in', async () => {
    const signIn = 'no codex login on this machine to copy into its rooms — sign in with codex once in your own terminal';
    const { fake, term, frame } = mount({}, (method) => (method === 'task.room' ? { taskId: '111', signIn } : null));
    send(term, '/room codex');
    await until(() => fake.calls.includes('task.attach'));
    expect(fake.calls).toContain('task.attach');
    await until(() => frame().includes('no codex login'));
    expect(frame()).toContain('no codex login');
  });
});

// The owner's screenshot, 2026-10-05: "i can still see briefy composer when in a room — also inside the room i can see
// model gpt 5.6 terra medium but outside i see old gpt 5.6 sol since i changed it from room".
describe('under a room whose keys you hold', () => {
  it('is the bar alone — no folded box, no row to type on — and it says the model the CLI is on now', async () => {
    const m = await shownIn('idle · your turn');
    expect(m.frame()).not.toContain('collapsed');
    // As wide as the owner's window: an eighty-column bar sheds the model before the way out.
    m.term.resize({ cols: 140, rows: 40 });
    m.fake.emit({ type: 'worker.retargeted', taskId: '110', workerId: 'w110', model: 'gpt-5.6-terra', effort: 'medium', seq: 4, at: at + 2, repo: 'demo' });
    await until(() => m.frame().includes('gpt-5.6-terra medium'));
    expect(m.frame()).toContain('gpt-5.6-terra medium');
  });
});

// The owner, 2026-10-05: "i am in a codex room but when i am typing its getting typed in briefy composer".
describe('a room’s tab is its CLI', () => {
  const closedAt = (seq: number): Stamped => ({ type: 'task.alert', taskId: '110', kind: 'room', detail: 'closed · its CLI was closed — ^A a opens it again on its session', seq, at: at + seq, repo: 'demo' });
  const reading = (seq: number, detail: string): Stamped => ({ type: 'task.alert', taskId: '110', kind: 'room', detail, seq, at: at + seq, repo: 'demo' });

  it('gives the keys back to a CLI that closed once it is open again — they no longer stay on the composer', async () => {
    const m = await inRoom('working · Bash npm test');
    m.fake.emit(closedAt(4));
    await until(() => m.frame().includes('CLI is closed'));
    // Enter on nothing opens it again, as ^A a does.
    m.term.feed('\r');
    await until(() => m.fake.calls.filter((c) => c === 'task.attach').length >= 2);
    m.fake.emit(reading(5, 'resuming'));
    m.fake.emit(reading(6, 'idle · your turn'));
    await until(() => m.frame().includes(WAY_BACK));
    await takesTheKey(m);
  });

  it('ctrl+q opens Briefy’s line over it: a line there is Briefy’s, and the keys go back to the CLI after', async () => {
    const m = await shownIn('idle · your turn');
    m.term.feed('\u0011');
    await until(() => m.frame().includes('esc ↩ #110'));
    expect(m.frame()).toContain('Ask briefy · esc ↩ #110');
    send(m.term, 'what is running?');
    await until(() => !m.frame().includes('esc ↩ #110'));
    expect(m.fake.calls).not.toContain('task.tell');
    await takesTheKey(m);
  });
});
