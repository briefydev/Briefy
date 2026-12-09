import { describe, expect, it } from 'vitest';
import { pipedAfterCheck, type CheckForms } from './check-forms.js';
import { ruleFor, rulingUnder } from './modes.js';
import { EVERY_DIAL, shellReq } from './fixture.js';

/** Checks as a repo declares them in `.briefy.json`: a `run`, and a scoped and a wider form that take paths. */
const CHECKS: readonly CheckForms[] = [
  { run: 'npm run -s typecheck' },
  { run: 'npm run -s test:near', scoped: 'npm run -s test -- {tests}', wider: 'npm run -s test -- related {files}' },
];
const REFUSED = 'a review task may not change the code it judges — report the finding instead';
const verdictOf = (command: string, checks: readonly CheckForms[] = CHECKS): string => ruleFor('review', shellReq(command), checks).verdict;

// S92 (2026-10-17): `npm run` was read as an install, so a review was refused `npm run -s typecheck` — the one command
// the verifier itself trusts — on every dial, and could only report a check it was never let run.
describe('a review runs the checks its repo declares (S92)', () => {
  it('runs a declared check as declared, on its changed paths, and piped into a read', () => {
    for (const command of [
      'npm run -s typecheck',
      'npm run -s test:near',
      "npm run -s test -- 'src/a.test.ts'",
      "npm run -s test -- 'src/a.test.ts' src/b.test.ts",
      'npm run -s test -- related src/a.ts',
      'npm run -s typecheck 2>&1 | tail -20',
      "npm run -s test -- 'src/a.test.ts' 2>&1",
      'npm run  -s   typecheck | grep -c error',
    ]) expect(verdictOf(command), command).toBe('allow');
  });

  it('refuses what is not a declared check, or is one with more chained after it', () => {
    for (const command of [
      'npm run format',
      'npm run -s typecheck && git commit -am x',
      'npm run -s typecheck; rm -rf src',
      'npm run -s typecheck\nrm -rf src',
      'npm run -s typecheck || npm install',
      'npm run -s typecheck & npm install',
      'npm run -s typecheck | tee out.txt',
      'npm run -s typecheck > out.txt',
      'npm run -s typecheck 2>&1 | tail -20; npm install left-pad',
      "npm run -s test -- 'src/a.test.ts' -u",
      'npm run -s test -- --update',
      'npm run -s test --',
      'npm run -s test -- src/a.ts$(touch x)',
    ]) expect(ruleFor('review', shellReq(command), CHECKS), command).toEqual({ verdict: 'deny', scope: false, why: REFUSED });
  });

  it('runs none where the repo declares none', () => {
    expect(verdictOf('npm run -s typecheck', [])).toBe('deny');
    expect(ruleFor('review', shellReq('npm run -s typecheck'))).toMatchObject({ verdict: 'deny', why: REFUSED });
  });

  it('is a check run on every dial but the plan, where nothing runs, and a card on manual', () => {
    const typecheck = shellReq('npm run -s typecheck');
    expect(EVERY_DIAL.map((dial) => rulingUnder(dial, 'review', typecheck, CHECKS).verdict)).toEqual(['ask', 'allow', 'allow', 'deny']);
    expect(rulingUnder('plan', 'review', typecheck, CHECKS).why).toContain('while a plan is being made');
  });

  it('gives no other mode anything: the checks are a review’s alone', () => {
    expect(ruleFor('investigate', shellReq('npm run -s typecheck'), CHECKS)).toMatchObject({ verdict: 'ask', scope: true });
  });
});

describe('a declared check read back off a command line', () => {
  it('says what a check is piped into, and nothing for a line that is not one', () => {
    expect(pipedAfterCheck(CHECKS, 'npm run -s typecheck')).toBe('');
    expect(pipedAfterCheck(CHECKS, 'npm run -s typecheck 2>&1 | tail -20')).toBe('tail -20');
    expect(pipedAfterCheck(CHECKS, "npm run -s test -- 'a b.test.ts' 2>&1 | head")).toBe('head');
    expect(pipedAfterCheck(CHECKS, 'npm run -s typecheck | tee out.txt')).toBe('tee out.txt');
    expect(pipedAfterCheck(CHECKS, 'npm run -s typecheck; ls')).toBeNull();
    expect(pipedAfterCheck(CHECKS, 'npm run -s test -- ')).toBeNull();
    expect(pipedAfterCheck([{ run: 'npm test', scoped: ' ', wider: '' }], 'npm run -s test -- a.ts')).toBeNull();
  });
});
