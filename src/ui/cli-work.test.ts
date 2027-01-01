// The workers panel shows the chat CLI's background work as it stood when a turn opened, and the newest list once none is open.
import { describe, expect, it } from 'vitest';
import type { CliTask } from '../core/chat-work.js';
import { asStamped } from '../core/events.js';
import { heldWork, workHeard } from './cli-work.js';

const A: CliTask = { id: 'a', kind: 'local_bash', line: 'npm test', since: 1 };
const listed = (tasks: readonly CliTask[]) => asStamped({ type: 'chat.work', tasks }, { seq: 1 });
const other = asStamped({ type: 'wip.changed', taken: 0, waiting: 0, limit: 1 }, { seq: 2 });

describe('the chat CLI’s work on this client', () => {
  it('keeps a list said during a turn out of sight until the turn ends, then shows it at once', () => {
    const open = { busy: true, work: heldWork(undefined) };
    const during = workHeard(open, listed([A]));
    expect(during.work).toEqual({ heard: [A], shown: [] });
    expect(workHeard({ ...during, busy: false }, other).work).toEqual({ heard: [A], shown: [A] });
  });

  it('shows a list at once where no turn is open, and starts from what status said', () => {
    const idle = { busy: false, work: heldWork([A]) };
    expect(idle.work.shown).toEqual([A]);
    expect(workHeard(idle, listed([])).work).toEqual({ heard: [], shown: [] });
    expect(workHeard(idle, other)).toBe(idle);
  });
});
