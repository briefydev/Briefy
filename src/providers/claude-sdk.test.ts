import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { channel } from '../core/channel.js';
import { PipedProcess } from '../workers/piped-process-fixture.js';
import { sdkClaudeQuery } from './claude-sdk.js';

/** What the stand-in CLI got, in order: each line's words, and each control. */
const got: unknown[] = [];
let said = channel<unknown>();
/** The slash commands the SDK says its CLI has now. */
let listed: readonly unknown[] = [];
/** How the stand-in CLI answers a control, or null where the SDK has no way to put one to it. */
let answers: ((control: Readonly<Record<string, unknown>>) => Promise<unknown>) | null = null;
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ prompt, options }: { readonly prompt: AsyncIterable<SDKUserMessage>; readonly options: Options }) => {
    options.spawnClaudeCodeProcess?.({ command: 'claude', args: [], env: {}, signal: new AbortController().signal });
    void (async () => { for await (const m of prompt) got.push([m.message.content, m.priority]); })();
    const out = said[Symbol.asyncIterator]();
    return {
      next: () => out.next(), close: () => { said.close(); },
      interrupt: (o: unknown) => { got.push(['stop', o]); return Promise.resolve(); },
      supportedCommands: () => Promise.resolve(listed),
      ...(answers === null ? {} : { request: answers }),
      cancelAsyncMessage: (uuid: string) => { got.push(['cancel', uuid]); return Promise.resolve(true); },
    };
  },
}));

const CAN = ['interrupt_cancel_queued_v1', 'msg_lifecycle_v1'];
const session = async (capabilities: readonly string[] = CAN, options: Options = {}) => {
  got.length = 0; said = channel<unknown>();
  const own = randomUUID(), inbox = channel<SDKUserMessage>(), q = sdkClaudeQuery(inbox, () => options);
  const hear = async (m: unknown): Promise<void> => { said.push(m); await q.next(); };
  inbox.push({ type: 'user', message: { role: 'user', content: 'work' }, parent_tool_use_id: null, uuid: own });
  await vi.waitFor(() => { expect(got).toHaveLength(1); });
  await hear({ type: 'system', subtype: 'init', capabilities });
  return {
    q, begins: (uuid: string = own) => hear({ type: 'command_lifecycle', state: 'started', command_uuid: uuid }),
    ends: () => hear({ type: 'result', user_message_uuid: own }),
  };
};

it('steers a line into the turn whose own line has begun, until its result', async () => {
  const s = await session();
  const unbegun = s.q.steer?.('too soon', randomUUID());
  await s.begins(randomUUID());
  const another = s.q.steer?.('into a turn the CLI started itself', randomUUID());
  await s.begins();
  const running = s.q.steer?.('use pnpm', randomUUID());
  await vi.waitFor(() => { expect(got).toHaveLength(2); });
  await s.ends();
  expect([unbegun, another, running, s.q.steer?.('too late', randomUUID())]).toEqual([false, false, true, false]);
  expect(got).toEqual([['work', undefined], ['use pnpm', 'next']]);
});

it('steers nothing on a CLI that cannot cancel a waiting line', async () => {
  const s = await session(['msg_lifecycle_v1']);
  await s.begins();
  expect(s.q.steer?.('use pnpm', randomUUID())).toBe(false);
});

it('writes a steered line before the stop, or the taking back, that follows it at once', async () => {
  const s = await session(), line = randomUUID();
  await s.begins();
  s.q.steer?.('use pnpm', line);
  await s.q.interrupt({ cancelQueued: true });
  s.q.steer?.('and yarn', line);
  expect(await s.q.unsteer?.(line)).toBe(true);
  expect(got.slice(1)).toEqual([['use pnpm', 'next'], ['stop', { cancelQueued: true }], ['and yarn', 'next'], ['cancel', line]]);
});

it('lists the slash commands its CLI has, as they are each time they are asked for', async () => {
  const row = (name: string) => ({ name, description: `runs ${name}`, argumentHint: '' });
  listed = [row('hello')];
  const { q } = await session(), atStart = await q.commands?.();
  listed = [row('hello'), row('later')];
  expect([atStart, await q.commands?.()]).toEqual([[row('hello')], [row('hello'), row('later')]]);
  // A list in another shape is none, as the installed CLI's is.
  listed = ['later'];
  expect(await q.commands?.()).toEqual([]);
});

it('puts the live session in a permission mode, and goes by the mode its CLI says it is in', async () => {
  const puts = async (answer: typeof answers): Promise<unknown> => { answers = answer; return (await session()).q.permits?.('default'); };
  expect(await puts((control) => Promise.resolve({ response: { mode: control['subtype'] === 'set_permission_mode' ? control['mode'] : null } }))).toBeNull();
  expect(await puts(() => Promise.resolve({ response: { mode: 'plan' } }))).toBe('it is in plan mode');
  expect(await puts(() => Promise.reject(new Error('no such mode')))).toBe('no such mode');
  expect(await puts(null)).toBe('it takes none from Briefy');
});

it.each<{ readonly how: string; readonly end: (cli: PipedProcess, next: () => Promise<unknown>) => unknown }>([
  { how: 'as its stream says', end: async (_cli, next) => { said.close(); await next(); } },
  { how: 'between two turns, when nothing reads its stream', end: (cli) => cli.emit('exit', 1, null) },
])('says nothing of a mode put to a CLI that has ended, $how', async ({ end }) => {
  answers = () => Promise.reject(new Error('the CLI ended'));
  const cli = new PipedProcess(), { q } = await session(CAN, { spawnClaudeCodeProcess: () => cli });
  await end(cli, () => q.next());
  await expect(q.permits?.('default')).rejects.toThrow('the CLI ended');
});
