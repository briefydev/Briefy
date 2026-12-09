import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { readsBefore } from './first-edit.js';

const TASK = 'bench-1';
let seq = 0;
const stamped = <E extends object>(e: E): E & { readonly seq: number; readonly at: number; readonly repo: string } => {
  seq += 1;
  return { ...e, seq, at: seq, repo: '' };
};
const started = (workerId: string): Stamped => stamped({ type: 'task.started', taskId: TASK, workerId, adapter: 'a', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false });
const rotated = (from: string, to: string): Stamped => stamped({ type: 'worker.rotated', taskId: TASK, from, to, contextTokens: 0 });
const call = (workerId: string, name: string, input: unknown = {}): Stamped => stamped({ type: 'worker.tool', taskId: TASK, workerId, name, input, parent: null, id: '' });

describe('readsBefore', () => {
  it("counts the builder's reads, searches and listings up to its first edit — not the tester's, not a check it runs", () => {
    const events = [
      started('w0'),
      rotated('w0', 'tester'),
      call('tester', 'Read'),
      call('tester', 'Write'),
      rotated('tester', 'builder'),
      call('builder', 'Read'),
      call('builder', 'Grep'),
      call('builder', 'Bash', { command: 'cat src/a.ts' }),
      call('builder', 'Bash', { command: 'npm test' }),
      call('builder', 'Edit'),
      call('builder', 'Read'),
    ];
    expect(readsBefore(events, TASK)).toBe(3);
  });

  it('counts the first worker when no tester ran, and says nothing of a task it never saw', () => {
    expect(readsBefore([started('w0'), call('w0', 'Glob'), call('w0', 'Write')], TASK)).toBe(1);
    expect(readsBefore([], TASK)).toBeNull();
  });
});
