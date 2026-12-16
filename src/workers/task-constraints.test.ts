// The file Briefy's own check of a new CLI version forbids is refused before a write, whichever route's file tool writes it.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { taskConstraints } from './task-constraints.js';

const ROOT = '/work/checkout';

describe('the guarded file of Briefy’s own check', () => {
  it('is refused to every route’s file tool, and nothing else is', () => {
    const held = taskConstraints();
    held.guard('7', 'src/x.ts');
    const forbid = held.holding(ROOT, () => '7', () => null);
    const refused = 'src/x.ts is disallowed by the task’s Constraint: Never touch src/x.ts';
    expect([forbid('Edit', { file_path: join(ROOT, 'src/x.ts') }), forbid('write_file', { path: 'src/x.ts' })]).toEqual([refused, refused]);
    for (const [tool, file_path] of [['Write', join(ROOT, 'src/y.ts')], ['Read', join(ROOT, 'src/x.ts')], ['Edit', '/elsewhere/src/x.ts']] as const) expect(forbid(tool, { file_path })).toBeNull();
  });

  it('answers after the owner’s rules, and only for the task it was set for', () => {
    const held = taskConstraints();
    held.guard('7', 'src/x.ts');
    const call = ['Edit', { file_path: join(ROOT, 'src/x.ts') }] as const;
    expect(held.holding(ROOT, () => '7', () => 'never edit anything')(...call)).toBe('never edit anything');
    for (const task of ['8', null]) expect(held.holding(ROOT, () => task, () => null)(...call)).toBeNull();
    held.drop('7');
    expect(held.holding(ROOT, () => '7', () => null)(...call)).toBeNull();
  });
});
