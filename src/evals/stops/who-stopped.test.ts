import { describe, expect, it } from 'vitest';
import { waitsOnOldRed, whoStopped } from './who-stopped.js';
import { BY_YOUR_STOP } from '../../core/words.js';

const declaredRed = { ok: false, declared: true } as const;

describe('whoStopped', () => {
  it('counts a refusal as the project’s only when every red check was declared by the project', () => {
    expect(whoStopped('verifier: test failed', [{ ok: true }, declaredRed])).toBe('project');
    expect(whoStopped('verifier: test, the task’s own checks failed', [declaredRed, declaredRed])).toBe('project');
  });

  it('counts a guessed check, a Briefy-made row or a missing verdict as Briefy’s, whatever the check is called', () => {
    expect(whoStopped('verifier: test failed', [{ ok: false }])).toBe('briefy');
    expect(whoStopped('verifier: suite held failed', [{ ok: false }])).toBe('briefy');
    expect(whoStopped('verifier: committed, test failed', [{ ok: false }, declaredRed])).toBe('briefy');
    expect(whoStopped('verifier: test failed', undefined)).toBe('briefy');
  });

  it('leaves warnings out of the reckoning', () => {
    expect(whoStopped('verifier: lint failed', [{ ok: false, warning: true }, declaredRed])).toBe('project');
  });

  it('counts a pause for a restart or an update as Briefy’s, and sign-in trouble as the world outside', () => {
    expect(whoStopped('by a restart', undefined)).toBe('briefy');
    expect(whoStopped(BY_YOUR_STOP, undefined)).toBe('owner');
    expect(whoStopped('for an update', undefined)).toBe('briefy');
    expect(whoStopped('the worker is not signed in', undefined)).toBe('outside');
  });

  it('keeps the user’s own stops and Briefy’s dropped side jobs apart', () => {
    expect(whoStopped('stopped by you', undefined)).toBe('owner');
    expect(whoStopped('stopped by Briefy: its early review no longer wanted', undefined)).toBe('tidy');
    expect(whoStopped('stopped by Briefy: its work landed without it: task #16 is merged, so nothing is left to bring in', undefined)).toBe('tidy');
  });

  describe('by where that round placed each red check', () => {
    const test = { name: 'test', ok: false, declared: true } as const, guessed = { name: 'build', ok: false } as const;
    it('is the project’s where the new failures are all in checks it declared, and Briefy’s where one is not', () => {
      expect(whoStopped('verifier: test failed', [test, guessed], [{ name: 'test', since: 'new' }, { name: 'build', since: 'before' }])).toBe('project');
      expect(whoStopped('verifier: test failed', [test, guessed], [{ name: 'test', since: 'new' }, { name: 'build', since: 'new' }])).toBe('briefy');
    });
    it('is Briefy’s where every red check was red before, not told apart or only past its time, declared or not', () => {
      expect(whoStopped('verifier: test failed', [test, { ...test, name: 'e2e' }, { ...test, name: 'slow' }], [{ name: 'test', since: 'before' }, { name: 'e2e', since: 'unread' }, { name: 'slow', since: 'late' }])).toBe('briefy');
    });
    it('goes by the declared checks as before where no placement follows the verdict, or a check has no verdict and none is new', () => {
      expect(whoStopped('verifier: test failed', [test])).toBe('project');
      expect(whoStopped('verifier: test failed', [test, { ...test, name: 'e2e' }], [{ name: 'test', since: 'before' }, { name: 'e2e', since: 'none' }])).toBe('project');
      expect(whoStopped('verifier: test failed', [test, { ...test, name: 'e2e' }], [{ name: 'test', since: 'before' }])).toBe('project');
    });
    it('leaves warnings out of the placement too', () => {
      expect(whoStopped('verifier: lint failed', [{ name: 'lint', ok: false, warning: true }, test], [{ name: 'test', since: 'new' }])).toBe('project');
    });
  });

  it('counts a done task as waiting only over an old red where every red check of its last verdict was before, by the weakest evidence', () => {
    const test = { name: 'test', ok: false, declared: true } as const, lint = { ...test, name: 'lint' };
    expect(waitsOnOldRed([test, lint], [{ name: 'test', since: 'before', by: 'names' }, { name: 'lint', since: 'before', by: 'words', apart: true }])).toBe('words');
    expect(waitsOnOldRed([test], [{ name: 'test', since: 'before' }])).toBe('unknown');
    expect([waitsOnOldRed([test], [{ name: 'test', since: 'unread' }]), waitsOnOldRed([test], undefined), waitsOnOldRed([{ name: 'test', ok: true }], [])]).toEqual([null, null, null]);
  });
});
