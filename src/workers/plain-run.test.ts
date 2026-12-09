// The plain CLI that stands beside a chat (E165): which one, and on which model, for each chat a user can pick.
import { describe, expect, it } from 'vitest';
import { plainModel } from './plain-run.js';

describe('the plain CLI beside a chat', () => {
  it('runs the installed CLI on its own default model for the default chat', () => {
    expect(plainModel('claude-binary:cli')).toEqual({ cli: 'claude', model: '' });
    expect(plainModel('claude-binary:claude-opus-5-5')).toEqual({ cli: 'claude', model: 'claude-opus-5-5' });
    expect(plainModel('claude-session:claude-sonnet-5-5')).toEqual({ cli: 'claude', model: 'claude-sonnet-5-5' });
    expect(plainModel('codex-thread:gpt-5.5')).toEqual({ cli: 'codex', model: 'gpt-5.5' });
    expect(plainModel('codex-native-thread:cli')).toEqual({ cli: 'codex', model: '' });
    expect(plainModel('local:llama').cli).toBeNull();
  });
});
