// S206: Codex said a ChatGPT plan's usage limit as `stream disconnected before completion: …` — never a lost network.
import { describe, expect, it } from 'vitest';
import { SPENT_PLAN } from '../providers/openai-fixture.js';
import { offline } from './reach.js';

describe('a network that never answered', () => {
  it('is read from a disconnect, but never from a plan’s usage limit riding one', () => {
    expect(offline('stream disconnected before completion: failed to lookup address information')).toBe(true);
    expect(offline(SPENT_PLAN)).toBe(false);
  });
});
