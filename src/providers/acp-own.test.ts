import { describe, expect, it } from 'vitest';
import { acpOwn } from './acp-own.js';
import type { OwnCall, OwnDoor } from './types.js';

/** What Cursor 2026.10.22 sends of one call, and what the door heard of it. */
const cursor = () => {
  const seen: OwnCall[] = [], asked: OwnCall[] = [], said: unknown[] = [], ruled: unknown[] = [], failed: boolean[] = [], refused: unknown[] = [];
  const own: OwnDoor = {
    forbid: (name, input) => { ruled.push([name, input]); return Promise.resolve(null); },
    permit: (call) => { asked.push(call); return Promise.resolve(call.kind === 'shell' && call.command === 'git push' ? 'denied by user: shell' : null); },
    seen: (_, call) => { seen.push(call); },
    said: (_, output, no, unrun) => { said.push(output); failed.push(no); refused.push(unrun); },
  };
  const acp = acpOwn(own, '/work');
  return {
    seen, asked, said, ruled, failed, refused,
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

  it('that deletes or moves a file is asked of as that, by the kind of the call and never by its title', async () => {
    const c = cursor(), at = (path: string): object => ({ locations: [{ path }] });
    for (const [toolCallId, kind, title] of [['c1', 'delete', 'Edit a.ts'], ['c2', 'move', 'Edit a.ts'], ['c3', 'edit', 'Delete a.ts']]) expect(await c.ask({ toolCallId, kind, title, ...at('/work/a.ts') })).toEqual(YES);
    const file = { kind: 'edit', path: '/work/a.ts' };
    expect(c.asked).toEqual([{ ...file, does: 'delete' }, { ...file, does: { move: '/work/a.ts' } }, file]);
  });

  it('is said to have failed where its command ended in another code than 0, though Cursor calls it completed', () => {
    const c = cursor();
    c.update({ sessionUpdate: 'tool_call', title: '`npm test`', kind: 'execute', status: 'completed', rawInput: { command: 'npm test' }, rawOutput: { exitCode: 1, stdout: '', stderr: '1 failed' } });
    expect([c.said, c.failed]).toEqual([['1 failed'], [true]]);
  });

  it('to a server’s tool answers in the words of its blocks where its raw answer is empty', () => {
    const c = cursor();
    c.update({ sessionUpdate: 'tool_call', title: 'shop-stock: stock', kind: 'other', status: 'completed', rawInput: { item: 'tea' }, rawOutput: {}, content: [{ type: 'content', content: { type: 'text', text: '3 left' } }] });
    expect([c.said, c.failed]).toEqual([['3 left'], [false]]);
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

  it('refused at the door is said as a call that never ran, and one that ran and failed is not', async () => {
    const c = cursor();
    await c.ask({ title: '`git push`', kind: 'execute', rawInput: { command: 'git push' } });
    c.update({ sessionUpdate: 'tool_call', toolCallId: 'c2', title: '`npm test`', kind: 'execute', status: 'failed', rawInput: { command: 'npm test' }, rawOutput: { exitCode: 1, stdout: '', stderr: '1 failed' } });
    expect([c.said, c.failed, c.refused]).toEqual([['denied by user: shell', '1 failed'], [true, true], [true, undefined]]);
  });
});
