// A line typed while Briefy answers (task row 81), through the real client: it waits in the queue as ever and goes to
// the daemon for the answer in flight; taken, it stands in the conversation where it went in and the answer goes on
// under it — queued no longer.
import { describe, expect, it } from 'vitest';
import { asStamped, type Stamped } from '../core/events.js';
import { err } from '../core/result.js';
import { askedFor, emitted, mount, settle, typeLine } from './drive-fixture.js';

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
    expect(askedFor(m, 'turn.steer')).toEqual([{ input: 'only the failing ones' }]);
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
  // on; Enter stops nothing: the answer has the lines, or they go next (2026-12-13: a second message stopped the work).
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
