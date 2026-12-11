import { describe, expect, it } from 'vitest';
import { ciChecksBrief } from './ci-checks.js';

// Outside first-run test, 2026-12-11: in pallets/click Briefy found only pytest, while CI also ran typing and pre-commit.
describe('the brief `/checks ci` files for your agent', () => {
  it('says what runs now, asks for what CI runs, and keeps a fixer in its check-only form rather than dropping it', () => {
    const brief = ciChecksBrief('detected test');
    expect(brief).toContain('Briefy runs these now: detected test.');
    expect(brief).toContain('{"name": ..., "run": ...}');
    expect(brief).toContain('`ruff check --no-fix`');
    expect(brief).toContain('a check that fixes files is kept in its check-only form, not left out');
    expect(brief).toContain('Leave out installs, deploys, publishing and anything that needs a secret.');
    expect(brief.split('\n')).toHaveLength(1);
  });
});
