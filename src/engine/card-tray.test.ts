// The card tray over an agent's terminal (the owner, 2026-10-14): while its CLI has the keys a card is not drawn over
// it — the bar says it waits; `^Q` brings it up, grown from the bar over the CLI's last rows, and the CLI is never
// resized for it (a resize makes it redraw everything); answered, it goes and the keys go back to the CLI.
import { describe, expect, it, vi } from 'vitest';
import { askedFor, clickOn, emitted, mount, settle, type Mounted } from './drive-fixture.js';
import { cliScreen, inRoom as opened, REPO, resizes, ROOM } from './room-drive-fixture.js';
import { asStamped } from '../core/events.js';
import { UI } from '../core/budgets.js';

const WELCOME = 'Welcome to the agent';
const inRoom = (): ReturnType<typeof opened> => opened(() => cliScreen({ cols: 60, rows: 30 }, WELCOME));

const PERMISSION = asStamped({ type: 'permission.request', requestId: 'p1', taskId: ROOM, workerId: 'w110', tool: 'Bash', what: 'npm install dark-mode', blastRadius: 'this worktree', reversible: true, input: {} }, { seq: 30, at: 30, repo: REPO });
const rimAt = (frame: readonly string[]): number => frame.findIndex((r) => /╭─{8,}╮/u.test(r));

describe('a card over an agent’s terminal', () => {
  it('waits on the bar while the CLI has the keys, and draws nothing over it', async () => {
    const clock = vi.spyOn(Date, 'now');
    const m = await inRoom();
    try {
      emitted(m, PERMISSION);
      await settle();
      // Read the persistent bar after the event's corner notice expires, rather than matching that notice.
      clock.mockReturnValue(Date.now() + UI.toastMs + 1);
      const frame = m.frame();
      expect(rimAt(frame)).toBe(-1);
      // The bar names the work; `^Q` still grows the tray, as below.
      await vi.waitFor(() => { expect(m.frame().at(-1)).toContain('dark mode toggle asks'); });
      expect(frame.join('\n')).not.toContain('ctrl+q');
    } finally {
      clock.mockRestore();
      m.app.quit();
    }
  });

  it('grows from the bar over the CLI’s last rows on ^Q, and the CLI keeps its size the whole time', async () => {
    const m = await inRoom();
    emitted(m, PERMISSION);
    await settle();
    const before = m.frame();
    const welcome = before.findIndex((r) => r.includes(WELCOME));
    const told = resizes(m);
    expect(told.length).toBeGreaterThan(0);
    m.term.feed('\u0011');
    await settle();
    const up = m.frame();
    expect(rimAt(up)).toBeGreaterThan(welcome);
    expect(up.join('\n')).toContain('#110 is asking');
    // The CLI's rows stand where they stood: nothing above the tray moved, and no size went out.
    expect(up.findIndex((r) => r.includes(WELCOME))).toBe(welcome);
    expect(resizes(m)).toEqual(told);
    // Answered: the tray goes, the keys go back to the CLI, and still nothing was resized.
    m.term.feed('1');
    await settle();
    expect(m.fake.asked.some((a) => a.method === 'question.answer' || a.method === 'permission.answer')).toBe(true);
    expect(rimAt(m.frame())).toBe(-1);
    expect(resizes(m)).toEqual(told);
  });
});

/** The strip under the room, folded to its line, with the keys in it. */
const inStrip = async (cols: number, rows: number): Promise<Mounted> => {
  const m = await opened(() => cliScreen({ cols: 60, rows: 30 }, WELCOME));
  m.term.resize({ cols, rows });
  for (const key of ['\u0011', '\u0001', 'c']) { m.term.feed(key); await settle(); }
  clickOn(m, 'triage · 110');
  await settle();
  m.term.feed('\u0011');
  await settle();
  return m;
};

describe('a card in the chat strip under a room', () => {
  const RULE = /│ (─{8,}) │/u;
  const span = (row = '', left = '╰', right = '╯'): readonly number[] => [row.indexOf(left), row.lastIndexOf(right)];

  it.each([[150, 34], [80, 24]] as const)('at %dx%d keeps to the strip’s own line, and its box rises with it over the room', async (cols, rows) => {
    const m = await inStrip(cols, rows);
    const before = m.frame();
    const foot = before.findIndex((r) => RULE.test(r));
    expect(foot).toBeGreaterThan(0);
    const from = (RULE.exec(before[foot] ?? '')?.index ?? 0) + 2;
    const told = resizes(m).length;
    emitted(m, PERMISSION);
    await settle();
    await settle();
    const up = m.frame();
    const line = [from, from + (RULE.exec(before[foot] ?? '')?.[1]?.length ?? 0) - 1];
    expect(span(up[foot])).toEqual(line);
    const top = up.findIndex((r) => /╭─{8,}╮/u.test(r));
    expect(span(up[top], '╭', '╮')).toEqual(line);
    // The strip's own top line is right over the card, and its sides run down past it: nothing crosses it.
    expect(up[top - 1]?.slice(from - 2)).toMatch(/^┌ triage/u);
    for (const row of up.slice(top, foot + 1)) expect(row.slice(from - 2, from)).toBe('│ ');
    expect(up[1]).toContain('┌ #110');
    expect(resizes(m)).toHaveLength(told);
    clickOn(m, '1. Yes, once');
    await settle();
    await settle();
    expect(m.frame().findIndex((r) => RULE.test(r))).toBe(foot);
    m.app.quit();
  });
});

describe('a card rising out of the composer', () => {
  const ASKED = asStamped({ type: 'question.asked', questionId: 'q1', text: 'Which colour?', options: ['red', 'blue'] }, { seq: 1, at: 1, repo: '' });

  const has = (f: readonly string[], words: string): boolean => f.some((r) => r.includes(words));
  /** The card arriving on a client with motion reduced or not: `seen` is told of every frame it paints. */
  const rising = async (reduced: 'off' | '1', seen: (m: Mounted, f: readonly string[]) => void, until: () => void): Promise<void> => {
    vi.stubEnv('BRIEFY_REDUCE_MOTION', reduced);
    const m = mount({ size: { cols: 80, rows: 24 } });
    await settle();
    m.term.onWrite(() => { queueMicrotask(() => { seen(m, m.app.frame()); }); });
    m.fake.emit(ASKED);
    await vi.waitFor(until).finally(() => {
      vi.unstubAllEnvs();
      m.app.quit();
    });
  };

  it('shows its title from the first rows it draws, and takes an answer key once it could have been seen', async () => {
    const mounted: Mounted[] = [];
    let titled = false;
    await rising('off', (m, f) => {
      mounted.push(m);
      titled ||= has(f, 'briefy asks') && !has(f, '2. blue');
    }, () => {
      const m = mounted.at(-1);
      expect(titled).toBe(true);
      expect(m?.app.state().ui.cardKeys?.drawn).toBe(true);
      m?.term.feed('1');
      expect(m === undefined ? [] : askedFor(m, 'question.answer')).toMatchObject([{ questionId: 'q1', answer: 'red' }]);
    });
  });

  it('never shows an answer or a key without its title over them', async () => {
    const frames: (readonly string[])[] = [];
    await rising('off', (_, f) => { frames.push(f); }, () => { expect(frames.some((f) => has(f, '↵ take'))).toBe(true); });
    for (const f of frames.filter((rows) => has(rows, '1. red') || has(rows, '↵ take'))) expect(f.join('\n')).toContain('briefy asks');
  });

  it('is whole on its first frame with motion off', async () => {
    const frames: (readonly string[])[] = [];
    await rising('1', (_, f) => { frames.push(f); }, () => { expect(frames.some((f) => has(f, 'briefy asks'))).toBe(true); });
    expect(frames.find((f) => has(f, 'briefy asks'))?.join('\n')).toContain('↵ take');
  });
});

describe('a notice on the bar', () => {
  const WHOLE = ['▸ auto-edits · shift+tab', '▸ auto-edits', '▸', '#110 waiting on you', '◉1 needs you', 'ctx'];
  it('takes its room from whole items and cuts none of them', async () => {
    const m = await inStrip(150, 24);
    // Nothing is measured yet, so the gauge is its word alone: whole, not cut.
    expect(m.frame().some((r) => / · ctx *│/u.test(r))).toBe(true);
    emitted(m, PERMISSION);
    await settle();
    m.term.feed('1');
    await settle();
    for (const cols of [150, 80, 60]) {
      m.term.resize({ cols, rows: 24 });
      await settle();
      const row = m.frame().find((r) => r.includes('#110 · allowed once')) ?? '';
      const bar = row.split('│').find((part) => part.includes('allowed once')) ?? '';
      const items = bar.trim().split(/ {2,}/u);
      expect(items.at(-1), `${String(cols)} columns: ${bar}`).toBe('#110 · allowed once');
      for (const item of items.slice(0, -1)) expect(WHOLE, `${String(cols)} columns: ${bar}`).toContain(item);
      expect(items.length).toBeGreaterThan(1);
    }
    m.app.quit();
  });

  /** The bar's row once #110 asked while its agent has the keys, after `typed` was typed there. */
  const askedOver = async (cols: number, typed: string): Promise<string> => {
    const m = await inRoom();
    m.term.resize({ cols, rows: 24 });
    await settle();
    m.term.feed(typed);
    emitted(m, PERMISSION);
    await settle();
    const [bar = ''] = m.frame().filter((r) => r.includes('ctrl+q to Briefy') || r.includes('dark mode toggle asks'));
    m.app.quit();
    return bar;
  };

  it.each([
    ['in fewer words', 80, /«│ +ctrl\+q to Briefy +#110 asks +└/u],
    ['in all its words', 60, /ctrl\+q to Briefy +#110 asks for permission/u],
  ])('leaves the way out its place while the agent has the keys, and is said %s', async (_said, cols, row) => {
    // A key just typed there, so the bar does not speak over the agent yet.
    expect(await askedOver(cols, 'x')).toMatch(row);
  });

  it.each([80, 60])('is not said beside the bar’s own word for the same card at %i columns', async (cols) => {
    const bar = await askedOver(cols, '');
    expect(bar).toContain('dark mode toggle asks');
    expect(bar).not.toContain('#110 asks');
  });
});
