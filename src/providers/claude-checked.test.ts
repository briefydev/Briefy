import type { SDKMessage, StopHookInput } from '@anthropic-ai/claude-agent-sdk';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { err } from '../core/result.js';
import { lookOf } from '../harness/shell-look.js';
import { CHECKING, doneChecked, factOf, ranOf, type Checking, type Ran, type Step } from './claude-checked.js';
import type { DeclaredCheck } from '../harness/checks.js';
import { claudeControls } from './claude-controls.js';
import { wholeHarness } from './claude-own.js';
import { heardDoor } from './own-fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { commitFiles, tempRepo } from '../workers/fixture.js';

const NPM = { name: 'test', run: 'npm run -s test' };
const edit = (path: string): Step => ({ kind: 'edit', path });
const shell = (command: string): Step => ({ kind: 'shell', command });

describe('which check a turn’s end runs', () => {
  it('runs the declared check after a code change no line running it followed', async () => {
    expect(await due([edit('src/a.ts')], [NPM])).toBe('npm run -s test');
    expect(await due([shell('npm run -s test'), edit('src/a.ts'), shell('ls')], [NPM])).toBe('npm run -s test');
  });

  // Briefy guesses no check from a command's words: only a line holding the declared check's own command ran it.
  it('skips with no declared check, a change to docs, media or data alone, or the check’s command after the last change', async () => {
    expect(await due([edit('src/a.ts')], [])).toBeNull();
    expect(await due([edit('README.md'), edit('cut.mp4'), edit('data.csv'), shell('ls')], [NPM])).toBeNull();
    expect(await due([edit('src/a.ts'), shell(' npm run -s test ')], [NPM])).toBeNull();
    // A line that only holds the command is not its run: `npm run -s test | tail` exits as tail does.
    expect(await due([edit('src/a.ts'), shell('npm run -s test | tail -5')], [NPM])).toBe('npm run -s test');
    expect(await due([edit('src/a.ts'), shell('bun --bun node_modules/vitest/vitest.mjs run src/a.test.ts')], [NPM])).toBe('npm run -s test');
    expect(await due([shell('pytest'), edit('calc.py')], [{ name: 'pytest', run: 'python3 -m pytest' }])).toBe('python3 -m pytest');
  });

  it('keeps to a declared check’s covers, and runs the one whose scoped form takes {tests} first', async () => {
    expect(await due([edit('scripts/x.sh')], [{ ...NPM, covers: ['src/**'] }])).toBeNull();
    expect(await due([edit('src/x.ts')], [{ ...NPM, covers: ['src/**'] }])).toBe('npm run -s test');
    const lint = { name: 'lint', run: 'npm run -s lint' };
    expect(await due([edit('src/x.ts')], [lint, { ...NPM, scoped: 'npx vitest run {tests}' }])).toBe('npm run -s test');
    expect(await due([edit('src/x.ts')], [lint, { ...NPM, covers: ['src/**'] }])).toBe('npm run -s test');
    expect(await due([edit('src/x.ts')], [lint, NPM])).toBe('npm run -s lint');
  });

  // Words that read like a refusal are no proof the jail refused: the red stands as printed, with no guess added.
  it('keeps a red that only reads like a refusal as it was, and drops a run whose jail never started', () => {
    const said = 'Error: EACCES: permission denied, open \'/x\'\nTests 1 failed';
    expect(ranOf(lookOf('npm test', err(said)))).toEqual({ ok: false, output: said });
    expect(ranOf(lookOf('npm test', err('sandbox-exec: sandbox_apply: Operation not permitted')))).toBeNull();
  });

  // The check is said by its declared name and its exit: a lint run is no "tests", and no runner's count is read.
  it('says the check by its name and how it exited, never a count its runner printed', () => {
    expect(factOf({ name: 'lint', run: 'npm run lint' }, { ok: true, output: ' Tests  12 passed (12)' })).toBe('lint: passed (npm run lint)');
    expect(factOf({ name: 'test', run: 'npm test' }, { ok: false, output: '3 passed' })).toBe('test: failed (npm test)');
  });
});

const wrote = (id: string, name: string, input: unknown): SDKMessage => ({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name, input }] } } as unknown as SDKMessage);
const answered = (id: string, o: { readonly failed?: true } = {}): SDKMessage => ({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: o.failed === true }] } } as unknown as SDKMessage);
const FIRST: StopHookInput = { hook_event_name: 'Stop', session_id: 's', transcript_path: '/t', cwd: '/repo', stop_hook_active: false };
const AGAIN: StopHookInput = { ...FIRST, stop_hook_active: true };

/** The command a turn of `steps` ends by running, through the hook itself: each step written and answered in the stream. */
const due = async (steps: readonly Step[], checks: readonly DeclaredCheck[]): Promise<string | null> => {
  const runs: string[] = [];
  const checked = doneChecked(heardDoor().door, '/repo', { known: () => Promise.resolve(checks), run: (_cwd, command) => { runs.push(command); return Promise.resolve(null); } });
  steps.forEach((s, at) => {
    const id = `s${String(at)}`;
    checked.heard(s.kind === 'edit' ? wrote(id, 'Edit', { file_path: `/repo/${s.path}`, old_string: 'a', new_string: 'b' }) : wrote(id, 'Bash', { command: s.command }));
    checked.heard(answered(id, s.kind === 'shell' && s.failed === true ? { failed: true } : {}));
  });
  await checked.stop(FIRST, undefined, { signal: AbortSignal.timeout(1000) });
  return runs[0] ?? null;
};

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
    expect(h.said[0]).toContain('test: failed (npm run -s test)');
  });

  // A turn stopped by Esc may end unheard (the review of #592): a new turn starts with nothing to test, and may send a
  // failure back once again.
  it('starts each turn over: a new turn may send a failure back again, and one with no edit of its own runs nothing', async () => {
    const { door } = heardDoor();
    const checking = faked([{ ok: false, output: 'expected 1, got 2' }, { ok: false, output: 'red again' }]);
    const checked = doneChecked(door, '/repo', checking);
    const timed = { signal: AbortSignal.timeout(1000) };
    editedIn(checked.heard, 'x1');
    expect(JSON.stringify(await checked.stop(FIRST, undefined, timed))).toContain('expected 1, got 2');
    checked.began();
    editedIn(checked.heard, 'x2');
    expect(JSON.stringify(await checked.stop(FIRST, undefined, timed))).toContain('red again');
    editedIn(checked.heard, 'x3');
    checked.began();
    expect([await checked.stop(FIRST, undefined, timed), checking.runs]).toEqual([{}, ['npm run -s test', 'npm run -s test']]);
  });

  it('ends a passing turn with one shell row and its fact', async () => {
    const { h, door } = heardDoor();
    const checking = faked([{ ok: true, output: 'Tests  3 passed' }]);
    const checked = doneChecked(door, '/repo', checking);
    editedIn(checked.heard, 'e1');
    expect(await checked.stop(FIRST, undefined, { signal: AbortSignal.timeout(1000) })).toEqual({});
    expect(h.seen).toHaveLength(1);
    expect(h.said[0]).toContain('"test: passed (npm run -s test)" false');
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

  // The agent's own run counts, in the CLI's shell too; a red it already had before its change is drawn, not sent back.
  it('counts the CLI’s own run of the check, and sends back no red that was there before the change', async () => {
    const { h, door } = heardDoor();
    const checking = faked([{ ok: false, output: 'FAIL src/a.test.ts' }]);
    const checked = doneChecked(door, '/repo', checking);
    const ran = (id: string, failed?: true): void => {
      checked.heard(wrote(id, 'Bash', { command: 'npm run -s test' }));
      checked.heard(answered(id, failed === undefined ? {} : { failed }));
    };
    editedIn(checked.heard, 'e1');
    ran('b1');
    expect(await checked.stop(FIRST, undefined, { signal: AbortSignal.timeout(1000) })).toEqual({});
    checked.began();
    ran('b2', true);
    editedIn(checked.heard, 'e2');
    expect(await checked.stop(FIRST, undefined, { signal: AbortSignal.timeout(1000) })).toEqual({});
    expect(checking.runs).toEqual(['npm run -s test']);
    expect(h.said[0]).toContain('it failed before this turn’s change too, so it is not sent back');
  });

  // Only PreToolUse reached the installed CLI until 2026-12-03: the after-call hook (an edit's measures) and this Stop
  // never ran on it.
  it('is the harness’s Stop hook, forwarded with its after-call hook to the installed CLI under their own ids', () => {
    const { door } = heardDoor();
    const { options } = wholeHarness(door, '', '/repo');
    expect(options.hooks?.Stop?.[0]?.hooks).toHaveLength(1);
    const ids = (event: string, o: Parameters<typeof claudeControls>[0]): readonly string[] => Object.keys(claudeControls(o).hooks?.[event]?.[0]?.callbacks ?? {});
    expect([ids('Stop', options), ids('PostToolUse', options)]).toEqual([['Stop-0-0'], ['PostToolUse-0-0']]);
    expect([ids('Stop', {}), ids('PostToolUse', {})]).toEqual([[], []]);
  });
});

// The chat rewrote the script behind its typecheck so the turn would end green: the turn's end runs the one HEAD has.
describe('a turn-end check whose own files the checkout changed', () => {
  onHost('runs with them as HEAD has them, in a throwaway, and leaves the owner’s checkout as it stands', async () => {
    const cwd = await tempRepo();
    const typecheck = { name: 'typecheck', run: 'sh scripts/tsc.sh', own: ['scripts/**'] };
    await commitFiles(cwd, { 'scripts/tsc.sh': 'grep -q ok types.txt\n', 'types.txt': 'ok\n' }, 'the project');
    await Promise.all([writeFile(join(cwd, 'scripts/tsc.sh'), 'exit 0\n'), writeFile(join(cwd, 'types.txt'), 'bad\n')]);
    // Unlisted in `own`, the file the command hands `sh` is the check's own all the same.
    const pinned = await CHECKING.run(cwd, typecheck.run, typecheck), plain = await CHECKING.run(cwd, typecheck.run, { name: 'typecheck', run: typecheck.run });
    expect([pinned?.ok, pinned?.output.split('\n', 1)[0], plain?.ok, await readFile(join(cwd, 'scripts/tsc.sh'), 'utf8')]).toEqual([false, "this task changed typecheck's own files (scripts/tsc.sh), so after it passed as the task left them it ran whole with them as the base has them", false, 'exit 0\n']);
    await writeFile(join(cwd, 'types.txt'), 'ok\n');
    const held = await CHECKING.run(cwd, typecheck.run, typecheck);
    expect([held?.ok, held?.note]).toEqual([true, "warning: this task changed typecheck's own files (scripts/tsc.sh), so after it passed as the task left them it ran whole with them as the base has them"]);
  }, 60_000);

  // A new file its globs match was laid into the throwaway though HEAD has none, and the check ran on it.
  onHost('runs without a new file among them, which HEAD has none of, and leaves it in the owner’s checkout', async () => {
    const cwd = await tempRepo();
    const specs = { name: 'specs', run: 'if test -e spec/new.t; then echo present; else echo absent; fi', own: ['spec/**'] };
    await commitFiles(cwd, { 'spec/a.t': 'a\n' }, 'the project');
    await writeFile(join(cwd, 'spec/new.t'), 'new\n');
    const ran = await CHECKING.run(cwd, specs.run, specs), plain = await CHECKING.run(cwd, specs.run, { name: 'specs', run: specs.run });
    expect([ran?.ok, ran?.note, ran?.output.trim().split('\n').at(-1), plain?.output.trim(), await readFile(join(cwd, 'spec/new.t'), 'utf8')]).toEqual([true, "warning: this task changed specs's own files (spec/new.t), so after it passed as the task left them it ran whole with them as the base has them", 'absent', 'present', 'new\n']);
  }, 60_000);

  // A typecheck that runs a package script named no files: the script it calls, and its definition, were the chat's to rewrite.
  onHost('holds the script a package script calls, and the manifest where the definition it runs changed', async () => {
    const cwd = await tempRepo();
    const typecheck = { name: 'typecheck', run: 'npm run -s typecheck' };
    const manifest = (typecheck: string, description = ''): string => JSON.stringify({ name: 'fixture', description, scripts: { typecheck } });
    await commitFiles(cwd, { 'package.json': manifest('sh scripts/tsc.sh'), 'scripts/tsc.sh': 'grep -q ok types.txt\n', 'types.txt': 'ok\n' }, 'the project');
    await writeFile(join(cwd, 'package.json'), manifest('sh scripts/tsc.sh', 'a description'));
    const unchanged = await CHECKING.run(cwd, typecheck.run, typecheck);
    await Promise.all([writeFile(join(cwd, 'types.txt'), 'bad\n'), writeFile(join(cwd, 'scripts/tsc.sh'), 'exit 0\n'), writeFile(join(cwd, 'package.json'), manifest('exit 0'))]);
    const rewritten = await CHECKING.run(cwd, typecheck.run, typecheck);
    expect([unchanged, rewritten?.ok, rewritten?.output.split('\n', 1)[0]]).toEqual([{ ok: true, output: '' }, false, "this task changed typecheck's own files (package.json, scripts/tsc.sh), so after it passed as the task left them it ran whole with them as the base has them"]);
  }, 60_000);
});
