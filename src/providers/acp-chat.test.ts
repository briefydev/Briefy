// The chat on an installed agent CLI and its two sessions, through a booted front. Each process is a stand-in that keeps
// what it was sent, so which session heard a line, and as whose, is read back and never assumed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { join } from 'node:path';
import { acpAgents, type AcpMessage } from './acp-fixture.js';
import { acpCandidates } from './acp.js';
import type { CandidateContext } from './index.js';
import { FRONT } from '../core/budgets.js';
import type { Stamped } from '../core/events.js';
import { pngOf } from '../evals/png-fixture.js';
import { mustBoot, NO_AUTH } from '../evals/scripted.js';
import { tempDir, tempRepo } from '../workers/fixture.js';

const BIN = '/installed/agent';
const world: { ctx: CandidateContext | null } = { ctx: null };
vi.mock('node:child_process', async (actual) => { const real = await actual<typeof import('node:child_process')>(); return { ...real, spawn: vi.fn(real.spawn) }; });
vi.mock(import('./index.js'), async (actual) => ({ ...(await actual()), candidates: (_auth, ctx) => { world.ctx = ctx; return acpCandidates({ ...ctx, acpBin: () => BIN }); } }));

type Agent = ReturnType<typeof acpAgents>[number];
type Answer = (m: AcpMessage, cli: Agent) => void | Promise<void>;
const ends: Answer = (m, cli) => { cli.chunk('noted'); cli.send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } }); };
const block = z.object({ type: z.string(), text: z.string().optional() });
const sentIn = (m: AcpMessage) => z.array(block).parse(m.params?.['prompt']);
const wordsIn = (m: AcpMessage): string => sentIn(m).map((b) => b.text ?? '').join('');
const promptsOf = (cli: Agent) => cli.calls.filter((c) => c.method === 'session/prompt');
/** How often `line` stands in what a process was sent. */
const times = (cli: Agent | undefined, line: string): number => (cli === undefined ? 0 : promptsOf(cli).map(wordsIn).join('\n').split(line).length - 1);

/** Whether it is the chat's own: a pick's one-word check is given no tools. */
const isChat = (cli: Agent): boolean => JSON.stringify(cli.calls.find((c) => c.method === 'session/new')?.params?.['mcpServers'] ?? []) !== '[]';

const HERE = { here: true } as const, SCRIPT = { from: 'a script' } as const;
const FIRST = 'how do I run the parser?', SECOND = 'and the tests?', THIRD = 'what else is there?';
const RECAP = 'holds none of its earlier lines';
const open = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const stop of open) await stop();
  vi.restoreAllMocks();
});

const chat = async (id: string, at: { readonly cwd?: string; readonly db?: string } = {}) => {
  const answer: { next: Answer } = { next: ends }, seen: Stamped[] = [];
  const all = acpAgents(BIN, (m, cli) => { void (isChat(cli) ? answer.next : ends)(m, cli); });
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
  const says = async (...lines: readonly (readonly [string, typeof HERE | typeof SCRIPT])[]): Promise<readonly boolean[]> => {
    const answered: boolean[] = [];
    for (const [line, by] of lines) answered.push((await b.front.run(line, by)).ok);
    return answered;
  };
  /** How often each line stands in what the `n`th process was sent. */
  const heard = (n: number, ...lines: readonly string[]): readonly number[] => lines.map((line) => times(chats()[n], line));
  return { b, cwd, answer, chats, notes, says, heard, stop };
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

  it('both open on the chat’s newest turns after Briefy starts again', async () => {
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
