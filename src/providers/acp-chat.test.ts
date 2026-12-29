// The chat on an installed agent CLI and its two sessions, through a booted front. Each process is a stand-in that keeps
// what it was sent, so which session heard a line, and as whose, is read back and never assumed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { join } from 'node:path';
import { acpAgents, callHookIn, type AcpMessage } from './acp-fixture.js';
import { acpCandidates, acpProvider } from './acp.js';
import { listedOn } from './acp-effort.js';
import { CURSOR_TRUST } from './acp-trust.js';
import * as bins from './cli-bins.js';
import type { CandidateContext } from './index.js';
import { FRONT, LATENCY } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { heldConfig, writeConfig } from '../core/config.js';
import type { Stamped } from '../core/events.js';
import { paths } from '../core/paths.js';
import { pngOf } from '../evals/png-fixture.js';
import { mustBoot, NO_AUTH } from '../evals/scripted.js';
import { CURSOR_FIRST } from '../workers/cursor-own.js';
import { fireHook, tempDir, tempRepo } from '../workers/fixture.js';

const BIN = '/installed/agent';
const world: { ctx: CandidateContext | null } = { ctx: null };
// Cursor's hook is lent to the home's own settings: never the real one's.
vi.mock('node:os', async (real) => ({ ...(await real<typeof import('node:os')>()), homedir: () => join(process.env['BRIEFY_HOME'] ?? '', 'person') }));
vi.mock('node:child_process', async (actual) => { const real = await actual<typeof import('node:child_process')>(); return { ...real, spawn: vi.fn(real.spawn) }; });
vi.mock(import('./index.js'), async (actual) => ({ ...(await actual()), candidates: (_auth, ctx) => { world.ctx = ctx; return acpCandidates({ ...ctx, acpBin: () => BIN }); } }));

type Agent = ReturnType<typeof acpAgents>[number];
type Answer = (m: AcpMessage, cli: Agent) => void | Promise<void>;
/** The session a call is of. */
const sessionIn = (m: AcpMessage | undefined): string => z.string().parse(m?.params?.['sessionId']);
const ends: Answer = (m, cli) => { cli.chunk('noted', sessionIn(m)); cli.send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } }); };
const block = z.object({ type: z.string(), text: z.string().optional() });
const sentIn = (m: AcpMessage) => z.array(block).parse(m.params?.['prompt']);
const wordsIn = (m: AcpMessage): string => sentIn(m).map((b) => b.text ?? '').join('');
const promptsOf = (cli: Agent) => cli.calls.filter((c) => c.method === 'session/prompt');
/** How often `line` stands in what a process was sent. */
const times = (cli: Agent | undefined, line: string): number => (cli === undefined ? 0 : promptsOf(cli).map(wordsIn).join('\n').split(line).length - 1);

/** Whether it is the chat's own: a pick's one-word check is given no tools. */
const OPENS: ReadonlySet<string | undefined> = new Set(['session/new', 'session/resume', 'session/load']);
const isChat = (cli: Agent): boolean => JSON.stringify(cli.calls.find((c) => OPENS.has(c.method))?.params?.['mcpServers'] ?? []) !== '[]';

const HERE = { here: true } as const, SCRIPT = { from: 'a script' } as const;
const FIRST = 'how do I run the parser?', SECOND = 'and the tests?', THIRD = 'what else is there?';
type Line = readonly [string, typeof HERE | typeof SCRIPT];
const RECAP = 'holds none of its earlier lines';
const open = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const stop of open) await stop();
  vi.restoreAllMocks();
});

const chat = async (id: string, at: { readonly cwd?: string; readonly db?: string; readonly answers?: Parameters<typeof acpAgents>[2]; readonly hookIn?: Readonly<Record<string, string>> } = {}) => {
  vi.spyOn(bins, 'cliVersion').mockResolvedValue(ok('1.0.129'));
  await writeConfig(paths.config, { hookIn: at.hookIn ?? { cursor: 'yes' } });
  const answer: { next: Answer } = { next: ends }, seen: Stamped[] = [];
  const all = acpAgents(BIN, (m, cli) => { void (isChat(cli) ? answer.next : ends)(m, cli); }, at.answers);
  const cwd = at.cwd ?? await tempRepo();
  const b = await mustBoot({ cwd, db: at.db ?? ':memory:', auth: NO_AUTH, workers: 'none', preferred: id });
  const stop = async (): Promise<void> => { open.delete(stop); await b.stop(); };
  open.add(stop);
  if (b.front.candidate !== id) await b.front.select(id);
  b.bus.subscribe((e) => { seen.push(e); });
  /** The chat's own processes, in the order they started. */
  const chats = (): readonly Agent[] => all.filter(isChat);
  const notes = (): readonly string[] => seen.flatMap((e) => (e.type === 'turn.unmodeled' && e.kind === 'session' ? [e.text] : []));
  /** The lines, each after the one before is answered, and whether each was. */
  const says = async (...lines: readonly Line[]): Promise<readonly boolean[]> => {
    const answered: boolean[] = [];
    for (const [line, by] of lines) answered.push((await b.front.run(line, by)).ok);
    return answered;
  };
  /** How often each line stands in what the `n`th process was sent. */
  const heard = (n: number, ...lines: readonly string[]): readonly number[] => lines.map((line) => times(chats()[n], line));
  return { b, cwd, answer, chats, notes, says, heard, seen, stop };
};

describe.each(['acp:cursor', 'acp:copilot'])('the two sessions of a chat on %s', (id) => {
  it('never give the user’s own a line from elsewhere as one they typed: it is told of it, with who sent it', async () => {
    const c = await chat(id);
    await c.says([FIRST, SCRIPT], [SECOND, HERE]);
    expect([c.chats().length, c.heard(0, FIRST, SECOND), c.heard(1, FIRST, `- asked (from a script): ${FIRST}`, SECOND)]).toEqual([2, [1, 0], [1, 1, 1]]);
    expect(c.chats().slice(1).flatMap(promptsOf).map(wordsIn)).toEqual([expect.stringMatching(/and the tests\?$/u)]);
  });

  it('go on, each on its own first process, as lines from here and elsewhere take turns', async () => {
    const c = await chat(id);
    await c.says([FIRST, HERE], [SECOND, SCRIPT], [THIRD, HERE]);
    expect(c.chats().map((cli) => promptsOf(cli).length)).toEqual([2, 1]);
    expect(c.heard(0, FIRST, SECOND, `- asked (from a script): ${SECOND}`, THIRD)).toEqual([1, 1, 1, 1]);
    expect(c.notes()).toEqual([]);
  });

  it('are one process where only the user writes', async () => {
    const c = await chat(id);
    await c.says([FIRST, HERE], [SECOND, HERE]);
    expect(c.chats().map((cli) => promptsOf(cli).length)).toEqual([2]);
  });

  it('file a task as the user from a line typed here, and in the sandbox from any other', async () => {
    const c = await chat(id);
    vi.spyOn(c.b.tasks, 'start').mockReturnValue(undefined);
    let n = 0;
    c.answer.next = async (m, cli) => {
      await world.ctx?.dispatch('delegate', { task: `add part ${String(n += 1)}`, doneWhen: ['it is there'], constraints: [], mode: 'implement' });
      await ends(m, cli);
    };
    await c.says([FIRST, HERE], [SECOND, SCRIPT]);
    const rows = c.b.store.tasks();
    expect(rows.ok ? rows.value.map((r) => r.origin?.facts?.ranAsPerson) : rows.error).toEqual([true, undefined]);
  });

  const LATE = { sessionId: 's1', toolCall: { toolCallId: 'late', title: 'publish it', kind: 'execute', rawInput: { command: 'npm publish' } }, options: [{ kind: 'allow_once', optionId: 'once' }, { kind: 'reject_once', optionId: 'no' }] };
  it.each([['y', 'once'], ['n', 'no']] as const)('put to the user what the CLI asks for after its answer to a line of theirs, and do as they say (%s)', async (said, optionId) => {
    const c = await chat(id);
    await c.says([FIRST, HERE]);
    const [cli] = c.chats(), asked = cli?.request('late', 'session/request_permission', LATE);
    const card = await vi.waitFor(() => {
      const up = c.b.asker.pending()[0];
      if (up === undefined) throw new Error('no card is up');
      return up;
    });
    // The next line is answered while the card waits, and leaves it up.
    expect(await c.says([SECOND, HERE])).toEqual([true]);
    expect(c.b.asker.pending().map((q) => q.questionId)).toEqual([card.questionId]);
    c.b.asker.answer(card.questionId, said, 'here');
    expect((await asked)?.result).toEqual({ outcome: { outcome: 'selected', optionId } });
    if (said === 'y') cli?.tool({ sessionUpdate: 'tool_call_update', toolCallId: 'late', status: 'completed', rawOutput: 'published' });
    await vi.waitFor(() => { expect(c.seen.filter((e) => e.type === 'tool.result')).toHaveLength(1); });
    expect([c.chats().length, c.seen.filter((e) => e.type === 'tool.called').length]).toEqual([1, 1]);
  });

  it('show what the CLI goes on to say after its answer, and refuse what it asks for then in the session of other senders', async () => {
    const c = await chat(id);
    await c.says([FIRST, SCRIPT]);
    const [cli] = c.chats();
    cli?.chunk('the build passed');
    const asked = await cli?.request('late', 'session/request_permission', LATE);
    expect(asked?.result).toEqual({ outcome: { outcome: 'cancelled' } });
    await c.says([SECOND, SCRIPT]);
    expect(c.seen.flatMap((e) => (e.type === 'turn.delta' ? [e.text] : [])).join('')).toMatch(/the build passed\n\nIt asked to run “publish it” with no line of yours open, so Briefy did not allow it\./u);
    expect(c.seen.filter((e) => e.type === 'tool.called')).toEqual([]);
    expect([c.chats().length, c.heard(0, FIRST, SECOND)]).toEqual([1, [1, 1]]);
  });

  describe.each([['the user’s own', HERE], ['the other', SCRIPT]] as const)('where %s is lost', (_whose, by) => {
    const begun = async (): ReturnType<typeof chat> => { const c = await chat(id); await c.says([FIRST, by]); return c; };

    it('bring it the chat once, and its line once, after its process is gone', async () => {
      const c = await begun();
      c.chats()[0]?.child.emit('close');
      await c.says([SECOND, by], [THIRD, by]);
      expect([c.chats().length, c.heard(0, SECOND), c.heard(1, RECAP, FIRST, SECOND, THIRD), c.notes().length]).toEqual([2, [0], [1, 1, 1, 1], 1]);
    });

    it('do not say again by itself a line its process ended on, and name it to the next one', async () => {
      const c = await begun();
      c.answer.next = (_m, cli) => { cli.child.emit('close'); };
      expect(await c.says([SECOND, by])).toEqual([false]);
      c.answer.next = ends;
      await c.says([THIRD, by]);
      expect([c.chats().length, c.heard(0, SECOND), c.heard(1, SECOND, THIRD, 'this turn failed:')]).toEqual([2, [1], [1, 1, 1]]);
    });

    it('say the line it was signed out on once more, on a new session with the chat', async () => {
      const c = await begun();
      c.answer.next = (m, cli) => { c.answer.next = ends; cli.send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Authentication required' } }); };
      expect(await c.says([SECOND, by])).toEqual([true]);
      expect([c.chats().length, c.heard(0, SECOND), c.heard(1, RECAP, FIRST, SECOND)]).toEqual([2, [1], [1, 1, 1]]);
    });
  });

  it('both open on the chat’s newest turns after Briefy starts again, where the agent takes no session up again', async () => {
    const at = { cwd: await tempRepo(), db: join(await tempDir(), 'store.sqlite') }, before = await chat(id, at);
    await before.says([FIRST, SCRIPT]);
    await before.stop();
    const c = await chat(id, at);
    await c.says([SECOND, HERE], [THIRD, SCRIPT]);
    expect(c.heard(0, `- asked (from a script): ${FIRST}`, SECOND)).toEqual([1, 1]);
    expect(c.heard(1, 'This conversation was restarted', FIRST, THIRD)).toEqual([1, 1, 1]);
  });

  it('go on in the same session, whatever it holds: the CLI compacts its own', async () => {
    const c = await chat(id), PIECES = 10, CHARS = 4;
    c.answer.next = (m, cli) => {
      for (let i = 0; i < PIECES; i += 1) cli.chunk('word '.repeat((FRONT.threadTokens * CHARS) / PIECES / 'word '.length));
      return ends(m, cli);
    };
    await c.says([FIRST, HERE]);
    c.answer.next = ends;
    await c.says([SECOND, HERE]);
    expect(c.chats()[0]?.child.kill).not.toHaveBeenCalled();
    expect([c.chats().length, c.heard(0, FIRST, SECOND), c.notes()]).toEqual([1, [1, 1], []]);
  });

  describe('where a session that has answered refuses a line', () => {
    const REFUSES: Answer = (m, cli) => { cli.send({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'the context is too long' } }); };
    const refused = async (...answers: readonly Answer[]) => {
      const c = await chat(id), left = [...answers];
      await c.says([FIRST, HERE]);
      c.answer.next = (m, cli) => (left.shift() ?? ends)(m, cli);
      return { c, ok: await c.says([SECOND, HERE]) };
    };

    it('ask it once more in a new one on the newest turns, say why, and go on there', async () => {
      const { c, ok } = await refused(REFUSES);
      await c.says([THIRD, HERE]);
      expect([ok, c.chats().length, c.heard(0, SECOND, THIRD), c.heard(1, RECAP, FIRST, SECOND, THIRD)]).toEqual([[true], 2, [1, 0], [1, 1, 1, 1]]);
      expect(c.chats().map((cli) => cli.child.kill.mock.calls.length)).toEqual([1, 0]);
      expect(c.notes()).toEqual([expect.stringContaining('the context is too long')]);
    });

    it.each([
      ['a word', (cli: Agent) => { cli.chunk('I will'); }],
      ['a thought', (cli: Agent) => { cli.tool({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'let me see' } }); }],
      ['a call', (cli: Agent) => { cli.tool({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'run it', kind: 'execute', status: 'pending', rawInput: {} }); }],
    ])('never ask it again once %s of it came, and keep the session', async (_what, came) => {
      const { c, ok } = await refused((m, cli) => { came(cli); return REFUSES(m, cli); });
      await c.says([THIRD, HERE]);
      expect([ok, c.chats().length, c.heard(0, FIRST, SECOND, THIRD), c.notes()]).toEqual([[false], 1, [1, 1, 1], []]);
    });

    it('stay on the session that has the chat where a new one refuses it too, as on a spent plan', async () => {
      const { c, ok } = await refused(REFUSES, REFUSES, REFUSES, REFUSES);
      expect([ok, await c.says([THIRD, HERE]), await c.says(['once more', HERE])]).toEqual([[false], [false], [true]]);
      expect([c.chats().length, c.heard(0, FIRST, SECOND, THIRD, 'once more'), c.heard(1, SECOND), c.heard(2, THIRD)]).toEqual([3, [1, 1, 1, 1], [1], [1]]);
      expect(c.chats().map((cli) => cli.child.kill.mock.calls.length)).toEqual([0, 1, 1]);
    });
  });

  it('are told that an earlier line had a picture, and are not sent it again', async () => {
    const c = await chat(id);
    writeFileSync(join(c.cwd, 'shot.png'), pngOf(1, 1, () => [0, 0, 0]));
    await c.says(['what is on @shot.png', HERE]);
    c.chats()[0]?.child.emit('close');
    await c.says([SECOND, HERE]);
    expect(c.chats().map((cli) => promptsOf(cli).map((m) => sentIn(m).map((b) => b.type)))).toEqual([[['text', 'image']], [['text']]]);
    expect(c.heard(1, '(with 1 picture, not sent again)')).toEqual([1]);
  });
});

const FOURTH = 'and what is left?', RESTARTED = 'This conversation was restarted';
type Method = 'session/resume' | 'session/load';
const CAN: Readonly<Record<Method, object>> = { 'session/resume': { sessionCapabilities: { resume: {}, options: {} } }, 'session/load': { loadSession: true, sessionCapabilities: { options: {} } } };
/** An agent that takes its sessions up again by `method`, and says what a new one starts with, each session under an id of its own. */
const keeping = (method: Method, over: Parameters<typeof acpAgents>[2] = () => undefined): NonNullable<Parameters<typeof acpAgents>[2]> => {
  return (m, cli) => {
    const said = over(m, cli);
    if (said !== undefined) return said;
    if (m.method === 'initialize') return { result: { protocolVersion: 1, agentCapabilities: CAN[method] } };
    if (m.method === 'session/new') return { result: { sessionId: randomUUID() } };
    return m.method === method || m.method === 'session/options' ? { result: {} } : undefined;
  };
};
/** An agent that answers each method as `says` has it. */
const saying = (says: ReadonlyMap<string | undefined, (m: AcpMessage, cli: Agent) => object>): NonNullable<Parameters<typeof acpAgents>[2]> => (m, cli) => {
  const said = says.get(m.method);
  return said === undefined ? undefined : { result: said(m, cli) };
};
const callsOf = (cli: Agent | undefined, method: string): readonly AcpMessage[] => cli?.calls.filter((m) => m.method === method) ?? [];

type Again = { readonly by?: Method; readonly after?: Parameters<typeof acpAgents>[2]; /** The answers the second start finds. */ readonly hookIn?: Readonly<Record<string, string>> };
/** The chat on `id` answered `lines`, Briefy started again, and the chat after it. */
const restartedOn = async (id: string, lines: readonly Line[], o: Again = {}) => {
  const by = o.by ?? 'session/resume', at = { cwd: await tempRepo(), db: join(await tempDir(), 'store.sqlite') };
  const before = await chat(id, { ...at, answers: keeping(by) });
  await before.says(...lines);
  const ids = before.chats().map((cli) => sessionIn(promptsOf(cli)[0]));
  await before.stop();
  return { ids, cwd: at.cwd, c: await chat(id, { ...at, answers: keeping(by, o.after), ...(o.hookIn === undefined ? {} : { hookIn: o.hookIn }) }) };
};

describe.each(['acp:cursor', 'acp:copilot'])('a chat on %s whose agent keeps its sessions', (id) => {
  const restarted = (lines: readonly Line[], o: Again = {}) => restartedOn(id, lines, o);

  it.each(['session/resume', 'session/load'] as const)('goes on in each of its two sessions, whole, after Briefy starts again (%s)', async (by) => {
    const { ids, cwd, c } = await restarted([[FIRST, HERE], [SECOND, SCRIPT]], { by });
    await c.says([THIRD, HERE], [FOURTH, SCRIPT]);
    expect(c.chats().map((cli) => [sessionIn(callsOf(cli, by)[0]), sessionIn(promptsOf(cli)[0])])).toEqual(ids.map((saved) => [saved, saved]));
    expect(c.chats().map((cli) => callsOf(cli, by)[0]?.params)).toEqual(ids.map((sessionId) => ({ sessionId, cwd, mcpServers: [expect.objectContaining({ name: 'briefy' })] })));
    // No session is opened that nobody asked for.
    expect(c.chats().flatMap((cli) => callsOf(cli, 'session/new'))).toEqual([]);
    expect([c.heard(0, FIRST, RECAP, `- asked (from a script): ${SECOND}`, THIRD), c.heard(1, FIRST, SECOND, RESTARTED, FOURTH)]).toEqual([[0, 0, 1, 1], [0, 0, 0, 1]]);
    expect(c.notes()).toEqual([]);
  });

  it('shows, asks and runs nothing of a history the agent says back as it loads the session', async () => {
    const asked: Promise<AcpMessage>[] = [], call = { toolCallId: 'old', title: 'remove the old build', kind: 'execute', rawInput: { command: 'rm -r build' } };
    const { c } = await restarted([[FIRST, HERE]], { by: 'session/load', after: (m, cli) => {
      if (m.method !== 'session/load') return undefined;
      const session = sessionIn(m);
      cli.tool({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'an earlier line' } }, session);
      cli.chunk('an earlier answer', session);
      cli.tool({ sessionUpdate: 'tool_call', ...call, status: 'completed' }, session);
      asked.push(cli.request('old', 'session/request_permission', { sessionId: session, toolCall: call, options: [{ kind: 'allow_once', optionId: 'once' }] }));
      return { result: {} };
    } });
    await c.says([SECOND, HERE]);
    expect((await Promise.all(asked)).map((m) => m.result)).toEqual([{ outcome: { outcome: 'cancelled' } }]);
    const shown = JSON.stringify(c.seen);
    expect(['an earlier line', 'an earlier answer', 'remove the old build', 'rm -r build'].filter((words) => shown.includes(words))).toEqual([]);
    expect(c.seen.flatMap((e) => (e.type === 'turn.delta' ? [e.text] : []))).toEqual(['noted']);
  });

  /** The settings a session says it has: whether it asks before a call, and its mode. */
  const settings = (allows: string, mode: string) => [{ id: 'allow_all', type: 'select', currentValue: allows, options: [] }, { id: 'mode', category: 'mode', type: 'select', currentValue: mode, options: [] }];
  /** An agent whose new sessions ask, and whose saved one was left asking for nothing. `takes`: whether it takes a change.
   *  `can`: what it offers of its sessions beside taking one up. */
  const leftOpen = (o: { readonly takes: boolean; readonly can: readonly string[] }): Parameters<typeof acpAgents>[2] => {
    const now = { allow_all: 'on', mode: 'autopilot' };
    const asks = { configOptions: settings('off', 'agent') }, stands = () => ({ configOptions: settings(now.allow_all, now.mode) });
    const says = new Map<string | undefined, (m: AcpMessage) => object>([
      ['initialize', () => ({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: Object.fromEntries(['resume', ...o.can].map((name) => [name, {}])) } })],
      ['session/options', () => asks],
      ['session/new', () => ({ sessionId: 'beside', ...asks })],
      ['session/close', () => ({})],
      ['session/delete', () => ({})],
      ['session/resume', stands],
      ['session/set_config_option', (m) => {
        if (o.takes) Object.assign(now, { [String(m.params?.['configId'])]: m.params?.['value'] });
        return stands();
      }],
    ]);
    return saying(says);
  };

  it.each([
    ['as the agent says them', ['options', 'close', 'delete'], []],
    ['read off a session it ends again', ['close', 'delete'], ['session/new', 'session/close', 'session/delete']],
    ['read off a session it closes, where it deletes none', ['close'], ['session/new', 'session/close']],
  ] as const)('puts a session it takes up on the settings a new one has today, %s, before the line', async (_how, can, beside) => {
    const { ids, c } = await restarted([[FIRST, HERE]], { after: leftOpen({ takes: true, can }) });
    await c.says([SECOND, HERE]);
    const [cli] = c.chats();
    expect(callsOf(cli, 'session/set_config_option').map((m) => m.params)).toEqual([{ sessionId: ids[0], configId: 'allow_all', value: 'off' }, { sessionId: ids[0], configId: 'mode', value: 'agent' }]);
    expect(callsOf(cli, 'session/prompt').map(sessionIn)).toEqual([ids[0]]);
    const extra = cli?.calls.filter((m) => m.method === 'session/new' || m.params?.['sessionId'] === 'beside') ?? [];
    expect(extra.map((m) => m.method)).toEqual(beside);
  });

  it.each([
    ['has the session no longer', (m: AcpMessage) => (m.method === 'session/resume' ? { error: { code: -32002, message: 'Resource not found' } } : undefined)],
    ['takes none up any more', (m: AcpMessage) => (m.method === 'initialize' ? { result: { protocolVersion: 1 } } : undefined)],
    ['does not take today’s settings', leftOpen({ takes: false, can: ['options'] })],
    ['has no way to say what a new session may do', leftOpen({ takes: true, can: [] })],
  ] as const)('goes on in a new session on the summary, with one note, where the agent %s', async (_why, after) => {
    const { ids, c } = await restarted([[FIRST, HERE]], { after });
    await c.says([SECOND, HERE], [THIRD, HERE]);
    expect([c.chats().length, c.heard(0, RECAP, FIRST, SECOND, THIRD)]).toEqual([1, [1, 1, 1, 1]]);
    expect(c.chats().flatMap(promptsOf).map(sessionIn)).not.toContain(ids[0]);
    expect(c.notes()).toEqual([expect.stringContaining('could not be taken up again')]);
  });

  it('goes on in a new session on the summary where the agent’s process ends as it takes the session up', async () => {
    const { c } = await restarted([[FIRST, SCRIPT]], { after: (m, cli) => { if (m.method === 'session/resume') cli.child.emit('close'); return undefined; } });
    await c.says([SECOND, SCRIPT]);
    expect([c.chats().flatMap(promptsOf).length, c.heard(1, RESTARTED, FIRST, SECOND), c.notes().length]).toEqual([1, [1, 1, 1], 1]);
  });

  it('is asked for no session that never answered a line', async () => {
    const at = { cwd: await tempRepo(), db: join(await tempDir(), 'store.sqlite') }, before = await chat(id, { ...at, answers: keeping('session/resume') });
    before.answer.next = (m, cli) => { cli.send({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'no' } }); };
    expect(await before.says([FIRST, HERE])).toEqual([false]);
    await before.stop();
    const c = await chat(id, { ...at, answers: keeping('session/resume') });
    await c.says([SECOND, HERE]);
    expect([c.chats().flatMap((cli) => callsOf(cli, 'session/resume')).length, c.heard(0, SECOND)]).toEqual([0, [1]]);
  });

  it.each([['the user’s own', HERE], ['the other', SCRIPT]] as const)('opens %s again, whole, once its process is gone, and says so once', async (_whose, by) => {
    const c = await chat(id, { answers: keeping('session/resume') });
    await c.says([FIRST, by]);
    for (const cli of c.chats()) cli.child.emit('close');
    await c.says([SECOND, by]);
    await c.says([THIRD, by]);
    const sessions = c.chats().flatMap(promptsOf).map(sessionIn);
    expect([c.chats().length, sessions.length, new Set(sessions).size]).toEqual([2, 3, 1]);
    expect(c.heard(1, RECAP, FIRST, SECOND, THIRD)).toEqual([0, 0, 1, 1]);
    expect(c.notes()).toEqual([expect.stringContaining('opened again with its whole conversation')]);
  });
});

type Setting = { readonly id: string; readonly category?: string; readonly type: 'select'; currentValue: string; readonly options: readonly { readonly value: string; readonly name: string }[] };
const pick = (id: string, category: string, values: readonly string[]): Setting => ({ id, category, type: 'select', currentValue: values[0] ?? '', options: values.map((value) => ({ value, name: value })) });
/** An agent whose sessions list `commands` as they open, and stand on settings of their own: a mode, and `levels` of effort
 *  where it offers any, the first its own. `keeps`: it takes a saved session up again, as that was left. */
const offering = (o: { readonly commands?: readonly object[]; readonly levels?: readonly string[]; readonly keeps?: true; readonly stuck?: string } = {}) => {
  const sessions = new Map<string, readonly Setting[]>();
  const fresh = (): readonly Setting[] => [pick('mode', 'mode', ['ask', 'autopilot']), ...(o.levels === undefined ? [] : [pick('think', 'thought_level', o.levels)])];
  const stands = (id: string) => ({ configOptions: sessions.get(id) ?? [] });
  const says = new Map<string | undefined, (m: AcpMessage, cli: Agent) => object>([
    ['initialize', () => ({ protocolVersion: 1, agentCapabilities: o.keeps === true ? CAN['session/resume'] : {} })],
    ['session/new', (_m, cli) => {
      const sessionId = randomUUID();
      sessions.set(sessionId, fresh());
      if (o.commands !== undefined) lists(cli, sessionId, o.commands);
      return { sessionId, ...stands(sessionId) };
    }],
    ['session/options', () => ({ configOptions: fresh() })],
    ['session/resume', (m) => stands(sessionIn(m))],
    ['session/set_config_option', (m) => {
      const { configId, value } = z.object({ configId: z.string(), value: z.string() }).parse(m.params), one = sessions.get(sessionIn(m))?.find((s) => s.id === configId);
      if (one !== undefined && configId !== o.stuck) one.currentValue = value;
      return stands(sessionIn(m));
    }],
  ]);
  /** The agent moves a setting by itself, and says so. */
  const moves = (cli: Agent, id: string, configId: string, value: string): void => {
    const one = sessions.get(id)?.find((s) => s.id === configId);
    if (one !== undefined) one.currentValue = value;
    cli.tool({ sessionUpdate: 'config_option_update', ...stands(id) }, id);
  };
  return { answers: saying(says), moves };
};
const lists = (cli: Agent, session: string, availableCommands: unknown): void => { cli.tool({ sessionUpdate: 'available_commands_update', availableCommands }, session); };
const TIDY = { name: 'tidy', description: 'tidies the code', input: { hint: '<folder>' } }, SHIP = { name: 'shipit', description: 'ships it' };
const setsIn = (cli: Agent | undefined) => callsOf(cli, 'session/set_config_option').map((m) => [m.params?.['configId'], m.params?.['value']]);

describe.each(['acp:cursor', 'acp:copilot'])('the slash commands of the CLI in a chat on %s', (id) => {
  const listing = async (commands: readonly object[] = [TIDY, SHIP]) => { const agent = offering({ commands }), c = await chat(id, { answers: agent.answers }); await c.says([FIRST, HERE]); return { c, agent }; };
  const menu = async (c: Awaited<ReturnType<typeof chat>>) => (await c.b.front.cliMenu()).map((row) => row.label);

  it('stand in the menu and in the help as the CLI describes them, from its session’s opening on', async () => {
    const { c } = await listing();
    expect(await c.b.front.cliMenu()).toEqual([{ value: '/tidy', label: '/tidy <folder>', description: expect.stringMatching(/tidies the code$/u) as unknown }, { value: '/shipit', label: '/shipit', description: expect.stringMatching(/ships it$/u) as unknown }]);
    expect(await c.b.front.help('all')).toContain('/tidy <folder> — tidies the code');
  });

  it('follow a new list in the middle of the conversation, and keep the last one where a list has another shape', async () => {
    const { c } = await listing(), [cli] = c.chats();
    if (cli === undefined) throw new Error('no chat started');
    const session = sessionIn(promptsOf(cli)[0]);
    lists(cli, session, [SHIP, { title: 'no name' }]);
    await vi.waitFor(async () => { expect(await menu(c)).toEqual(['/shipit']); });
    lists(cli, session, 'none');
    await c.says([SECOND, HERE]);
    expect(await menu(c)).toEqual(['/shipit']);
  });

  it('go to the agent as they were typed here, and as words from anyone else', async () => {
    const { c } = await listing();
    await c.says(['/tidy src now', HERE], ['/tidy src now', SCRIPT], ['/nothing here', HERE]);
    expect(c.chats().map((cli) => promptsOf(cli).map(wordsIn).map((said) => said.startsWith('/')))).toEqual([[false, true, false], [false]]);
    expect(c.chats()[0]?.calls.filter((m) => m.method === 'session/prompt').map(sentIn)[1]).toEqual([{ type: 'text', text: '/tidy src now' }]);
  });

  it('go alone as the first line of a new session too, and the next line brings it the chat', async () => {
    const { c } = await listing();
    c.chats()[0]?.child.emit('close');
    await c.says(['/tidy', HERE], [SECOND, HERE], [THIRD, HERE]);
    const said = c.chats().slice(1).flatMap(promptsOf).map(wordsIn);
    expect([said.length, said[0]]).toEqual([3, '/tidy']);
    expect(c.heard(1, 'The conversation starts here:', RECAP, FIRST, SECOND, THIRD)).toEqual([1, 1, 1, 1, 1]);
  });

  it('never include one that changes the sign-in, the guards or the conversation Briefy holds', async () => {
    const { c } = await listing([SHIP, ...['logout', 'permissions', 'sandbox', 'clear', 'resume'].map((name) => ({ name, description: `does ${name}` }))]);
    expect(await menu(c)).toEqual(['/shipit']);
    await c.says(['/cli permissions', HERE], ['/cli clear', HERE]);
    expect(c.chats().flatMap(promptsOf).map(wordsIn).filter((said) => said.startsWith('/'))).toEqual([]);
  });

  it.each([
    { how: 'is put back, and said', stuck: undefined, opened: 1, says: 'Briefy put it back' },
    { how: 'ends the session where the CLI does not take it back', stuck: 'mode', opened: 2, says: 'its session ends here' },
  ])('leave the session’s mode as it was: a change of it $how', async ({ stuck, opened, says }) => {
    const agent = offering({ commands: [TIDY], ...(stuck === undefined ? {} : { stuck }) }), c = await chat(id, { answers: agent.answers });
    await c.says([FIRST, HERE]);
    c.answer.next = (m, cli) => { agent.moves(cli, sessionIn(m), 'mode', 'autopilot'); return ends(m, cli); };
    await c.says(['/tidy', HERE]);
    expect(setsIn(c.chats()[0])).toEqual([['mode', 'ask']]);
    expect(c.notes()).toEqual([expect.stringContaining(says)]);
    c.answer.next = ends;
    expect(await c.says([SECOND, HERE])).toEqual([true]);
    expect(c.chats().length).toBe(opened);
  });
});

it('Copilot’s other names for what a chat keeps out are kept out too', async () => {
  const c = await chat('acp:copilot', { answers: offering({ commands: ['yolo', 'allow-all', 'new', 'models', 'shipit'].map((name) => ({ name, description: 'x' })) }).answers });
  await c.says([FIRST, HERE]);
  expect((await c.b.front.cliMenu()).map((row) => row.value)).toEqual(['/shipit']);
});

describe('a chat on Cursor, which loads a session and offers nothing else of it', () => {
  const LOADS = { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } };
  type Left = { readonly mode: string; readonly takes?: false; readonly says?: 'option'; readonly also?: readonly object[] };
  /** `mode`: the one its saved session was left in. `takes`: whether it moves to the one it is put on. `says`: it names its
   *  mode as a setting too. */
  const loading = (o: Left): NonNullable<Parameters<typeof acpAgents>[2]> => {
    const now = { mode: o.mode };
    const stands = () => ({
      modes: { currentModeId: now.mode, availableModes: ['agent', 'plan', 'ask'].map((mode) => ({ id: mode, name: mode })) },
      configOptions: [...(o.says === undefined ? [] : [{ ...pick('mode', 'mode', ['agent', 'plan', 'ask']), currentValue: now.mode }]), pick('model', 'model', ['fast-1']), ...(o.also ?? [])],
    });
    const moves = (to: unknown): void => { if (o.takes !== false) now.mode = String(to); };
    return saying(new Map<string | undefined, (m: AcpMessage) => object>([
      ['initialize', () => LOADS],
      ['session/load', stands],
      ['session/set_mode', (m) => { moves(m.params?.['modeId']); return {}; }],
      ['session/set_config_option', (m) => { moves(m.params?.['value']); return stands(); }],
    ]));
  };
  const goneOn = async (o: Left) => {
    const { ids, c } = await restartedOn('acp:cursor', [[FIRST, HERE]], { by: 'session/load', after: loading(o) });
    await c.says([SECOND, HERE]);
    const [cli] = c.chats();
    return { c, ids, asked: cli?.calls.map((m) => m.method).filter((method) => method !== 'initialize') ?? [], cli };
  };

  it.each([
    ['as it stands there', { mode: 'agent' }, []],
    ['set, and said by the agent as it loads it again', { mode: 'plan' }, ['session/set_mode', 'session/load']],
    ['set as the setting it names', { mode: 'plan', says: 'option' }, ['session/set_config_option']],
  ] as const)('goes on whole, in the mode a new one starts in, %s, with no session beside it', async (_how, left, sets) => {
    const { c, ids, asked, cli } = await goneOn(left);
    expect(asked).toEqual(['session/load', ...sets, 'session/prompt']);
    expect(callsOf(cli, 'session/prompt').map(sessionIn)).toEqual(ids);
    expect(callsOf(cli, 'session/set_mode').map((m) => m.params?.['modeId'])).toEqual(asked.includes('session/set_mode') ? ['agent'] : []);
    expect([c.heard(0, RECAP, FIRST, SECOND), c.notes()]).toEqual([[0, 0, 1], []]);
  });

  it.each([
    ['does not say it is in that mode', { mode: 'plan', takes: false }, 'did not take today’s mode'],
    ['does not take that mode as a setting', { mode: 'plan', takes: false, says: 'option' }, 'did not take today’s mode'],
    ['names a setting nothing says today’s value of', { mode: 'agent', also: [{ id: 'allow_all', type: 'select', currentValue: 'on', options: [] }] }, 'does not say what a new session starts with'],
  ] as const)('goes on in a new session on the summary, saying why, where it %s', async (_why, left, why) => {
    const { c, ids, cli } = await goneOn(left);
    expect(callsOf(cli, 'session/prompt').map(sessionIn)).not.toContain(ids[0]);
    expect([c.heard(0, RECAP, FIRST, SECOND), c.notes()]).toEqual([[1, 1, 1], [expect.stringContaining(why)]]);
  });

  const UNTRUSTED = 'Invalid request: Workspace Trust Required: the folder is not trusted.\nRun \'agent\' in this folder to decide.';
  const refusing = (...methods: readonly string[]): NonNullable<Parameters<typeof acpAgents>[2]> => (m, cli) =>
    (methods.includes(m.method ?? '') ? { error: { code: -32600, message: UNTRUSTED } } : loading({ mode: 'agent' })(m, cli));

  it('goes on in a new session where the agent refuses the saved one, with the reason as it gave it', async () => {
    const { c } = await restartedOn('acp:cursor', [[FIRST, HERE]], { by: 'session/load', after: refusing('session/load') });
    expect(await c.says([SECOND, HERE])).toEqual([true]);
    expect([c.heard(0, RECAP, FIRST, SECOND), c.notes()]).toEqual([[1, 1, 1], [expect.stringContaining(UNTRUSTED)]]);
  });

  it('gives that reason whole as the error where a new one is refused as well', async () => {
    const { c } = await restartedOn('acp:cursor', [[FIRST, HERE]], { by: 'session/load', after: refusing('session/load', 'session/new') });
    expect(await c.says([SECOND, HERE])).toEqual([false]);
    expect(c.chats().flatMap(promptsOf)).toEqual([]);
    expect(c.seen.flatMap((e) => (e.type === 'turn.error' ? [e.message] : []))).toEqual([expect.stringContaining(UNTRUSTED)]);
  });
});

const cardUp = (c: Awaited<ReturnType<typeof chat>>) => vi.waitFor(() => {
  const [up] = c.b.asker.pending();
  if (up === undefined) throw new Error('no card is up');
  return up;
}, { timeout: 10_000 });

describe('a command of Copilot’s that publishes', () => {
  const NAMES = ['share', 'delegate', 'remote'].map((name) => ({ name, description: 'x' }));
  const copilot = async () => { const c = await chat('acp:copilot', { answers: offering({ commands: NAMES }).answers }); await c.says([FIRST, HERE]); return c; };
  const sent = (c: Awaited<ReturnType<typeof chat>>) => c.chats().flatMap(promptsOf).map(wordsIn).filter((said) => said.startsWith('/'));

  it.each([
    ['y', '/share gist', ['/share gist']], ['n', '/share gist', []],
    ['y', '/delegate fix the user’s parser', ['/delegate fix the user’s parser']], ['n', '/remote on', []],
  ] as const)('waits for the user’s card, on full-auto too, and on %s of %s sends %j', async (answer, line, sends) => {
    const c = await copilot();
    await c.b.front.run('/mode full-auto');
    const turn = c.says([line, HERE]);
    const card = await cardUp(c);
    expect([sent(c), card.text]).toEqual([[], expect.stringMatching(/posts what others can read/u)]);
    c.b.asker.answer(card.questionId, answer, 'here');
    expect([await turn, sent(c)]).toEqual([[true], sends]);
    expect(c.seen.flatMap((e) => (e.type === 'turn.delta' ? [e.text] : [])).join('').includes('was not sent to the CLI')).toBe(answer === 'n');
    expect(await c.says([SECOND, HERE])).toEqual([true]);
    expect(c.chats()).toHaveLength(1);
  });

  it('is sent with no card where it publishes nothing', async () => {
    const c = await copilot();
    expect(await c.says(['/share file a.md', HERE], ['/remote', HERE])).toEqual([true, true]);
    expect([sent(c), c.b.asker.pending()]).toEqual([['/share file a.md', '/remote'], []]);
  });
});

/** Whether a CLI runs a call of its own, by Briefy's hook and what the CLI asks of the chat then. */
type Decides = (o: { readonly command: string; readonly session: string; readonly cli: Agent }) => Promise<boolean>;
/** How the chat's newest process was started. */
const startedLast = (): readonly unknown[] => vi.mocked(spawn).mock.calls.filter(([bin]) => bin === BIN).at(-1) ?? [];
/** The CLI's own request for the call, and whether it was let through. */
const requested = async (cli: Agent, sessionId: string, call: object): Promise<boolean> => {
  const asked = await cli.request('ask', 'session/request_permission', { sessionId, toolCall: { toolCallId: 'c1', kind: 'execute', ...call }, options: [{ kind: 'allow_once', optionId: 'once' }, { kind: 'reject_once', optionId: 'no' }] });
  return JSON.stringify(asked.result).includes('once');
};
/** Copilot as it was measured: its hook decides first, and only an `ask` there becomes a request to the chat. */
const COPILOTS: Decides = async ({ command, session, cli }) => {
  const said = await fireHook(callHookIn(z.array(z.string()).parse(startedLast()[1])), { hook_event_name: 'PreToolUse', session_id: session, tool_use_id: 'c1', tool_name: 'Bash', tool_input: { command } });
  if (!said.includes('"ask"')) return said === '';
  return requested(cli, session, { title: command, rawInput: { command } });
};
/** Briefy's entry in the settings of the Cursor in this home, as Cursor reads it. */
const HOOKS = join(process.env['BRIEFY_HOME'] ?? '', 'person', '.cursor', 'hooks.json');
const hookFile = z.object({ hooks: z.object({ preToolUse: z.array(z.object({ command: z.string() })) }) });
const lentNow = (): string | undefined => (existsSync(HOOKS) ? hookFile.parse(JSON.parse(readFileSync(HOOKS, 'utf8'))).hooks.preToolUse[0]?.command : undefined);
const hookEnv = z.object({ env: z.object({ BRIEFY_CURSOR_HOOK: z.string() }) });
/** Cursor as it was measured: its hook has an id of its own for the call, an `ask` of a hook is a refusal, and after the
 *  hook's yes Cursor may ask the chat itself, by the title alone. */
const CURSORS: Decides = async ({ command, session, cli }) => {
  const entered = lentNow(), at = hookEnv.safeParse(startedLast()[2]);
  if (entered === undefined || !at.success) return true;
  const said = await fireHook(`BRIEFY_CURSOR_HOOK='${at.data.env.BRIEFY_CURSOR_HOOK}' ${entered}`, { hook_event_name: 'preToolUse', session_id: session, tool_use_id: randomUUID(), tool_name: 'Shell', tool_input: { command, cwd: '' } });
  if (said !== '' && !said.includes('"allow"')) return false;
  if (!command.startsWith('git push')) return true;
  return requested(cli, session, { title: `\`${command}\``, status: 'pending' });
};
/** A chat on full-auto whose CLI makes one call of `command` on each line. */
const onFullAuto = async (id: string, command: string, o: { readonly decides: Decides; readonly hookIn?: Readonly<Record<string, string>> }) => {
  const c = await chat(id, o.hookIn === undefined ? {} : { hookIn: o.hookIn }), ran: string[] = [];
  await c.b.front.run('/mode full-auto', HERE);
  c.answer.next = async (m, cli) => {
    const session = sessionIn(m);
    cli.tool({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: command, kind: 'execute', rawInput: { command }, status: 'pending' }, session);
    const runs = await o.decides({ command, session, cli });
    if (runs) ran.push(command);
    cli.tool({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: runs || o.decides === CURSORS ? 'completed' : 'failed', rawOutput: { content: 'x' } }, session);
    await ends(m, cli);
  };
  return { c, ran };
};

describe.each([['acp:copilot', COPILOTS], ['acp:cursor', CURSORS]] as const)('a call the CLI of %s makes by itself, whatever its own settings allow', (id, decides) => {
  it.each([['y', ['git push origin main']], ['n', []]] as const)('waits for one card of the user’s where it publishes, on full-auto too: on %s it runs %j', async (answer, runs) => {
    const { c, ran } = await onFullAuto(id, 'git push origin main', { decides, hookIn: { cursor: 'yes' } });
    const turn = c.says([FIRST, HERE]);
    const card = await cardUp(c);
    expect([ran, c.b.asker.pending().length]).toEqual([[], 1]);
    c.b.asker.answer(card.questionId, answer, 'here');
    expect([await turn, ran, c.b.asker.pending(), c.notes()]).toEqual([[true], runs, [], []]);
  });

  it('runs with no card where it is ordinary work on full-auto', async () => {
    const { c, ran } = await onFullAuto(id, 'touch made', { decides, hookIn: { cursor: 'yes' } });
    expect([await c.says([FIRST, HERE]), ran, c.b.asker.pending(), c.notes()]).toEqual([[true], ['touch made'], [], []]);
  });
});

describe('Briefy’s hook in the user’s Cursor', () => {
  const working = (hookIn: Readonly<Record<string, string>>) => onFullAuto('acp:cursor', 'touch made', { decides: CURSORS, hookIn });
  /** A yes on the card, on which the line goes on with the hook in place. */
  const added = async (c: Awaited<ReturnType<typeof chat>>, card: Awaited<ReturnType<typeof cardUp>>, turn: Promise<readonly boolean[]>): Promise<void> => {
    c.b.asker.answer(card.questionId, 'Add the entry', 'here');
    expect([await turn, c.notes(), lentNow() === undefined]).toEqual([[true], [], false]);
  };

  it('is there while the chat is, and gone once it ends', async () => {
    const { c } = await working({ cursor: 'yes' });
    await c.says([FIRST, HERE]);
    expect(lentNow()).toContain('BRIEFY_CURSOR_HOOK');
    await c.stop();
    expect(existsSync(HOOKS)).toBe(false);
  });

  it('stays out where the user said no, and the chat says what that means', async () => {
    const { c, ran } = await working({ cursor: 'no' });
    expect([await c.says([FIRST, HERE]), ran, existsSync(HOOKS)]).toEqual([[true], ['touch made'], false]);
    expect(c.notes()).toEqual([expect.stringContaining('so Briefy cannot ask before a command publishes')]);
  });

  it('is asked about before it is added, on the first line the user types', async () => {
    const { c } = await working({}), turn = c.says([FIRST, HERE]), card = await cardUp(c);
    expect([card.text, lentNow()]).toEqual([expect.stringContaining('~/.cursor/hooks.json'), undefined]);
    await added(c, card, turn);
  });

  it('is asked about for as long as the user takes, past a round’s own limit, and nothing starts before the answer', async () => {
    const { c } = await working({}), limit = LATENCY.managedRoundTimeoutMs;
    Object.assign(LATENCY, { managedRoundTimeoutMs: 50 });
    const turn = c.says([FIRST, HERE]), card = await cardUp(c);
    await delay(300);
    Object.assign(LATENCY, { managedRoundTimeoutMs: limit });
    expect([c.chats().length, c.b.asker.pending().length]).toEqual([0, 1]);
    await added(c, card, turn);
  });

  it('is asked about before a saved chat is taken up again, which then goes on whole with the hook', async () => {
    const { ids, c } = await restartedOn('acp:cursor', [[FIRST, HERE]], { hookIn: {} });
    c.b.front.expects();
    const turn = c.says([SECOND, HERE]), card = await cardUp(c);
    expect([card.text, c.chats().length]).toEqual([expect.stringContaining('~/.cursor/hooks.json'), 0]);
    await added(c, card, turn);
    expect(c.chats().map((cli) => sessionIn(promptsOf(cli)[0]))).toEqual(ids);
  });

  it('is not added, and nothing starts, where the user stops the line at the question', async () => {
    const { c } = await working({}), turn = c.says([FIRST, HERE]);
    await cardUp(c);
    c.b.front.cancel();
    expect([await turn, c.b.asker.pending(), c.chats().length, lentNow()]).toEqual([[false], [], 0, undefined]);
  });
});

describe('a folder the user has not trusted in Cursor yet', () => {
  let earlier = 0;
  const every = (): readonly unknown[] => vi.mocked(spawn).mock.calls.filter(([bin]) => bin === BIN).map(([, args]) => args);
  beforeEach(() => { earlier = every().length; });
  /** What each start of the CLI in this test was given, the newest last. */
  const starts = (): readonly unknown[] => every().slice(earlier);
  const PLAIN = ['acp'], TRUSTS = ['--trust', 'acp'], HOOK = '~/.cursor/hooks.json', TRUST: unknown = expect.stringMatching(/^Use Cursor in new\?\n/u);
  /** Cursor opens no session until one start says that the folder is trusted, and keeps that. */
  const wary = (then: NonNullable<Parameters<typeof acpAgents>[2]> = () => undefined): NonNullable<Parameters<typeof acpAgents>[2]> => (m, cli) => {
    const trusted = starts().some((args) => JSON.stringify(args) === JSON.stringify(TRUSTS));
    return OPENS.has(m.method) && !trusted ? { error: { code: -32600, message: 'Workspace Trust Required', data: { workspacePath: '/work/new' } } } : then(m, cli);
  };
  type Chat = Awaited<ReturnType<typeof chat>>;
  const errors = (c: Chat): readonly string[] => c.seen.flatMap((e) => (e.type === 'turn.error' ? [e.message] : []));
  const cards = (c: Chat): readonly string[] => c.seen.flatMap((e) => (e.type === 'question.asked' ? [e.text] : []));
  /** Each card of the line answered as it comes up. */
  const answering = async (c: Chat, line: Line, ...said: readonly string[]): Promise<readonly boolean[]> => {
    const turn = c.says(line);
    for (const answer of said) c.b.asker.answer((await cardUp(c)).questionId, answer, 'here');
    return turn;
  };

  it('is asked about on one card with the hook, and a yes to both goes with that chat’s start alone', async () => {
    const c = await chat('acp:cursor', { hookIn: {}, answers: wary() });
    // The check of the model just picked runs beside the chat, in a start of its own.
    await vi.waitFor(() => { expect(c.seen.some((e) => e.type === 'task.alert' && e.detail.includes('did not answer'))).toBe(true); }, { timeout: 10_000 });
    const before = starts().length;
    expect(await answering(c, [FIRST, HERE], 'Use Cursor')).toEqual([true]);
    expect([cards(c), errors(c), starts().slice(before), lentNow() === undefined]).toEqual([[TRUST], [], [PLAIN, TRUSTS], false]);
    // Nothing is agreed to that the card does not say.
    for (const said of ['/work/new', 'run code and change files', 'those in it, outside Briefy too', HOOK]) expect(cards(c)[0]).toContain(said);
    c.chats()[0]?.child.emit('close');
    expect(await c.says([SECOND, HERE])).toEqual([true]);
    expect([cards(c).length, starts().at(-1)]).toEqual([1, PLAIN]);
  });

  it('is trusted where the answer about the hook could not be kept: asked once, started without it, and said', async () => {
    const { joins } = CURSOR_FIRST;
    if (joins === undefined) throw new Error('Cursor’s hook joins no other question');
    vi.spyOn(joins, 'keeps').mockResolvedValue(false);
    const c = await chat('acp:cursor', { hookIn: {}, answers: wary() });
    expect(await answering(c, [FIRST, HERE], 'Use Cursor')).toEqual([true]);
    expect([cards(c), errors(c), lentNow(), c.notes()]).toEqual([[TRUST], [], undefined, [expect.stringContaining('Briefy did not add its entry to your Cursor')]]);
  });

  it('is trusted without the hook where the user says so, and the chat says what that means', async () => {
    const c = await chat('acp:cursor', { hookIn: {}, answers: wary() });
    expect(await answering(c, [FIRST, HERE], 'Use it without the entry')).toEqual([true]);
    expect([cards(c), errors(c), lentNow(), c.notes()]).toEqual([[TRUST], [], undefined, [expect.stringContaining('so Briefy cannot ask before a command publishes')]]);
  });

  it('is asked about where the hook was settled before, and the line then goes on', async () => {
    const c = await chat('acp:cursor', { answers: wary() });
    expect(await answering(c, [FIRST, HERE], 'Use Cursor')).toEqual([true]);
    expect([cards(c), errors(c), c.heard(1, FIRST)]).toEqual([[TRUST], [], [1]]);
    expect(cards(c)[0]).not.toContain(HOOK);
  });

  it('gets no session after a no, which says how to decide it in Cursor, and is asked about again on the next line', async () => {
    const c = await chat('acp:cursor', { hookIn: {}, answers: wary() });
    expect(await answering(c, [FIRST, HERE], 'Not now')).toEqual([false]);
    expect([cards(c), errors(c), lentNow()]).toEqual([[TRUST], [expect.stringContaining('run `agent` in that folder')], undefined]);
    expect([starts(), (await heldConfig(paths.config)).hookIn['cursor'], c.chats().flatMap(promptsOf)]).toEqual([expect.not.arrayContaining([TRUSTS]), undefined, []]);
    expect(await answering(c, [SECOND, HERE], 'Use Cursor')).toEqual([true]);
    // The hook was left open, so it is on the card again.
    expect(cards(c)[1]).toContain(HOOK);
  });

  it('is never trusted on a line from elsewhere, which says what it waits for', async () => {
    const c = await chat('acp:cursor', { answers: wary() });
    expect(await c.says([FIRST, SCRIPT])).toEqual([false]);
    expect([cards(c), errors(c)]).toEqual([[], [expect.stringContaining('The next line you type here at this computer brings the question')]]);
    expect(starts()).not.toContainEqual(TRUSTS);
  });

  it('is asked about before a saved chat goes on there, in the session it had', async () => {
    const { ids, c } = await restartedOn('acp:cursor', [[FIRST, HERE]], { after: wary() });
    expect(await answering(c, [SECOND, HERE], 'Use Cursor')).toEqual([true]);
    expect([cards(c), c.chats().flatMap(promptsOf).map(sessionIn)]).toEqual([[TRUST], ids]);
  });

  it('is no question in a folder Cursor trusts, or in a Cursor that does not ask', async () => {
    const c = await chat('acp:cursor');
    expect([await c.says([FIRST, HERE]), cards(c), starts()]).toEqual([[true], [], expect.not.arrayContaining([TRUSTS])]);
  });

  it('is said in the user’s words by the check of a model just picked', async () => {
    const all = acpAgents(BIN, () => undefined, wary()), cwd = await tempRepo();
    const provider = acpProvider({ bin: BIN, args: PLAIN, cwd, prefix: '', alone: true, front: 'cursor', trust: CURSOR_TRUST }), said: unknown[] = [];
    for await (const e of provider.stream({ model: 'default', prefix: '', messages: [{ role: 'user', content: 'ok?' }], tools: [], maxOutputTokens: 16, effort: 'none' })) said.push(e);
    await provider.close();
    expect([said, all.length]).toEqual([[{ type: 'error', message: CURSOR_TRUST.unasked('/work/new') }], 1]);
  });
});

describe.each(['acp:cursor', 'acp:copilot'])('the effort of a chat on %s', (id) => {
  const PREFERENCE = 'Effort preference: high.';
  const levels = (c: Awaited<ReturnType<typeof chat>>): readonly string[] => c.seen.flatMap((e) => (e.type === 'turn.unmodeled' && e.kind === 'effort' ? [e.text] : []));

  it('is the agent’s own until one is chosen, then set before the next line in the same session, and goes back with own', async () => {
    const c = await chat(id, { answers: offering({ levels: ['medium', 'high', 'xhigh'] }).answers });
    await c.says([FIRST, HERE]);
    expect([setsIn(c.chats()[0]), levels(c)]).toEqual([[], []]);
    for (const word of ['high', 'xhigh', 'own']) {
      await c.b.front.run(`/effort ${word}`);
      await c.says([SECOND, HERE], [THIRD, HERE]);
    }
    expect(setsIn(c.chats()[0])).toEqual([['think', 'high'], ['think', 'xhigh'], ['think', 'medium']]);
    expect(levels(c)).toEqual(['Effort is high.', 'Effort is xhigh.', 'Effort is medium, this CLI’s own.']);
    expect([c.chats().length, c.heard(0, 'Effort preference')]).toEqual([1, [0]]);
  });

  it('is never sent where the agent does not list it: its own stays, and that is said once', async () => {
    const c = await chat(id, { answers: offering({ levels: ['medium', 'high'] }).answers });
    await c.b.front.run('/effort max');
    await c.says([FIRST, HERE], [SECOND, HERE]);
    expect([setsIn(c.chats()[0]), levels(c)]).toEqual([[], [expect.stringMatching(/does not offer effort max.*stays at medium.*medium, high/u)]]);
    expect(listedOn(id)).toEqual(['medium', 'high']);
  });

  it('holds for both sessions', async () => {
    const c = await chat(id, { answers: offering({ levels: ['medium', 'high'] }).answers });
    await c.b.front.run('/effort high');
    await c.says([FIRST, HERE], [SECOND, SCRIPT]);
    expect([c.chats().map(setsIn), levels(c)]).toEqual([[[['think', 'high']], [['think', 'high']]], ['Effort is high.']]);
  });

  it('goes as a preference in words where the agent offers no such setting, and that is said', async () => {
    const c = await chat(id, { answers: offering().answers });
    await c.b.front.run('/effort high');
    await c.says([FIRST, HERE], [SECOND, HERE]);
    expect([setsIn(c.chats()[0]), c.heard(0, PREFERENCE), levels(c)]).toEqual([[], [1], [expect.stringContaining('offers no effort setting')]]);
    expect(listedOn(id)).toEqual([]);
  });

  it('is on the session its process’s end left behind, before the next line', async () => {
    const c = await chat(id, { answers: offering({ levels: ['medium', 'high'], keeps: true }).answers });
    await c.b.front.run('/effort high');
    await c.says([FIRST, HERE]);
    const [ended] = c.chats();
    ended?.child.emit('close');
    await c.says([SECOND, HERE]);
    const cli = c.chats()[1], sets = setsIn(cli);
    expect([callsOf(cli, 'session/resume').length, sets.at(-1)]).toEqual([1, ['think', 'high']]);
    expect(cli?.calls.at(-1)?.method).toBe('session/prompt');
  });
});
