import { expect, it, vi } from 'vitest';
import type { CanUseTool, HookInput } from '@anthropic-ai/claude-agent-sdk';
import { HELD_TO_PLAN, PLAN_NAMED, plansFirst } from './claude-plan.js';
import type { SpawnOptions } from './adapter.js';

const at = { signal: new AbortController().signal, toolUseID: 't', requestId: 'r' };

it('lets a worker plan first with no card off the plan dial, and holds it to its plan on it, as the dial stands at the call', async () => {
  let dial: SpawnOptions['profile'] = 'full-auto';
  const gate = vi.fn<CanUseTool>(() => Promise.resolve({ behavior: 'deny', message: 'the gate' }));
  const asked = plansFirst(() => dial, gate);
  const allowed = { behavior: 'allow', updatedInput: { plan: 'p' } }, held = { behavior: 'deny', message: HELD_TO_PLAN };
  expect(await asked('EnterPlanMode', { plan: 'p' }, at)).toEqual(allowed);
  // The dial moved while it was planning, and moved back.
  dial = 'plan';
  expect([await asked('EnterPlanMode', { plan: 'p' }, at), await asked('ExitPlanMode', { plan: 'p' }, at)]).toEqual([allowed, held]);
  dial = 'manual';
  expect(await asked('ExitPlanMode', { plan: 'p' }, at)).toEqual(allowed);
  expect(gate).not.toHaveBeenCalled();
  expect(await asked('Bash', { command: 'git push' }, at)).toEqual({ behavior: 'deny', message: 'the gate' });
});

it('has the worker name its plan’s file in its report', async () => {
  const call = { hook_event_name: 'PostToolUse', session_id: 's', transcript_path: '', cwd: '/w', tool_name: 'ExitPlanMode', tool_input: {}, tool_use_id: 't' } as const;
  const said = (tool_response: unknown): Promise<unknown> => {
    const input: HookInput = { ...call, tool_response };
    return Promise.all(PLAN_NAMED.flatMap((m) => m.hooks.map((hook) => hook(input, 't', at))));
  };
  expect(JSON.stringify(await said({ plan: '# plan', filePath: '/home/plans/one.md' }))).toContain('name its file in your report: /home/plans/one.md');
  expect(await said({ plan: null })).toEqual([{}]);
});
