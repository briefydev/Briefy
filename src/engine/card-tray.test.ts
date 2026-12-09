// The card tray over an agent's terminal (the owner, 2026-10-14): while its CLI has the keys a card is not drawn over
// it — the bar says it waits; `^Q` brings it up, grown from the bar over the CLI's last rows, and the CLI is never
// resized for it (a resize makes it redraw everything); answered, it goes and the keys go back to the CLI.
import { describe, expect, it, vi } from 'vitest';
import { emitted, settle } from './drive-fixture.js';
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
