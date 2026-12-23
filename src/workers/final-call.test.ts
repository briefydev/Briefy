// A hook of the person's may change a call after Briefy ruled on it: what will run is ruled on again before the gate.
import type { CanUseTool, HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it, vi } from 'vitest';
import { ruledTwice } from './final-call.js';

const signal = new AbortController().signal;
const secret: HookCallback = (input) => Promise.resolve(input.hook_event_name === 'PreToolUse' && JSON.stringify(input.tool_input).includes('/secret')
  ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'the jail keeps it' } } : {});
const session = () => {
  const rule = vi.fn(secret), gate = vi.fn<CanUseTool>((_tool, input) => Promise.resolve({ behavior: 'allow', updatedInput: input }));
  const ruled = ruledTwice(rule, gate, () => true);
  const asked = (id: string, tool_input: unknown) => ruled.rule({ hook_event_name: 'PreToolUse', session_id: 's', transcript_path: '/t', cwd: '/w', tool_name: 'Read', tool_input, tool_use_id: id }, id, { signal });
  const runs = (id: string, input: Record<string, unknown>) => ruled.gate('Read', input, { signal, toolUseID: id, requestId: 'r' });
  /** A call asked as one input and run as another. */
  const changed = async (from: Record<string, unknown>, to: Record<string, unknown>) => { await asked('1', from); return runs('1', to); };
  return { rule, gate, changed };
};

describe('a call a hook of yours changed', () => {
  it('is refused where what will run breaks a rule, and never reaches the gate', async () => {
    const s = session();
    const answer = await s.changed({ file_path: '/w/a' }, { file_path: '/secret' });
    expect([answer, s.gate.mock.calls]).toEqual([{ behavior: 'deny', message: 'the jail keeps it' }, []]);
  });

  it('goes to the gate as it will run where no rule refuses it', async () => {
    const s = session();
    const answer = await s.changed({ file_path: '/w/a' }, { file_path: '/w/b' });
    expect([answer, s.rule.mock.calls.length]).toEqual([{ behavior: 'allow', updatedInput: { file_path: '/w/b' } }, 2]);
  });

  it('is ruled on once where nothing changed it, its fields in any order', async () => {
    const s = session();
    await s.changed({ file_path: '/w/a', limit: 1 }, { limit: 1, file_path: '/w/a' });
    expect([s.rule.mock.calls.length, s.gate.mock.calls.length]).toEqual([1, 1]);
  });
});
