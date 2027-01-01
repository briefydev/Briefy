import { describe, expect, it } from 'vitest';
import { whoStopped } from './who-stopped.js';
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
});
