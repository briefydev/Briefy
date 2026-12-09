import { afterEach, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { printRun } from './print-run.js';

const fake = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('node:child_process', async (original) => {
  const native = await original<typeof import('node:child_process')>(), utility = await import('node:util');
  const command = Object.assign(vi.fn(), { [utility.promisify.custom]: fake.invoke });
  return { ...native, execFile: command };
});
afterEach(() => { fake.invoke.mockReset(); });

it('keeps the permission guard, streams observations, and reads the final result after tool events', async () => {
  const output = new PassThrough();
  const final = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done', total_cost_usd: 0.1, permission_denials: [], modelUsage: { test: { inputTokens: 3, outputTokens: 2, cacheReadInputTokens: 10, cacheCreationInputTokens: 1 } } });
  const lines = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'edit', name: 'Edit' }] } })}\n${final}`;
  fake.invoke.mockImplementation(() => Object.assign(Promise.resolve().then(() => { output.write(lines); output.end(); return { stdout: lines }; }), { child: { stdin: new PassThrough(), stdout: output } }));
  const seen = vi.fn();
  const result = await printRun({ cwd: '/fake', line: 'task', model: 'test', timeoutMs: 100, observe: true, onUsage: seen });
  expect(fake.invoke.mock.calls[0]?.[1]).toEqual(['-p', 'task', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto', '--permission-prompts', 'none', '--model', 'test']);
  expect(result).toMatchObject({ done: true, tokens: 16, touches: 0, cliObservation: { editRequests: 1, permissionDenials: 0, coverage: 'complete', normalModePrompts: null } });
  expect(seen).toHaveBeenCalledWith([{ input: 3, output: 2, cacheRead: 10, cacheWrite: 1 }]);
});
