// Whose a failing case in a changed test file is (2026-11-15/16): held as the base holds it, or the change's own — and
// what makes two runs' failures of one case the same failure.
import { describe, expect, it } from 'vitest';
import { failuresOf, heldCases } from './own-cases.js';

const FILE = 'src/a.test.ts';
const named = (title: string): string => `${FILE} > a suite > ${title}`;
/** A case as a formatted file spells it, two blanks deep inside its `describe`. */
const spelled = (title: string, body: string): string => `  it('${title}', () => {\n    ${body}\n  });\n`;
const suite = (...cases: readonly string[]): string => `import { describe, expect, it } from 'vitest';\n\ndescribe('a suite', () => {\n${cases.join('\n')}});\n`;
const OLD = spelled('old', 'expect(1).toBe(2);');
/** The cases of `titles` the change left as the base holds them, between two texts of one file. */
const held = (base: string, head: string, titles: readonly string[] = ['old']): readonly string[] => heldCases({ base, head }, titles.map(named));

describe('the failing cases a change left as the base holds them', () => {
  it('holds a case the change did not write, whatever it added before it, after it, or at the top of the file', () => {
    const head = suite(spelled('first', 'expect(1).toBe(1);'), OLD, spelled('new', 'expect(2).toBe(2);')).replace('expect, it }', 'expect, it, vi }');
    expect(held(suite(OLD), head, ['old', 'new'])).toEqual([named('old')]);
  });

  it.each([
    { name: 'its assertion rewritten', head: suite(spelled('old', 'expect(1).toBe(1);')) },
    { name: 'a line added to its body', head: suite(spelled('old', 'vi.mock("./a.js");\n    expect(1).toBe(2);')) },
    { name: 'a second case of its title', head: suite(OLD, OLD) },
    { name: 'its title changed', head: suite(spelled('older', 'expect(1).toBe(2);')) },
  ])('holds none of a case with $name', ({ head }) => {
    expect(held(suite(OLD), head)).toEqual([]);
  });

  // A reading from one spelling to the next would end `old` at the string, and miss the edit after it.
  it('reads a case whole where a string or a comment in it spells one: an edit after it is an edit of the case', () => {
    const body = (expected: string): string => `const source = "it('inner', () => {})"; // it('said', …)\n    expect(source).toBe(${expected});`;
    const base = suite(spelled('old', body('1')));
    expect([held(base, base), held(base, suite(spelled('old', body('2'))))]).toEqual([[named('old')], []]);
  });

  it('holds nothing it cannot find by title: a name the run made up, a file with no such case on the base', () => {
    expect([held(suite(OLD), suite(OLD), ['adds 1 and 2']), held('', suite(OLD)), heldCases({ base: suite(OLD), head: suite(OLD) }, ['old'])]).toEqual([[], [], []]);
  });
});

describe('each case a run said failed, with its first error', () => {
  it('masks the numbers, shares one error between FAIL lines above it, and leaves a case with none under it empty', () => {
    const said = [
      ` FAIL  ${FILE} > a suite > old`,
      ` FAIL  ${FILE}:12:3 > a suite > twin`,
      "AssertionError: expected '/tmp/.briefy-test.9591/x' to be '/private/tmp/.briefy-test.9591/x'",
      ` ❯ ${FILE}:74:73`,
      ` FAIL  ${FILE} > a suite > bare`,
    ].join('\n');
    const error = "AssertionError: expected '/tmp/.briefy-test.#/x' to be '/private/tmp/.briefy-test.#/x'";
    expect([...failuresOf(said)]).toEqual([[named('old'), error], [named('twin'), error], [named('bare'), '']]);
    expect(failuresOf(said.replaceAll('9591', '9708')).get(named('old'))).toBe(error);
  });
});
