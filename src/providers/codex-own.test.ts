// Codex's own harness behind Briefy's dial (task row 99), as codex 0.160 asks: every command with its own reading of it,
// and every file change after its item has started with its paths. A command made only of reads runs silently, the
// never-rules bind on every call, and a file is shown and kept before its change is let through.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { Notice } from './codex-app.js';
import { codexHarness } from './codex-own.js';
import { checkoutDoor, heardDoor } from './own-fixture.js';

const command = (actions: readonly Record<string, unknown>[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({ threadId: 't', itemId: 'c', kind: 'command', command: '/bin/zsh -lc …', commandActions: actions, ...extra });
const notice = (method: string, item: Record<string, unknown>): Notice => ({ method, params: { threadId: 't', item } });

describe('codexHarness', () => {
  // The owner, 2026-11-30 (D1/D2, de010170): a checkout edit is the dial's to decide on every route (`tools/own.ts
  // ownRefusal`), as `claude-own.test.ts` says; this dial allows everything, so the edits and the commands pass.
  it('puts checkout changes, commands and reads to the dial, which here allows everything', async () => {
    const { dir, door } = checkoutDoor();
    const { answer, observe } = codexHarness(door, dir);
    observe(notice('item/started', { type: 'fileChange', id: 'f1', changes: [{ path: join(dir, 'new.ts'), kind: { type: 'add' }, diff: '+made here' }], status: 'inProgress' }));
    expect(await answer('item/fileChange/requestApproval', { itemId: 'f1' })).toEqual({ decision: 'accept' });
    observe(notice('item/started', { type: 'fileChange', id: 'f2', changes: [{ path: join(dir, '..', 'plain.txt'), kind: { type: 'update', move_path: join(dir, 'moved.ts') } }], status: 'inProgress' }));
    expect(await answer('item/fileChange/requestApproval', { itemId: 'f2' })).toEqual({ decision: 'accept' });
    expect(await answer('item/commandExecution/requestApproval', command([{ type: 'unknown', command: 'git commit -am one' }]))).toEqual({ decision: 'accept' });
    expect(await answer('item/commandExecution/requestApproval', command([{ type: 'read', path: join(dir, 'a.ts'), command: 'cat a.ts' }]))).toEqual({ decision: 'accept' });
  });

  it('runs a command made only of reads silently, puts any other to the dial, and lets the never-rules refuse first', async () => {
    const { h, door } = heardDoor();
    const { answer } = codexHarness(door, '/r');
    const ask = 'item/commandExecution/requestApproval';
    expect(await answer(ask, command([{ type: 'read', command: 'cat README.md', name: 'README.md', path: '/r/README.md' }, { type: 'listFiles', command: 'ls', path: null }]))).toEqual({ decision: 'accept' });
    expect(await answer(ask, command([{ type: 'unknown', command: 'touch made.txt' }]))).toEqual({ decision: 'decline' });
    expect(await answer(ask, command([{ type: 'read', command: 'cat .env', name: '.env', path: '/r/.env' }]))).toEqual({ decision: 'decline' });
    expect(h.permitted).toEqual([{ kind: 'read', path: '/r/README.md' }, { kind: 'read', path: '.' }, { kind: 'shell', command: 'touch made.txt' }]);
    // A request it does not know is refused by the process's own answer, never guessed at.
    expect(await answer('item/permissions/requestApproval', { threadId: 't' })).toBeNull();
  });

  it('says on a refused command’s row why it was refused', async () => {
    const { h, door } = heardDoor();
    const { answer, observe } = codexHarness(door, '/r');
    await answer('item/commandExecution/requestApproval', command([{ type: 'read', command: 'cat .env', name: '.env', path: '/r/.env' }]));
    observe(notice('item/completed', { type: 'commandExecution', id: 'c', command: 'cat .env', aggregatedOutput: null, exitCode: null, status: 'declined' }));
    expect(h.said).toEqual([expect.stringMatching(/^c ".+" true$/u)]);
  });

  it('shows a file change from its start, puts each of its files to the dial, and says how it ended', async () => {
    const { h, door } = heardDoor();
    const { answer, observe } = codexHarness(door, '/r');
    const change = { type: 'fileChange', id: 'f1', changes: [{ path: '/r/README.md', kind: { type: 'update', move_path: null }, diff: '+hello' }], status: 'inProgress' };
    observe(notice('item/started', change));
    expect(await answer('item/fileChange/requestApproval', { threadId: 't', itemId: 'f1' })).toEqual({ decision: 'accept' });
    observe(notice('item/completed', { ...change, status: 'completed' }));
    expect(h.permitted).toEqual([{ kind: 'edit', path: '/r/README.md' }]);
    expect(h.seen).toEqual(['f1:0 edit edit {"path":"README.md"}']);
    // Its row says what the change put in and took out (task row 100), where it said the item's `completed`.
    expect(h.said).toEqual(['f1:0 {"added":1,"removed":0} false']);
    // An ask for a change whose start was never heard has no files to show the dial: it is declined, not guessed.
    expect(await answer('item/fileChange/requestApproval', { threadId: 't', itemId: 'f9' })).toEqual({ decision: 'decline' });
  });

  it('shows a command as the person typed it and a failed one as failed, and a web search once it is done', () => {
    const { h, door } = heardDoor();
    const { observe } = codexHarness(door, '/r');
    const run = { type: 'commandExecution', id: 'c1', command: "/bin/zsh -lc 'npm test'", commandActions: [{ type: 'unknown', command: 'npm test' }], status: 'inProgress' };
    observe(notice('item/started', run));
    observe(notice('item/completed', { ...run, status: 'completed', exitCode: 1, aggregatedOutput: '1 failed' }));
    observe(notice('item/started', { type: 'webSearch', id: 'w1', query: '' }));
    observe(notice('item/completed', { type: 'webSearch', id: 'w1', query: 'bun test runner' }));
    expect(h.seen).toEqual(['c1 shell shell {"command":"npm test"}', 'w1 other web {"query":"bun test runner"}']);
    expect(h.said).toEqual(['c1 "1 failed" true', 'w1 "bun test runner" false']);
  });
});
