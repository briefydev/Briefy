// A task's Constraint files are refused before a write, whichever route's file tool writes them (audit at 2e70869c,
// 2026-11-16: "Constraint: Never touch src/x.ts" reached the worker only as a brief line).
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { taskConstraints, type ReadConstraints } from './task-constraints.js';

const ROOT = '/work/checkout';
const NEVER = 'Never touch src/x.ts';
/** A stand-in for the daemon's reading: a brief that says the rule forbids src/x.ts; the base it was read at, recorded. */
const reads: string[] = [];
const read: ReadConstraints = (brief, base) => {
  reads.push(base);
  return Promise.resolve(brief.includes(NEVER) ? (file: string) => (file === 'src/x.ts' ? ` ${NEVER}` : undefined) : null);
};

describe('a task’s Constraint files', () => {
  it('come back once for every route’s file tool, then go through, and hold nothing else', async () => {
    const held = taskConstraints(read);
    await held.read('7', `Fix it\nConstraint: ${NEVER}`, 'base-sha');
    const forbid = held.holding(ROOT, () => '7', () => null);
    const refused = `src/x.ts is disallowed by the task’s Constraint: ${NEVER}. If the work cannot be done without it, make the same change again and say why in your report`;
    expect(forbid('Edit', { file_path: join(ROOT, 'src/x.ts') })).toBe(refused);
    expect(forbid('write_file', { path: 'src/x.ts' })).toBeNull();
    expect(forbid('Write', { file_path: join(ROOT, 'src/y.ts') })).toBeNull();
    expect(forbid('Read', { file_path: join(ROOT, 'src/x.ts') })).toBeNull();
    expect(forbid('Edit', { file_path: '/elsewhere/src/x.ts' })).toBeNull();
    expect(reads.at(-1)).toBe('base-sha');
  });

  it('answer after the owner’s rules, and only for the task they were read for', async () => {
    const held = taskConstraints(read);
    await held.read('7', `Constraint: ${NEVER}`, 'HEAD');
    const call = ['Edit', { file_path: join(ROOT, 'src/x.ts') }] as const;
    expect(held.holding(ROOT, () => '7', () => 'never edit anything')(...call)).toBe('never edit anything');
    expect(held.holding(ROOT, () => '8', () => null)(...call)).toBeNull();
    expect(held.holding(ROOT, () => null, () => null)(...call)).toBeNull();
    held.drop('7');
    expect(held.holding(ROOT, () => '7', () => null)(...call)).toBeNull();
  });

  it('hold nothing where the lines could not be read, nor where there are none', async () => {
    const held = taskConstraints(() => Promise.reject(new Error('git is gone')));
    await held.read('7', `Constraint: ${NEVER}`, 'HEAD');
    expect(held.holding(ROOT, () => '7', () => null)('Write', { file_path: join(ROOT, 'any.ts') })).toBeNull();
    const none = taskConstraints(read);
    await none.read('7', 'Fix it', 'HEAD');
    await none.read('8', undefined, 'HEAD');
    expect(['7', '8'].map((task) => none.holding(ROOT, () => task, () => null)('Write', { file_path: join(ROOT, 'src/x.ts') }))).toEqual([null, null]);
  });
});
