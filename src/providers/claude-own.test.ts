// The chat in the CLI's whole harness (task row 99): its own tools behind Briefy's dial, its calls drawn in Briefy's
// words, the never-rules on every call, and Briefy's own tools left to Briefy's dispatcher.
import type { CanUseTool, HookCallback, HookInput } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { err, ok } from '../core/result.js';
import { askingPermits } from '../harness/dispatch.js';
import { createOwnDoor } from '../harness/own-door.js';
import { endTurn } from '../harness/turn-scratch.js';
import { toolCtx } from '../tools/fixture.js';
import { STORE_SHUT } from '../tools/sandbox.js';
import { fixtureRepo, gitIn } from '../workers/fixture.js';
import { insideJail, sandboxBuilt } from '../workers/jail-fixture.js';
import { detectJailBackend } from '../workers/jail.js';
import { ownCallOf, shownOf } from './claude-calls.js';
import { wholeHarness } from './claude-own.js';
import { checkoutDoor, heardDoor } from './own-fixture.js';
import { claudeControls } from './claude-controls.js';
import type { OwnSandbox } from './types.js';

const ask: Parameters<CanUseTool>[2] = { signal: new AbortController().signal, toolUseID: 'u0' } as Parameters<CanUseTool>[2];
const pre = (tool: string, input: Record<string, unknown>, id: string): HookInput => ({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: id, session_id: 's', transcript_path: '', cwd: '/repo' });
const run = (hook: HookCallback | undefined, input: HookInput): ReturnType<HookCallback> => hook?.(input, undefined, { signal: new AbortController().signal }) ?? Promise.resolve({});

/** The harness on the real door in `dir`, each card kept in `asked` and answered by the next of `answers`, else no. */
const askingHarness = (dir: string, asked: string[], answers: string[] = []): ReturnType<typeof wholeHarness> => {
  const ctx = { ...toolCtx(dir), ask: (text: string) => { asked.push(text); return Promise.resolve(answers.shift() ?? 'n'); } };
  return wholeHarness(createOwnDoor({ permits: askingPermits, context: () => ctx }), '', dir);
};

describe('wholeHarness', () => {
  it('has its after-call hook forwarded to the installed CLI under an id of its own', () => {
    const { options } = wholeHarness(heardDoor().door, '', '/repo');
    const ids = (o: Parameters<typeof claudeControls>[0]): readonly string[] => Object.keys(claudeControls(o).hooks?.['PostToolUse']?.[0]?.callbacks ?? {});
    expect([ids(options), ids({})]).toEqual([['PostToolUse-0-0'], []]);
  });

  it('draws a command left running as one, so its first answer is never read as how it ended', () => {
    expect(shownOf('Bash', { command: 'npm test', run_in_background: true }, '/repo')).toEqual({ name: 'shell', input: { command: 'npm test', background: true } });
  });

  // Step 4 of the shrink plan (2026-12-09): the CLI's own memory was switched off here; it is the user's settings' to say.
  it('opens on the CLI’s own prompt with Briefy’s after it, its own chosen tools, the user’s settings, and its own memory left as they have it', () => {
    const { options, hosts } = wholeHarness(heardDoor().door, 'BRIEFY PREFIX', '/repo');
    expect(options.systemPrompt).toMatchObject({ type: 'preset', preset: 'claude_code' });
    expect(JSON.stringify(options.systemPrompt)).toContain('BRIEFY PREFIX');
    expect(options.tools).toEqual(['Bash', 'Read', 'Grep', 'Glob', 'Edit', 'Write', 'NotebookEdit', 'LSP', 'WebFetch', 'WebSearch', 'Skill', 'ToolSearch', 'TaskStop', 'Agent', 'Monitor', 'ListMcpResourcesTool', 'ReadMcpResourceTool']);
    expect(options.settingSources).toEqual(['user']);
    expect(options.settings).toBeUndefined();
    // Told which memory its workers read: a rule kept in the CLI's own folder alone reaches no worker.
    expect(JSON.stringify(options.systemPrompt)).toContain('anything a worker must follow goes through your remember tool too');
    // Briefy's git beside its Bash, for what the sandbox refuses: a push, a private fetch, as the person on a card.
    expect([hosts('read_file'), hosts('search'), hosts('list_files'), hosts('edit_file'), hosts('shell'), hosts('git'), hosts('board')]).toEqual([false, false, false, false, false, true, true]);
  });

  it('lets looks and Briefy’s own tools through, and puts every other call to the dial', async () => {
    const { h, door } = heardDoor();
    const gate = wholeHarness(door, '', '/repo').options.canUseTool;
    expect(await gate?.('WebFetch', { url: 'https://example.com' }, ask)).toEqual({ behavior: 'allow', updatedInput: { url: 'https://example.com' } });
    expect(await gate?.('mcp__briefy__board', {}, { ...ask, mcpServer: { name: 'briefy', source: 'sdk' } })).toEqual({ behavior: 'allow', updatedInput: {} });
    // A server of the user's named `briefy` is not Briefy: its tool is a card like any other.
    expect(await gate?.('mcp__briefy__board', {}, { ...ask, mcpServer: { name: 'briefy', source: 'user' } })).toEqual({ behavior: 'allow', updatedInput: {} });
    expect(await gate?.('mcp__briefy__board', {}, ask)).toEqual({ behavior: 'allow', updatedInput: {} });
    expect(await gate?.('mcp__briefy__board', {}, { ...ask, mcpServer: { name: 'other', source: 'sdk' } })).toEqual({ behavior: 'allow', updatedInput: {} });
    expect(await gate?.('Bash', { command: 'touch made.txt' }, ask)).toEqual({ behavior: 'deny', message: 'denied by user: shell' });
    expect(await gate?.('Edit', { file_path: '/repo/README.md', old_string: 'a', new_string: 'b' }, ask)).toMatchObject({ behavior: 'allow' });
    expect(await gate?.('Read', { file_path: '/etc/hosts' }, ask)).toMatchObject({ behavior: 'allow' });
    expect(h.permitted).toEqual([...Array.from({ length: 3 }, () => ({ kind: 'other', name: 'mcp__briefy__board', input: {} })), { kind: 'shell', command: 'touch made.txt' }, { kind: 'edit', path: '/repo/README.md', change: { file_path: '/repo/README.md', old_string: 'a', new_string: 'b' } }, { kind: 'read', path: '/etc/hosts' }]);
  });

  it('carries CLI ownership into the existing gate and rejects malformed provenance', async () => {
    const { h, door } = heardDoor();
    const control = claudeControls(wholeHarness(door, '', '/repo').options).canUseTool;
    if (control === undefined) throw new Error('missing permission adapter');
    const request = { request_id: 'p1', tool_name: 'mcp__briefy__board', tool_use_id: 'u1', input: {} };
    for (const source of ['sdk', 'user', 'plugin', 'dynamic', 'future']) {
      expect(await control({ ...request, mcp_server: { name: 'briefy', source } }, ask.signal)).toEqual({ behavior: 'allow', updatedInput: {}, toolUseID: 'u1' });
    }
    expect(h.permitted).toEqual(Array.from({ length: 4 }, () => ({ kind: 'other', name: 'mcp__briefy__board', input: {} })));
    await expect(control({ ...request, mcp_server: { name: 'briefy' } }, ask.signal)).rejects.toThrow();
    expect(h.permitted).toHaveLength(4);
  });

  it('binds the never-rules on every call before it runs, and shows each in Briefy’s words but Briefy’s own', async () => {
    const { h, door } = heardDoor();
    const [forbid, , seen] = wholeHarness(door, '', '/repo').options.hooks?.PreToolUse?.[0]?.hooks ?? [];
    expect(await run(forbid, pre('Read', { file_path: '/repo/.env' }, 'u1'))).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'refused by Briefy: never read .env' } });
    expect(await run(forbid, pre('Read', { file_path: '/repo/a.ts' }, 'u2'))).toEqual({});
    await run(seen, pre('Grep', { pattern: 'discount' }, 'u3'));
    await run(seen, pre('Bash', { command: 'git status' }, 'u4'));
    await run(seen, pre('mcp__briefy__board', {}, 'u5'));
    await run(seen, pre('ToolSearch', { query: 'docs' }, 'u6'));
    expect(h.seen).toEqual(['u3 read search {"pattern":"discount"}', 'u4 shell shell {"command":"git status"}']);
  });

  // 2026-12-16: a folder's allow list let a publish and a read of a secret run with no card.
  it('asks for what the person answers first even where the CLI’s own settings allow it, a look too', async () => {
    const { h, door } = heardDoor();
    const { options } = wholeHarness({ ...door, asks: (_tool, input) => Promise.resolve(JSON.stringify(input).includes('public')) }, '', '/repo');
    const asks = options.hooks?.PreToolUse?.[0]?.hooks[1];
    expect(await run(asks, pre('Bash', { command: 'gh repo create x --public' }, 'p1'))).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } });
    expect(await run(asks, pre('Bash', { command: 'ls' }, 'p2'))).toEqual({});
    expect(await options.canUseTool?.('WebFetch', { url: 'https://a.example' }, ask)).toMatchObject({ behavior: 'allow' });
    expect(h.permitted).toHaveLength(0);
    await options.canUseTool?.('WebFetch', { url: 'https://public.example' }, ask);
    expect(h.permitted).toHaveLength(1);
  });

  // The owner, 2026-11-30 (D1/D2): a checkout edit goes to the dial, which here allows everything, and so does a command (2026-12-15).
  it('puts checkout edits to the dial in the callback and the always-run hook, and a native git write too', async () => {
    const { dir, door } = checkoutDoor();
    const { options } = wholeHarness(door, '', dir);
    const [forbid] = options.hooks?.PreToolUse?.[0]?.hooks ?? [];
    const input = { file_path: join(dir, 'new.ts'), content: 'made here' };
    expect(await options.canUseTool?.('Write', input, ask)).toEqual({ behavior: 'allow', updatedInput: input });
    expect(await run(forbid, pre('Write', input, 'edit'))).toEqual({});
    expect(await run(forbid, pre('Bash', { command: 'git commit -am one' }, 'commit'))).toEqual({});
    expect(await run(forbid, pre('Bash', { command: 'git status' }, 'read'))).toEqual({});
  });

  it('hears each call’s answer in the stream, and whether it failed', () => {
    const { h, door } = heardDoor();
    const { heard } = wholeHarness(door, '', '/repo');
    heard({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'ok', is_error: false }, { type: 'tool_result', tool_use_id: 'u2', content: 'denied', is_error: true }] } });
    heard({ type: 'user', parent_tool_use_id: 'sub', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u3', content: [{ type: 'text', text: 'theirs' }] }] } });
    expect(h.said).toEqual(['u1 "ok" false', 'u2 "denied" true', 'u3 "theirs" false']);
  });

  it('reads an answer’s structured twin for its one fact, never the whole of it (task row 100)', () => {
    const { h, door } = heardDoor();
    const { heard } = wholeHarness(door, '', '/repo');
    const answer = (id: string, twin: unknown, isError = false): void => {
      heard({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'words', is_error: isError }] }, tool_use_result: twin });
    };
    answer('r', { type: 'text', file: { filePath: '/repo/CLAUDE.md', content: 'x', numLines: 21, startLine: 740, totalLines: 812 } });
    answer('g1', { mode: 'content', numFiles: 1, filenames: [], content: '756:- X', numLines: 3 });
    answer('g2', { mode: 'files_with_matches', numFiles: 4, filenames: [] });
    answer('g3', { mode: 'count', numFiles: 2, filenames: [], numMatches: 9 });
    answer('l', { durationMs: 3, numFiles: 12, filenames: [], truncated: false });
    answer('e', { filePath: '/repo/a.md', oldString: 'a', newString: 'b\nc', originalFile: 'the whole file', structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: ['-a', '+b', '+c', ' d'] }], userModified: false, replaceAll: false });
    answer('w', { type: 'create', filePath: '/repo/new.md', content: 'one\ntwo\n', structuredPatch: [], originalFile: null });
    answer('b', { stdout: 'ok', stderr: '', interrupted: false });
    // A refusal keeps its words, whatever its twin says.
    answer('x', { structuredPatch: [] }, true);
    expect(h.said).toEqual(['r {"lines":21} false', 'g1 {"lines":3} false', 'g2 {"files":4} false', 'g3 {"count":9} false', 'l {"files":12} false', 'e {"added":2,"removed":1} false', 'w {"added":2,"removed":0} false', 'b "words" false', 'x "words" true']);
    // Two answers in one message share no twin: each keeps its words.
    heard({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'p1', content: 'one' }, { type: 'tool_result', tool_use_id: 'p2', content: 'two' }] }, tool_use_result: { numFiles: 1, filenames: [] } });
    expect(h.said.slice(-2)).toEqual(['p1 "one" false', 'p2 "two" false']);
  });
});

// Task row 100, measured on 2.1.294: an edit the CLI's own input checks refuse never reaches a hook, so its row and its
// refusal are drawn when the refusal comes back — and the row of the call the model was writing comes down with it.
describe('a call the CLI refused before any hook ran', () => {
  it('is drawn when its refusal comes back, the refusal in a person’s words; a call its hook showed is not drawn twice', async () => {
    const { h, door } = heardDoor();
    const { heard, options } = wholeHarness(door, '', '/repo');
    const [, , seen] = options.hooks?.PreToolUse?.[0]?.hooks ?? [];
    heard({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'u7', name: 'Edit', input: { file_path: '/repo/a.md', old_string: 'gamma', new_string: 'delta' } }, { type: 'tool_use', id: 'u8', name: 'Read', input: { file_path: '/repo/a.md' } }] } } as unknown as Parameters<typeof heard>[0]);
    await run(seen, pre('Read', { file_path: '/repo/a.md' }, 'u8'));
    heard({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u7', content: '<tool_use_error>String to replace not found in file.\nString: gamma</tool_use_error>', is_error: true }] } });
    heard({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u8', content: 'alpha' }] } });
    expect(h.seen).toEqual(['u8 read read_file {"path":"a.md"}', 'u7 edit edit {"path":"a.md"}']);
    expect(h.said).toEqual(['u7 "String to replace not found in file.\\nString: gamma" true', 'u8 "alpha" false']);
  });
});

describe('ownCallOf and shownOf', () => {
  it('say a call as every path says it, and draw it in Briefy’s words', () => {
    expect(ownCallOf('NotebookEdit', { notebook_path: 'a.ipynb' })).toEqual({ kind: 'edit', path: 'a.ipynb' });
    expect(ownCallOf('Glob', { pattern: '**/*.ts' })).toEqual({ kind: 'read', path: '.' });
    expect(ownCallOf('mcp__docs__create', { title: 'x' })).toEqual({ kind: 'other', name: 'mcp__docs__create', input: { title: 'x' } });
    // A file in the folder as Briefy's own rows name one; one outside it whole.
    expect(shownOf('Write', { file_path: '/repo/docs/a.md' }, '/repo')).toEqual({ name: 'edit', input: { path: 'docs/a.md' } });
    expect(shownOf('Read', { file_path: '/etc/hosts' }, '/repo')).toEqual({ name: 'read_file', input: { path: '/etc/hosts' } });
    expect(shownOf('Glob', { pattern: '**/*.ts' }, '/repo')).toEqual({ name: 'list_files', input: { dir: '**/*.ts' } });
    expect(shownOf('WebSearch', { query: 'bun check' }, '/repo')).toEqual({ name: 'web', input: { query: 'bun check' } });
    expect(ownCallOf('Monitor', { command: 'tail -f log' })).toEqual({ kind: 'shell', command: 'tail -f log', background: true });
    expect(shownOf('Agent', { description: 'find callers', prompt: 'long' }, '/repo')).toEqual({ name: 'agent', input: { description: 'find callers' } });
    expect(shownOf('Skill', { skill: 'debug' }, '/repo')).toEqual({ name: 'skill', input: { skill: 'debug' } });
  });
});

const inSandbox = it.skipIf(insideJail() || !sandboxBuilt());
/** Whether this machine's sandbox is bubblewrap, which keeps the git store read-only (`tools/sandbox.ts`). */
const onBwrap = ((here) => here.ok && here.value === 'bwrap')(detectJailBackend());

// The CLI runs as the person, on their login; every command it starts goes through its own prefix into Briefy's sandbox,
// where the code-host door refuses a publish at the request. So the door reads no publish off its words, and a push
// goes through Briefy's git tool, on a card.
describe('the chat’s own commands', () => {
  inSandbox('run in Briefy’s sandbox for the whole session: a push refused at the door with no card, git’s config, the CLI’s settings and servers unwritten, the daemon’s keys unset', async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one\n', '.mcp.json': '{"mcpServers":{}}' }, 'base');
    const asked: string[] = [];
    const harness = askingHarness(dir, asked);
    // The CLI starts with the daemon's whole environment, a key among it.
    vi.stubEnv('BRIEFY_PROBE_TOKEN', 'not-a-secret');
    const shell = await harness.shell?.();
    vi.unstubAllEnvs();
    const prefix = shell?.env['CLAUDE_CODE_SHELL_PREFIX'] ?? '';
    // The line as the CLI hands its prefix one; never a blocking spawn, since the proxy answers on this process.
    const run = (line: string): Promise<{ readonly failed: boolean; readonly stdout: string; readonly stderr: string }> => new Promise((resolve) => {
      execFile(prefix, [line], { cwd: dir, encoding: 'utf8', env: { ...process.env, BRIEFY_PROBE_TOKEN: 'not-a-secret' } }, (error, stdout, stderr) => { resolve({ failed: error !== null, stdout, stderr }); });
    });
    try {
      expect(shell?.said).toContain('Your Bash commands run in Briefy’s sandbox');
      expect((await run('echo "${BRIEFY_PROBE_TOKEN:-unset}"')).stdout).toBe('unset\n');
      const pushed = await run('git push https://github.com/briefy-test/none.git HEAD:refs/heads/main');
      expect([pushed.failed, pushed.stderr.includes('Briefy refused a git push on github.com')]).toEqual([true, true]);
      const config = readFileSync(join(dir, '.git', 'config'), 'utf8');
      await run('echo x >> .git/config; mkdir -p .claude; echo {} > .claude/settings.local.json; echo {} > .mcp.json; echo two > a.txt && git -c user.name=t -c user.email=t@t commit -qam two');
      // Bubblewrap keeps the git store read-only whole, and the chat is told so, with its git tool for a commit.
      expect([readFileSync(join(dir, '.git', 'config'), 'utf8'), existsSync(join(dir, '.claude', 'settings.local.json')), readFileSync(join(dir, '.mcp.json'), 'utf8'), gitIn(dir, ['log', '-1', '--format=%s']), shell?.said.includes(STORE_SHUT)]).toEqual([config, false, '{"mcpServers":{}}', onBwrap ? 'base' : 'two', onBwrap]);
      // Its push is the door's to refuse, so the dial lets the call run with no card read off its words.
      expect(await harness.options.canUseTool?.('Bash', { command: 'git push origin main' }, ask)).toMatchObject({ behavior: 'allow' });
      expect(asked).toEqual([]);
    } finally { harness.done?.(); await endTurn(dir, 't1'); }
  }, 60_000);

  // A call its own CLI refuses early never reaches a hook, and is shown from its answer: it is marked too.
  it('are shown as run in the sandbox where they are, one the CLI refused before any hook included', async () => {
    const { door } = heardDoor(), marks: unknown[] = [];
    // Only its wrapping is asked of it here: no command is run.
    const jail = { wrap: (file: string, args: readonly string[]) => ({ file, args }) } as unknown as OwnSandbox['jail'];
    const { heard, options, shell } = wholeHarness({ ...door, seen: (id, call) => { marks.push([id, call.kind === 'shell' && call.jailed === true]); }, sandbox: () => Promise.resolve(ok({ jail, env: {}, shut: null, done: () => undefined })) }, '', '/repo');
    await shell?.();
    await run(options.hooks?.PreToolUse?.[0]?.hooks[2], pre('Bash', { command: 'npm test' }, 'u1'));
    heard({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'u2', name: 'Bash', input: { command: 'npm run' } }] } } as unknown as Parameters<typeof heard>[0]);
    heard({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u2', content: 'refused', is_error: true }] } });
    expect(marks).toEqual([['u1', true], ['u2', true]]);
  });

  // `gh`, ssh and a push need the person's logins, which the sandbox hides: they failed, where the plain CLI runs them.
  it.skipIf(insideJail() || !sandboxBuilt())('run outside the sandbox, one on one yes, where the CLI’s own switch asks for it, and in it again after', async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one\n' }, 'base'), asked: string[] = [], answers = ['y', 'n'];
    const harness = askingHarness(dir, asked, answers);
    const shell = await harness.shell?.(), prefix = shell?.env['CLAUDE_CODE_SHELL_PREFIX'] ?? '';
    const passes = `${prefix.replace(/-commands\.sh$/u, '')}-as-you`;
    /** A line as the CLI hands it over, its command quoted inside its own words. */
    const line = (command: unknown): Promise<string> => new Promise((resolve) => { execFile(prefix, [`true && eval '${String(command)}' < /dev/null`], { cwd: dir, env: { ...process.env, ...shell?.env, YOURS: 'kept' } }, (_e, stdout, stderr) => { resolve(`${stdout}${stderr}`.trim()); }); });
    const probe = 'echo "jail=[$BRIEFY_JAILED] yours=[$YOURS] push=[$GIT_CONFIG_COUNT]"';
    const put = async (id: string): Promise<unknown> => {
      const said = await harness.options.canUseTool?.('Bash', { command: probe, dangerouslyDisableSandbox: true }, { ...ask, toolUseID: id });
      return said?.behavior === 'allow' ? said.updatedInput?.['command'] : said;
    };
    const answered = (id: string): void => { harness.heard({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }); };
    try {
      const let1 = await put('u1');
      expect(await line(let1)).toMatch(/^jail=\[\] yours=\[kept\] push=\[\d+\]$/u);
      // Spent: the same line again is in the sandbox, as every other is.
      expect(await line(let1)).toMatch(/^jail=\[(?:seatbelt|bwrap)\] yours=\[\]/u);
      expect(await line(probe)).toMatch(/^jail=\[(?:seatbelt|bwrap)\]/u);
      answered('u1');
      // A no lets nothing out, and leaves no pass.
      expect(await put('u2')).toMatchObject({ behavior: 'deny', message: 'denied by user: shell' });
      expect(readdirSync(passes)).toEqual([]);
      // One let out that never ran is void once its call is answered.
      answers.push('y');
      const late = await put('u3');
      expect(readdirSync(passes)).toHaveLength(1);
      answered('u3');
      await expect.poll(() => readdirSync(passes)).toEqual([]);
      expect(await line(late)).toMatch(/^jail=\[(?:seatbelt|bwrap)\]/u);
      // Nor can a command in the sandbox see where the passes are kept.
      expect(await line(`ls "${passes}" 2>&1 | wc -c; cat "${prefix}" 2>&1 | grep -c as-you`)).toMatch(/(?:^|\n)0$/u);
      expect(asked).toEqual(Array.from({ length: 3 }, () => `It runs outside Briefy’s sandbox, as you, with your logins. Run “${probe}”?`));
    } finally { harness.done?.(); await endTurn(dir, 't1'); }
  }, 60_000);

  it('run as the person where this machine has no sandbox, with a publish read off the line and the chat told', async () => {
    const { h, door } = heardDoor();
    const harness = wholeHarness({ ...door, sandbox: () => Promise.resolve(err('no jail here')) }, '', '/repo');
    expect(await harness.shell?.()).toEqual({ env: {}, said: 'Your Bash commands run as the user, outside any sandbox: no jail here.' });
    await harness.options.canUseTool?.('Bash', { command: 'git push' }, ask);
    expect(h.permitted).toEqual([{ kind: 'shell', command: 'git push' }]);
  });
});
