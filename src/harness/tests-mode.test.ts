import { describe, expect, it } from 'vitest';
import { asTestsMode, DEFAULT_TESTS, TESTS_MODES, TESTS_SAID, testsFor, testsLine, testsModeOf } from './tests-mode.js';

describe('the /tests word (task row 60)', () => {
  it('is off by default, and a missing or unknown kept word reads as off', () => {
    expect(DEFAULT_TESTS).toBe('off');
    expect([testsModeOf(undefined), testsModeOf(''), testsModeOf('sometimes'), testsModeOf('auto'), testsModeOf('on')]).toEqual(['off', 'off', 'off', 'auto', 'on']);
    expect([asTestsMode(' ON '), asTestsMode('maybe')]).toEqual(['on', null]);
  });

  it('writes tests first: never off, a large task only on auto, every size on', () => {
    expect([testsFor('off', 'trivial'), testsFor('off', 'small'), testsFor('off', 'large')]).toEqual([false, false, false]);
    expect([testsFor('auto', 'trivial'), testsFor('auto', 'small'), testsFor('auto', 'large')]).toEqual([false, false, true]);
    expect([testsFor('on', 'small'), testsFor('on', 'large')]).toEqual([true, true]);
  });

  it('says the word in force and what each of the three buys', () => {
    expect(testsLine('off')).toBe(`tests off · ${TESTS_MODES.map((m) => `${m} = ${TESTS_SAID[m]}`).join(' · ')}`);
  });
});
