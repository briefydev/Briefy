import { describe, expect, it } from 'vitest';
import { createBus } from './events.js';
import { logTasks } from './task-log.js';

describe('the daemon log', () => {
  it('says each turning point of a task, and none of its words', () => {
    const lines: string[] = [];
    const bus = createBus();
    const off = logTasks(bus, (line) => { lines.push(line); });
    bus.emit({ type: 'task.started', taskId: '7', workerId: 'w1', adapter: 'codex', cwd: '/w/7', rulesHash: '', cardHash: '', reason: '', light: false });
    bus.emit({ type: 'task.failed', taskId: '7', message: 'the password was hunter2' });
    bus.emit({ type: 'task.merged', taskId: '8', branch: 'fix/typo', files: [], auto: false });
    off();
    bus.emit({ type: 'task.resumed', taskId: '7' });
    expect(lines).toEqual(['task #7 started on codex as w1 in /w/7', 'task #7 failed', 'task #8 merged fix/typo']);
  });
});
