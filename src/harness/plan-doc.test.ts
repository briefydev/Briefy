import { describe, expect, it } from 'vitest';
import type { Plan } from '../core/goal.js';
import { planText, rejoined, slugOf } from './plan-doc.js';

const plan = {
  tasks: [
    { line: 'add the limiter to src/server/auth.ts', mode: 'implement' as const, depends_on: [] },
    { line: 'a test that 101 requests in a minute is refused', mode: 'implement' as const, depends_on: [0] },
    { line: 'read the findings', mode: 'review' as const, depends_on: [0, 1] },
  ],
};

/** A document read back with nothing shown beside it: every line is the file's own task. */
const readBack = (text: string): ReturnType<typeof rejoined> => rejoined({ tasks: [] }, text);

describe('the plan document', () => {
  it('is a file a person can read, edit and hand back', () => {
    const text = planText('rate-limit the login route', plan);
    expect(text).toContain('# rate-limit the login route');
    expect(text).toContain('3 tasks, 1 can start now.');
    expect(text).toContain('Edit this file and save it: what is here when you approve is what runs.');
    expect(text).toContain('A line’s `<!-- task N -->` mark keeps the words its task carries from this work; a line you add carries none.');
    expect(text).not.toMatch(/\bgoal\b/iu);
    // Numbered from 1, as a person would write it; the plan itself indexes from 0.
    expect(text).toContain('1. **implement** · add the limiter to src/server/auth.ts <!-- task 1 -->');
    expect(text).toContain('2. **implement** · a test that 101 requests in a minute is refused — needs 1 <!-- task 2 -->');
    expect(text).toContain('3. **review** · read the findings — needs 1, 2 <!-- task 3 -->');
    const back = readBack(text);
    expect(back.ok && back.value).toEqual(plan);
  });

  it('takes a plan a person rewrote by hand, in the shapes people actually type', () => {
    const back = readBack(['# whatever', '', '- implement: rename the config loader', '* run - start the app', '2) review · read it — needs 1'].join('\n'));
    expect(back.ok && back.value.tasks.map((t) => `${t.mode}:${t.line}:${t.depends_on.join()}`)).toEqual([
      'implement:rename the config loader:',
      'run:start the app:',
      'review:read it:0',
    ]);
  });

  // S200: the file holds lines, modes and needs, so a plan approved through it lost every task's carried findings.
  it('gives each task the file kept back this work’s words, rules and files the plan carried, its mode and needs the file’s', () => {
    const carried = { line: 'add the limiter', mode: 'implement' as const, depends_on: [], carries: ['S41: src/server/auth.ts:12 lets 101 through', 'Accept: WHEN 101 requests arrive in a minute, THE SYSTEM SHALL refuse request 101'], rules: ['wait while load is over 12'], files: ['src/server/auth.ts'], adapter: 'codex' };
    const shown = { tasks: [carried, ...plan.tasks.slice(1, 2)] };
    const edited = planText('rate-limit the login route', shown)
      .replace('**implement** · add the limiter <!-- task 1 -->', '**review** · add the limiter — needs 2 <!-- task 1 -->')
      .replace('a test that 101 requests in a minute is refused — needs 1 <!-- task 2 -->', 'a rewritten line');
    const back = rejoined(shown, edited);
    expect(back.ok && back.value.tasks[0]).toEqual({ line: 'add the limiter', mode: 'review', depends_on: [1], carries: ['S41: src/server/auth.ts:12 lets 101 through', 'Accept: WHEN 101 requests arrive in a minute, THE SYSTEM SHALL refuse request 101'], rules: ['wait while load is over 12'], files: ['src/server/auth.ts'], adapter: 'codex' });
    expect(back.ok && back.value.tasks[1]).toEqual({ line: 'a rewritten line', mode: 'implement', depends_on: [] });
  });

  it('keeps the title of a task the file kept, and gives a new line none', () => {
    const shown: Plan = { tasks: [{ line: 'port the lexer', title: 'Lexer', mode: 'implement', depends_on: [] }, { line: 'port the parser', title: 'Parser', mode: 'implement', depends_on: [] }] };
    const back = rejoined(shown, planText('port the compiler', shown).replace('port the parser <!-- task 2 -->', 'write the docs'));
    expect(back.ok && back.value.tasks.map((t) => [t.line, t.title])).toEqual([['port the lexer', 'Lexer'], ['write the docs', undefined]]);
  });

  // The owner, 2026-12-05: a card shown again from the file kept the tasks and lost the planner's notes.
  it('keeps the plan’s notes when the file is read back', () => {
    const shown = { ...plan, notes: ['note: each task waits on the one before'] };
    const back = rejoined(shown, planText('rate-limit the login route', shown));
    expect(back.ok && back.value.notes).toEqual(['note: each task waits on the one before']);
  });

  const carrying = (line: string, finding: string): Plan['tasks'][number] => ({ line, mode: 'implement', depends_on: [], carries: [finding], files: [`src/${finding}.ts`], adapter: null });

  // #651 review: a typo fixed through ^G gave the task back bare, filed without the findings it was planned to carry.
  it('gives a task line the owner edited back what its shown task carried, and the right one when another was deleted or moved', () => {
    const shown = { tasks: [carrying('fix the pane quote cut off at forty chars', 'S41'), carrying('fix the sidebar count that drops the settled slot', 'S42'), carrying('tidy the pane test names', 'S43')] };
    // Each task line less its number: the owner moved the third up, deleted the first and fixed a word in the second.
    const [first, second, third] = planText('x', shown)
      .split('\n')
      .filter((l) => /^\d\./u.test(l))
      .map((l) => l.slice('1. '.length));
    const edited = ['# x', '', `1. ${third ?? ''}`, `2. ${(second ?? '').replace('settled', 'setled')}`, '3. **implement** · write the changelog'].join('\n');
    expect(first).toContain('<!-- task 1 -->');
    const back = rejoined(shown, edited);
    expect(back.ok && back.value.tasks.map((t) => [t.line, t.carries])).toEqual([
      ['tidy the pane test names', ['S43']],
      ['fix the sidebar count that drops the setled slot', ['S42']],
      ['write the changelog', undefined],
    ]);
    expect(back.ok && back.value.tasks[1]?.files).toEqual(['src/S42.ts']);
  });

  // #666 re-check: shared words matched a new line to a deleted task, which handed it that task's findings and files.
  it('gives a line the owner typed where a task was deleted nothing of it, however many words they share', () => {
    const shown = { tasks: [carrying('fix login validation', 'S41'), carrying('tidy the pane test names', 'S43')] };
    const kept = planText('x', shown).split('\n').find((l) => l.includes('tidy'));
    const back = rejoined(shown, ['# x', '', '1. **implement** · fix logout validation', kept ?? ''].join('\n'));
    expect(back.ok && back.value.tasks.map((t) => [t.line, t.carries, t.files])).toEqual([
      ['fix logout validation', undefined, undefined],
      ['tidy the pane test names', ['S43'], ['src/S43.ts']],
    ]);
  });

  // #1433 review: shares_on kept its shown numbers while the edited file's needs count from the lines left, so a deleted
  // line made the next task's real wait read as a shared file's, one that lets go once that task stalls (S264).
  it('keeps a shared-file wait only on the task takeTurns made it for, after a line before it was deleted', () => {
    const task = (line: string, depends_on: number[], shares_on?: number[]): Plan['tasks'][number] => ({ line, mode: 'implement', depends_on, ...(shares_on === undefined ? {} : { shares: 'scripts/evals.sh', shares_on }) });
    const shown = { tasks: [task('move E33', []), task('move E34', []), task('move E35', [0]), task('move E39', [1], [1])] };
    const left = planText('x', shown).split('\n').filter((l) => /^\d\./u.test(l)).slice(1);
    // The first line deleted and the needs left as typed: E39's `needs 2` is E35 now, a wait on its result.
    const moved = rejoined(shown, ['# x', '', ...left].join('\n'));
    expect(moved.ok && [moved.value.tasks[2]?.depends_on, moved.value.tasks[2]?.shares_on]).toEqual([[1], undefined]);
    // Renumbered by hand, E39 waits on E34 again: a shared file's wait still.
    const renumbered = rejoined(shown, ['# x', '', ...left.map((l) => l.replace('needs 2', 'needs 1'))].join('\n'));
    expect(renumbered.ok && [renumbered.value.tasks[2]?.depends_on, renumbered.value.tasks[2]?.shares_on]).toEqual([[0], [0]]);
  });

  it('refuses a read-back with the tasks deleted, as the plan from it is refused', () => {
    expect(rejoined(plan, '# nothing here\n\njust prose').ok).toBe(false);
  });

  it('refuses a document with the tasks deleted rather than running an empty plan', () => {
    expect(readBack('# nothing here\n\njust prose').ok).toBe(false);
  });

  it('names the file after the line, so a directory listing is readable', () => {
    expect(slugOf('Rate-limit the LOGIN route!')).toBe('rate-limit-the-login-route');
    expect(slugOf('!!!')).toBe('plan');
  });
});
