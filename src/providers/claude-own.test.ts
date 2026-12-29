// The chat in the CLI's whole harness (task row 99): its own tools behind Briefy's dial, its calls drawn in Briefy's
// words, the never-rules on every call, and Briefy's own tools left to Briefy's dispatcher.
import type { CanUseTool, HookCallback, HookInput, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Profile } from '../core/profile.js';
import { err, ok } from '../core/result.js';
import { askingPermits, type Permits } from '../harness/dispatch.js';
import { NO_CLIENT, UNASKED, WITHDRAWN } from '../harness/ask.js';
import { createOwnDoor } from '../harness/own-door.js';
import { endTurn } from '../harness/turn-scratch.js';
import { toolCtx, watchedCtx } from '../tools/fixture.js';
import { STORE_SHUT } from '../tools/sandbox.js';
import { REPOS_CLOSED } from '../core/submodules.js';
import { fixtureRepo, gitIn, tempDir } from '../workers/fixture.js';
import { insideJail, sandboxBuilt } from '../workers/jail-fixture.js';
import { answeringOn, dialling } from '../workers/jail-net-fixture.js';
import { paths } from '../core/paths.js';
import { detectJailBackend } from '../workers/jail.js';
import { CONFIG_DIR } from '../workers/own-config.js';
import { ownCallOf, shownOf } from './claude-calls.js';
import { wholeHarness } from './claude-own.js';
import { checkoutDoor, heardDoor } from './own-fixture.js';
import { claudeControls } from './claude-controls.js';
import type { AsYou, OwnSandbox } from './types.js';

const ask: Parameters<CanUseTool>[2] = { signal: new AbortController().signal, toolUseID: 'u0' } as Parameters<CanUseTool>[2];
const pre = (tool: string, input: Record<string, unknown>, id: string): HookInput => ({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: id, session_id: 's', transcript_path: '', cwd: '/repo' });
const run = (hook: HookCallback | undefined, input: HookInput): ReturnType<HookCallback> => hook?.(input, undefined, { signal: new AbortController().signal }) ?? Promise.resolve({});

describe('wholeHarness', () => {
  it('ends the turn on a result that was the whole answer, only where the model made no other call with it', async () => {
    const wrote = (id: string): unknown => ({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [{ type: 'tool_use', id, name: 'mcp__briefy__browser', input: {} }] } });
    const answered = (id: string): unknown => ({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'read' }] } });
    const WHOLE = { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_stop' } };
    const ended = async (text: string | null, ...stream: readonly unknown[]): Promise<readonly unknown[]> => {
      const { options, heard, reply } = wholeHarness({ ...heardDoor().door, answered: () => text }, '', '/repo');
      for (const m of stream) heard(m as SDKMessage);
      const said = await run(options.hooks?.PostToolUse?.[0]?.hooks[0], { ...pre('mcp__briefy__browser', {}, 'u1'), hook_event_name: 'PostToolUse', tool_response: '' } as HookInput);
      return ['continue' in said ? said.continue : true, reply?.(), reply?.()];
    };
    const goesOn = [true, null, null];
    expect(await ended('It is saved.', wrote('u1'), WHOLE)).toEqual([false, 'It is saved.', null]);
    expect(await ended('It is saved.', wrote('u1'), wrote('u2'), WHOLE)).toEqual(goesOn);
    expect(await ended('It is saved.', wrote('u2'), wrote('u1'), WHOLE, answered('u2'))).toEqual(goesOn);
    // A second call may still be on its way.
    expect(await ended('It is saved.', wrote('u1'))).toEqual(goesOn);
    expect(await ended(null, wrote('u1'), WHOLE)).toEqual(goesOn);
  });

  it('has its after-call hook forwarded to the installed CLI under an id of its own', () => {
    const { options } = wholeHarness(heardDoor().door, '', '/repo');
    const ids = (o: Parameters<typeof claudeControls>[0]): readonly string[] => Object.keys(claudeControls(o).hooks?.['PostToolUse']?.[0]?.callbacks ?? {});
    expect([ids(options), ids({})]).toEqual([['PostToolUse-0-0'], []]);
  });

  it('draws a command left running as one, so its first answer is never read as how it ended', () => {
    expect(shownOf('Bash', { command: 'npm test', run_in_background: true }, '/repo')).toEqual({ name: 'shell', input: { command: 'npm test', background: true } });
  });

  // Step 4 of the shrink plan (2026-12-09): the CLI's own memory was switched off here; it is the user's settings' to say.
  it('opens on the CLI’s own prompt with Briefy’s after it, its default tools but the ones Briefy has its own of, the user’s settings, and its own memory left as they have it', () => {
    const { options, hosts } = wholeHarness(heardDoor().door, 'BRIEFY PREFIX', '/repo');
    expect(options.systemPrompt).toMatchObject({ type: 'preset', preset: 'claude_code' });
    expect(JSON.stringify(options.systemPrompt)).toContain('BRIEFY PREFIX');
    expect(options.tools).toEqual({ type: 'preset', preset: 'claude_code' });
    expect(options.disallowedTools).toEqual(['EnterWorktree', 'ExitWorktree']);
    expect(options.settingSources).toEqual(['user']);
    expect(options.settings).toBeUndefined();
    // Told which memory its workers read: a rule kept in the CLI's own folder alone reaches no worker.
    expect(JSON.stringify(options.systemPrompt)).toContain('anything a worker must follow goes through your remember tool too');
    // Briefy's git beside its Bash, for what the sandbox refuses: a push, a private fetch, as the person on a card.
    expect([hosts('read_file'), hosts('search'), hosts('list_files'), hosts('edit_file'), hosts('shell'), hosts('ask_user'), hosts('git'), hosts('board')]).toEqual([false, false, false, false, false, false, true, true]);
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

  // The CLI saves a long output beside the session's log, in its own home, and tells the model to read it there.
  it('reads a long output of its own session back on full-auto, and still answers at once for a secret', async () => {
    const { dir, ctx } = watchedCtx('own-saved');
    const cli = join(dir, 'cli'), session = join(cli, 'projects', 'p', 's1'), saved = join(session, 'tool-results'), other = join(cli, 'projects', 'p', 's2', 'tool-results');
    vi.stubEnv('CLAUDE_CONFIG_DIR', cli);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    for (const folder of [saved, other]) mkdirSync(folder, { recursive: true });
    const files = { output: join(saved, 'b1.txt'), link: join(saved, 'link.txt'), key: join(saved, 'server.pem'), other: join(other, 'b2.txt'), log: `${session}.jsonl`, login: join(cli, '.credentials.json') };
    for (const [name, file] of Object.entries(files)) { if (name !== 'link') writeFileSync(file, 'x'); }
    symlinkSync(files.login, files.link);
    const door = createOwnDoor({ permits: askingPermits, context: () => ({ ...ctx, tasks: { ...ctx.tasks, profile: () => 'full-auto' } }) });
    const { options } = wholeHarness(door, '', dir);
    const read = async (path: string): Promise<string> => {
      const input = { file_path: path };
      for (const hook of options.hooks?.PreToolUse?.[0]?.hooks ?? []) await run(hook, { ...pre('Read', input, 'r1'), transcript_path: files.log });
      const said = await options.canUseTool?.('Read', input, ask);
      return said?.behavior === 'deny' ? said.message : 'read';
    };
    expect(await read(files.output)).toBe('read');
    for (const file of [files.link, files.key, files.login, join(homedir(), '.ssh', 'id_rsa')]) expect(await read(file), file).toContain('holds secrets, and on full-auto nobody is asked');
    // Closed for where it lies: what is in it is not known, and not said.
    for (const file of [files.other, files.log]) expect(await read(file), file).toContain(`${file} is kept where logins and keys are, and on full-auto nobody is asked`);
    // Where the chat runs as the person, the same output is no question, read by a file tool or a command, and a secret is one.
    const first = wholeHarness(createOwnDoor({ permits: askingPermits, context: () => ctx }), '', dir, 'yours').options.hooks?.PreToolUse?.[0]?.hooks[1];
    const asks = async (path: string): Promise<boolean> => JSON.stringify(await run(first, { ...pre('Read', { file_path: path }, 'r2'), transcript_path: files.log })).includes('"ask"');
    expect([await asks(files.output), await asks(files.login)]).toEqual([false, true]);
    const shellAsks = async (path: string): Promise<boolean> => JSON.stringify(await run(first, { ...pre('Bash', { command: `grep -n x "${path}"` }, 'r3'), transcript_path: files.log })).includes('"ask"');
    expect(await Promise.all([files.output, files.link, files.key, files.other, files.log, files.login].map(shellAsks))).toEqual([false, true, true, true, true, true]);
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

  describe('a call the CLI asks leave for with a reason', () => {
    const PROFILES = ['plan', 'manual', 'auto-edits', 'full-auto'] as const;
    /** The CLI's own request, through the real door and the real dial: the answer it gets, and each card raised for it. */
    const asking = async (request: Record<string, unknown>, o: { readonly profile: Profile; readonly answer?: string; readonly over?: Partial<ReturnType<typeof toolCtx>> }) => {
      const { ctx, dir } = watchedCtx('own-reason');
      const cards: { readonly text: string; readonly options: readonly string[] }[] = [];
      const turn = { ...ctx, ...o.over, tasks: { ...ctx.tasks, profile: () => o.profile }, ask: (text: string, options: readonly string[]) => { cards.push({ text, options }); return Promise.resolve(o.answer ?? 'n'); } };
      const control = claudeControls(wholeHarness(createOwnDoor({ permits: askingPermits, context: () => turn }), '', dir).options).canUseTool;
      return { cards, said: await control?.({ request_id: 'p1', tool_use_id: 'u1', ...request }, ask.signal) };
    };
    const CHECKED = { decision_reason_type: 'classifier', decision_reason: '\u001b[31mIt sends the repo\u001b[0m\nto a host nobody named.' };
    const WHY = 'Claude Code asks first: It sends the repo to a host nobody named.';

    it.each(PROFILES)('puts one its safety check hands over to the person at %s, yes or no, whatever the call', async (profile) => {
      const calls: readonly (readonly [Record<string, unknown>, string])[] = [
        [{ tool_name: 'Bash', input: { command: 'ls' } }, 'run “ls”?'],
        [{ tool_name: 'Read', input: { file_path: 'a.ts' } }, 'read_file — path: a.ts'],
        [{ tool_name: 'Write', input: { file_path: 'a.ts', content: 'x' } }, 'change a.ts?'],
        [{ tool_name: 'WebFetch', input: { url: 'https://a.example' } }, 'use WebFetch — url: https://a.example?'],
        [{ tool_name: 'ExitPlanMode', input: { plan: 'do it' } }, 'use ExitPlanMode — plan: do it?'],
        [{ tool_name: 'mcp__docs__create', input: {}, mcp_server: { name: 'docs', source: 'user' } }, 'use mcp__docs__create — ?'],
        [{ tool_name: 'mcp__briefy__board', input: {}, mcp_server: { name: 'briefy', source: 'sdk' } }, 'use mcp__briefy__board — ?'],
      ];
      for (const [request, question] of calls) {
        const { cards, said } = await asking({ ...request, ...CHECKED }, { profile });
        const mode = profile === 'plan' ? 'Plan mode is on, so nothing changes unless you say yes here.\n' : '';
        expect(cards, question).toEqual([{ text: `${mode}${WHY}\n${question}`, options: ['y', 'n'] }]);
        expect(said, question).toMatchObject({ behavior: 'deny' });
        expect((await asking({ ...request, ...CHECKED }, { profile, answer: 'y' })).said, question).toMatchObject({ behavior: 'allow' });
      }
    });

    it('takes no yes for it from the typed line, and says who asks where the check gave no words', async () => {
      const over = { turnLine: 'git push origin main' };
      const { cards } = await asking({ tool_name: 'Bash', input: { command: 'git push origin main' }, decision_reason_type: 'classifier' }, { profile: 'full-auto', over });
      expect(cards.map((card) => card.text)).toEqual(['Claude Code’s own safety check asks you first.\nIt publishes. Run “git push origin main”?']);
    });

    it('says any other reason on the card the dial raises, and raises none for it', async () => {
      const request = { tool_name: 'Write', input: { file_path: 'a.ts', content: 'x' }, decision_reason_type: 'safetyCheck', decision_reason: 'a sensitive file' };
      expect((await asking(request, { profile: 'manual' })).cards.map((card) => card.text)).toEqual(['Claude Code asks first: a sensitive file\nchange a.ts?']);
      expect(await asking(request, { profile: 'full-auto' })).toMatchObject({ cards: [], said: { behavior: 'allow' } });
      // Briefy's own hook sends a call to its card with no words.
      expect((await asking({ ...request, decision_reason_type: 'hook', decision_reason: '' }, { profile: 'manual' })).cards.map((card) => card.text)).toEqual(['change a.ts?']);
    });
  });

  it('says a call the CLI refused by itself as its row’s refusal, with the reason where its words leave it out', () => {
    const { h, door } = heardDoor(), { heard } = wholeHarness(door, '', '/repo');
    const refused = (id: string, content: string, reason?: string): void => {
      heard({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: id, message: content, ...(reason === undefined ? {} : { decision_reason: reason }) } as unknown as Parameters<typeof heard>[0]);
      heard({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: true }] } });
    };
    refused('u1', 'Permission denied.', '\u001b[1mIt deletes a branch.\u001b[0m');
    refused('u2', 'Permission denied. Reason: It deletes a branch.', 'It deletes a branch.');
    refused('u3', 'Permission denied.');
    // One Briefy said no to comes with no notice, only the decision stamped beside its result; a run that failed has neither.
    const stamped = (id: string, decision: string): void => {
      heard(Object.assign({ type: 'user' as const, parent_tool_use_id: null, message: { role: 'user' as const, content: [{ type: 'tool_result' as const, tool_use_id: id, content: 'no', is_error: true }] } }, { tool_result_meta: [{ id, permission_decision: { decision } }] }));
    };
    stamped('u4', 'reject');
    stamped('u5', 'accept');
    expect(h.said).toEqual(['u1 "Permission denied.\\nIt deletes a branch." true refused', 'u2 "Permission denied. Reason: It deletes a branch." true refused', 'u3 "Permission denied." true refused', 'u4 "no" true refused', 'u5 "no" true']);
  });

  // The answers' shapes are Claude Code 2.1.358's own.
  it('hears a command the CLI moved to the background as still running, before its answer, and no other', () => {
    const { h, door } = heardDoor(), { heard } = wholeHarness({ ...door, left: (id) => { h.said.push(`${id} left`); } }, '', '/repo');
    const answers = (id: string, result: object): void => { heard({ type: 'user', parent_tool_use_id: null, tool_use_result: { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, ...result }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'out', is_error: false }] } } as unknown as Parameters<typeof heard>[0]); };
    answers('u1', { backgroundTaskId: 'b078cbj1u', timedOutAfterMs: 3000 });
    answers('u2', {});
    expect(h.said).toEqual(['u1 left', 'u1 "out" false', 'u2 "out" false']);
  });

  it('hears a command left running end, by the call that started it', () => {
    const { door } = heardDoor(), over: string[] = [], { heard } = wholeHarness({ ...door, over: (id) => { over.push(id); } }, '', '/repo');
    const ends = (call: object): void => { heard({ type: 'system', subtype: 'task_notification', task_id: 't', status: 'completed', output_file: '', summary: '', ...call } as unknown as Parameters<typeof heard>[0]); };
    ends({ tool_use_id: 'u1' });
    ends({});
    expect(over).toEqual(['u1']);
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

  it('asks about a call it could not read, and nothing for one it read as free', async () => {
    const { door } = heardDoor();
    const answers = (asks: NonNullable<typeof door.asks>) => run(wholeHarness({ ...door, asks }, '', '/repo').options.hooks?.PreToolUse?.[0]?.hooks[1], pre('Bash', { command: 'ls' }, 'p1'));
    expect(await answers(() => Promise.reject(new Error('unread')))).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } });
    expect(await answers(() => { throw new Error('unread'); })).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } });
    expect(await answers(() => Promise.resolve(false))).toEqual({});
  });

  describe('the CLI’s own question tool', () => {
    const which = { question: 'Which store?', header: 'Store', multiSelect: false, options: [{ label: 'sqlite', description: 'one file' }, { label: 'postgres', description: 'a server', preview: 'docker run postgres' }] };
    const checks = { question: 'Which checks?', header: 'Checks', multiSelect: true, options: [{ label: 'lint', description: '' }, { label: 'types', description: '' }] };
    const put = async (profile: Profile, input: Record<string, unknown>, answers: readonly string[] = []) => {
      const { ctx, dir } = watchedCtx('own-question');
      const cards: { readonly text: string; readonly options: readonly string[]; readonly several?: true }[] = [];
      const door = createOwnDoor({ permits: () => Promise.reject(new Error('a question is no permission')), context: () => ({ ...ctx, tasks: { ...ctx.tasks, profile: () => profile }, ask: (text, options, extra) => { cards.push({ text, options, ...(extra?.several === true ? { several: true } : {}) }); return Promise.resolve(answers[cards.length - 1] ?? options[0] ?? ''); } }) });
      return { cards, said: await wholeHarness(door, '', dir).options.canUseTool?.('AskUserQuestion', input, ask) };
    };

    it('puts each on a card with all it carries, says which takes several, and hands every answer back', async () => {
      const { cards, said } = await put('auto-edits', { questions: [which, checks] }, ['sqlite', 'lint, types']);
      expect(cards).toEqual([
        { text: 'Store: Which store?\nsqlite: one file\npostgres: a server\npostgres looks like:\ndocker run postgres', options: ['sqlite', 'postgres'] },
        { text: 'Checks: Which checks?', options: ['lint', 'types'], several: true },
      ]);
      expect(said).toEqual({ behavior: 'allow', updatedInput: { questions: [which, checks], answers: { 'Which store?': 'sqlite', 'Which checks?': 'lint, types' } } });
    });

    // The CLI words whatever is in `answers` as the user's own, so what nobody said goes back as a refusal's message.
    it('asks nobody on full-auto, and says once that Briefy’s setting decided it, never the user', async () => {
      const { cards, said } = await put('full-auto', { questions: [which, checks] });
      expect(cards).toEqual([]);
      expect(said).toEqual({ behavior: 'deny', message: expect.stringMatching(/^"Which store\?", "Which checks\?": Briefy did not put this question to the user, so this is not their answer: Briefy is set to full-auto.*Otherwise decide yourself/u) as unknown });
    });

    it.each([['the last client went', NO_CLIENT], ['the turn was stopped', WITHDRAWN], ['the dial reached full-auto', UNASKED]])('hands back only the answer the person gave where %s before the next', async (_why, closed) => {
      const { cards, said } = await put('auto-edits', { questions: [which, checks] }, ['postgres', closed]);
      expect(cards).toHaveLength(2);
      expect(said).toEqual({ behavior: 'deny', message: expect.stringMatching(/^The user answered "Which store\?" with "postgres"\.\n"Which checks\?": the user has not answered: /u) as unknown });
    });

    it('says so where a question cannot be read, and never answers it empty', async () => {
      expect((await put('auto-edits', { questions: 'which?' })).said).toMatchObject({ behavior: 'deny' });
    });
  });

  describe('the CLI’s own plan mode', () => {
    const PLAN = { plan: '# Plan\n1. do it', planFilePath: '/home/plans/a.md' };
    const at = (profile: Profile, answer = 'go ahead') => {
      const { ctx, dir } = watchedCtx('own-plan');
      const cards: string[] = [];
      const permits = vi.fn<Permits>(() => Promise.resolve('allow'));
      const { options } = wholeHarness(createOwnDoor({ permits, context: () => ({ ...ctx, tasks: { ...ctx.tasks, profile: () => profile }, ask: (text) => { cards.push(text); return Promise.resolve(answer); } }) }), '', dir);
      const seen = options.hooks?.PreToolUse?.[0]?.hooks[2];
      const write = async (mode: string, id: string) => {
        const input = { file_path: join(dir, 'a.ts'), content: 'x' };
        await run(seen, { ...pre('Write', input, id), permission_mode: mode });
        return options.canUseTool?.('Write', input, { ...ask, toolUseID: id });
      };
      return { cards, permits, write, done: (input: Record<string, unknown> = PLAN) => options.canUseTool?.('ExitPlanMode', input, ask) };
    };

    it('refuses an edit the CLI asks for while it says it is planning, and leaves the same edit to the dial after', async () => {
      const { permits, write } = at('auto-edits');
      expect(await write('plan', 'w1')).toMatchObject({ behavior: 'deny', message: expect.stringContaining('you are in plan mode') as unknown });
      expect(permits).not.toHaveBeenCalled();
      expect(await write('default', 'w2')).toMatchObject({ behavior: 'allow' });
      expect(permits).toHaveBeenCalledOnce();
    });

    it('holds its commands and Briefy’s own tools to that mode, and lets both look', async () => {
      const call = async (profile: Profile, tool: string, input: Record<string, unknown>, mode = 'plan') => {
        const { ctx, dir } = watchedCtx('own-plan-tools');
        const cards: string[] = [];
        const { options } = wholeHarness(createOwnDoor({ permits: askingPermits, context: () => ({ ...ctx, tasks: { ...ctx.tasks, profile: () => profile }, ask: (text) => { cards.push(text); return Promise.resolve('n'); } }) }), '', dir);
        await run(options.hooks?.PreToolUse?.[0]?.hooks[2], { ...pre(tool, input, 'p1'), permission_mode: mode });
        const from = tool.startsWith('mcp__briefy__') ? { mcpServer: { name: 'briefy', source: 'sdk' } } : {};
        const said = await options.canUseTool?.(tool, input, { ...ask, ...from, toolUseID: 'p1' });
        return [said?.behavior, cards];
      };
      const change = { command: 'node change.js' };
      expect(await call('auto-edits', 'Bash', change)).toEqual(['deny', [expect.stringMatching(/^Plan mode is on, so nothing changes unless you say yes here\./u)]]);
      // Nobody is asked on full-auto, so the command waits for the plan.
      expect(await call('full-auto', 'Bash', change)).toEqual(['deny', []]);
      expect(await call('full-auto', 'Bash', change, 'default')).toEqual(['allow', []]);
      expect(await call('full-auto', 'Bash', { command: 'cat README.md' })).toEqual(['allow', []]);
      const held: readonly (readonly [string, Record<string, unknown>])[] = [['git', { args: ['commit', '-m', 'x'] }], ['delegate', { task: 'add it' }], ['act', { verb: 'merge', id: '4' }]];
      const looks: readonly (readonly [string, Record<string, unknown>])[] = [['git', { args: ['log'] }], ['delegate', { task: 'why is it slow', mode: 'investigate' }], ['board', {}]];
      for (const [tool, input] of held) {
        expect([await call('full-auto', `mcp__briefy__${tool}`, input), await call('full-auto', `mcp__briefy__${tool}`, input, 'default')], tool).toEqual([['deny', []], ['allow', []]]);
      }
      for (const [tool, input] of looks) expect(await call('full-auto', `mcp__briefy__${tool}`, input), tool).toEqual(['allow', []]);
    });

    it('puts the whole plan on a card and names its file, and goes on only at a yes', async () => {
      const long = `# Plan\n${'a step\n'.repeat(400)}the last step`;
      const yes = at('auto-edits');
      expect(await yes.done({ ...PLAN, plan: long })).toMatchObject({ behavior: 'allow' });
      expect(yes.cards).toEqual([`Go ahead with this plan?\n\n${long}\n\nKept in /home/plans/a.md`]);
      expect(await at('auto-edits', 'keep planning').done()).toMatchObject({ behavior: 'deny', message: expect.stringContaining('keep planning') as unknown });
      expect(await at('manual', 'use sqlite').done()).toMatchObject({ behavior: 'deny', message: expect.stringContaining('They said: use sqlite') as unknown });
      expect(await yes.done({})).toMatchObject({ behavior: 'deny' });
    });

    it.each([NO_CLIENT, WITHDRAWN, UNASKED])('holds a plan whose card closed with “%s”, and never as the user’s words', async (closed) => {
      expect(await at('auto-edits', closed).done()).toEqual({ behavior: 'deny', message: expect.stringMatching(/^the user has not answered: (?!.*They said)/u) as unknown });
    });

    it('offers no way past the dial at plan, and asks nobody on full-auto', async () => {
      const [plan, auto] = [at('plan'), at('full-auto')];
      expect(await plan.done()).toMatchObject({ behavior: 'deny', message: expect.stringContaining('the dial is at plan') as unknown });
      expect(await auto.done()).toMatchObject({ behavior: 'allow' });
      expect([plan.cards, auto.cards]).toEqual([[], []]);
    });
  });

  describe('a question of your own tool server', () => {
    const put = async (o: { readonly answers: readonly string[]; readonly profile?: Profile; readonly schema?: Record<string, unknown>; readonly url?: string }) => {
      const { ctx, dir } = watchedCtx('own-elicit');
      const cards: { readonly text: string; readonly options: readonly string[] }[] = [], signals: unknown[] = [], stop = new AbortController();
      const door = createOwnDoor({ permits: () => Promise.reject(new Error('a question is no permission')), context: () => ({ ...ctx, tasks: { ...ctx.tasks, profile: () => o.profile ?? 'auto-edits' }, ask: (text, options, extra) => { signals.push(extra?.signal); cards.push({ text, options }); return Promise.resolve(o.answers[cards.length - 1] ?? 'don’t answer'); } }) });
      const control = claudeControls(wholeHarness(door, '', dir).options).elicit;
      const said = await control?.({ subtype: 'elicitation', request_id: 'e1', mcp_server_name: 'cloud', message: 'Deploy where?', ...(o.url === undefined ? { mode: 'form', requested_schema: o.schema } : { mode: 'url', url: o.url }) }, stop.signal);
      expect(signals.every((signal) => signal === stop.signal)).toBe(true);
      return { cards, said };
    };
    const region = { type: 'string', title: 'Region', enum: ['eu', 'us'], enumNames: ['Europe', 'America'] };

    it('puts each field on a card naming the server, and hands back what was said in the field’s own type', async () => {
      const { cards, said } = await put({ answers: ['Europe', '3', 'yes', 'a, c', 'leave it out'], schema: { type: 'object', required: ['region', 'count', 'live', 'zones'], properties: {
        region, count: { type: 'integer', description: 'how many', default: 1 }, live: { type: 'boolean' }, zones: { type: 'array', items: { enum: ['a', 'b', 'c'] } }, note: { type: 'string' },
      } } });
      expect(cards).toEqual([
        { text: 'Your tool server cloud asks: Deploy where?\nRegion', options: ['Europe', 'America', 'don’t answer'] },
        { text: 'Your tool server cloud asks: Deploy where?\ncount: how many\na whole number\nits default: 1\nor type: don’t answer', options: [] },
        { text: 'Your tool server cloud asks: Deploy where?\nlive\nyes or no', options: ['yes', 'no', 'don’t answer'] },
        { text: 'Your tool server cloud asks: Deploy where?\nzones\none or more, with commas between\none of: a, b, c\nor type: don’t answer', options: [] },
        { text: 'Your tool server cloud asks: Deploy where?\nnote\nor type: leave it out, or: don’t answer', options: [] },
      ]);
      expect(said).toEqual({ action: 'accept', content: { region: 'eu', count: 3, live: true, zones: ['a', 'c'] } });
    });

    it('asks a field again where the answer does not fit it, with every choice in words where they are too many for keys', async () => {
      const { cards, said } = await put({ answers: ['mars', 'decline'], schema: { required: ['zone'], properties: { zone: { type: 'string', enum: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'decline'] } } } });
      expect(cards.map((c) => c.text)).toEqual(['', 'That does not fit this field.\n'].map((again) => `Your tool server cloud asks: Deploy where?\n${again}zone\none of: a, b, c, d, e, f, g, decline\nor type: don’t answer`));
      expect(said).toEqual({ action: 'accept', content: { zone: 'decline' } });
    });

    it('can always be left, also after an answer that did not fit', async () => {
      const { cards, said } = await put({ answers: ['two', 'three', "don't answer"], schema: { required: ['count'], properties: { count: { type: 'integer' } } } });
      expect(cards.map((c) => [c.options, c.text.endsWith('or type: don’t answer')])).toEqual([[[], true], [[], true], [[], true]]);
      expect(said).toEqual({ action: 'decline' });
    });

    it.each([['the person declines', 'don’t answer'], ['the last client went', NO_CLIENT], ['the turn was stopped', WITHDRAWN], ['the dial reached full-auto', UNASKED]])('tells the server no where %s, never Briefy’s own words', async (_why, answer) => {
      expect((await put({ answers: [answer], schema: { required: ['name'], properties: { name: { type: 'string' } } } })).said).toEqual({ action: 'decline' });
    });

    it('asks nobody on full-auto, and shows a link whole for the person to open', async () => {
      expect(await put({ answers: ['Europe'], profile: 'full-auto', schema: { properties: { region } } })).toEqual({ cards: [], said: { action: 'decline' } });
      expect(await put({ answers: ['I opened it'], url: 'https://a.example/sign-in?x=1' })).toEqual({
        cards: [{ text: 'Your tool server cloud asks: Deploy where?\nOpen this link yourself, if you trust it: https://a.example/sign-in?x=1', options: ['I opened it', 'don’t answer'] }], said: { action: 'accept' },
      });
    });

    it('declines for a worker, which has nobody to ask', async () => {
      expect(await claudeControls({}).elicit?.({ request_id: 'e1', mcp_server_name: 'cloud', message: 'Where?' }, new AbortController().signal)).toEqual({ action: 'decline' });
    });
  });

  // What the CLI runs unasked reaches no gate; what it asks leave for does, and the dial answers it there.
  it('leaves a tool of the CLI’s own it does not know to the CLI’s asking on a typed line, and refuses it on every other turn', async () => {
    const { ctx, dir } = watchedCtx('own-unknown');
    const typed = { ...ctx, turnLine: 'tell the other session' }, permits = vi.fn<Permits>(() => Promise.resolve({ refused: 'the person said no' }));
    const at = { ctx: typed as typeof ctx };
    const { options } = wholeHarness(createOwnDoor({ context: () => at.ctx, permits }), '', dir);
    const [forbid, asks] = options.hooks?.PreToolUse?.[0]?.hooks ?? [];
    const call = pre('ToolOfANewerCli', { to: 'x' }, 'u1');
    expect([await run(forbid, call), await run(asks, call)]).toEqual([{}, {}]);
    expect(await options.canUseTool?.('ToolOfANewerCli', { to: 'x' }, ask)).toEqual({ behavior: 'deny', message: 'the person said no' });
    expect(permits.mock.calls.map(([tool]) => tool.permission)).toEqual(['write']);
    // The daemon's news, a turn the CLI starts itself once the line is spent, a phone, a script and an agent.
    const others = [{ turnKind: 'event' as const, turnLine: '' }, { turnLine: '' }, { turnDoor: 'remote' as const }, { turnFrom: 'briefy say' }, { turnFrom: 'an agent' }];
    for (const from of others) {
      at.ctx = { ...typed, ...from };
      expect(JSON.stringify(await run(forbid, call))).toContain('ToolOfANewerCli runs only on a line the user typed at their own machine');
    }
  });

  it('leaves such a tool to the CLI’s own permission on every turn of the person’s own session but a phone’s', async () => {
    const { ctx, dir } = watchedCtx('own-unknown-yours'), at = { ctx: { ...ctx, turnLine: 'watch the build' } as typeof ctx };
    const door = createOwnDoor({ context: () => at.ctx, permits: askingPermits }), own = door.apart?.(() => true, 'yours');
    if (own === undefined) throw new Error('the door has no session of its own');
    const [forbid, first] = wholeHarness({ ...own, asYou: { start: () => Promise.resolve({ env: {}, done: () => undefined }), dial: () => 'full-auto', turn: () => 't1', first: () => Promise.resolve(false) } }, '', dir, 'yours').options.hooks?.PreToolUse?.[0]?.hooks ?? [];
    const call = pre('ToolOfANewerCli', { to: 'x' }, 'u1');
    for (const turn of [{}, { turnKind: 'event' as const, turnLine: '' }, { turnLine: '' }]) {
      at.ctx = { ...ctx, turnLine: 'watch the build', ...turn };
      expect([await run(forbid, call), await run(first, { ...call, permission_mode: 'auto' })]).toEqual([{}, {}]);
    }
    at.ctx = { ...ctx, turnDoor: 'remote' };
    expect(JSON.stringify(await run(forbid, call))).toContain('ToolOfANewerCli runs only on a line the user typed at their own machine');
  });

  // A checkout edit goes to the dial, which here allows everything, and so does a command.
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
    expect(ownCallOf('Grep', { pattern: 'a' })).toEqual({ kind: 'read', path: '.' });
    expect(ownCallOf('Grep', { pattern: 'a', path: 'src', glob: '*.{ts,tsx} a.md,b.md !c.md' })).toEqual({ kind: 'read', path: 'src', files: ['src/*.ts', 'src/*.tsx', 'src/a.md', 'src/b.md'] });
    expect(ownCallOf('Grep', { pattern: 'a', glob: '{.env,a.ts}' })).toEqual({ kind: 'read', path: '.', files: ['.env', 'a.ts'] });
    expect(ownCallOf('Grep', { pattern: 'a', glob: '!.env' })).toEqual({ kind: 'read', path: '.' });
    // It lists names and shows nothing in a file.
    expect(ownCallOf('Glob', { pattern: '**/.env*' })).toEqual({ kind: 'read', path: '.' });
    expect(ownCallOf('constructor', { a: 1 })).toEqual({ kind: 'other', name: 'constructor', input: { a: 1 } });
    expect(ownCallOf('mcp__docs__create', { title: 'x' })).toEqual({ kind: 'other', name: 'mcp__docs__create', input: { title: 'x' } });
    // A file in the folder as Briefy's own rows name one; one outside it whole.
    expect(shownOf('Write', { file_path: '/repo/docs/a.md' }, '/repo')).toEqual({ name: 'edit', input: { path: 'docs/a.md' } });
    expect(shownOf('Read', { file_path: '/etc/hosts' }, '/repo')).toEqual({ name: 'read_file', input: { path: '/etc/hosts' } });
    expect(shownOf('Glob', { pattern: '**/*.ts' }, '/repo')).toEqual({ name: 'list_files', input: { dir: '**/*.ts' } });
    expect(shownOf('WebSearch', { query: 'bun check' }, '/repo')).toEqual({ name: 'web', input: { query: 'bun check' } });
    expect(ownCallOf('Monitor', { command: 'tail -f log' })).toEqual({ kind: 'shell', command: 'tail -f log', background: true });
    expect(shownOf('Agent', { description: 'find callers', prompt: 'long' }, '/repo')).toEqual({ name: 'agent', input: { description: 'find callers' } });
    expect(shownOf('Skill', { skill: 'debug' }, '/repo')).toEqual({ name: 'skill', input: { skill: 'debug' } });
    expect(shownOf('constructor', { a: 1 }, '/repo')).toEqual({ name: 'constructor', input: { a: 1 } });
  });
});

const inSandbox = it.skipIf(insideJail() || !sandboxBuilt());
/** Whether this machine's sandbox is bubblewrap, which keeps the git store read-only (`tools/sandbox.ts`). */
const onBwrap = ((here) => here.ok && here.value === 'bwrap')(detectJailBackend());

// The CLI runs as the person, on their login; every command it starts goes through its own prefix into Briefy's sandbox,
// where the code-host door refuses a publish at the request. So the door reads no publish off its words, and a push
// goes through Briefy's git tool, on a card.
describe('the chat’s own commands', () => {
  /** A line as the CLI hands its prefix one, and all it said: never a blocking spawn, since the proxy answers on this process. Its input is no socket: bash reads the home's `.bashrc` where
   *  it is one, and says so where that is closed. */
  const lineRun = (prefix: string, cwd: string) => (line: string): Promise<string> => new Promise((resolve) => { execFile('/bin/sh', ['-c', 'exec "$0" "$1" </dev/null', prefix, line], { cwd, encoding: 'utf8' }, (_error, stdout, stderr) => { resolve(`${stdout}${stderr}`); }); });
  /** The hooks before a command of the session whose log this is. */
  const hooked = async ({ options }: ReturnType<typeof wholeHarness>, command: string, log: string): Promise<void> => {
    for (const hook of options.hooks?.PreToolUse?.[0]?.hooks ?? []) await run(hook, { ...pre('Bash', { command }, 'b1'), transcript_path: log });
  };

  inSandbox('run in Briefy’s sandbox for the whole session: a push refused at the door with no card, git’s config, the CLI’s settings and servers unwritten, the daemon’s keys unset', async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one\n', '.mcp.json': '{"mcpServers":{}}' }, 'base');
    const asked: string[] = [];
    const ctx = { ...toolCtx(dir), ask: (text: string) => { asked.push(text); return Promise.resolve('n'); } };
    const harness = wholeHarness(createOwnDoor({ permits: askingPermits, context: () => ctx }), '', dir);
    // The CLI starts with the daemon's whole environment, a key among it.
    vi.stubEnv('BRIEFY_PROBE_TOKEN', 'not-a-secret');
    const shell = await harness.shell?.([]);
    vi.unstubAllEnvs();
    const prefix = shell?.env['CLAUDE_CODE_SHELL_PREFIX'] ?? '';
    // The line as the CLI hands its prefix one; never a blocking spawn, since the proxy answers on this process.
    const run = (line: string): Promise<{ readonly failed: boolean; readonly stdout: string; readonly stderr: string }> => new Promise((resolve) => {
      execFile(prefix, [line], { cwd: dir, encoding: 'utf8', env: { ...process.env, BRIEFY_PROBE_TOKEN: 'not-a-secret' } }, (error, stdout, stderr) => { resolve({ failed: error !== null, stdout, stderr }); });
    });
    try {
      expect(shell?.said).toContain('Your Bash commands run in Briefy’s sandbox');
      expect(shell?.said).toContain(REPOS_CLOSED);
      expect(REPOS_CLOSED).toMatch(/refused, or what it made is moved aside after it\. Nor does one move or replace a submodule’s folder/u);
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

  // One way out serves every command of the session, so the card names the one running, or each it may be.
  inSandbox('have a site’s card name the command that wants it, and the model told of the wait on a failed one', async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one\n' }, 'base'), asked: string[] = [], calls: (string | undefined)[] = [];
    const ctx = { ...toolCtx(dir), ask: (text: string, _options: readonly string[], extra?: { readonly callId?: string }) => { asked.push(text); calls.push(extra?.callId); return new Promise<string>((done) => { setTimeout(done, 1500, 'n'); }); } };
    const harness = wholeHarness(createOwnDoor({ permits: askingPermits, context: () => ctx }), '', dir), { hooks } = harness.options;
    const prefix = (await harness.shell?.([]))?.env['CLAUDE_CODE_SHELL_PREFIX'] ?? '';
    const bash = async (id: string, host: string): Promise<void> => {
      const command = `curl -s --max-time 1 https://${host}/`;
      await run(hooks?.PreToolUse?.[0]?.hooks[2], pre('Bash', { command }, id));
      await new Promise((done) => { execFile(prefix, [command], { cwd: dir }, done); });
    };
    try {
      await bash('u1', 'one.invalid');
      await vi.waitFor(async () => {
        expect(await run(hooks?.PostToolUseFailure?.[0]?.hooks[0], { ...pre('Bash', {}, 'u1'), hook_event_name: 'PostToolUseFailure', error: 'exit 28' } as Parameters<typeof run>[1])).toMatchObject({ hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext: expect.stringContaining('The user said no to that site.') as unknown } });
      }, 10_000);
      await bash('u2', 'two.invalid');
      expect(asked[0]).toMatch(/^A command the chat runs wants to reach one\.invalid:443,.*\nThe command: “curl -s --max-time 1 https:\/\/one\.invalid\/”$/u);
      expect(asked[1]).toMatch(/^One of 2 commands the chat runs wants to reach two\.invalid:443,.*\nThe commands: “curl .*one.*”\n“curl .*two.*”$/u);
      // The one command's row says it waits; neither of two is said to, as either may be running on.
      expect(calls).toEqual(['u1', undefined]);
    } finally { harness.done?.(); await endTurn(dir, 't1'); }
  }, 60_000);

  inSandbox('run the CLI’s own `rm` from its home and `nice`, and read or write nothing else there', async () => {
    const dir = await fixtureRepo({ 'gone.txt': 'one\n' }, 'base'), home = realpathSync(await tempDir()), guard = join(home, 'rm-guard', 's1');
    mkdirSync(guard, { recursive: true });
    for (const file of ['.credentials.json', 'settings.json', 'history.jsonl', 'rm-guardian']) writeFileSync(join(home, file), 'held');
    writeFileSync(join(guard, 'rm'), '#!/bin/sh\necho guarded\nexec /bin/rm "$@"\n', { mode: 0o755 });
    symlinkSync(join(home, '.credentials.json'), join(guard, 'leads-out'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    const harness = wholeHarness(createOwnDoor({ permits: askingPermits, context: () => toolCtx(dir) }), '', dir);
    const prefix = (await harness.shell?.([]))?.env['CLAUDE_CODE_SHELL_PREFIX'] ?? '';
    vi.unstubAllEnvs();
    const run = lineRun(prefix, dir);
    try {
      expect([await run(`PATH="${guard}:$PATH" && rm gone.txt`), existsSync(join(dir, 'gone.txt'))]).toEqual(['guarded\n', false]);
      expect(await run('nice -n 5 echo ran')).toBe('ran\n');
      const refused = [...['.credentials.json', 'settings.json', 'history.jsonl', 'rm-guardian'].map((file) => join(home, file)), join(guard, 'leads-out')];
      expect((await run(refused.map((file) => `cat "${file}"`).join('; '))).includes('held')).toBe(false);
      await run(`echo x >> "${join(guard, 'rm')}"; echo x > "${join(guard, 'new')}"`);
      expect([readFileSync(join(guard, 'rm'), 'utf8').endsWith('"$@"\n'), existsSync(join(guard, 'new'))]).toEqual([true, false]);
    } finally { harness.done?.(); await endTurn(dir, 't1'); }
  }, 60_000);

  /** The chat's CLI on a home of its own, beside another session's output. `line` runs one as the CLI runs its hooks and
   *  servers too, by its prefix alone; `bash` runs a command: its hooks, its question, then the line, or why it was refused. */
  const savedHome = async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one\n' }, 'base'), home = realpathSync(await tempDir()), project = join(home, 'projects', 'p'), saved = join(project, 's1', 'tool-results'), other = join(project, 's2', 'tool-results', 'b2.txt');
    mkdirSync(join(project, 's2', 'tool-results'), { recursive: true });
    writeFileSync(other, 'held');
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    const ctx = toolCtx(dir);
    const harness = wholeHarness(createOwnDoor({ permits: askingPermits, context: () => ({ ...ctx, tasks: { ...ctx.tasks, profile: () => 'full-auto' } }) }), '', dir);
    onTestFinished(async () => { vi.unstubAllEnvs(); harness.done?.(); await endTurn(dir, 't1'); });
    const line = lineRun((await harness.shell?.([]))?.env['CLAUDE_CODE_SHELL_PREFIX'] ?? '', dir);
    /** A call of the session named, whose log the CLI's hooks are told. */
    const called = (session: string): Promise<void> => hooked(harness, 'ls', join(project, `${session}.jsonl`));
    const bash = async (command: string): Promise<string> => {
      await hooked(harness, command, join(project, 's1.jsonl'));
      const said = await harness.options.canUseTool?.('Bash', { command }, ask);
      return said?.behavior === 'deny' ? said.message : line(command);
    };
    return { home, project, saved, other, output: join(saved, 'b1.txt'), line, called, bash };
  };

  // The CLI makes the folder with its first long output, after the sandbox is drawn, and names it on every call.
  inSandbox('read a long output of their own session back, and nothing else of the CLI’s home', async () => {
    const { home, project, saved, other, output, line, bash } = await savedHome();
    const login = join(home, '.credentials.json'), link = join(saved, 'link.txt');
    expect(await bash('echo ran')).toBe('ran\n');
    mkdirSync(saved, { recursive: true });
    writeFileSync(output, 'first\nneedle\nlast\n');
    symlinkSync(login, link);
    expect([await bash(`grep -n needle "${output}"`), await bash(`tail -n 1 "${output}"`)]).toEqual(['2:needle\n', 'last\n']);
    const beside = [join(project, 's1.jsonl'), join(project, 's2.jsonl'), join(home, 'settings.json')];
    for (const file of [login, ...beside]) writeFileSync(file, 'held');
    // The `..` is the line's own, not resolved here.
    for (const file of [login, ...beside, other, link, `${saved}/../../s2/tool-results/b2.txt`]) {
      // A login's own file is refused by its name, before where it lies is read.
      expect(await bash(`cat "${file}"`), file).toContain(file === login ? 'not run: it reads a secret' : 'not run: it opens a folder where keys and logins are kept');
      // What the CLI starts with no question, a hook or a server, is held by the sandbox alone.
      expect(await line(`cat "${file}"`), file).not.toContain('held');
    }
    await line(`echo x >> "${output}"; echo x > "${join(saved, 'new')}"`);
    expect([readFileSync(output, 'utf8'), existsSync(join(saved, 'new'))]).toEqual(['first\nneedle\nlast\n', false]);
  }, 60_000);

  inSandbox('read no output of a session the CLI has left, and run on once the folder of outputs is gone or a link', async () => {
    const { project, saved, other, output, line, called } = await savedHome();
    mkdirSync(saved, { recursive: true });
    writeFileSync(output, 'needle\n');
    const read = async (file: string, word: string): Promise<boolean> => (await line(`cat "${file}"`)).includes(word);
    await called('s1');
    expect(await read(output, 'needle')).toBe(true);
    // A session with no long output yet: the folder of the one before is closed, though nothing takes its place.
    await called('s3');
    expect([await read(output, 'needle'), await read(other, 'held'), await line('echo ran')]).toEqual([false, false, 'ran\n']);
    await called('s2');
    expect([await read(output, 'needle'), await read(other, 'held')]).toEqual([false, true]);
    await called('s1');
    expect([await read(output, 'needle'), await read(other, 'held')]).toEqual([true, false]);
    renameSync(saved, `${saved}-moved`);
    await called('s1');
    expect(await line('echo ran')).toBe('ran\n');
    symlinkSync(join(project, 's2', 'tool-results'), saved);
    await called('s1');
    expect([await read(join(saved, 'b2.txt'), 'held'), await read(other, 'held'), await line('echo ran')]).toEqual([false, false, 'ran\n']);
  }, 60_000);

  inSandbox('are kept from the daemon’s own socket, where it answers, by the launch the chat really gets', async () => {
    const ctx = toolCtx(await fixtureRepo({ 'a.txt': 'one\n' }, 'base')), harness = wholeHarness(createOwnDoor({ permits: askingPermits, context: () => ctx }), '', ctx.cwd);
    const prefix = (await harness.shell?.([]))?.env['CLAUDE_CODE_SHELL_PREFIX'] ?? '', line = dialling(paths.socket).map((word) => `'${word}'`).join(' ');
    try {
      await answeringOn(paths.socket, async () => {
        const said = await new Promise((resolve) => { execFile(prefix, [line], { cwd: ctx.cwd, encoding: 'utf8' }, (_error, stdout) => { resolve(stdout); }); });
        expect(said).toBe('refused\n');
      });
    } finally { harness.done?.(); await endTurn(ctx.cwd, 't1'); }
  }, 60_000);

  // A call its own CLI refuses early never reaches a hook, and is shown from its answer: it is marked too.
  it('are shown as run in the sandbox where they are, one the CLI refused before any hook included', async () => {
    const { door } = heardDoor(), marks: unknown[] = [];
    // Only its wrapping is asked of it here: no command is run.
    const jail = { wrap: (file: string, args: readonly string[]) => ({ file, args }) } as unknown as OwnSandbox['jail'];
    const { heard, options, shell } = wholeHarness({ ...door, seen: (id, call) => { marks.push([id, call.kind === 'shell' && call.jailed === true]); }, sandbox: () => Promise.resolve(ok({ jail, env: {}, shut: null, done: () => undefined })) }, '', '/repo');
    await shell?.([]);
    await run(options.hooks?.PreToolUse?.[0]?.hooks[2], pre('Bash', { command: 'npm test' }, 'u1'));
    heard({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'u2', name: 'Bash', input: { command: 'npm run' } }] } } as unknown as Parameters<typeof heard>[0]);
    heard({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u2', content: 'refused', is_error: true }] } });
    expect(marks).toEqual([['u1', true], ['u2', true]]);
  });

  it('run as the person where this machine has no sandbox, with a publish read off the line and the chat told', async () => {
    const { h, door } = heardDoor();
    const harness = wholeHarness({ ...door, sandbox: () => Promise.resolve(err('no jail here')) }, '', '/repo');
    expect(await harness.shell?.([])).toEqual({ env: {}, said: 'Your Bash commands run as the user, outside any sandbox: no jail here.' });
    await harness.options.canUseTool?.('Bash', { command: 'git push' }, ask);
    expect(h.permitted).toEqual([{ kind: 'shell', command: 'git push' }]);
  });
});

// The person's own line: the CLI's permission mode decides what runs unasked, so whatever it asks about is theirs.
describe('the launch the person’s own line gets', () => {
  const asYou = (over: Partial<AsYou> = {}): AsYou => ({ start: () => Promise.resolve({ env: { MARK: '1' }, done: () => undefined }), dial: () => 'full-auto', turn: () => 't1', first: () => Promise.resolve(false), ...over });
  const harnessOf = (over: Partial<AsYou> = {}) => { const { h, door } = heardDoor(); return { h, harness: wholeHarness({ ...door, asYou: asYou(over) }, '', '/repo', 'yours') }; };

  it('is told where its commands run, never of a sandbox, and carries the CLI’s mode for the dial', async () => {
    const shell = await harnessOf().harness.shell?.([]);
    expect([shell?.env, shell?.mode, shell?.said.includes('outside any sandbox'), shell?.said.includes('run in Briefy’s sandbox')]).toEqual([{ MARK: '1' }, 'auto', true, false]);
  });

  it('has its launch read whether the CLI’s own sandbox is on, in the user’s settings and in the projects’ it is told to read', async () => {
    const dir = await tempDir(), project = await tempDir(), said: unknown[] = [], ON = '{"sandbox":{"enabled":true}}';
    vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const { harness } = harnessOf({ start: async (ownSandbox) => { said.push(await ownSandbox()); return { env: {}, done: () => undefined }; } });
    mkdirSync(join(project, CONFIG_DIR));
    for (const [users, projects] of [[ON, '{}'], ['{}', ON]] as const) {
      writeFileSync(join(dir, 'settings.json'), users);
      writeFileSync(join(project, CONFIG_DIR, 'settings.json'), projects);
      await harness.shell?.([]);
      await harness.shell?.([project]);
    }
    const how = 'on by the setting sandbox.enabled';
    expect(said).toEqual([how, how, undefined, how]);
  });

  it('is told what its launch says of the git it has, on a line of its own', async () => {
    const { harness } = harnessOf({ start: () => Promise.resolve({ env: {}, said: 'Of this git.', done: () => undefined }) });
    expect((await harness.shell?.([]))?.said.split('\n').at(-1)).toBe('Of this git.');
  });

  it('hands each call on with the folder the CLI says it runs in, where that is not the chat’s', async () => {
    const { h, harness: { options } } = harnessOf(), tree = '/repo/.claude/worktrees/x';
    const permits = async (tool: string, input: Record<string, unknown>, cwd: string): Promise<void> => {
      for (const hook of options.hooks?.PreToolUse?.[0]?.hooks ?? []) await run(hook, { ...pre(tool, input, 'u1'), cwd });
      await options.canUseTool?.(tool, input, { ...ask, toolUseID: 'u1' });
    };
    await permits('Bash', { command: 'rm a.txt' }, tree);
    await permits('Edit', { file_path: 'a.ts', old_string: 'a', new_string: 'b' }, tree);
    await permits('Grep', { pattern: 'x', glob: 'src/*.ts' }, tree);
    await permits('Bash', { command: 'rm a.txt' }, '/repo');
    expect(h.permitted).toEqual([
      { kind: 'shell', command: 'rm a.txt', asYou: true, from: tree },
      expect.objectContaining({ kind: 'edit', path: `${tree}/a.ts`, from: tree }),
      expect.objectContaining({ kind: 'read', path: tree, files: [`${tree}/src/*.ts`], from: tree }),
      { kind: 'shell', command: 'rm a.txt', asYou: true },
    ]);
  });

  it('holds none of the CLI’s tools off', () => {
    expect(harnessOf().harness.options.disallowedTools).toEqual([]);
  });

  it('is refused by a door that has none, never opened in its place', () => {
    expect(() => wholeHarness(heardDoor().door, '', '/repo', 'yours')).toThrow('no launch outside the sandbox');
  });

  it.each(['full-auto', 'auto-edits', 'manual'] as const)('puts each call the CLI’s check asks about on a card, on %s, and never answers it itself', async (dial) => {
    const { dir, ctx } = watchedCtx('as-you'), cards: string[] = [];
    const turn = { ...ctx, tasks: { ...ctx.tasks, profile: (): Profile => dial }, ask: (text: string) => { cards.push(text); return Promise.resolve('n'); } };
    const { options } = wholeHarness({ ...createOwnDoor({ permits: askingPermits, context: () => turn }), asYou: asYou() }, '', dir, 'yours');
    for (const [tool, input] of [['Bash', { command: 'npm test' }], ['Edit', { file_path: join(dir, 'a.txt'), old_string: '', new_string: 'x' }], ['SomeNewTool', {}]] as const)
      expect(await options.canUseTool?.(tool, input, ask), tool).toMatchObject({ behavior: 'deny' });
    expect(cards).toHaveLength(3);
    expect(await options.canUseTool?.('mcp__briefy__board', {}, { ...ask, mcpServer: { name: 'briefy', source: 'sdk' } })).toMatchObject({ behavior: 'allow' });
  });

  it('asks first where Briefy must, where it could not weigh the call, and where the CLI is in another mode than the dial’s', async () => {
    const drifts: boolean[] = [];
    const says = async (over: Partial<AsYou>, input: Readonly<Record<string, unknown>> = {}, tool = 'Bash'): Promise<unknown> => run(harnessOf(over).harness.options.hooks?.PreToolUse?.[0]?.hooks[1], { ...pre(tool, { command: 'ls' }, 'u1'), permission_mode: 'auto', ...input });
    const asks = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } };
    expect([await says({}), await says({ first: () => Promise.resolve(true) }), await says({ first: () => Promise.reject(new Error('unread')) })]).toEqual([{}, asks, asks]);
    // A call that names no mode is not known to be in the dial's.
    for (const permission_mode of ['auto', 'default', 'plan', undefined]) await says({ first: (_id, _call, drifted) => { drifts.push(drifted); return Promise.resolve(false); } }, { permission_mode });
    expect(drifts).toEqual([false, true, false, true]);
    // The dial moved while the turn runs: the CLI is on the mode it began with until the next one.
    drifts.length = 0;
    for (const now of ['full-auto', 'manual'] as const) await says({ dial: () => now, first: (_id, _call, drifted) => { drifts.push(drifted); return Promise.resolve(false); } });
    expect(drifts).toEqual([false, true]);
    // Briefy's own tools ask by themselves.
    expect(await says({ first: () => Promise.resolve(true) }, {}, 'mcp__briefy__git')).toEqual({});
  });
});
