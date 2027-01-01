import { describe, expect, it } from 'vitest';
import { onPackages } from './check-packages.js';

const LACKING = { said: 'none here', without: true };

describe('a check’s row and its packages', () => {
  it('says the packages were missing for a check whose program could not start', () => {
    const row = { name: 'test', ok: false, notChecked: true as const, exit: 127, evidence: 'could not start: sh: node: command not found' };
    expect([onPackages(row, LACKING), onPackages(row, { said: 'as main has them', without: false })]).toEqual([{ ...row, packages: 'could not be checked for want of packages: none here' }, row]);
  });

  it('keeps a row not checked for any other reason as it was, never lacking', () => {
    const unlaid = { name: 'test', ok: false, unrun: true as const, notChecked: true as const, evidence: 'not run: its own files, which this task changed, could not be laid as the base has them — conflict' };
    expect(onPackages(unlaid, LACKING)).toBe(unlaid);
  });
});
