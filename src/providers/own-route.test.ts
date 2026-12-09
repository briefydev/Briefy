// Which machines have a login for Briefy's own calls (`own-route.ts`): a key or the ChatGPT plan does, the Claude plan
// login alone does not.
import { describe, expect, it } from 'vitest';
import { NOTHING_SIGNED_IN, type AuthStatus } from './auth.js';
import { OWN_CALLS_MOVED, ownPromptRoute, planLoginOnly } from './own-route.js';

const CWD = '/work/app';
const CLAUDE_ONLY: AuthStatus = { ...NOTHING_SIGNED_IN, sessionLogin: true, sessionHow: 'claude.ai · max' };

describe('a login for Briefy’s own calls', () => {
  it('is a key, the ChatGPT plan or Codex’s own login, and never the Claude plan login alone', () => {
    expect(ownPromptRoute(CLAUDE_ONLY, CWD)).toBe(false);
    expect(ownPromptRoute(NOTHING_SIGNED_IN, CWD)).toBe(false);
    expect(ownPromptRoute({ ...CLAUDE_ONLY, messagesKey: 'sk-ant-test' }, CWD)).toBe(true);
    expect(ownPromptRoute({ ...CLAUDE_ONLY, responsesKey: 'sk-test' }, CWD)).toBe(true);
    expect(ownPromptRoute({ ...CLAUDE_ONLY, codexLogin: true }, CWD)).toBe(true);
    expect(ownPromptRoute({ ...CLAUDE_ONLY, nativeCodex: { ok: true, value: { command: 'codex', args: ['login'] } } }, CWD)).toBe(true);
  });

  it('is missing only where Claude Code is the one login: not with a route, not scripted, not with no login at all', () => {
    expect(planLoginOnly(CLAUDE_ONLY, CWD)).toBe(true);
    expect(planLoginOnly({ ...CLAUDE_ONLY, messagesKey: 'sk-ant-test' }, CWD)).toBe(false);
    expect(planLoginOnly({ ...CLAUDE_ONLY, codexLogin: true }, CWD)).toBe(false);
    expect(planLoginOnly({ ...CLAUDE_ONLY, scripted: true }, CWD)).toBe(false);
    expect(planLoginOnly(NOTHING_SIGNED_IN, CWD)).toBe(false);
  });

  // Walk 3, 2026-11-28: it ran three rows on the first screen. Whose login pays, in one short row.
  it('says whose login Briefy’s steps use in the reader\'s words, in one short row, and names no way out', () => {
    expect(OWN_CALLS_MOVED).toBe('Briefy’s plans and reviews run in your agents, on your Claude Code login');
    expect(OWN_CALLS_MOVED.length).toBeLessThanOrEqual(76);
    expect(OWN_CALLS_MOVED).not.toMatch(/\/own-calls|may carry|own calls/u);
  });
});
