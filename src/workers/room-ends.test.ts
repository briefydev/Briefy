// Where a when-rule can fire (task row 87): each room's door says which turn ends its CLI's own hooks tell — read off
// the events its hooks are installed for — and a rule fires only where they are told.
import { describe, expect, it } from 'vitest';
import { firingClis } from './index.js';
import { endsOf, sameNames } from './room-home.js';

describe('a door’s turn ends', () => {
  it('are read off the events its CLI’s hooks are installed for', () => {
    expect(endsOf(sameNames(['SessionStart', 'Stop', 'StopFailure']))).toEqual(['done', 'failed']);
    expect(endsOf({ post_agent: 'Stop', pre_tool: 'PreToolUse' })).toEqual(['done']);
    expect(endsOf({ PreToolUse: 'PreToolUse' })).toEqual([]);
  });

  it('let a finished turn fire on every CLI but the three whose hooks never say it, and an API error on six', () => {
    expect([...firingClis('done').cannot].sort()).toEqual(['aider', 'amp', 'crush']);
    expect([...firingClis('failed').can].sort()).toEqual(['claude-code', 'grok', 'kilo', 'kimi', 'opencode', 'qwen']);
  });
});
