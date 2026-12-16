import { describe, expect, it } from 'vitest';
import { acpOwn } from './acp-own.js';
import type { OwnCall, OwnDoor } from './types.js';

describe('a command Cursor runs', () => {
  // Read off Cursor 2026.10.22: `Terminal` with an empty input, then the command, then the ask with no input at all.
  it('is drawn and asked of as the command it is, never as `Terminal`', async () => {
    const seen: OwnCall[] = [], asked: OwnCall[] = [], said: string[] = [];
    const own: Pick<OwnDoor, 'forbid' | 'permit' | 'seen' | 'said'> = {
      forbid: () => Promise.resolve(null),
      permit: (call) => { asked.push(call); return Promise.resolve(null); },
      seen: (_, call) => { seen.push(call); },
      said: (id) => { said.push(id); },
    };
    const acp = acpOwn(own, '/work');
    const update = (more: object): void => { acp.observe({ toolCallId: 'c1', sessionUpdate: 'tool_call_update', ...more }); };
    update({ sessionUpdate: 'tool_call', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: {} });
    expect(seen).toEqual([]);
    update({ title: '`rm -rf build`', rawInput: { command: 'rm -rf build' } });
    const ask = { sessionId: 's', toolCall: { toolCallId: 'c1', title: '`rm -rf build`', kind: 'execute', status: 'pending' }, options: [{ kind: 'allow_once', optionId: 'yes' }] };
    expect(await acp.permit('s', ask, new AbortController().signal)).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
    update({ status: 'completed', rawOutput: { exitCode: 0 } });
    const command = [{ kind: 'shell', command: 'rm -rf build' }];
    expect([seen, asked, said]).toEqual([command, command, ['c1']]);
  });
});
