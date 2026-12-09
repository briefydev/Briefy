import { describe, expect, it } from 'vitest';
import { cliObserver } from './print-observation.js';

const toolLine = JSON.stringify({ type: 'assistant', message: { content: ['Edit', 'Bash', 'AskUserQuestion'].map((name) => ({ type: 'tool_use', id: name, name, input: { private: 'do not retain' } })) } });
const quotaLine = (status: string) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status } });
const resultLine = JSON.stringify({ type: 'result', permission_denials: [{ tool: 'Bash' }] });

describe('CLI observations', () => {
  it('separates observed denials and possible approvals from unknown normal-mode prompts', () => {
    const read = cliObserver();
    read.hear(toolLine, 1); read.hear(toolLine, 2); read.hear(resultLine, 3);
    const out = read.finish(4);
    expect(out).toMatchObject({ permissionDenials: 1, normalModePrompts: null, editRequests: 1, commandRequests: 1, questionRequests: 1, coverage: 'complete', guard: 'enforced' });
    expect(JSON.stringify(out)).not.toContain('private');
  });
  it('records manual-mode denials, and unknown rather than zero without a final result', () => {
    const read = cliObserver('manual');
    expect(read.finish(0)).toMatchObject({ permissionDenials: null, normalModePrompts: null, coverage: 'partial' });
    read.hear(resultLine, 1);
    expect(read.finish(2).normalModePrompts).toBe(1);
  });
  it('keeps a repeated quota signal as one interval and caps an open wait at the batch end', () => {
    const read = cliObserver();
    for (const at of [1000, 2000]) read.hear(quotaLine('rejected'), at);
    read.hear(quotaLine('allowed'), 5000); read.hear(quotaLine('rejected'), 6000);
    expect(read.finish(8000).waits).toEqual([
      { kind: 'quota', from: 1000, to: 5000, seconds: 4, open: false },
      { kind: 'quota', from: 6000, to: 8000, seconds: 2, open: true },
    ]);
  });
});
