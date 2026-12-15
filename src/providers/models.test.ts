// Task row 107: a card names a reviewer by its model's short name, never by the id it was picked by.
import { describe, expect, it } from 'vitest';
import { bareModel, shortOfIdentity } from './models.js';

describe('a model named on a card', () => {
  it('is its short name, whatever path picked it', () => {
    expect(shortOfIdentity('claude-session:claude-fable-5-1')).toBe('fable-5-1');
    expect(shortOfIdentity('codex:gpt-5.5')).toBe('gpt-5.5');
    expect(shortOfIdentity('sonnet-5-5')).toBe('sonnet-5-5');
  });
});

describe('the model an API served', () => {
  it('is read off either vendor’s dated id, its version left whole', () => {
    expect(['gpt-5.6-luna-2026-07-09', 'claude-opus-5-5-20260501', 'claude-opus-5-5'].map(bareModel)).toEqual(['gpt-5.6-luna', 'claude-opus-5-5', 'claude-opus-5-5']);
  });
});
