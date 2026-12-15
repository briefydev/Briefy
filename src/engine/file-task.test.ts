// `+`'s box files its line and opens its tab at once (§5); the answer decides whether the tab stands. Since piece 10 of
// the cards step nothing else is here: a card the filing raises is answered inside its call, so no line is kept, sent
// again or put back.
import { describe, expect, it } from 'vitest';
import { fakeClient } from '../evals/frame-fixture.js';
import { asStamped } from '../core/events.js';
import { hashOf } from '../core/prefix.js';
import { createFileTask } from './file-task.js';
import { sessionOn } from './loop-fixture.js';
import type { Session } from './session.js';

/** A tick for the line's answer to land. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A session on `/demo` whose daemon answers as `answer` does, its `+` box, and every line the box said. */
const boxOn = (answer: Parameters<typeof fakeClient>[0] = () => null) => {
  const fake = fakeClient(answer);
  const s = sessionOn(fake.client, { repo: '/demo' });
  const said: string[] = [];
  const tasks = createFileTask(s, { client: fake.client, say: (t) => { said.push(t); } });
  return { fake, s, said, tasks };
};

describe('a + task line', () => {
  /** A session on `/demo` whose daemon answers `turn.run` with `answer`, the `+` line filed, and its tabs once answered. */
  const filed = async (answer: unknown): Promise<{ readonly bound: number; readonly pending: number; readonly runs: number; readonly said: readonly string[] }> => {
    const { fake, s, said, tasks } = boxOn((method) => (method === 'turn.run' ? answer : null));
    tasks.file('add a test');
    await settled();
    const tabs = s.state().ui.cockpit.tabs;
    return { bound: tabs.filter((t) => t.label === '#4').length, pending: tabs.filter((t) => t.pending === true).length, runs: fake.asked.filter((a) => a.method === 'turn.run').length, said };
  };

  it('binds one tab to the task its ack names', async () => {
    expect(await filed({ text: '→ implement #4 · add a test', filed: ['4'] })).toEqual({ bound: 1, pending: 0, runs: 1, said: ['#4 queued'] });
  });

  it('closes its tab on a refusal, and says why', async () => {
    expect(await filed({ text: 'not started — no worker is free' })).toEqual({ bound: 0, pending: 0, runs: 1, said: ['not started — no worker is free'] });
  });
});

// 2026-12-13: the socket came back while the line was being answered, and its `#` tab stood on the screen for good.
describe('a + task line answered after the daemon came back, in the same project', () => {
  it('closes its tab all the same', async () => {
    const box: { s: Session | null } = { s: null };
    const { s, tasks } = boxOn((method) => {
      if (method === 'turn.run' && box.s !== null) box.s.set({ attached_seq: box.s.state().attached_seq + 1 });
      return method === 'turn.run' ? { text: 'not started — no worker is free' } : null;
    });
    box.s = s;
    tasks.file('add a test');
    await settled();
    expect(s.state().ui.cockpit.tabs.filter((t) => t.pending === true)).toEqual([]);
  });
});

// The review of 2026-10-01: its `#…` tab went with the project you left, so the answer closes no tab of the one you are in.
describe('a + task line answered after you moved to another project', () => {
  it('closes no tab of the project you are in, and says nothing there', async () => {
    const box: { s: Session | null } = { s: null };
    const { s, said, tasks } = boxOn((method) => {
      // The switch lands while the daemon is still answering the line.
      if (method === 'turn.run' && box.s !== null) box.s.set({ attached_seq: box.s.state().attached_seq + 1, attached: { ...box.s.state().attached, folder: '/elsewhere' } });
      return method === 'turn.run' ? { text: 'not started — no worker is free' } : null;
    });
    box.s = s;
    tasks.file('add a test');
    const tabs = s.state().ui.cockpit.tabs.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.state().ui.cockpit.tabs).toHaveLength(tabs);
    expect(said).toEqual([]);
  });
});

// `repo.chosen` names its line hashed: this window's own only while that line's turn is out, from the folder it stands in,
// and once — never the same words typed here before, nor sent now by another window or the phone (the read of ae19f3c1).
describe('a line known as this window’s', () => {
  const LINE = 'make a reel';
  const standing = () => {
    const { s, tasks } = boxOn();
    let seq = 0;
    const hear = (e: Record<string, unknown>): void => { seq += 1; tasks.heard(asStamped(e, { seq })); };
    return { s, tasks, hear };
  };
  const done = { type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 };

  it('is the line its composer sent, once, until its turn ends', () => {
    const { tasks, hear } = standing();
    tasks.sent(LINE);
    hear({ type: 'turn.started', turnId: 't1', kind: 'chat', input: LINE });
    const moves = [tasks.sentHere(hashOf(LINE)), tasks.sentHere(hashOf(LINE))];
    tasks.sent(LINE);
    hear({ type: 'turn.started', turnId: 't1', kind: 'chat', input: LINE });
    hear(done);
    expect({ moves, after: tasks.sentHere(hashOf(LINE)) }).toEqual({ moves: [true, false], after: false });
  });

  it('is never the same words sent by another client, nor a line sent from another folder', () => {
    const { s, tasks, hear } = standing();
    s.set({ editor: { ...s.state().editor, history: [LINE] } });
    hear({ type: 'turn.started', turnId: 't1', kind: 'chat', input: LINE, from: 'your phone' });
    const other = tasks.sentHere(hashOf(LINE));
    tasks.sent(LINE);
    s.set({ attached: { ...s.state().attached, folder: '/elsewhere' } });
    expect({ other, moved: tasks.sentHere(hashOf(LINE)) }).toEqual({ other: false, moved: false });
  });

  // The read of ae19f3c1: the box empties as it goes, so a + line its card's no left unfiled was nowhere. It is in the
  // history, once, as a composer line is.
  it('keeps a + line in the history when its card is declined', async () => {
    const { s, tasks } = boxOn((method) => (method === 'turn.run' ? { text: 'tasks stay off in this folder' } : null));
    tasks.file('add a test');
    await settled();
    expect(s.state().editor.history.filter((h) => h === 'add a test')).toHaveLength(1);
  });
});

// Turn ids start again on every front: another project's `t2` ending must not pull the person back into this folder.
describe('a wait for the turn on screen', () => {
  it('runs once its turn ends, only where the session still stands', () => {
    const { s, tasks } = boxOn();
    const ended = (seq: number) => asStamped({ type: 'turn.done', turnId: 't2', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }, { seq });
    const ran: string[] = [];
    s.set({ screen: { ...s.state().screen, turn: 't2' } });
    tasks.afterTurn(() => { ran.push('stayed'); });
    tasks.heard(ended(1));
    tasks.afterTurn(() => { ran.push('moved'); });
    s.set({ attached_seq: s.state().attached_seq + 1 });
    tasks.heard(ended(2));
    expect(ran).toEqual(['stayed']);
  });
});
