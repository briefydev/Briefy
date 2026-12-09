// An agent's terminal is told its pane's size until it says it is so (`resize-effect.ts`; the owner, 2026-10-14: "one
// never faces any scrolling issue ever"). Task 187, switched from Codex to another CLI, kept the default 78×40 under a
// 55×35 pane: the client had told the task its size once and never again, and the new terminal never heard it.
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { emitted, settle, type Mounted } from './drive-fixture.js';
import { cliScreen, inRoom, REPO, resizes, ROOM } from './room-drive-fixture.js';
import { asStamped } from '../core/events.js';

/** What the client told the daemon to size the terminal to, read as the wire carries it. */
const told = z.object({ taskId: z.string(), cols: z.number(), rows: z.number() });
/** The terminal drew again: the client fetches its screen anew. */
const redrawn = async (m: Mounted, seq: number): Promise<void> => {
  emitted(m, asStamped({ type: 'worker.screen', workerId: 'w110', seq }, { seq, at: seq, repo: REPO }));
  await settle();
};

describe('an agent’s terminal follows its pane', () => {
  it('is told its pane again when a new terminal comes up at another size — a switch’s — and only then', async () => {
    const terminal = { size: { cols: 78, rows: 40 } };
    const m = await inRoom(() => cliScreen(terminal.size));
    expect(resizes(m).length).toBeGreaterThan(0);
    const pane = told.parse(resizes(m).at(-1));
    expect(pane.taskId).toBe(ROOM);
    // The terminal takes it: redrawn at its pane's size, nothing more goes out.
    terminal.size = { cols: pane.cols, rows: pane.rows };
    await redrawn(m, 40);
    const fitted = resizes(m).length;
    await redrawn(m, 41);
    expect(resizes(m)).toHaveLength(fitted);
    // A switch: the same task, a new terminal at the default size. It is told its pane, once.
    terminal.size = { cols: 78, rows: 40 };
    await redrawn(m, 42);
    expect(resizes(m)).toHaveLength(fitted + 1);
    expect(resizes(m).at(-1)).toEqual(pane);
    await redrawn(m, 43);
    expect(resizes(m)).toHaveLength(fitted + 1);
  });
});
