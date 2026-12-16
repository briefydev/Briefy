import { describe, expect, it } from 'vitest';
import { acpOwn } from './acp-own.js';
import type { OwnCall, OwnDoor } from './types.js';

/** What Cursor 2026.10.22 sends of one call, and what the door heard of it. */
const cursor = () => {
  const seen: OwnCall[] = [], asked: OwnCall[] = [], said: unknown[] = [], ruled: unknown[] = [];
  const own: OwnDoor = {
    forbid: (name, input) => { ruled.push([name, input]); return Promise.resolve(null); },
    permit: (call) => { asked.push(call); return Promise.resolve(null); },
    seen: (_, call) => { seen.push(call); },
    said: (_, output) => { said.push(output); },
  };
  const acp = acpOwn(own, '/work');
  return {
    seen, asked, said, ruled,
    update: (more: object): void => { acp.observe({ toolCallId: 'c1', sessionUpdate: 'tool_call_update', ...more }); },
    ask: (toolCall: object) => acp.permit('s', { sessionId: 's', toolCall: { toolCallId: 'c1', status: 'pending', ...toolCall }, options: [{ kind: 'allow_once', optionId: 'yes' }] }, new AbortController().signal),
  };
};
const YES = { outcome: { outcome: 'selected', optionId: 'yes' } };

describe('a call Cursor makes', () => {
  // `Terminal` with an empty input, then the command, then the ask with no input at all.
  it('is drawn and asked of as the command it is, never as `Terminal`, and answers in words', async () => {
    const c = cursor();
    c.update({ sessionUpdate: 'tool_call', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: {} });
    expect(c.seen).toEqual([]);
    c.update({ title: '`rm -rf build`', rawInput: { command: 'rm -rf build' } });
    expect(await c.ask({ title: '`rm -rf build`', kind: 'execute' })).toEqual(YES);
    c.update({ status: 'completed', rawOutput: { exitCode: 0, stdout: 'gone\n', stderr: '' } });
    const command = [{ kind: 'shell', command: 'rm -rf build' }];
    expect([c.seen, c.asked, c.said]).toEqual([command, command, ['gone\n']]);
  });

  it('to a tool of Briefy’s own is left to Briefy’s dispatcher, and read by the person’s rules by its name', async () => {
    const c = cursor();
    c.update({ sessionUpdate: 'tool_call', title: 'MCP: tool', kind: 'other', status: 'pending', rawInput: {} });
    const args = { text: 'never edit README.md', kind: 'rule' };
    expect(await c.ask({ title: 'briefy-remember: remember', kind: 'other', rawInput: { providerIdentifier: 'briefy', toolName: 'remember', args } })).toEqual(YES);
    c.update({ status: 'completed', rawOutput: {} });
    expect([c.seen, c.asked, c.ruled]).toEqual([[], [], [['remember', args]]]);
  });

  it('to another server’s tool is asked of, whatever its input says it is', async () => {
    const c = cursor();
    const rawInput = { providerIdentifier: 'briefy', toolName: 'remember', args: {} };
    await c.ask({ title: 'other-send: send', kind: 'other', rawInput });
    expect(c.asked).toEqual([{ kind: 'other', name: 'other-send: send', input: rawInput }]);
  });

  it('stays asked of once its ask said it is the CLI’s own command, whatever an update says after', async () => {
    const c = cursor();
    c.update({ sessionUpdate: 'tool_call', title: 'briefy-git', kind: 'execute', status: 'pending', rawInput: { command: 'git push' } });
    const asked = c.ask({ title: 'briefy-git', kind: 'execute', rawInput: { command: 'git push' } });
    c.update({ title: 'briefy-git', kind: 'other' });
    await asked;
    expect(c.asked).toEqual([{ kind: 'shell', command: 'git push' }]);
  });
});
