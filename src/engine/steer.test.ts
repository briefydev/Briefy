// A line typed while Briefy answers (task row 81), through the real client: it waits in the queue as ever and goes to
// the daemon for the answer in flight; taken, it stands in the conversation where it went in and the answer goes on
// under it — queued no longer.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { asStamped, type Stamped } from '../core/events.js';
import { err } from '../core/result.js';
import { DOUBLE_MS } from '../ui/keymap-cmd.js';
import { askedFor, emitted, mount, settle, typeLine } from './drive-fixture.js';
import { mount as mountOn, send, until } from './loop-fixture.js';

const REPO = '/r/triage';
const ESC = 27;
const stamped = (e: Record<string, unknown>, seq: number): Stamped => asStamped(e, { seq, at: Date.now(), repo: REPO });

/** A client with a turn running and nothing written yet. */
const answering = (): ReturnType<typeof mount> => {
  const m = mount({ repos: [{ repo: REPO, name: 'triage', attached: true, tasks: 0, counts: {}, branch: 'main' }] });
  emitted(m, stamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'is anything failing?' }, 1));
  return m;
};

describe('a line for the answer in flight', () => {
  it('is sent for the answer and queued; taken, it stands in the conversation and leaves the queue', () => {
    const m = mount({ repos: [{ repo: REPO, name: 'triage', attached: true, tasks: 0, counts: {}, branch: 'main' }] });
    emitted(m, stamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'is anything failing?' }, 1), stamped({ type: 'turn.delta', turnId: 't1', text: 'Looking at the board ', seq: 2 }, 2));
    typeLine(m, 'only the failing ones');
    expect(askedFor(m, 'turn.steer')).toMatchObject([{ input: 'only the failing ones' }]);
    // The follow-ups box holds it (the design, 2026-10-22), where the live line said `queued · 1`.
    expect(m.frame().join('\n')).toContain('○ only the failing ones');
    emitted(m, stamped({ type: 'turn.steered', turnId: 't1', input: 'only the failing ones' }, 3), stamped({ type: 'turn.delta', turnId: 't1', text: 'Nothing is failing. ' }, 4));
    const frame = m.frame().join('\n');
    expect(frame).not.toContain('○ only the failing ones');
    const said = frame.indexOf('❯ only the failing ones');
    expect(said).toBeGreaterThan(frame.indexOf('Looking at the board'));
    expect(frame.indexOf('Nothing is failing.')).toBeGreaterThan(said);
  });

  // The follow-ups box's own keys on an empty line (the design, 2026-10-22): ↑ takes the last line back and the turn runs
  // on, and Esc stops it.
  it('takes the last waiting line back on ↑, and Esc stops the answer', async () => {
    const m = answering();
    typeLine(m, '/status');
    typeLine(m, '/models');
    expect(m.frame().join('\n')).toContain('○ /models');
    m.term.feed(`${String.fromCharCode(ESC)}[A`);
    await settle();
    const frame = m.frame().join('\n');
    expect(frame).not.toContain('○ /models');
    expect(frame).toContain('○ /status');
    expect(askedFor(m, 'turn.cancel')).toEqual([]);
    // Taken back from the answer too, which may hold it for its next step.
    expect(askedFor(m, 'turn.unsteer')).toEqual([{ input: '/models' }]);
    m.term.feed(String.fromCharCode(ESC));
    await settle();
    expect(askedFor(m, 'turn.cancel')).toHaveLength(1);
    expect(m.frame().join('\n')).toContain('○ /status');
  });

  it('keeps a command typed while it answers in the queue alone', () => {
    const m = answering();
    typeLine(m, '/status');
    expect(askedFor(m, 'turn.steer')).toEqual([]);
  });

  it('waits in the queue alone while the daemon is gone', () => {
    const m = mount({ answer: () => null, again: () => Promise.resolve(err('ECONNREFUSED')) });
    m.fake.die();
    typeLine(m, 'only the failing ones');
    expect([askedFor(m, 'turn.steer'), m.frame().join('\n').includes('○ only the failing ones')]).toEqual([[], true]);
    m.app.quit();
  });
});

// A line with an API key in it is never steered into an answer, nor drawn with its key: it goes for its own turn, where
// the daemon asks about it before anything stores or sends it (`providers/key-in-line.ts`).
describe('a line with an API key in it', () => {
  const KEY = `sk-proj-${'xY_7-'.repeat(8)}`;
  it('waits in the queue alone while Briefy answers', () => {
    const m = answering();
    typeLine(m, `use ${KEY} for the tests`);
    expect(askedFor(m, 'turn.steer')).toEqual([]);
  });

  it('goes to the daemon undrawn', () => {
    const m = mount({ repos: [{ repo: REPO, name: 'triage', attached: true, tasks: 0, counts: {}, branch: 'main' }] });
    typeLine(m, `use ${KEY} for the tests`);
    expect(askedFor(m, 'turn.run')).toHaveLength(1);
    expect(m.frame().join('\n')).not.toContain(KEY);
  });
});

/** A client on a held clock with turn t1 running; `answer` is its daemon's. */
const held = (answer: (method: string) => unknown = () => null) => {
  let clock = 100_000, seq = 1;
  const { fake, term, app, frame } = mountOn({ repo: REPO, now: () => clock }, answer);
  const say = (e: Record<string, unknown>): void => { fake.emit(stamped(e, seq)); seq += 1; app.flush(); };
  const starts = (turnId: string, input: string): void => { say({ type: 'turn.started', turnId, kind: 'chat', input }); };
  starts('t1', 'is anything failing?');
  return {
    app, frame, say, starts,
    type: (line: string): void => { send(term, line); app.flush(); },
    press: (bytes = '\r'): void => { term.feed(bytes); app.flush(); },
    wait: (ms: number): void => { clock += ms; },
    stopped: (turnId: string): void => { say({ type: 'turn.error', turnId, message: 'stopped — you interrupted it' }); },
    asked: (method: string): readonly unknown[] => fake.asked.filter((a) => a.method === method).map((a) => a.params),
  };
};
type Held = ReturnType<typeof held>;
const ran = (m: Held, n: number): Promise<void> => until(() => { m.app.flush(); return m.asked('turn.run').length >= n; });
const refsOf = (m: Held): readonly string[] => m.asked('turn.steer').map((p) => z.object({ ref: z.string() }).parse(p).ref);

describe('Enter on an empty line sends what waits', () => {
  it('stops the answer, and every waiting line goes next, in order and once', async () => {
    const m = held();
    m.type('only the failing ones');
    m.type('and the slow ones');
    m.wait(DOUBLE_MS);
    m.press();
    expect([m.asked('turn.cancel'), m.asked('turn.run')]).toEqual([[{ turnId: 't1' }], []]);
    m.stopped('t1');
    await ran(m, 1);
    const both = 'only the failing ones\n\nand the slow ones';
    m.starts('t2', both);
    m.stopped('t2');
    await settle();
    m.app.flush();
    expect(m.asked('turn.run')).toEqual([{ input: both }]);
    expect(m.frame()).not.toContain('follow-ups');
    m.app.quit();
  });

  // A second message once stopped the work by accident: the Enter that queues, one that follows it at once, and a held key.
  it('stops nothing on the Enter that queued a line, a double press or a held key', () => {
    const m = held();
    m.type('only the failing ones');
    m.wait(DOUBLE_MS * 10);
    // The box has long been up: this Enter queues, and the next is its double.
    m.type('and the slow ones');
    m.press();
    // A key held down, where the terminal sends it as plain presses…
    for (let i = 0; i < 40; i += 1) { m.wait(DOUBLE_MS / 10); m.press(); }
    // …and where it says a press is a repeat, however late the first one comes.
    m.wait(DOUBLE_MS * 2);
    m.press(`${String.fromCharCode(ESC)}[13;1:2u`);
    m.wait(DOUBLE_MS - 1);
    m.press();
    expect(m.asked('turn.cancel')).toEqual([]);
    m.wait(DOUBLE_MS);
    m.press();
    expect(m.asked('turn.cancel')).toEqual([{ turnId: 't1' }]);
    m.app.quit();
  });

  it('sends no line again that the answer took before it stopped, by its id where two have the same words', async () => {
    const m = held();
    m.type('and the docs');
    m.type('and the docs');
    m.type('then the tests');
    m.wait(DOUBLE_MS);
    m.press();
    const [, second] = refsOf(m);
    m.say({ type: 'turn.steered', turnId: 't1', input: 'and the docs', ref: second });
    // Another window's line of the same words is no line of this one.
    m.say({ type: 'turn.steered', turnId: 't1', input: 'and the docs', ref: 'another-window' });
    m.stopped('t1');
    await ran(m, 1);
    expect(m.asked('turn.run')).toEqual([{ input: 'and the docs\n\nthen the tests' }]);
    m.app.quit();
  });

  it('sends nothing while the daemon has not said whether the answer took a line', async () => {
    for (const took of [true, false]) {
      const offered = Promise.withResolvers<boolean>();
      const m = held((method) => (method === 'turn.steer' ? offered.promise : null));
      m.type('and the docs');
      m.stopped('t1');
      await settle();
      m.app.flush();
      expect(m.asked('turn.run')).toEqual([]);
      if (took) m.say({ type: 'turn.steered', turnId: 't1', input: 'and the docs', ref: refsOf(m)[0] });
      offered.resolve(took);
      await settle();
      m.app.flush();
      expect(m.asked('turn.run')).toEqual(took ? [] : [{ input: 'and the docs' }]);
      m.app.quit();
    }
  });

  it('keeps a shell line in its place, in a turn of its own', async () => {
    const m = held();
    for (const line of ['fix the login', '!ls', 'then the tests', 'and the docs']) m.type(line);
    m.wait(DOUBLE_MS);
    m.press();
    const turns = ['fix the login', '!ls', 'then the tests\n\nand the docs'];
    for (const [i, input] of turns.entries()) {
      m.stopped(`t${String(i + 1)}`);
      await ran(m, i + 1);
      m.starts(`t${String(i + 2)}`, input);
    }
    expect(m.asked('turn.run')).toEqual(turns.map((input) => ({ input })));
    m.app.quit();
  });
});
