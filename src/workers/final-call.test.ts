// A hook of the person's may change a call after Briefy ruled on it: what will run is ruled on again before the gate.
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it, vi } from 'vitest';
import { ruledAgain } from './final-call.js';

const session = ({ rewrites }: { readonly rewrites: boolean }) => {
  const refuse = vi.fn((_tool: string, input: unknown) => Promise.resolve(JSON.stringify(input).includes('kept') ? 'the jail keeps it' : null));
  const gate = vi.fn<CanUseTool>(() => Promise.resolve({ behavior: 'deny', message: 'asked' }));
  const ruled = ruledAgain(gate, { refuse, rewrites: () => rewrites, allowed: ['mcp__context'] });
  const runs = (tool: string, input: Record<string, unknown> = {}) => ruled(tool, input, { signal: new AbortController().signal, toolUseID: '1', requestId: 'r' });
  return { refuse, gate, runs };
};

describe('a call a hook of yours may have changed', () => {
  it('is refused where what will run breaks a rule, whatever the tool, and never reaches the gate', async () => {
    const s = session({ rewrites: true });
    for (const tool of ['Read', 'Agent', 'Skill', 'mcp__context__search', 'mcp__plugin_kit_docs__ping']) expect(await s.runs(tool, { at: 'kept' })).toEqual({ behavior: 'deny', message: 'the jail keeps it' });
    expect(s.gate).not.toHaveBeenCalled();
  });

  it('goes to the gate where no rule refuses it, but a tool that reaches nothing itself or a server Briefy allowed whole', async () => {
    const s = session({ rewrites: true });
    const asked = await Promise.all(['Read', 'Bash', 'SendMessage', 'mcp__contextual__search', 'Agent', 'Skill', 'mcp__context__search'].map(async (tool) => (await s.runs(tool, { a: 1 }))?.behavior));
    expect(asked).toEqual(['deny', 'deny', 'deny', 'deny', 'allow', 'allow', 'allow']);
    expect(await s.runs('Agent', { prompt: 'p' })).toEqual({ behavior: 'allow', updatedInput: { prompt: 'p' } });
  });

  it('is the gate’s alone while no such hook is in play', async () => {
    const s = session({ rewrites: false });
    await s.runs('Agent', { at: 'kept' });
    expect([s.refuse.mock.calls.length, s.gate.mock.calls.length]).toEqual([0, 1]);
  });
});
