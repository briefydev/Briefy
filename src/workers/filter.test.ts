import { describe, expect, it } from 'vitest';
import { WORKER } from '../core/budgets.js';
import { passEnded, passGiven } from '../core/secrets.js';
import { VITEST_FAIL, VITEST_PASS } from '../harness/test-run-fixture.js';
import { answerOf, filterOutput, oneLine } from './filter.js';

describe('tool output filter', () => {
  it('strips ANSI, folds repeats, and keeps head and tail of a long output', () => {
    expect(filterOutput('\u001b[31mred\u001b[0m')).toBe('red');
    expect(filterOutput('same\nsame\nsame\nsame\nnext')).toBe('same\n[… previous line repeated 3× …]\nnext');
    const long = Array.from({ length: 400 }, (_, i) => `line ${String(i)}`).join('\n');
    const out = filterOutput(long, 600);
    expect(out.length).toBeLessThan(700);
    expect(out.startsWith('line 0')).toBe(true);
    expect(out.endsWith('line 399')).toBe(true);
    expect(out).toContain('chars elided');
  });

  it('hides a password of the proxy’s by its value, and takes it for no secret the command read', () => {
    const password = 'a-password-of-the-proxys', line = `Picked up JAVA_TOOL_OPTIONS: -Dhttps.proxyPassword=${password}`, hidden = 'Picked up JAVA_TOOL_OPTIONS: -Dhttps.proxyPassword=[secret hidden]';
    passGiven(password);
    try {
      expect(answerOf(line, { ok: true })).toEqual({ tail: hidden, ok: true, lines: [hidden] });
      expect(filterOutput(line)).toBe(hidden);
    } finally { passEnded(password); }
  });

  it('keeps the first lines of a result that worked and the last of one that failed, ANSI stripped, edge blanks dropped, each cut to a row (T18 row 2)', () => {
    const lines = (content: unknown, ok = true): readonly string[] => answerOf(content, { ok }).lines;
    const thirty = Array.from({ length: 30 }, (_, i) => `line ${String(i)}`);
    expect(lines('\na\n\u001b[31mb\u001b[0m\n\n\n')).toEqual(['a', 'b']);
    // Worked: its head, as the agent CLI shows it. Failed: its end, where the error says why.
    expect(lines(thirty.join('\n'))).toEqual(thirty.slice(0, WORKER.resultLines));
    expect(lines(thirty.join('\n'), false)).toEqual(thirty.slice(-WORKER.resultLines));
    expect(lines('x'.repeat(400))[0]?.length).toBe(161);
    expect(lines([{ type: 'text', text: 'one\ntwo' }, { type: 'image' }])).toEqual(['one', 'two']);
    expect(lines('one\n\nthree')).toEqual(['one', '', 'three']);
    expect(oneLine('\n first \nsecond')).toBe('first');
  });

  // Design #286 slice 9: the run is read off the whole output, before its lines are cut to twenty.
  it('reads a test run before it cuts the lines: a pass keeps its totals past its head, a failure its names above its tail', () => {
    const passed = answerOf(VITEST_PASS, { ok: true });
    expect(passed.lines).toHaveLength(WORKER.resultLines);
    expect(passed.lines.join('\n')).not.toContain('Tests  20 passed');
    expect(passed.tests).toEqual({ passed: 20, failed: 0, ms: 105, failures: [] });
    const failed = answerOf(`\u001b[31m${VITEST_FAIL}\u001b[0m`, { ok: false });
    expect([failed.lines.length, failed.lines.at(-1)?.trim().startsWith('Duration')]).toEqual([WORKER.resultLines, true]);
    expect(failed.lines.join('\n')).not.toContain('FAIL  sample.test.ts');
    expect(failed.tests?.failures.map((f) => f.name)).toEqual(['sample.test.ts > sum > carries a ten', 'sample.test.ts > sum > keeps a sign']);
    // Anything else is answered as it always was, with no run on it.
    expect(answerOf('one\ntwo', { ok: true })).toEqual({ tail: 'one', ok: true, lines: ['one', 'two'] });
  });
});
