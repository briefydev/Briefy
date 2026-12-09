// The way back to the board (task row 78, the owner 2026-10-06: "i clicked on board pane and clicked on \"open it\" then
// i got confused for how can see the \"board\" again" → "think from different developer's perspective"). Driven through
// the real client: what a developer tries first from an agent's tab lands on the board as they left it — the row lit,
// the board holding the keys, so ↓ Enter opens the next agent. And with many agents open (task row 80, the owner
// 2026-10-07: "how do i remember a worker where i need to go i cant keep on switching every tab"): the board lists the
// ones waiting on you, ⏎ opens the lit one, `ctrl+q` comes back with the next one lit, and `^A ;` is the tab before.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { taskStarted } from './loop-fixture.js';
import { click, clickOn, emitted, findText, litBoardId as lit, mount, settle, type Mounted } from './drive-fixture.js';

const CLIS = [{ id: 'codex', models: [], name: 'Codex', mark: '⬢' }];
const ESC = '\u001b';
const CTRL_Q = '\u0011';
const TAB = '\t';
const ENTER = '\r';
const PREFIX = '\u0001';

/** What an agent's CLI says of itself, at `at`: `needs you · …`, `idle · …` (its prompt), `working · …`. */
const said = (taskId: string, detail: string, at: number): Stamped => ({ type: 'task.alert', taskId, kind: 'room', detail, seq: at, at, repo: '/r/ni1' });

/** Your agents open in `ni1` — #110 and #111, or `agents` of them from #110 on — saying what they `say`, and the Briefy
 *  tab in front. */
const standing = async (o: { readonly cols?: number; readonly rows?: number; readonly agents?: number; readonly say?: readonly Stamped[] } = {}): Promise<Mounted> => {
  const m = mount({ repo: '/r/ni1', size: { cols: o.cols ?? 150, rows: o.rows ?? 40 }, answer: (method) => (method === 'room.clis' ? CLIS : null) });
  const agent = (taskId: string) => taskStarted({ taskId, workerId: `w${taskId}`, repo: '/r/ni1', brief: `agent ${taskId}` }).map((e) => (e.type === 'task.started' ? { ...e, adapter: 'codex', room: true as const } : e));
  emitted(m, ...Array.from({ length: o.agents ?? 2 }, (_, i) => String(110 + i)).flatMap(agent), ...(o.say ?? []));
  await settle();
  return m;
};
const text = (m: Mounted): string => m.frame().join('\n');
/** The board in front, and with the keys: its foot offers its own keys, not `tab moves the keys here`. */
const boardWithKeys = (m: Mounted): boolean => text(m).includes('┌ Board ') && text(m).includes('⏎ open');
/** Standing, with #110 opened the owner's way — a right click on its board row, then `open it` — and on its tab. */
const onAgent = async (): Promise<Mounted> => {
  const m = await standing();
  const at = findText(m, 'agent 110');
  m.term.feed(`${ESC}[<2;${String(at.col + 1)};${String(at.row + 1)}M${ESC}[<2;${String(at.col + 1)};${String(at.row + 1)}m`);
  await settle();
  clickOn(m, 'open it');
  await settle();
  expect(text(m)).toContain('#110 ·');
  return m;
};
const press = async (m: Mounted, ...keys: readonly string[]): Promise<void> => {
  for (const k of keys) {
    m.term.feed(k);
    await settle();
  }
};

describe('the way back to the board', () => {
  it('returns through the Board title tab or [ with the keys and the row lit', async () => {
    const m = await onAgent();
    clickOn(m, 'Board');
    await settle();
    expect(boardWithKeys(m)).toBe(true);
    expect(lit(m)).toBe('#110');
    await press(m, ']');
    expect(text(m)).toContain('#110 ·');
    await press(m, '[');
    expect(boardWithKeys(m)).toBe(true);
    expect(lit(m)).toBe('#110');
    m.app.quit();
  });

  it('goes to the board on a click of the project you stand in, from an agent’s tab', async () => {
    const m = await onAgent();
    // The project's own row in the sidebar — `● ni1`, not a worker's `ni1 · 110`.
    const row = m.frame().findIndex((line) => /^ \S ni1 *$/u.test(line.slice(0, 25)));
    click(m, 3, row);
    await settle();
    expect(boardWithKeys(m)).toBe(true);
    m.app.quit();
  });

  // Slice 6a (design #286): the bar said `ctrl+q briefy`, then `ctrl+q ↩ board`, and the chord went to the `?` overlay.
  // The owner put it back for the one place it is the way out (2026-11-28): the bar names it while your agent's CLI
  // holds the keys, and no longer once Briefy's line is open over it. It goes where it went.
  it('takes `ctrl+q` to Briefy’s line first, then the board — and the bar names the key only while the CLI holds the keys', async () => {
    const m = await onAgent();
    // In your agent's CLI the first press opens Briefy's line over it: that is Briefy, not the board yet.
    for (const step of [{ named: true, board: false }, { named: false, board: true }]) {
      expect(text(m).includes('ctrl+q to Briefy')).toBe(step.named);
      await press(m, CTRL_Q);
      expect(boardWithKeys(m)).toBe(step.board);
    }
    m.app.quit();
  });

  it('keeps `briefy` on the strip with twelve agents open, and the tab in front whole', async () => {
    const m = await standing({ cols: 140, rows: 80, agents: 12 });
    for (let i = 0; i < 12; i += 1) {
      clickOn(m, `ni1 · ${String(110 + i)}`);
      await settle();
    }
    const strip = (m.frame()[0] ?? '').slice(26);
    expect(strip).toMatch(/^ {2}briefy {3}<[ \d]\d …/u);
    expect(strip).toContain(' ⬢ #121 ');
    clickOn(m, 'briefy');
    await settle();
    expect(text(m)).toContain('┌ Board ');
    m.app.quit();
  });
});

describe('many agents, the way back finds the next one', () => {
  /** Four agents: #110 asks you; #113 (since 10) and #111 (since 20) have finished their turn; #112 works. */
  const waiting = (): Promise<Mounted> =>
    standing({ agents: 4, say: [said('113', 'idle · the readme says how', 10), said('111', 'idle · the form posts now', 20), said('110', 'needs you · Allow an edit of src/form.ts?', 30), said('112', 'working · editing', 40)] });

  it('lists the agents that wait on you under needs you — one asking first, then the longest at rest — and works on', async () => {
    const m = await waiting();
    const f = text(m);
    const order = ['Needs you', 'agent 110', 'agent 113', 'agent 111', 'Working', 'agent 112'].map((s) => f.indexOf(s));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(f).toMatch(/◆ agent 111/u);
    expect(f).toMatch(/◆ agent 110/u);
    m.app.quit();
  });

  it('opens the first with ⏎, and back on the board with ctrl+q lights the next one', async () => {
    const m = await waiting();
    await press(m, TAB);
    expect(lit(m)).toBe('#110');
    await press(m, ENTER);
    expect(text(m)).toContain('#110 ·');
    // You answer it in its CLI: it works on, and asks you nothing.
    emitted(m, said('110', 'working · editing src/form.ts', 50));
    await press(m, CTRL_Q, CTRL_Q);
    expect(boardWithKeys(m)).toBe(true);
    expect(lit(m)).toBe('#113');
    await press(m, ENTER);
    expect(text(m)).toContain('#113 ·');
    m.app.quit();
  });

  it('goes back to the tab you were on with ^A ;', async () => {
    const m = await waiting();
    await press(m, TAB, ENTER, CTRL_Q, CTRL_Q);
    expect(boardWithKeys(m)).toBe(true);
    await press(m, PREFIX, ';');
    expect(text(m)).toContain('#110 ·');
    m.app.quit();
  });
});
