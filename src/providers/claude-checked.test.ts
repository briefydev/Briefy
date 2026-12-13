import type { SDKMessage, StopHookInput } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { doneChecked, factOf, testsDue, type Checking, type Ran, type Step } from './claude-checked.js';
import { claudeControls } from './claude-controls.js';
import { wholeHarness } from './claude-own.js';
import { heardDoor } from './own-fixture.js';

const NPM = { name: 'test', run: 'npm run -s test' };
const edit = (path: string): Step => ({ kind: 'edit', path });
const shell = (command: string): Step => ({ kind: 'shell', command });

describe('testsDue', () => {
  it('runs the declared check after a code change no line running it followed', () => {
    expect(testsDue([edit('src/a.ts')], [NPM])).toBe('npm run -s test');
    expect(testsDue([shell('npm run -s test'), edit('src/a.ts'), shell('ls')], [NPM])).toBe('npm run -s test');
  });

  // Briefy guesses no check from a command's words: only a line holding the declared check's own command ran it.
  it('skips with no declared check, a change to docs, media or data alone, or the check’s command after the last change', () => {
    expect(testsDue([edit('src/a.ts')], [])).toBeNull();
    expect(testsDue([edit('README.md'), edit('cut.mp4'), edit('data.csv'), shell('ls')], [NPM])).toBeNull();
    expect(testsDue([edit('src/a.ts'), shell('npm run -s test -- src/a.test.ts')], [NPM])).toBeNull();
    expect(testsDue([edit('src/a.ts'), shell('bun --bun node_modules/vitest/vitest.mjs run src/a.test.ts')], [NPM])).toBe('npm run -s test');
    expect(testsDue([shell('pytest'), edit('calc.py')], [{ name: 'pytest', run: 'python3 -m pytest' }])).toBe('python3 -m pytest');
  });

  it('keeps to a declared check’s covers, and runs the one whose scoped form takes {tests} first', () => {
    expect(testsDue([edit('scripts/x.sh')], [{ ...NPM, covers: ['src/**'] }])).toBeNull();
    expect(testsDue([edit('src/x.ts')], [{ ...NPM, covers: ['src/**'] }])).toBe('npm run -s test');
    const lint = { name: 'lint', run: 'npm run -s lint' };
    expect(testsDue([edit('src/x.ts')], [lint, { ...NPM, scoped: 'npx vitest run {tests}' }])).toBe('npm run -s test');
    expect(testsDue([edit('src/x.ts')], [lint, { ...NPM, covers: ['src/**'] }])).toBe('npm run -s test');
    expect(testsDue([edit('src/x.ts')], [lint, NPM])).toBe('npm run -s lint');
  });

  it('says the count a runner printed', () => {
    expect(factOf('npm test', { ok: true, output: ' Tests  12 passed (12)' })).toBe('tests: 12 passed (npm test)');
    expect(factOf('npm test', { ok: false, output: 'boom' })).toBe('tests: failed (npm test)');
  });
});

const wrote = (id: string, name: string, input: unknown): SDKMessage => ({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name, input }] } } as unknown as SDKMessage);
const answered = (id: string, o: { readonly failed?: true } = {}): SDKMessage => ({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: o.failed === true }] } } as unknown as SDKMessage);
const FIRST: StopHookInput = { hook_event_name: 'Stop', session_id: 's', transcript_path: '/t', cwd: '/repo', stop_hook_active: false };
const AGAIN: StopHookInput = { ...FIRST, stop_hook_active: true };

/** A runner that answers each run from a list, counting the runs and the folders asked. */
const faked = (results: readonly Ran[]): Checking & { readonly runs: string[]; readonly asked: string[] } => {
  const runs: string[] = [];
  const asked: string[] = [];
  return {
    runs,
    asked,
    known: (cwd) => { asked.push(cwd); return Promise.resolve([NPM]); },
    run: (_cwd, command) => { runs.push(command); return Promise.resolve(results[runs.length - 1] ?? null); },
  };
};

const editedIn = (heard: (m: SDKMessage) => void, id: string, path = '/repo/src/a.ts'): void => {
  heard(wrote(id, 'Edit', { file_path: path, old_string: 'a', new_string: 'b' }));
  heard(answered(id));
};

describe('doneChecked', () => {
  it('blocks the stop once with the failing output, then lets it end', async () => {
    const { h, door } = heardDoor();
    const checking = faked([{ ok: false, output: 'FAIL src/a.test.ts\nexpected 1, got 2' }, { ok: false, output: 'still red' }]);
    const checked = doneChecked(door, '/repo', checking);
    editedIn(checked.heard, 'e1');
    const first = await checked.stop(FIRST, undefined, { signal: AbortSignal.timeout(1000) });
    expect(first).toMatchObject({ decision: 'block' });
    expect(JSON.stringify(first)).toContain('expected 1, got 2');
    editedIn(checked.heard, 'e2');
    expect(await checked.stop(AGAIN, undefined, { signal: AbortSignal.timeout(1000) })).toEqual({});
    expect(checking.runs).toEqual(['npm run -s test', 'npm run -s test']);
    expect(h.said).toHaveLength(2);
    expect(h.said[0]).toContain('tests: failed (npm run -s test)');
  });

  // A turn the harness ends on its bookkeeping hears no Stop (CLI 2.1.335): the same settling, once a turn.
  it('settles before a turn the harness ends: one failure goes back, a second is drawn only, a new turn may send again', async () => {
    const { door } = heardDoor();
    const checking = faked([{ ok: false, output: 'expected 1, got 2' }, { ok: false, output: 'still red' }, { ok: false, output: 'red again' }]);
    const checked = doneChecked(door, '/repo', checking);
    editedIn(checked.heard, 'x1');
    expect(await checked.beforeEnd()).toContain('expected 1, got 2');
    editedIn(checked.heard, 'x2');
    expect(await checked.beforeEnd()).toBeNull();
    checked.began();
    editedIn(checked.heard, 'x3');
    expect(await checked.beforeEnd()).toContain('red again');
    // A turn stopped by Esc leaves its edits behind; the next turn starts with none to test.
    editedIn(checked.heard, 'x4');
    checked.began();
    expect([await checked.beforeEnd(), checking.runs]).toEqual([null, ['npm run -s test', 'npm run -s test', 'npm run -s test']]);
  });

  it('ends a passing turn with one shell row and its fact', async () => {
    const { h, door } = heardDoor();
    const checking = faked([{ ok: true, output: 'Tests  3 passed' }]);
    const checked = doneChecked(door, '/repo', checking);
    editedIn(checked.heard, 'e1');
    expect(await checked.stop(FIRST, undefined, { signal: AbortSignal.timeout(1000) })).toEqual({});
    expect(h.seen).toHaveLength(1);
    expect(h.said[0]).toContain('"tests: 3 passed (npm run -s test)" false');
  });

  it('costs nothing for a refused edit, a file outside the folder, docs alone, or a turn that ran its tests', async () => {
    const { h, door } = heardDoor();
    const checking = faked([]);
    const checked = doneChecked(door, '/repo', checking);
    checked.heard(wrote('x', 'Edit', { file_path: '/repo/src/a.ts' }));
    checked.heard(answered('x', { failed: true }));
    editedIn(checked.heard, 'o', '/elsewhere/b.ts');
    editedIn(checked.heard, 'd', '/repo/README.md');
    await checked.stop(FIRST, undefined, { signal: AbortSignal.timeout(1000) });
    editedIn(checked.heard, 'e');
    checked.heard(wrote('t', 'mcp__briefy__shell', { command: 'npm run -s test' }));
    checked.heard(answered('t', { failed: true }));
    await checked.stop(FIRST, undefined, { signal: AbortSignal.timeout(1000) });
    expect(checking.asked).toEqual(['/repo']);
    expect(checking.runs).toEqual([]);
    expect(h.seen).toEqual([]);
  });

  // Only PreToolUse reached the installed CLI until 2026-12-03: the after-call hooks (the bookkeeping's end, an edit's
  // measures) and this Stop never ran on it.
  it('is the harness’s Stop hook, forwarded with its after-call hooks to the installed CLI under their own ids', () => {
    const { door } = heardDoor();
    const { options } = wholeHarness(door, '', '/repo');
    expect(options.hooks?.Stop?.[0]?.hooks).toHaveLength(1);
    const ids = (event: string, o: Parameters<typeof claudeControls>[0]): readonly string[] => Object.keys(claudeControls(o).hooks?.[event]?.[0]?.callbacks ?? {});
    expect([ids('Stop', options), ids('PostToolUse', options)]).toEqual([['Stop-0-0'], ['PostToolUse-0-0', 'PostToolUse-0-1']]);
    expect([ids('Stop', {}), ids('PostToolUse', {})]).toEqual([[], []]);
  });
});
