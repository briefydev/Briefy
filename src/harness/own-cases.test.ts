// What makes two runs' failures of one case the same failure.
import { describe, expect, it } from 'vitest';
import { failuresOf } from './own-cases.js';

const FILE = 'src/a.test.ts';
const named = (title: string): string => `${FILE} > a suite > ${title}`;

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
