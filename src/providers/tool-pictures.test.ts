// A tool's picture in the chat: drawn under its call, said in words in the row that is stored, and left as it was in
// the answer its CLI hands the model.
import { describe, expect, it, vi } from 'vitest';
import type { Stamped } from '../core/events.js';
import { pngOf } from '../evals/png-fixture.js';
import { acpOwn } from './acp-own.js';
import { wholeHarness } from './claude-own.js';
import { codexHarness } from './codex-own.js';
import { checkoutDoor } from './own-fixture.js';
import { picturesApart } from './tool-pictures.js';
import type { OwnDoor } from './types.js';

const data = pngOf(6, 4, () => [0, 128, 255]).toString('base64');
const CLAUDE = { type: 'image', source: { type: 'base64', media_type: 'image/png', data } };
const MCP = { type: 'image', mimeType: 'image/png', data };
const words = (text: string) => ({ type: 'text', text });

/** What each CLI says of one finished call `c1` that gave a picture back, told to `door`. */
const claude = (door: OwnDoor, said: unknown): void => {
  door.seen('c1', { kind: 'other', name: 'shot', input: {} }, { name: 'shot', input: {} });
  wholeHarness(door, '', '/r').heard(said as Parameters<ReturnType<typeof wholeHarness>['heard']>[0]);
};
const codex = async (door: OwnDoor, said: unknown): Promise<void> => {
  const { answer, observe } = codexHarness(door, '/r');
  const item = { type: 'mcpToolCall', id: 'c1', server: 'mine', tool: 'shot', arguments: {}, status: 'inProgress' };
  observe({ method: 'item/started', params: { item } });
  await answer('mcpServer/elicitation/request', { threadId: 't', turnId: 'u', serverName: 'mine', mode: 'form', message: 'Allow?', requestedSchema: { type: 'object', properties: {} }, _meta: { codex_approval_kind: 'mcp_tool_call', tool_params: {} } });
  observe({ method: 'item/completed', params: { item: { ...item, ...(said as object) } } });
};
const acp = (door: OwnDoor, said: unknown): void => { acpOwn(door, '/r').observe(said as Parameters<ReturnType<typeof acpOwn>['observe']>[0]); };

const ACP = { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'shot', kind: 'other', status: 'completed', rawInput: { a: 1 } };
const held = (...blocks: readonly object[]) => blocks.map((content) => ({ type: 'content', content }));

const ROUTES: readonly (readonly [string, (door: OwnDoor, said: unknown) => unknown, unknown])[] = [
  ['Claude', claude, { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: [words('Took it'), CLAUDE] }] } }],
  ['Codex', codex, { status: 'completed', result: { content: [words('Took it'), MCP] } }],
  ['ACP', acp, { ...ACP, content: held(words('Took it'), MCP) }],
  ['ACP with an empty raw answer', acp, { ...ACP, rawOutput: {}, content: held(words('Took it'), MCP) }],
  ['ACP with a raw answer in words', acp, { ...ACP, rawOutput: { content: 'Took it' }, content: held(words('Took it'), MCP) }],
  ['ACP with the picture in both', acp, { ...ACP, rawOutput: [words('Took it'), MCP], content: held(words('Took it'), MCP) }],
];

describe('a picture a tool gave back', () => {
  it.each(ROUTES)('through %s stands under its call, is words in its row, and leaves the CLI’s own answer as it was', async (_, route, said) => {
    const { door, events } = checkoutDoor();
    const before = structuredClone(said);
    await route(door, said);
    await vi.waitFor(() => { expect(events.filter((e) => e.type === 'turn.picture')).toHaveLength(1); });
    const result = events.find((e) => e.type === 'tool.result');
    expect(result).toMatchObject({ callId: 'c1', output: 'Took it\n[image · 6×4]' });
    expect(events.at(-1)).toMatchObject({ type: 'turn.picture', callId: 'c1', turnId: result?.turnId, png: data, width: 6, height: 4 });
    expect(said).toEqual(before);
  });

  /** The row's words for `output`, and the pictures said once those asked for before are done. */
  const told = async (output: unknown, count: number): Promise<readonly [unknown, readonly Stamped[]]> => {
    const { ctx, events } = checkoutDoor();
    const row = picturesApart({ bus: ctx.bus, turnId: 't1', callId: 'c1' }, output);
    await vi.waitFor(() => { expect(events).toHaveLength(count); });
    return [row, events];
  };

  it('keeps every other block, and gives each of several pictures an id of its own', async () => {
    const link = { type: 'resource_link', uri: 'file:///a' };
    const [row, events] = await told({ content: [MCP, link, MCP], isError: false }, 2);
    expect(row).toEqual({ content: [words('[image · 6×4]'), link, words('[image · 6×4]')], isError: false });
    expect(new Set(events.flatMap((e) => (e.type === 'turn.picture' ? [e.id] : []))).size).toBe(2);
  });

  it('that is no picture says why in its place', async () => {
    const [row, events] = await told([{ type: 'image', mimeType: 'image/webp', data: 'AAAA' }], 1);
    expect(row).toBe('[image]');
    expect(events.map((e) => (e.type === 'turn.picture' ? [e.callId, e.png, typeof e.undrawn] : []))).toEqual([['c1', undefined, 'string']]);
  });

  it.each([['words', 'done'], ['a count', { lines: 3 }], ['text blocks', [words('done')]], ['a picture by address', [{ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }]], ['a path no CLI opened', { picture: '/etc/shot.png' }]])('changes nothing of an answer that is %s', (_, output) => {
    const { ctx, events } = checkoutDoor();
    expect(picturesApart({ bus: ctx.bus, turnId: 't1', callId: 'c1' }, output)).toBe(output);
    expect(events).toEqual([]);
  });
});
